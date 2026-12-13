# 2026-12 网络链路整理记录

本轮把桌面端与三台服务器的链路做了一次统一整理，下面是结论与判据。数值都是本机实测，
不同带宽、不同机场节点下结果会变；标「推测」的地方没有做对照实验。

## 1. 域名统一：198.51.100.20 已失效

旧入口 `*.198-51-100-20.sslip.io` 全部作废，因为该 IP 已不再指向本站点。
现在唯一入口是 `203.0.113.10` 及其 sslip 编码：

```
主站      example.com        → 203.0.113.10
应用入口  *.<ip-dashed>.sslip.io   → 203.0.113.10
```

改动范围：工作区 `workspace/` 里所有硬编码的旧域名已替换；nginx 里遗留的 156 系列
302 跳转 vhost 保留（对外部旧书签无害，nslookup 已不解析该 IP）。

排查这类问题的顺序：`dig` 确认 IP 是否还在用 → `curl -I` 看是否落到错误的
default_server → 再查业务代码里的硬编码。只改 nginx 不改代码，页面里的跳转还会把
用户送回死 IP。

## 2. 桌面端 TUN 的实际开销

对照实验：同一目标，A 组走 TUN，B 组用 `route add -host <ip> 192.168.1.1` 把该 IP
从隧道里摘出去直连，交替跑多轮。

| 项目 | 走 TUN | 绕开 TUN | 差距 |
|---|---|---|---|
| 单流下行 | 1.95 MB/s | 2.22 MB/s | 约 12% |
| 裸宽带 单流 | — | 5.33 MB/s | — |
| 裸宽带 4 并发 | — | 10.45 MB/s | 约 85 Mbps |
| 代理 单流 | 约 2.7 MB/s | — | 节点侧上限，非内核 |

结论：
- TUN 本身约 12% 开销，属 `system` 栈的正常范围；换 `gvisor` 更慢，换 `mixed` 没有收益。
- 代理下行上不去是**节点带宽**限制，不是本机内核。判据：调 `notsent_lowat` 之后
  吞吐无变化；代理内核 CPU 占用 0.5–2%，12 核空闲 85%。
- `networkQuality` 报 `Uplink capacity: 0.000 bps` 是它的已知误报，别当真。实测
  curl 上行 POST 1.44 MB/s（约 11.5 Mbps），符合本地宽带上行档位。

## 3. 与屏幕共享的关系

屏幕共享（`screensharingd` / `avconferenced`）走的是 TCP 5900 + UDP 5900/5901，
私有协议、局域网直连，不经过 HTTP 代理，也不进 TUN。因此：

- 开系统代理：不影响。
- 开 TUN：`route-exclude-address` 里排掉了 `192.168.0.0/16`，局域网流量根本不进隧道，
  同样不影响。
- 真正拖慢屏幕共享的是 `avconferenced` 卡死：曾观察到单进程 48% CPU、累计上传 3 GB、
  运行数天且无活跃连接。`sudo killall avconferenced` 会自动拉起，重启后降到 7–8%。

## 4. 固化下来的东西

- `macos/launchd/com.zts.netopt.plist`：开机一次性写 sysctl。注意 macOS 上
  `net.inet.tcp.autorcvbufinc` 这个 OID **不存在**，写了会让整个 daemon 退出码 1，
  后续参数一条都不生效。所以只保留了 `autosndbufinc`。
- `macos/bin/zts-netguard.sh` + `com.zts.netguard.plist`：每 60 秒检查代理内核、TUN
  网卡、TUN 网关三项，**连续 3 次**异常才重启代理内核，避免抖动时反复重启。
  它不碰物理网卡配置，所以不会把局域网和屏幕共享搞掉。
- `macos/clash/Merge.yaml.example`：TUN 用 `system` 栈、MTU 9000、纯 IPv4；
  `route-exclude-address` 排除内网各段和 `100.64.0.0/10`（Tailscale 的 CGNAT 段，
  不排除会导致 Tailscale 连接被劫进隧道）；`store-fake-ip: true` 让 fake-ip 跨重启
  稳定。改完 Merge.yaml **必须重启 Clash Verge**，否则运行配置不会重新生成。
- `examples/systemd-socket-proxyd/`：给只绑回环/Tailscale 的 Web 服务补一个局域网入口。
  多数 Web 面板拒绝绑定 `0.0.0.0`（会直接把远程代码执行暴露到整个网络），这时用
  `systemd-socket-proxyd` 在最前面接一层，比改服务本身安全。

## 5. 服务器侧

- `tcp_notsent_lowat`：HK 32768 → 131072，X230 16384 → 65536。这个值只影响
  「应用还没写满时内核什么时候开始发」，对高带宽长肥管道有帮助，对本地局域网无感。
- X230 加了 BBR + fq、调了 `netdev_max_backlog` 与 nf_conntrack 容量。
- 跨机房：HK ↔ RN 走 UDP 有明显限速（WireGuard 实测 545 ms / 0.8 MB/s），
  所以保留 VLESS+Vision TCP，不要换成 WireGuard。

## 6. 2026-12-13 补充：AnyTLS 预热接力、AI 出口固定与本地无线优化

- **AnyTLS 预热连接池与去双层 TLS**：在香港与东京节点间建立服务端 AnyTLS 预热池（`min_idle_session=4`），并在服务端完成 HK → JP → 美区（美中 / 美东）接力，同时东京直连中转改为服务端直转消除客户端双层 TLS 套娃。实测港日美中接力首包 534 ms、单流 6.29 Mbps；对东京直连测试 Hysteria2（UDP）握手失败（ERR 35），确认跨海 UDP 抖动仍明显，继续以 TCP/AnyTLS 为主。
- **AI 出口收口与防抖**：四端（桌面主力、常驻服务器、手机、平板）统一把 AI 相关流量锁到单一美区落地的多条中转链路优先、次选美东降级、末尾 `REJECT`，避免跨州并发与 IP 跳变触发风控；容灾探测收敛为 `interval=300s`、`max-failed-times=3`，并将 AI 落地节点移出下载调度组以保持出口洁净。
- **macOS DNS 劫持边界**：系统 DNS 若指向局域网路由器地址，部分查询会绕过 TUN `dns-hijack`；改为公共递归 DNS 并固定 `auto-detect-interface: false` 与物理网卡名后，fake-ip 与直连分流恢复一致。
- **局域网 5 GHz 频宽**：路由器 5 GHz（非 DFS 信道 149）由 HE40 升至 HE80，协商速率由 573 Mbps 翻倍至 1201 Mbps，有线零中断。
