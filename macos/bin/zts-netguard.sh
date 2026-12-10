#!/bin/bash
# zts-netguard — 桌面端网络自愈守护（示例，按自己的环境改设备名与网段）
# 只处理代理内核 / TUN 异常；不碰物理网卡的局域网直连，屏幕共享不受影响。
set -u
LOG=/var/log/zts-netguard.log
STATE=/var/run/zts-netguard.fail
TS=$(date '+%F %T')
fail=0

pgrep -x verge-mihomo >/dev/null 2>&1 || fail=$((fail+1))
ifconfig utun6 2>/dev/null | grep -q 'POINTOPOINT,RUNNING' || fail=$((fail+1))
ping -c1 -t1 198.18.0.1 >/dev/null 2>&1 || fail=$((fail+1))

if [ "$fail" -gt 0 ]; then
  n=$(cat "$STATE" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "$STATE"
  echo "$TS 异常项=$fail 连续=$n" >> "$LOG"
  if [ "$n" -ge 3 ]; then
    echo "$TS 连续3次异常，重启代理内核服务" >> "$LOG"
    launchctl kickstart -k system/io.github.clash-verge-rev.clash-verge-rev.service >> "$LOG" 2>&1
    sleep 10
    echo 0 > "$STATE"
  fi
else
  rm -f "$STATE"
fi

# 网关不可达属物理链路问题，只记日志，不自动改网络配置
if ! ping -c1 -t2 192.168.1.1 >/dev/null 2>&1; then
  echo "$TS 网关不可达（物理链路问题，需人工）" >> "$LOG"
fi
