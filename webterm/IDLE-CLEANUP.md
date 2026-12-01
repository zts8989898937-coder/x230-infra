# 网页终端闲置会话回收策略

2026-11-28。源码、测试、systemd user 配置和安装脚本已放在网页终端项目目录；本轮沙箱不允许安装用户服务、连接主机 tmux 或访问 systemd 总线，尚未启用。

## 现状证据

- `server.js` 的 `handleClose` 通过 POST `/close?s=...` 执行 `tmux -L wt kill-session`。页面内 `closeTab`、`closeActivePane` 才发这个请求，并忽略请求失败。
- 浏览器关闭、断网、休眠时，WebSocket close 只销毁上游 socket，不执行 kill；页面 `pagehide` 执行 suspend，不调用 `/close`。
- `ttyd-session.sh` 使用 `new-session -A` 恢复已有会话；`tmux.conf` 明确 `destroy-unattached off`、`exit-empty off`，允许断开后继续跑任务。
- 已有系统级 `webterm-prune-idle.timer`（每小时）及 service，调用 `/usr/local/bin/webterm-prune-idle`：48 小时门槛，仅依据 session_activity 和末尾文字判断忙碌，不记录首次 detached，不复查连接。
- 以上是源码与配置证据，解释了会话可以长期保留的路径；无法读取已被删除的 12 个会话，不能判定每个会话的具体残留原因。现有 timer 实际运行状态也因总线访问限制未验证。

## 新策略

只检查 `tmux -L wt` socket 上名称以 `wt-` 开头的会话。每 15 分钟完整扫描所有窗格：

1. `session_attached != 0` 或状态未知，保留并清除旧计时。
2. 首次安全发现 detached，从当前时刻计时。状态按 session ID、server PID、创建时间隔离；重新连接（包括两次扫描之间的连接，由 session_last_attached 变化识别）、活动、进程结构变化均重置计时。监测间隔超过 20 分钟也重新计时。
3. 闲置起点取首次发现 detached、最近观察到变化、各窗格 TTY mtime、tmux session/window activity 的最大值。额外比较画面哈希和进程树 CPU/IO 累计值，避免仅靠 TTY mtime 漏掉输出。保存的哈希不含可逆终端正文。
4. 所有窗格都是 fish/bash/zsh/sh 且各自只有一个 shell 进程，严格超过 60 分钟才候选回收。
5. 含 agy/codex/claude/kimi/hermes/gemini/hydro，且进程树只有 shell、已识别 agent 和 node/bun/deno 运行时，严格超过 240 分钟才候选回收。node 等运行时本身不视为 agent。识别不到的 CLI 包装器保守保留。
6. 未知命令、后台任务、agent 的外部子任务（如 python、编译器、ssh）、共享窗口、死亡窗格、进程/TTY/画面读取不完整时保留。任意一个窗格不安全，整个会话保留。
7. 候选会话删除前重新完整采样，任何变化取消删除。最后由 tmux 服务端 `if-shell -F` 再检查 attached、last_attached、创建时间，按 session ID 精确删除。

不使用 destroy-unattached，不改 `/close` 的手动关闭行为，不重启网页终端、ttyd、隧道或看门狗。

**策略边界：**4 小时静默的 agent 按用户指定规则允许回收，这不能从语义上证明 agent 没有未完成的远程任务。瞬间采样也无法消除最后一次采样后输出的全部竞态。已通过未知任务保留、CPU/IO 活动监测、双次扫描和服务端连接守卫降低风险；不能宣称绝对不会误杀。Tmux 时间格式精度为秒，同一秒内重连且无其他活动是监测边界。长期静默的重要任务可用非 `wt-*` 手动 tmux 会话保护。

## 使用与安装

在主机 zts 登录环境执行（不要 sudo 整个脚本）：

```bash
cd /home/zts/agent-share/webterm
./install-idle-cleanup.sh
```

安装脚本先跑语法检查、24 项测试、真实 `--dry-run` 并验证 user 总线；失败立即停止。再备份已有同名单元，安装用户级 service/timer，停用且停止旧 `webterm-prune-idle.timer/service`，开启 zts linger，`enable --now` 新 timer 并执行首次安全扫描。

直接启用命令（配置已安装、旧清理器已停用后）：

```bash
systemctl --user daemon-reload
systemctl --user enable --now webterm-idle-cleanup.timer
```

新 service 启动前检查旧系统级 timer/service 均处于 inactive/failed，读取总线失败也拒绝执行。未启用前旧策略维持现状。

```bash
node cleanup-idle-sessions.mjs --dry-run
node cleanup-idle-sessions.test.mjs
systemctl --user list-timers webterm-idle-cleanup.timer
journalctl --user -u webterm-idle-cleanup.service -n 50 --no-pager
```

`--dry-run` 不杀会话、不写状态、不写日志，也不创建目录；无已有状态时只展示首次发现，不能凭历史 mtime 直接判定超时。正式首次扫描同样只建立基线。

## 状态、日志与配置

默认目录 `~/.local/state/webterm-idle-cleanup/`，目录 700，状态/日志 600：

- `state.json`：首次 detached 时间、最近观察变化时间、身份与不可逆指纹；临时文件加 rename 原子写入。
- `cleanup.lock`：flock 排他锁，重复触发不并发回收。崩溃后内核自动释放锁。
- `cleanup.jsonl`：回收前 intent 和回收成功日志，含时间、会话、闲置分钟和 pane_current_command（无参数）。默认达到 1MiB 后轮转，保留 3 份备份。写审计失败时不执行 kill。

环境变量均可覆盖：`WT_IDLE_STATE_DIR`、`WT_IDLE_SHELL_MINUTES=60`、`WT_IDLE_AGENT_MINUTES=240`、`WT_IDLE_MAX_GAP_MINUTES=20`、`WT_IDLE_LOG_BYTES=1048576`、`WT_IDLE_LOG_BACKUPS=3`。数值必须大于零，日志备份最多 20 份。

用户级服务读取可选 `~/.config/webterm-idle-cleanup.env`（KEY=value 格式），修改后下次执行生效。缩短阈值会作用于已有计时，调整前先 dry-run。监测间隔门槛应大于 timer 周期。

状态损坏、tmux 不可访问、/proc 权限不足时退出报错并保留会话，不自动猜测或清空状态。只有定时器运行、读取成功且持续观察满阈值才可能回收。

停用新策略：`systemctl --user disable --now webterm-idle-cleanup.timer`。如需恢复旧策略，再执行 `sudo systemctl enable --now webterm-prune-idle.timer`，不得两套同时开启。

## 本轮验证

- `node --check`（脚本、测试）及 `bash -n install-idle-cleanup.sh` 已通过。
- 24 项独立测试通过，含要求的六类情况、dry-run、日志轮转、阈值覆盖、多窗格、监测中断、状态损坏、扫描失败、二次复查和服务端连接守卫。
- 当前机器 `node cleanup-idle-sessions.mjs --dry-run` 已尝试，因 tmux socket `EPERM` 退出，未杀任何会话。无法确认真实 `wt-s12-*` 的连接状态，此项待主机运行。
- `systemd-analyze --user verify` 因无 RuntimeDirectory 无法初始化；系统模式 verify 也因 socket 权限失败，不能声称 systemd 实机验证通过。
- 现有项目全部 38 个测试文件：21 个通过、17 个失败。逐一复跑确认 16 个浏览器测试因 Chromium sandbox/socket 权限失败，server-security.test.js 因 listen EPERM 失败；不属于全绿回归。详细名称和证据见本目录 `IDLE-CLEANUP-VERIFICATION.txt`。
