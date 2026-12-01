#!/usr/bin/env node
// 只操作 tmux -L wt。读取失败一律保留；不读取或记录命令参数、终端正文。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const SHELLS = new Set(['fish', 'bash', 'zsh', 'sh']);
const AGENTS = new Set(['agy', 'codex', 'claude', 'kimi', 'hermes', 'gemini', 'hydro']);
// node 是上述 CLI 常见运行时；仅当同一窗格还识别到 agent 时才允许。
const RUNTIMES = new Set(['node', 'bun', 'deno']);
const MINUTE = 60000;
export function config(env = process.env) {
  const number = (key, fallback) => {
    const value = Number(env[key] ?? fallback);
    if (!Number.isFinite(value) || value <= 0) throw new Error(`${key} 必须是正数`);
    return value;
  };
  return {
    dir: env.WT_IDLE_STATE_DIR || path.join(env.XDG_STATE_HOME || path.join(os.homedir(), '.local/state'), 'webterm-idle-cleanup'),
    shellMs: number('WT_IDLE_SHELL_MINUTES', 60) * MINUTE,
    agentMs: number('WT_IDLE_AGENT_MINUTES', 240) * MINUTE,
    maxGapMs: number('WT_IDLE_MAX_GAP_MINUTES', 20) * MINUTE,
    logBytes: number('WT_IDLE_LOG_BYTES', 1048576),
    logBackups: Math.min(20, Math.ceil(number('WT_IDLE_LOG_BACKUPS', 3))),
  };
}
function atomicState(cfg, state) {
  const temp = path.join(cfg.dir, 'state.json.tmp');
  fs.writeFileSync(temp, JSON.stringify(state), { mode: 0o600 });
  fs.renameSync(temp, path.join(cfg.dir, 'state.json'));
}
function audit(cfg, record) {
  const file = path.join(cfg.dir, 'cleanup.jsonl');
  if (fs.existsSync(file) && fs.statSync(file).size >= cfg.logBytes) {
    fs.rmSync(`${file}.${cfg.logBackups}`, { force: true });
    for (let i = cfg.logBackups - 1; i >= 1; i--) {
      if (fs.existsSync(`${file}.${i}`)) fs.renameSync(`${file}.${i}`, `${file}.${i + 1}`);
    }
    fs.renameSync(file, `${file}.1`);
  }
  fs.appendFileSync(file, JSON.stringify(record) + '\n', { mode: 0o600 });
}
function category(session) {
  if (!session.panes.length || session.panes.some(p => !p.safe)) return null;
  let agent = false;
  for (const p of session.panes) {
    const names = p.processes;
    if (!names.length) return null;
    if (SHELLS.has(p.command) && names.length === 1 && SHELLS.has(names[0])) continue;
    if (!names.some(n => AGENTS.has(n)) || names.some(n => !SHELLS.has(n) && !AGENTS.has(n) && !RUNTIMES.has(n))) return null;
    agent = true;
  }
  return agent ? 'agent' : 'shell';
}
function fingerprint(s) {
  return JSON.stringify([s.identity, s.lastAttached, s.activity, s.panes.map(p =>
    [p.id, p.command, p.processes, p.stamp, p.ttyMtime, p.activity, p.safe])]);
}
export function runCleanup(cfg, deps, dryRun = false) {
  const now = deps.now();
  let previous = { version: 1, checkedAt: now, sessions: {} };
  try {
    previous = JSON.parse(fs.readFileSync(path.join(cfg.dir, 'state.json'), 'utf8'));
    if (previous.version !== 1 || !previous.sessions || !Number.isFinite(previous.checkedAt)) throw new Error('状态格式无效');
  } catch (e) { if (e.code !== 'ENOENT') throw e; }
  // 必须先完整扫描；失败不能覆盖上次成功的状态。
  const sessions = deps.list();
  const state = { version: 1, checkedAt: now, sessions: {} };
  const results = [];
  if (!dryRun) fs.mkdirSync(cfg.dir, { recursive: true, mode: 0o700 });
  const emit = r => { results.push(r); deps.report(r); };
  for (const s of sessions) {
    if (!s.name.startsWith('wt-')) continue;
    const base = { session: s.name, id: s.id };
    if (s.attached !== 0) { emit({ ...base, action: 'keep', reason: 'attached 或连接状态未知' }); continue; }
    const kind = category(s);
    if (!kind) { emit({ ...base, action: 'keep', reason: '未知任务、外部子任务或检查不完整' }); continue; }
    const key = `${s.id}:${s.identity}`;
    const old = previous.sessions[key];
    const stamp = fingerprint(s);
    const continuous = old && old.lastAttached === s.lastAttached && now >= previous.checkedAt &&
      now - previous.checkedAt <= cfg.maxGapMs;
    const detachedAt = continuous ? old.detachedAt : now;
    const changed = !continuous || old.stamp !== stamp || old.kind !== kind;
    const lastChange = changed ? now : old.lastChange;
    const lastActivity = Math.max(detachedAt, lastChange, s.activity, ...s.panes.flatMap(p => [p.ttyMtime, p.activity]));
    if (![detachedAt, lastChange, lastActivity].every(Number.isFinite)) throw new Error('活动时间无效');
    const idleMs = Math.max(0, now - lastActivity);
    state.sessions[key] = { detachedAt, lastChange, stamp, lastAttached: s.lastAttached, kind };
    const record = { ...base, kind, idleMinutes: Math.floor(idleMs / MINUTE), commands: s.panes.map(p => p.command), processes: s.panes.map(p => p.processes) };
    const limit = kind === 'shell' ? cfg.shellMs : cfg.agentMs;
    if (idleMs <= limit) { emit({ ...record, action: 'keep', reason: '未超过连续闲置阈值' }); continue; }
    // 第二次完整检查：连接、所有窗格、进程树、CPU/IO计数、TTY和画面。
    const fresh = deps.inspect(s.id);
    if (!fresh || fresh.attached !== 0 || fresh.name !== s.name || fingerprint(fresh) !== stamp || category(fresh) !== kind) {
      delete state.sessions[key];
      emit({ ...record, action: 'keep', reason: '删除前复查发现变化，重新计时' }); continue;
    }
    if (dryRun) { emit({ ...record, action: 'would-reclaim' }); continue; }
    // 持久化与审计失败必须发生在 kill 之前。
    atomicState(cfg, state);
    audit(cfg, { time: new Date(now).toISOString(), ...record, action: 'reclaim-intent' });
    deps.kill(fresh);
    delete state.sessions[key];
    audit(cfg, { time: new Date(now).toISOString(), ...record, action: 'reclaimed' });
    emit({ ...record, action: 'reclaimed' });
  }
  if (!dryRun) atomicState(cfg, state);
  return results;
}

