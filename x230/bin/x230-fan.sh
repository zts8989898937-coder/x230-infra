#!/bin/bash
# X230 fan curve: zero-fork sysfs read, real 4C hysteresis, prevents 88C Turbo spikes.
FAN=/proc/acpi/ibm/fan
TEMP_FILE=""
for tz in /sys/class/thermal/thermal_zone*; do
  if [ -r "$tz/type" ] && [ "$(cat "$tz/type" 2>/dev/null)" = "x86_pkg_temp" ]; then
    TEMP_FILE="$tz/temp"
    break
  fi
done

last=0
set_level() {
  echo "level $1" > "$FAN" 2>/dev/null
}

read_temp() {
  local raw=""
  if [ -n "$TEMP_FILE" ] && [ -r "$TEMP_FILE" ]; then
    read -r raw < "$TEMP_FILE" 2>/dev/null || raw=""
    if [ -n "$raw" ] && [ "$raw" -gt 1000 ] 2>/dev/null; then
      echo $(( raw / 1000 ))
      return
    fi
  fi
  local t
  t=$(sensors -u coretemp-isa-0000 2>/dev/null | awk '/temp1_input/{printf "%d", $2; exit}')
  echo "${t:-72}"
}

target_up() {
  local t=$1
  if   [ "$t" -ge 76 ]; then echo 7
  elif [ "$t" -ge 71 ]; then echo 6
  elif [ "$t" -ge 65 ]; then echo 5
  elif [ "$t" -ge 59 ]; then echo 4
  elif [ "$t" -ge 52 ]; then echo 2
  else echo 1
  fi
}

down_thresh() {
  case "$1" in
    7) echo 72 ;;
    6) echo 67 ;;
    5) echo 61 ;;
    4) echo 55 ;;
    2) echo 48 ;;
    *) echo 0 ;;
  esac
}

while true; do
  t=$(read_temp)
  want=$(target_up "$t")
  if [ "$last" -eq 0 ] || [ "$want" -gt "$last" ]; then
    lvl=$want
  elif [ "$want" -lt "$last" ]; then
    dt=$(down_thresh "$last")
    if [ "$t" -lt "$dt" ]; then
      lvl=$want
    else
      lvl=$last
    fi
  else
    lvl=$last
  fi

  if [ "$lvl" != "$last" ]; then
    set_level "$lvl"
    last=$lvl
  fi
  sleep 4
done
