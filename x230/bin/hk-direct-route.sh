#!/bin/sh
# 让发往香港服务器新/旧 IP 的流量走物理网卡直连，绕开 mihomo TUN
# 否则 SSH 会被代理转发，kex 握手被对端拒绝（Connection closed by remote host）
DSTS="192.0.2.11/32 192.0.2.10/32"
case "$1" in
  up)
    for DST in $DSTS; do
      ip rule list | grep -q "to ${DST%/32} lookup main" || ip rule add to "$DST" lookup main priority 8990 2>/dev/null || true
    done
    ;;
  down)
    for DST in $DSTS; do
      ip rule del to "$DST" lookup main priority 8990 2>/dev/null || true
    done
    ;;
  *) echo "usage: $0 up|down" >&2; exit 2 ;;
esac
