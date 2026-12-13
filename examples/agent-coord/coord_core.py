#!/usr/bin/env python3
"""ZTS 多 Agent 会话防冲突与分类日志核心引擎（纯标准库 + SQLite WAL + PID 存活校验）。"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import os
HOME = os.path.expanduser("~")
import pathlib
import re
import shutil
import sqlite3
import time
from typing import Any

DEFAULT_DB_PATH = os.path.join(HOME, ".local/state/agent-coord/coord.db")
AUTO_LOCK_TTL = 600.0       # 自动锁单次租约 10 分钟（每次工具调用自动续期，Stop 时自动释放）
MANUAL_LOCK_TTL = 1800.0    # 手动持久锁默认 30 分钟
TOUCH_TTL = 1800.0          # 近期目录变更提醒保留 30 分钟
MSG_TTL = 21600.0           # 协同广播消息保留 6 小时
SESSION_IDLE_TTL = 43200.0  # 无 PID 兜底会话 12 小时过期
LOG_RETENTION_DAYS = 14     # 分类日志与事件保留 14 天

AGENT_BINS = ("agy", "claude", "codex", "dsh", "opencode", "kimi", "hermes", "gemini")

VALID_CATEGORIES = (
    "conflicts",
    "code-edit",
    "ops-infra",
    "locks",
    "broadcast",
    "sessions",
)

EXEMPT_PREFIXES = (
    "/tmp/",
    "/var/tmp/",
    "/dev/",
    os.path.join(HOME, ".dsh/memories/daily/"),
    os.path.join(HOME, "agent-share/pastes/"),
    os.path.join(HOME, ".local/state/agent-coord/"),
)

GLOBAL_CONFIG_FILES = {
    os.path.join(HOME, ".agents/GLOBAL_RULES.md"),
    os.path.join(HOME, ".gemini/config/mcp_config.json"),
    os.path.join(HOME, ".agents/agy-kit/hooks/hooks.json"),
    os.path.join(HOME, ".claude/settings.json"),
    os.path.join(HOME, ".claude.json"),
    os.path.join(HOME, ".codex/config.toml"),
}

SHARE_ROOT = os.path.join(HOME, "agent-share")
OUTPUT_ROOT = os.path.join(HOME, "agent-share/工作产出")
SITE_ROOT = os.path.join(HOME, "agent-share/agent_misson/网站维护")

_REDACT_PATTERNS = [
    (re.compile(r"\bsk-[A-Za-z0-9_-]{12,}\b"), "sk-***"),
    (re.compile(r"(?i)(authorization\s*:\s*bearer\s+)\S+"), r"\1***"),
    (re.compile(r"(?i)(\b(?:password|passwd|token|api[_-]?key|secret)\s*[=:]\s*)['\"]?[^\s'\"&;]+['\"]?"), r"\1***"),
]


def db_path() -> pathlib.Path:
    return pathlib.Path(os.environ.get("AGENT_COORD_DB", DEFAULT_DB_PATH))


def log_root() -> pathlib.Path:
    override = os.environ.get("AGENT_COORD_LOG_DIR", "").strip()
    if override:
        return pathlib.Path(override)
    return db_path().parent / "logs"


def redact(text: str, max_len: int = 240) -> str:
    s = re.sub(r"\s+", " ", (text or "").strip())
    for pat, repl in _REDACT_PATTERNS:
        s = pat.sub(repl, s)
    return s[:max_len]


def _connect() -> sqlite3.Connection:
    p = db_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.chmod(p.parent, 0o700)
    except OSError:
        pass
    conn = sqlite3.connect(str(p), timeout=5.0, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL;")
    conn.execute("PRAGMA busy_timeout=3000;")
    conn.execute("PRAGMA synchronous=NORMAL;")
    _init_schema(conn)
    return conn


def _init_schema(conn: sqlite3.Connection) -> None:
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS sessions (
            session_id TEXT PRIMARY KEY,
            agent_type TEXT NOT NULL DEFAULT 'agy',
            pid INTEGER NOT NULL DEFAULT 0,
            tty TEXT NOT NULL DEFAULT 'unknown',
            cwd TEXT NOT NULL DEFAULT '',
            summary TEXT NOT NULL DEFAULT '',
            status TEXT NOT NULL DEFAULT 'working',
            started_at REAL NOT NULL,
            last_seen REAL NOT NULL,
            last_notice_hash TEXT NOT NULL DEFAULT ''
        );

        CREATE TABLE IF NOT EXISTS locks (
            scope TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            agent_type TEXT NOT NULL DEFAULT 'agy',
            pid INTEGER NOT NULL DEFAULT 0,
            tty TEXT NOT NULL DEFAULT 'unknown',
            mode TEXT NOT NULL DEFAULT 'auto',
            reason TEXT NOT NULL DEFAULT '',
            acquired_at REAL NOT NULL,
            expires_at REAL NOT NULL
        );

        CREATE TABLE IF NOT EXISTS recent_touches (
            scope TEXT PRIMARY KEY,
            session_id TEXT NOT NULL,
            tty TEXT NOT NULL DEFAULT 'unknown',
            summary TEXT NOT NULL DEFAULT '',
            touched_at REAL NOT NULL
        );

        CREATE TABLE IF NOT EXISTS messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            from_session TEXT NOT NULL,
            from_tty TEXT NOT NULL DEFAULT 'unknown',
            to_session TEXT NOT NULL DEFAULT '*',
            scope TEXT NOT NULL DEFAULT '',
            body TEXT NOT NULL,
            created_at REAL NOT NULL
        );

        CREATE TABLE IF NOT EXISTS events (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            ts REAL NOT NULL,
            day TEXT NOT NULL,
            agent_type TEXT NOT NULL,
            session_id TEXT NOT NULL,
            tty TEXT NOT NULL DEFAULT 'unknown',
            pid INTEGER NOT NULL DEFAULT 0,
            category TEXT NOT NULL,
            action TEXT NOT NULL,
            scope TEXT NOT NULL DEFAULT '',
            outcome TEXT NOT NULL DEFAULT 'ok',
            detail TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_events_day_agent ON events(day, agent_type);
        CREATE INDEX IF NOT EXISTS idx_events_day_cat ON events(day, category);
        """
    )


