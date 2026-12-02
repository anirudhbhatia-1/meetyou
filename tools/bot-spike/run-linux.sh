#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != Linux || "$(id -u)" == 0 ]]; then
  echo '{"launcher":"requires_non_root_linux"}' >&2
  exit 1
fi
for command in Xvfb pulseaudio pactl ffmpeg node; do
  command -v "$command" >/dev/null
done
if [[ -z "${BOT_PLAYWRIGHT_ENTRY:-}" || ! -r "$BOT_PLAYWRIGHT_ENTRY" ]]; then
  echo '{"launcher":"playwright_entry_unavailable"}' >&2
  exit 1
fi

runtime=$(mktemp -d /tmp/minutes-spike.XXXXXXXX)
pulse_pid=''
x_pid=''
bot_pid=''
cleanup() {
  for pid in "$bot_pid" "$x_pid" "$pulse_pid"; do
    if [[ -n "$pid" ]]; then
      kill "$pid" 2>/dev/null || true
      wait "$pid" 2>/dev/null || true
    fi
  done
  # Browser and audio sockets are confined to this per-run directory.
  rm -rf -- "$runtime"
}
stop() {
  [[ -n "$bot_pid" ]] || exit 130
  kill -TERM "$bot_pid" 2>/dev/null || true
}
trap cleanup EXIT
trap stop TERM INT
export XDG_RUNTIME_DIR="$runtime" PULSE_RUNTIME_PATH="$runtime"
export PULSE_SERVER="unix:$runtime/native" PULSE_SINK=minutes_bot

env -u PULSE_SERVER pulseaudio -n --daemonize=no --exit-idle-time=-1 --use-pid-file=no --disallow-module-loading=yes \
  --load="module-native-protocol-unix socket=$runtime/native" \
  --load='module-null-sink sink_name=minutes_bot rate=48000 channels=2' \
  >/dev/null 2>&1 &
pulse_pid=$!
Xvfb -displayfd 3 -screen 0 1280x720x24 -nolisten tcp 3>"$runtime/display" >/dev/null 2>&1 &
x_pid=$!

for ((try = 0; try < 50; try++)); do
  if [[ -s "$runtime/display" ]] && pactl get-default-sink 2>/dev/null | grep -qx minutes_bot; then
    break
  fi
  sleep .1
done
if ((try == 50)); then
  echo '{"launcher":"audio_or_display_start_failed"}' >&2
  exit 1
fi

export DISPLAY=":$(cat "$runtime/display")"
node "$(dirname "$0")/cli.ts" &
bot_pid=$!
status=0
while true; do
  wait "$bot_pid" && status=0 || status=$?
  # A trapped signal interrupts wait before the child finishes its drain.
  kill -0 "$bot_pid" 2>/dev/null || break
done
bot_pid=''
exit "$status"
