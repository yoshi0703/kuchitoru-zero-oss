#!/bin/sh
set -eu

fail() {
  printf 'Outbox worker exit could not be verified / outbox ワーカーの終了を確認できませんでした (%s)\n' "$1" >&2
  exit 1
}

if [ "$#" -ne 2 ]; then
  printf 'Usage / 使い方: sh %s <timer.unit.timer> <worker.unit.service>\n' "$0" >&2
  exit 2
fi
timer=$1
worker=$2
case "$timer:$worker" in *[!a-zA-Z0-9_.@:-]*) fail 'unit names' ;; esac
case "$timer" in [a-zA-Z0-9]*.timer) ;; *) fail 'timer unit' ;; esac
case "$worker" in [a-zA-Z0-9]*.service) ;; *) fail 'worker unit' ;; esac

property() {
  systemctl show --property="$2" --value -- "$1"
}

[ "$(property "$timer" LoadState)" = loaded ] || fail 'timer not loaded'
[ "$(property "$worker" LoadState)" = loaded ] || fail 'worker not loaded'
[ "$(property "$timer" Unit)" = "$worker" ] || fail 'timer target mismatch'
[ "$(property "$worker" KillMode)" = control-group ] || fail 'worker KillMode must be control-group'

systemctl stop -- "$timer" || fail 'stop timer'
[ "$(property "$timer" ActiveState)" = inactive ] || fail 'timer still active'
group=$(property "$worker" ControlGroup) || fail 'read worker control group'
systemctl stop -- "$worker" || fail 'stop worker'
[ "$(property "$worker" ActiveState)" = inactive ] || fail 'worker still active'
[ "$(property "$worker" MainPID)" = 0 ] || fail 'worker process still present'
[ "$(property "$worker" ControlPID)" = 0 ] || fail 'worker control process still present'

if [ -n "$group" ]; then
  case "$group" in /*) ;; *) fail 'invalid worker control group' ;; esac
  [ -r /sys/fs/cgroup/cgroup.controllers ] || fail 'cgroup v2 required'
  group_dir="/sys/fs/cgroup$group"
  if [ -d "$group_dir" ]; then
    grep -qx 'populated 0' "$group_dir/cgroup.events" || fail 'worker control group is not empty'
  fi
fi

printf 'Stopped timer and verified worker exit / タイマーを停止し、ワーカーの終了を確認しました\n'
