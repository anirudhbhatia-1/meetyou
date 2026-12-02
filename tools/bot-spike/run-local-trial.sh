#!/usr/bin/env bash
set -euo pipefail

recording_dir=$(mktemp -d /trial/minutes-audio.XXXXXXXX)
export APP_ENV=local STT_PROVIDER=none DATA_DIR="$recording_dir"
export BOT_MODE=local BOT_LOCAL_GATEWAY=http://127.0.0.1:8787

node backend/apps/gateway/src/main.ts &
gateway=$!
runner=''
stop() {
  if [[ -n "$runner" ]]; then kill -TERM "$runner" 2>/dev/null || true; fi
}
cleanup() {
  kill -TERM "$gateway" 2>/dev/null || true
  wait "$gateway" 2>/dev/null || true
}
trap stop INT TERM
trap cleanup EXIT
for ((attempt = 0; attempt < 50; attempt++)); do
  if curl -fsS "$BOT_LOCAL_GATEWAY/healthz" >/dev/null 2>&1; then break; fi
  kill -0 "$gateway" 2>/dev/null || exit 1
  sleep .2
done
if ((attempt == 50)); then
  echo '{"launcher":"local_gateway_unavailable"}' >&2
  exit 1
fi

bash tools/bot-spike/run-linux.sh &
runner=$!
status=0
while true; do
  wait "$runner" && status=0 || status=$?
  kill -0 "$runner" 2>/dev/null || break
done
exit "$status"