def pid_alive(pid: int) -> bool:
    if not pid or pid <= 0:
        return False
    try:
        os.kill(pid, 0)
        stat_p = pathlib.Path(f"/proc/{pid}/stat")
        if stat_p.exists():
            txt = stat_p.read_text(encoding="utf-8", errors="ignore")
            rp = txt.rfind(")")
            if rp != -1:
                fields = txt[rp + 2 :].split()
                if fields and fields[0] == "Z":
                    return False
        return True
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except OSError:
        return False


def _proc_ppid(pid: int) -> int:
    try:
        txt = pathlib.Path(f"/proc/{pid}/stat").read_text(encoding="utf-8", errors="ignore")
        rp = txt.rfind(")")
        if rp == -1:
            return 0
        fields = txt[rp + 2 :].split()
        return int(fields[1]) if len(fields) > 1 else 0
    except Exception:
        return 0


def _proc_cmdline(pid: int) -> str:
    try:
        raw = pathlib.Path(f"/proc/{pid}/cmdline").read_bytes()
        return " ".join(p.decode("utf-8", errors="ignore") for p in raw.split(b"\x00") if p)
    except Exception:
        return ""


def _proc_tty(pid: int) -> str:
    for fd in ("0", "1", "2"):
        try:
            target = os.readlink(f"/proc/{pid}/fd/{fd}")
            if target.startswith("/dev/pts/"):
                return target.replace("/dev/", "")
            if target.startswith("/dev/tty") and target != "/dev/tty":
                return target.replace("/dev/", "")
        except OSError:
            continue
    return "headless"


def detect_agent_process(prefer_shell: bool = False) -> tuple[int, str, str]:
    """向上回溯进程树，识别宿主 Agent（pid, agent_type, tty）。"""
    cur = os.getpid()
    found_agent: tuple[int, str, str] | None = None
    found_shell: tuple[int, str, str] | None = None

    for _ in range(16):
        ppid = _proc_ppid(cur)
        if ppid <= 1:
            break
        cmd = _proc_cmdline(ppid)
        low = cmd.lower()
        tokens = cmd.split()
        first = os.path.basename(tokens[0]).lower() if tokens else ""
        tty = _proc_tty(ppid)

        for ab in AGENT_BINS:
            if (
                first == ab
                or f"/{ab} " in low
                or low.endswith(f"/{ab}")
                or f" {ab} " in low
                or (first == "node" and any(os.path.basename(t).lower() == ab for t in tokens[1:3]))
            ):
                found_agent = (ppid, ab, tty)
                break
        if found_agent and not prefer_shell:
            return found_agent

        if first in ("bash", "fish", "zsh", "tmux") and found_shell is None:
            found_shell = (ppid, "cli", tty)

        cur = ppid

    if found_agent:
        return found_agent
    if found_shell:
        return found_shell
    return (os.getppid(), "cli", _proc_tty(os.getpid()))


def classify_scope_category(scope: str) -> str:
    if (scope or "").startswith("svc:"):
        return "ops-infra"
    if (scope or "").startswith(("dir:", "file:")):
        return "code-edit"
    return "locks"


def _prune_old_log_dirs(root: pathlib.Path, now: float) -> None:
    if not root.is_dir():
        return
    cutoff = (dt.datetime.fromtimestamp(now) - dt.timedelta(days=LOG_RETENTION_DAYS)).strftime("%Y-%m-%d")
    for child in root.iterdir():
        if child.is_dir() and re.match(r"^\d{4}-\d{2}-\d{2}$", child.name) and child.name < cutoff:
            shutil.rmtree(child, ignore_errors=True)