function tmux(args) {
  return execFileSync('/usr/bin/tmux', ['-L', 'wt', ...args], { encoding: 'utf8', timeout: 5000, maxBuffer: 8 * 1024 * 1024 });
}
const FORMAT = ['pid', 'session_id', 'session_created', 'session_name', 'session_attached', 'session_last_attached',
  'session_activity', 'pane_id', 'pane_pid', 'pane_tty', 'pane_current_command', 'pane_dead', 'window_linked', 'window_activity']
  .map(k => `#{${k}}`).join('\t');
function processTree() {
  const all = new Map();
  for (const entry of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = fs.readFileSync(`/proc/${entry}/stat`, 'utf8');
      const end = stat.lastIndexOf(')');
      const fields = stat.slice(end + 2).trim().split(/\s+/);
      // comm 不带参数；不以 cmdline 文本匹配身份，避免误把 node/python 当 agent。
      all.set(Number(entry), { pid: Number(entry), parent: Number(fields[1]), name: stat.slice(stat.indexOf('(') + 1, end),
        stamp: [entry, fields[11], fields[12], fields[19]].join(':') });
    } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ESRCH') throw e;
    }
  }
  return all;
}
export function liveDependencies({ call = tmux, readProcesses = processTree, statTTY = tty => fs.statSync(tty),
  readIO = pid => fs.readFileSync(`/proc/${pid}/io`, 'utf8') } = {}) {
  function scan(target) {
    const args = target ? ['list-panes', '-s', '-t', target, '-F', FORMAT] : ['list-panes', '-a', '-F', FORMAT];
    const output = call(args);
    const processes = readProcesses();
    const grouped = new Map();
    for (const row of output.trim().split('\n').filter(Boolean)) {
      const [server, id, created, name, attached, lastAttached, activity, paneId, pid, tty, command, dead, linked, windowActivity] = row.split('\t');
      if (!name?.startsWith('wt-')) continue;
      const seconds = v => /^\d+$/.test(v || '') ? Number(v) * 1000 : NaN;
      const s = grouped.get(id) || { id, name, identity: `${server}:${created}`, attached: /^\d+$/.test(attached) ? Number(attached) : NaN,
        lastAttached: seconds(lastAttached), activity: seconds(activity), panes: [] };
      grouped.set(id, s);
      const p = { id: paneId, command, processes: [], stamp: '', ttyMtime: 0, activity: seconds(windowActivity), safe: false };
      s.panes.push(p);
      if (dead !== '0' || linked !== '0' || !/^\/dev\/pts\/\d+$/.test(tty || '') || !processes.has(Number(pid)) || !Number.isFinite(s.lastAttached)) continue;
      try {
        const tree = [processes.get(Number(pid))];
        for (let i = 0; i < tree.length; i++) {
          for (const candidate of processes.values()) if (candidate.parent === tree[i].pid) tree.push(candidate);
        }
        tree.sort((a,b) => a.pid-b.pid);
        p.processes = tree.map(v => v.name);
        p.ttyMtime = statTTY(tty).mtimeMs;
        const capture = call(['capture-pane', '-p', '-t', paneId]);
        p.stamp = createHash('sha256').update(JSON.stringify([capture, tree.map(v => [v.stamp, readIO(v.pid)])])).digest('hex');
        p.safe = true;
      } catch { /* 窗格变化、进程退出、权限问题均保留 */ }
    }
    return [...grouped.values()];
  }
  return {
    now: () => Date.now(), list: () => scan(), inspect: id => scan(id)[0],
    kill: s => {
      // tmux 服务端再次判断，防止第二次扫描后浏览器重连或名称被复用。
      const last = s.lastAttached / 1000;
      const created = s.identity.split(':')[1];
      const condition = `#{&&:#{==:#{session_attached},0},#{&&:#{==:#{session_last_attached},${last}},#{==:#{session_created},${created}}}}`;
      const reply = call(['if-shell', '-F', '-t', s.id, condition, `kill-session -t '${s.id}'`, 'display-message -p skipped']);
      if (reply.trim() === 'skipped') throw new Error(`${s.name} 删除瞬间重新连接，已保留`);
    },
    report: r => console.log(JSON.stringify(r)),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2);
    if (args.some(a => !['--dry-run', '--under-lock'].includes(a))) throw new Error('仅支持 --dry-run');
    const cfg = config();
    if (!args.includes('--dry-run') && !args.includes('--under-lock')) {
      fs.mkdirSync(cfg.dir, { recursive: true, mode: 0o700 });
      const child = spawnSync('/usr/bin/flock', ['-n', '-E', '75', path.join(cfg.dir, 'cleanup.lock'), process.execPath, fileURLToPath(import.meta.url), '--under-lock'], { stdio: 'inherit' });
      if (child.error) throw child.error;
      process.exitCode = child.status === 75 ? 0 : child.status ?? 1;
    } else {
      runCleanup(cfg, liveDependencies(), args.includes('--dry-run'));
    }
  } catch (e) { console.error(`闲置清理未执行完成（保守保留）: ${e.message}`); process.exitCode = 1; }
}