def _write_classified_files(
    ts: float,
    day: str,
    agent_type: str,
    session_id: str,
    tty: str,
    pid: int,
    category: str,
    action: str,
    scope: str,
    outcome: str,
    detail: str,
) -> None:
    """按日期 / Agent 类型 / 事件类别同步落盘可读日志与总账 JSONL。"""
    try:
        root = log_root()
        day_dir = root / day
        by_agent = day_dir / "by-agent"
        by_cat = day_dir / "by-category"
        by_agent.mkdir(parents=True, exist_ok=True)
        by_cat.mkdir(parents=True, exist_ok=True)

        safe_agent = re.sub(r"[^a-z0-9_-]", "_", (agent_type or "unknown").lower()) or "unknown"
        safe_cat = category if category in VALID_CATEGORIES else "locks"
        hms = dt.datetime.fromtimestamp(ts).strftime("%H:%M:%S")

        record = {
            "ts": round(ts, 3),
            "time": f"{day} {hms}",
            "agent": safe_agent,
            "session": session_id[:16],
            "tty": tty,
            "pid": pid,
            "category": safe_cat,
            "action": action,
            "scope": scope,
            "outcome": outcome,
            "detail": detail,
        }
        with (day_dir / "all.jsonl").open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(record, ensure_ascii=False) + "\n")

        scope_part = f" [{scope}]" if scope else ""
        detail_part = f" | {detail}" if detail else ""
        line = f"[{hms}] [{safe_agent}/{tty} pid={pid}] [{safe_cat}:{action}/{outcome}]{scope_part}{detail_part}\n"

        with (by_agent / f"{safe_agent}.log").open("a", encoding="utf-8") as fh:
            fh.write(line)
        with (by_cat / f"{safe_cat}.log").open("a", encoding="utf-8") as fh:
            fh.write(line)
    except OSError:
        pass


def log_event(
    agent_type: str,
    session_id: str,
    tty: str,
    pid: int,
    category: str,
    action: str,
    scope: str = "",
    outcome: str = "ok",
    detail: str = "",
    conn: sqlite3.Connection | None = None,
) -> None:
    now = time.time()
    day = dt.datetime.fromtimestamp(now).strftime("%Y-%m-%d")
    clean_detail = redact(detail, max_len=240)
    safe_agent = re.sub(r"[^a-z0-9_-]", "_", (agent_type or "unknown").lower()) or "unknown"
    safe_cat = category if category in VALID_CATEGORIES else "locks"

    own_conn = conn is None
    c = _connect() if own_conn else conn
    try:
        if own_conn:
            c.execute("BEGIN IMMEDIATE")
        c.execute(
            """
            INSERT INTO events(ts, day, agent_type, session_id, tty, pid, category, action, scope, outcome, detail)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (now, day, safe_agent, session_id, tty, pid, safe_cat, action, scope, outcome, clean_detail),
        )
        if own_conn:
            c.execute("COMMIT")
    except Exception:
        if own_conn:
            c.execute("ROLLBACK")
    finally:
        if own_conn:
            c.close()

    _write_classified_files(now, day, safe_agent, session_id, tty, pid, safe_cat, action, scope, outcome, clean_detail)


def query_events(
    day: str | None = None,
    agent_type: str = "",
    category: str = "",
    scope_contains: str = "",
    outcome: str = "",
    limit: int = 30,
) -> dict[str, Any]:
    target_day = day if day is not None else dt.datetime.now().strftime("%Y-%m-%d")
    limit = max(1, min(int(limit or 30), 200))

    conds: list[str] = []
    params: list[Any] = []
    if target_day and target_day != "all":
        conds.append("day = ?")
        params.append(target_day)
    if agent_type:
        conds.append("agent_type = ?")
        params.append(agent_type.lower().strip())
    if category:
        conds.append("category = ?")
        params.append(category.lower().strip())
    if scope_contains:
        conds.append("scope LIKE ?")
        params.append(f"%{scope_contains.strip()}%")
    if outcome:
        conds.append("outcome = ?")
        params.append(outcome.lower().strip())

    where = f"WHERE {' AND '.join(conds)}" if conds else ""

    conn = _connect()
    try:
        rows = conn.execute(
            f"SELECT * FROM events {where} ORDER BY id DESC LIMIT ?",
            (*params, limit),
        ).fetchall()

        stat_where = "WHERE day = ?" if (target_day and target_day != "all") else ""
        stat_params = (target_day,) if stat_where else ()
        by_agent = {
            r["agent_type"]: r["cnt"]
            for r in conn.execute(
                f"SELECT agent_type, COUNT(*) AS cnt FROM events {stat_where} GROUP BY agent_type ORDER BY cnt DESC",
                stat_params,
            ).fetchall()
        }
        by_cat = {
            r["category"]: r["cnt"]
            for r in conn.execute(
                f"SELECT category, COUNT(*) AS cnt FROM events {stat_where} GROUP BY category ORDER BY cnt DESC",
                stat_params,
            ).fetchall()
        }
    finally:
        conn.close()

    items = []
    for r in reversed(rows):
        d = dict(r)
        d["time"] = dt.datetime.fromtimestamp(d["ts"]).strftime("%Y-%m-%d %H:%M:%S")
        items.append(d)

    return {
        "day": target_day,
        "log_dir": str(log_root() / target_day) if target_day != "all" else str(log_root()),
        "count": len(items),
        "stats": {"by_agent": by_agent, "by_category": by_cat},
        "events": items,
    }


def cleanup_stale(conn: sqlite3.Connection, now: float | None = None) -> int:
    now = now or time.time()
    removed = 0

    rows = conn.execute("SELECT scope, session_id, agent_type, pid, tty, expires_at FROM locks").fetchall()
    dead_rows = []
    for r in rows:
        if r["expires_at"] < now or (r["pid"] > 0 and not pid_alive(r["pid"])):
            dead_rows.append(r)
    for r in dead_rows:
        conn.execute("DELETE FROM locks WHERE scope = ?", (r["scope"],))
        removed += 1
        reason = "进程已退出" if (r["pid"] > 0 and not pid_alive(r["pid"])) else "租约过期"
        log_event(
            r["agent_type"],
            r["session_id"],
            r["tty"],
            r["pid"],
            "locks",
            "auto_clean",
            r["scope"],
            "cleaned",
            reason,
            conn=conn,
        )

    srows = conn.execute("SELECT session_id, pid, last_seen FROM sessions").fetchall()
    for r in srows:
        if (r["pid"] > 0 and not pid_alive(r["pid"])) or (now - r["last_seen"] > SESSION_IDLE_TTL):
            conn.execute("DELETE FROM sessions WHERE session_id = ?", (r["session_id"],))

    conn.execute("DELETE FROM recent_touches WHERE touched_at < ?", (now - TOUCH_TTL,))
    conn.execute("DELETE FROM messages WHERE created_at < ?", (now - MSG_TTL,))
    conn.execute("DELETE FROM events WHERE ts < ?", (now - LOG_RETENTION_DAYS * 86400,))
    if removed > 0:
        _prune_old_log_dirs(log_root(), now)
    return removed


def _resolve_abs(path_str: str, cwd: str = "") -> str:
    p = pathlib.Path(path_str).expanduser()
    if not p.is_absolute() and cwd:
        p = pathlib.Path(cwd) / p
    try:
        if p.exists():
            return str(p.resolve())
        parent = p.parent
        while parent != parent.parent and not parent.exists():
            parent = parent.parent
        if parent.exists():
            rel = p.relative_to(parent)
            return str(parent.resolve() / rel)
    except Exception:
        pass
    return os.path.normpath(str(p))


def _find_git_root(abs_path: str) -> str | None:
    p = pathlib.Path(abs_path)
    cur = p if p.is_dir() else p.parent
    for _ in range(12):
        if str(cur) in ("/", "/home", HOME, SHARE_ROOT):
            return None
        if (cur / ".git").exists():
            return str(cur)
        if cur.parent == cur:
            break
        cur = cur.parent
    return None


def normalize_path_scope(path_str: str, cwd: str = "") -> str | None:
    if not path_str:
        return None
    ap = _resolve_abs(path_str, cwd)

    for pref in EXEMPT_PREFIXES:
        if ap.startswith(pref) or ap + "/" == pref:
            return None
    if "/.gemini/antigravity-cli/brain/" in ap or ("/brain/" in ap and "/scratch/" in ap):
        return None

    if ap in GLOBAL_CONFIG_FILES:
        return "svc:global-config"

    git_root = _find_git_root(ap)
    if git_root:
        return f"dir:{git_root}"

    if ap == os.path.join(HOME, ".agents/agy-kit") or ap.startswith(os.path.join(HOME, ".agents/agy-kit") + "/"):
        return "dir:~/.agents/agy-kit"

    if ap.startswith(OUTPUT_ROOT + "/"):
        rel = ap[len(OUTPUT_ROOT) + 1 :].split("/")
        if len(rel) >= 2:
            return f"dir:{OUTPUT_ROOT}/{rel[0]}/{rel[1]}"
        return f"file:{ap}"

    if ap.startswith(SITE_ROOT + "/"):
        rel = ap[len(SITE_ROOT) + 1 :].split("/")
        if len(rel) >= 2:
            return f"dir:{SITE_ROOT}/{rel[0]}"
        return f"dir:{SITE_ROOT}"

    if ap.startswith(SHARE_ROOT + "/"):
        rel = ap[len(SHARE_ROOT) + 1 :].split("/")
        if rel and rel[0]:
            top = f"{SHARE_ROOT}/{rel[0]}"
            if pathlib.Path(top).is_dir():
                return f"dir:{top}"
            return f"file:{ap}"

    parent = str(pathlib.Path(ap).parent)
    if parent == HOME:
        return f"file:{ap}"

    return f"dir:{parent}"


def normalize_user_scope(scope_or_path: str, cwd: str = "") -> str:
    s = (scope_or_path or "").strip()
    if not s:
        raise ValueError("scope 不能为空")
    if s.startswith(("dir:", "svc:", "file:")):
        return s
    if s.startswith(("/", "./", "../", "~")) or os.path.exists(s):
        norm = normalize_path_scope(s, cwd)
        return norm or f"dir:{_resolve_abs(s, cwd)}"
    return f"svc:{s}"


def scopes_conflict(a: str, b: str) -> bool:
    if a == b:
        return True
    if a.startswith("svc:systemd") and b.startswith("svc:systemd"):
        if a == "svc:systemd" or b == "svc:systemd":
            return True
    if a.startswith("dir:") and b.startswith("dir:"):
        pa, pb = a[4:].rstrip("/"), b[4:].rstrip("/")
        return pa == pb or pa.startswith(pb + "/") or pb.startswith(pa + "/")
    if a.startswith("dir:") and b.startswith("file:"):
        pa, fb = a[4:].rstrip("/"), b[5:]
        return fb.startswith(pa + "/")
    if b.startswith("dir:") and a.startswith("file:"):
        pb, fa = b[4:].rstrip("/"), a[5:]
        return fa.startswith(pb + "/")
    return False


# 过滤无害的 /dev/null 与 fd 合并重定向，避免把只读探查误判为写入
_HARMLESS_REDIR_RE = re.compile(r"(?:[012&]?>>?\s*/dev/null|[12]?>&[12])")
_SSH_MUTATE_RE = re.compile(
    r"("
    r"\bnginx\s+-s\s+(reload|stop|quit)\b"
    r"|\bsystemctl\s+(?:--user\s+)?(restart|stop|start|reload|enable|disable|daemon-reload)\b"
    r"|\bdocker(?:\s+compose|-compose)\s+(up|down|restart|stop|start|rm|build|pull|kill)\b"
    r"|\bdocker\s+(restart|stop|start|rm|kill|update|run|build)\b"
    r"|\b(rm|mv|cp|tee|chmod|chown|apt-get|apt|yum|dnf|mkdir|touch|ln|rsync|unzip)\b"
    r"|\bsed\s+-i\b"
    r"|\bcat\s*<<"
    r"|(?:^|[\s;])(?:1?>|>>)\s*[^\s&]"
    r")"
)
_DOCKER_MUTATE_RE = re.compile(
    r"\bdocker(?:\s+compose|-compose)\b[^\n;|&]*\b(up|down|restart|stop|start|rm|build|pull|kill|create)\b"
    r"|\bdocker\s+(restart|stop|start|rm|kill|update|run|build)\b"
)
_SYSTEMCTL_MUTATE_RE = re.compile(
    r"\bsystemctl\b(?:\s+--user)?\s+(restart|stop|start|reload|enable|disable|mask|unmask|daemon-reload)(?:\s+([^\n;|&]+))?"
)
_GIT_MUTATE_RE = re.compile(
    r"\bgit\b(?:\s+-C\s+(\"[^\"]+\"|'[^']+'|\S+))?\s+(commit|checkout|switch|reset|rebase|merge|pull|stash|cherry-pick|am|apply|clean|rm|mv|add)\b"
)
_RCLONE_MUTATE_RE = re.compile(r"\brclone\s+(copy|sync|move|copyto|moveto)\b")


def extract_command_scopes(cmd: str, cwd: str = "") -> list[str]:
    """从命令中提取需要互斥保护的共享运维或代码库资源（只读命令返回空）。"""
    if not cmd or not isinstance(cmd, str):
        return []
    stripped = cmd.strip()
    if re.match(r"^(?:[\w./-]*agent-lock)\b", stripped):
        return []

    cleaned_for_redir = _HARMLESS_REDIR_RE.sub("", cmd)
    scopes: list[str] = []

    def add(sc: str | None) -> None:
        if sc and sc not in scopes:
            scopes.append(sc)

    # 1. 香港 VPS (hk) 写操作
    if re.search(r"\b(scp|rsync)\b[^\n;|&]*\bhk:", cmd):
        add("svc:hk-vps")
    elif re.search(r"\bssh\b[^\n;|&]*\bhk\b", cmd) and _SSH_MUTATE_RE.search(cleaned_for_redir):
        add("svc:hk-vps")

    # 2. 美国 VPS (rn) 写操作
    if re.search(r"\b(scp|rsync)\b[^\n;|&]*\brn:", cmd):
        add("svc:rn-vps")
    elif re.search(r"\bssh\b[^\n;|&]*\brn\b", cmd) and _SSH_MUTATE_RE.search(cleaned_for_redir):
        add("svc:rn-vps")

    # 3. 本机 Docker 容器变更
    if _DOCKER_MUTATE_RE.search(cmd) and not re.search(r"\bssh\b[^\n;|&]*\b(hk|rn)\b", cmd):
        add("svc:docker-webapps")

    # 4. 本机 systemd 服务变更
    if not re.search(r"\bssh\b[^\n;|&]*\b(hk|rn)\b", cmd):
        for m in _SYSTEMCTL_MUTATE_RE.finditer(cmd):
            action = m.group(1)
            if action == "daemon-reload":
                add("svc:systemd")
            else:
                tail = (m.group(2) or "").strip()
                units = [u for u in tail.split() if not u.startswith("-")]
                if units:
                    for u in units[:3]:
                        add(f"svc:systemd:{u}")
                else:
                    add("svc:systemd")

    # 5. 本机大流量 rclone 上云互斥
    if _RCLONE_MUTATE_RE.search(cmd) and not re.search(r"\bssh\b[^\n;|&]*\brn\b", cmd):
        add("svc:rclone-upload")
    if re.search(r"\bput-output\b", cmd) and "--no-drive" not in cmd:
        add("svc:rclone-upload")

    # 6. Git 写入/切分支操作
    for m in _GIT_MUTATE_RE.finditer(cmd):
        gdir = m.group(1)
        target = gdir.strip("\"'") if gdir else cwd
        if target:
            add(normalize_path_scope(target, cwd))

    # 7. 直接通过 shell 修改受保护全局配置
    for gfile in GLOBAL_CONFIG_FILES:
        base = os.path.basename(gfile)
        if (gfile in cmd or base in cmd) and re.search(r"(\bsed\s+-i\b|\btee\b|(?:^|[\s;])1?>|\bmv\b|\bcp\b|\brm\b)", cleaned_for_redir):
            add("svc:global-config")

    return scopes


def touch_session(
    session_id: str,
    agent_type: str,
    pid: int,
    tty: str,
    cwd: str = "",
    summary: str = "",
    status: str = "working",
    log_start: bool = False,
) -> None:
    now = time.time()
    short_summary = redact(summary, max_len=100)
    conn = _connect()
    is_new = False
    try:
        conn.execute("BEGIN IMMEDIATE")
        cleanup_stale(conn, now)
        row = conn.execute("SELECT started_at, summary FROM sessions WHERE session_id = ?", (session_id,)).fetchone()
        is_new = row is None
        started_at = row["started_at"] if row else now
        final_summary = short_summary or (row["summary"] if row else "")
        conn.execute(
            """
            INSERT INTO sessions(session_id, agent_type, pid, tty, cwd, summary, status, started_at, last_seen, last_notice_hash)
            VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE((SELECT last_notice_hash FROM sessions WHERE session_id = ?), ''))
            ON CONFLICT(session_id) DO UPDATE SET
                agent_type=excluded.agent_type,
                pid=excluded.pid,
                tty=excluded.tty,
                cwd=CASE WHEN excluded.cwd != '' THEN excluded.cwd ELSE sessions.cwd END,
                summary=CASE WHEN excluded.summary != '' THEN excluded.summary ELSE sessions.summary END,
                status=excluded.status,
                last_seen=excluded.last_seen
            """,
            (session_id, agent_type, pid, tty, cwd, final_summary, status, started_at, now, session_id),
        )
        if is_new or log_start:
            log_event(
                agent_type,
                session_id,
                tty,
                pid,
                "sessions",
                "start" if is_new else "resume",
                f"dir:{cwd}" if cwd else "",
                status,
                final_summary or "会话启动",
                conn=conn,
            )
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    finally:
        conn.close()


def _is_pid_sid(sid: str) -> bool:
    return ":" in sid and sid.split(":", 1)[1].isdigit()


def _same_owner(sid_a: str, pid_a: int, sid_b: str, pid_b: int) -> bool:
    if sid_a == sid_b:
        return True
    if pid_a > 0 and pid_a == pid_b and (_is_pid_sid(sid_a) or _is_pid_sid(sid_b)):
        return True
    return False


def acquire_scopes(
    session_id: str,
    scopes: list[str],
    agent_type: str,
    pid: int,
    tty: str,
    reason: str = "",
    mode: str = "auto",
    ttl: float | None = None,
) -> dict[str, Any]:
    """原子检查并申请一组 scope 锁，并自动记录按 Agent 与事件类型分类的审计日志。"""
    if not scopes:
        return {"ok": True, "acquired": [], "conflicts": []}

    now = time.time()
    lease_ttl = ttl if ttl is not None else (MANUAL_LOCK_TTL if mode == "manual" else AUTO_LOCK_TTL)
    short_reason = redact(reason, max_len=120)

    conn = _connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        cleanup_stale(conn, now)

        existing = conn.execute("SELECT * FROM locks").fetchall()
        conflicts = []
        for req in scopes:
            for row in existing:
                if _same_owner(row["session_id"], row["pid"], session_id, pid):
                    continue
                if scopes_conflict(req, row["scope"]):
                    conflicts.append(
                        {
                            "requested": req,
                            "held_scope": row["scope"],
                            "owner_session": row["session_id"],
                            "agent_type": row["agent_type"],
                            "pid": row["pid"],
                            "tty": row["tty"],
                            "mode": row["mode"],
                            "reason": row["reason"],
                            "held_seconds": int(max(0, now - row["acquired_at"])),
                            "ttl_left": int(max(0, row["expires_at"] - now)),
                        }
                    )

        if conflicts:
            for c in conflicts:
                log_event(
                    agent_type,
                    session_id,
                    tty,
                    pid,
                    "conflicts",
                    "blocked",
                    c["requested"],
                    "deny",
                    f"与 {c['agent_type']}({c['tty']} pid={c['pid']}) 持有的 {c['held_scope']} 冲突 | 请求={short_reason} | 占用={c['reason']}",
                    conn=conn,
                )
            conn.execute("COMMIT")
            return {"ok": False, "acquired": [], "conflicts": conflicts}

        for req in scopes:
            prev = conn.execute("SELECT session_id, pid, mode, acquired_at FROM locks WHERE scope = ?", (req,)).fetchone()
            same_prev = bool(prev and _same_owner(prev["session_id"], prev["pid"], session_id, pid))
            final_mode = "manual" if (same_prev and prev["mode"] == "manual") or mode == "manual" else "auto"
            acq_at = prev["acquired_at"] if same_prev else now
            exp_at = now + (MANUAL_LOCK_TTL if final_mode == "manual" and ttl is None else lease_ttl)
            conn.execute(
                """
                INSERT INTO locks(scope, session_id, agent_type, pid, tty, mode, reason, acquired_at, expires_at)
                VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(scope) DO UPDATE SET
                    session_id=excluded.session_id,
                    agent_type=excluded.agent_type,
                    pid=excluded.pid,
                    tty=excluded.tty,
                    mode=excluded.mode,
                    reason=CASE WHEN excluded.reason != '' THEN excluded.reason ELSE locks.reason END,
                    acquired_at=excluded.acquired_at,
                    expires_at=excluded.expires_at
                """,
                (req, session_id, agent_type, pid, tty, final_mode, short_reason, acq_at, exp_at),
            )
            conn.execute(
                """
                INSERT INTO recent_touches(scope, session_id, tty, summary, touched_at)
                VALUES(?, ?, ?, ?, ?)
                ON CONFLICT(scope) DO UPDATE SET
                    session_id=excluded.session_id,
                    tty=excluded.tty,
                    summary=excluded.summary,
                    touched_at=excluded.touched_at
                """,
                (req, session_id, tty, short_reason, now),
            )
            # 仅在首次获取锁或手动声明时记分类日志，避免同一会话高频连续改文件刷屏
            if not same_prev or mode == "manual":
                cat = classify_scope_category(req)
                log_event(
                    agent_type,
                    session_id,
                    tty,
                    pid,
                    cat,
                    "claim" if mode == "manual" else "touch",
                    req,
                    "ok",
                    short_reason,
                    conn=conn,
                )
                if mode == "manual" and cat != "locks":
                    log_event(agent_type, session_id, tty, pid, "locks", "claim", req, "ok", short_reason, conn=conn)

        conn.execute("COMMIT")
        return {"ok": True, "acquired": scopes, "conflicts": []}
    except Exception:
        conn.execute("ROLLBACK")
        raise
    finally:
        conn.close()


def release_locks(
    session_id: str | None = None,
    scope: str | None = None,
    only_auto: bool = False,
    force: bool = False,
    pid: int = 0,
    agent_type: str = "",
    tty: str = "",
) -> dict[str, Any]:
    now = time.time()
    conn = _connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        cleanup_stale(conn, now)

        rows = conn.execute("SELECT scope, session_id, agent_type, pid, mode, tty, reason FROM locks").fetchall()
        matched = []
        for r in rows:
            if scope and r["scope"] != scope:
                continue
            if only_auto and r["mode"] != "auto":
                continue
            if not force:
                if not session_id:
                    continue
                if not _same_owner(r["session_id"], r["pid"], session_id, pid):
                    continue
            matched.append(r)

        for r in matched:
            conn.execute("DELETE FROM locks WHERE scope = ?", (r["scope"],))
            log_event(
                agent_type or r["agent_type"],
                session_id or r["session_id"],
                tty or r["tty"],
                pid or r["pid"],
                "locks",
                "force_unlock" if force else ("auto_release" if only_auto else "release"),
                r["scope"],
                "ok",
                f"原持有={r['agent_type']}({r['tty']})" if force else (r["reason"] or "正常释放"),
                conn=conn,
            )

        if session_id and only_auto:
            conn.execute("UPDATE sessions SET status = 'idle', last_seen = ? WHERE session_id = ?", (now, session_id))

        conn.execute("COMMIT")
        return {"ok": True, "released": len(matched), "scopes": [r["scope"] for r in matched]}
    except Exception:
        conn.execute("ROLLBACK")
        raise
    finally:
        conn.close()


def check_scopes(scopes: list[str], session_id: str = "", pid: int = 0) -> dict[str, Any]:
    now = time.time()
    conn = _connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        cleanup_stale(conn, now)
        existing = conn.execute("SELECT * FROM locks").fetchall()
        touches = conn.execute("SELECT * FROM recent_touches").fetchall()
        conn.execute("COMMIT")
    finally:
        conn.close()

    conflicts = []
    recent = []
    for req in scopes:
        for row in existing:
            if session_id and _same_owner(row["session_id"], row["pid"], session_id, pid):
                continue
            if scopes_conflict(req, row["scope"]):
                conflicts.append(dict(row))
        for t in touches:
            if session_id and t["session_id"] == session_id:
                continue
            if scopes_conflict(req, t["scope"]):
                recent.append({**dict(t), "age_seconds": int(max(0, now - t["touched_at"]))})
    return {"safe": len(conflicts) == 0, "conflicts": conflicts, "recent_touches": recent}


def post_message(
    from_session: str,
    from_tty: str,
    body: str,
    scope: str = "",
    to_session: str = "*",
    agent_type: str = "cli",
    pid: int = 0,
) -> dict[str, Any]:
    text = redact(body, max_len=500)
    if not text:
        raise ValueError("消息内容不能为空")
    now = time.time()
    conn = _connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        cleanup_stale(conn, now)
        cur = conn.execute(
            "INSERT INTO messages(from_session, from_tty, to_session, scope, body, created_at) VALUES(?, ?, ?, ?, ?, ?)",
            (from_session, from_tty, to_session or "*", scope or "", text, now),
        )
        mid = cur.lastrowid
        log_event(agent_type, from_session, from_tty, pid, "broadcast", "say", scope, "ok", text, conn=conn)
        conn.execute("COMMIT")
        return {"ok": True, "id": mid, "to": to_session or "*", "scope": scope, "body": text}
    except Exception:
        conn.execute("ROLLBACK")
        raise
    finally:
        conn.close()


def get_status(exclude_session: str = "", exclude_pid: int = 0, limit_messages: int = 12) -> dict[str, Any]:
    now = time.time()
    conn = _connect()
    try:
        conn.execute("BEGIN IMMEDIATE")
        cleaned = cleanup_stale(conn, now)
        sessions = [dict(r) for r in conn.execute("SELECT * FROM sessions ORDER BY last_seen DESC").fetchall()]
        locks = [dict(r) for r in conn.execute("SELECT * FROM locks ORDER BY acquired_at DESC").fetchall()]
        touches = [dict(r) for r in conn.execute("SELECT * FROM recent_touches ORDER BY touched_at DESC LIMIT 15").fetchall()]
        msgs = [
            dict(r)
            for r in conn.execute(
                "SELECT * FROM messages ORDER BY id DESC LIMIT ?", (max(1, min(limit_messages, 50)),)
            ).fetchall()
        ]
        conn.execute("COMMIT")
    finally:
        conn.close()

    if exclude_session:
        sessions = [s for s in sessions if not _same_owner(s["session_id"], s["pid"], exclude_session, exclude_pid)]
        locks = [l for l in locks if not _same_owner(l["session_id"], l["pid"], exclude_session, exclude_pid)]
        touches = [t for t in touches if t["session_id"] != exclude_session]
        msgs = [m for m in msgs if m["from_session"] != exclude_session and m["to_session"] in ("*", exclude_session)]

    for s in sessions:
        s["age_seconds"] = int(max(0, now - s["last_seen"]))
    for l in locks:
        l["held_seconds"] = int(max(0, now - l["acquired_at"]))
        l["ttl_left"] = int(max(0, l["expires_at"] - now))
    for t in touches:
        t["age_seconds"] = int(max(0, now - t["touched_at"]))
    for m in msgs:
        m["age_seconds"] = int(max(0, now - m["created_at"]))

    return {
        "now": int(now),
        "cleaned_stale_locks": cleaned,
        "sessions": sessions,
        "locks": locks,
        "recent_touches": touches,
        "messages": list(reversed(msgs)),
    }


def build_context_notice(session_id: str, cwd: str = "", only_if_changed: bool = False, pid: int = 0) -> str:
    """构建给 SessionStart / PreInvocation 注入的精简协同提醒；无内容或未变化时返回空串。"""
    st = get_status(exclude_session=session_id, exclude_pid=pid, limit_messages=5)
    cwd_scope = normalize_path_scope(cwd) if cwd else None

    lines: list[str] = []

    if st["locks"]:
        lines.append("【其他会话正在占用的资源锁（严禁直接覆写/冲突重启）】")
        for lk in st["locks"][:8]:
            mode_tag = "持久锁" if lk["mode"] == "manual" else "进行中"
            reason = f" | 任务：{lk['reason']}" if lk["reason"] else ""
            lines.append(f"- `{lk['scope']}` ← {lk['agent_type']}({lk['tty']}, PID {lk['pid']}, {mode_tag}, 已占 {lk['held_seconds']}s){reason}")

    rel_touches = []
    for t in st["recent_touches"]:
        is_near = (cwd_scope and scopes_conflict(cwd_scope, t["scope"])) or t["scope"].startswith("svc:")
        if is_near and t["age_seconds"] <= 600:
            rel_touches.append(t)
    if rel_touches:
        lines.append("【近期其他会话刚改动的关联资源（操作前请先核对最新文件/git status）】")
        for t in rel_touches[:5]:
            mins = max(1, t["age_seconds"] // 60)
            note = f"（{t['summary']}）" if t["summary"] else ""
            lines.append(f"- `{t['scope']}`：{mins} 分钟前由 {t['tty']} 修改{note}")

    recent_msgs = [m for m in st["messages"] if m["age_seconds"] <= 1800]
    if recent_msgs:
        lines.append("【其他会话发来的最新协同广播】")
        for m in recent_msgs[-3:]:
            mins = max(1, m["age_seconds"] // 60)
            sc = f"[{m['scope']}] " if m["scope"] else ""
            lines.append(f"- ({mins}分钟前 {m['from_tty']}) {sc}{m['body']}")

    if not lines:
        return ""

    sig_parts = [
        f"L:{l['scope']}:{l['session_id']}:{l['mode']}" for l in st["locks"][:8]
    ] + [
        f"T:{t['scope']}:{t['session_id']}:{int(t['touched_at'])}" for t in rel_touches[:5]
    ] + [
        f"M:{m['id']}" for m in recent_msgs[-3:]
    ]
    digest = hashlib.sha1("|".join(sig_parts).encode("utf-8")).hexdigest()[:16]

    conn = _connect()
    try:
        if only_if_changed:
            row = conn.execute("SELECT last_notice_hash FROM sessions WHERE session_id = ?", (session_id,)).fetchone()
            if row and row["last_notice_hash"] == digest:
                return ""
        conn.execute("UPDATE sessions SET last_notice_hash = ? WHERE session_id = ?", (digest, session_id))
    finally:
        conn.close()

    return "[多会话防冲突协同状态]\n" + "\n".join(lines)
