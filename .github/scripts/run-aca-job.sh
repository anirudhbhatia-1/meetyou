#!/usr/bin/env bash
# Start a Container Apps job and wait for it (the Azure counterpart of `gcloud run jobs execute
# --wait`), streaming live console logs before the finished replica disappears. Exits non-zero when
# the execution fails or does not finish within 20 minutes.
set -euo pipefail

job="$1"
rg="$2"
container="${3:-${job##*-}}"

log_pid=""
logs_streamed=0
follow_attempts=0
log_banner_printed=0

stop_log_stream() {
  if [ -n "$log_pid" ]; then
    kill "$log_pid" 2>/dev/null || true
    wait "$log_pid" 2>/dev/null || true
    log_pid=""
  fi
}

cleanup() {
  stop_log_stream
}
trap cleanup EXIT

reap_finished_log_stream() {
  if [ -z "$log_pid" ]; then
    return
  fi
  # `kill -0` returns 0 on unreaped zombies; inspect process state so dead followers get reaped.
  local proc_state
  proc_state=$(ps -p "$log_pid" -o stat= 2>/dev/null || true)
  proc_state=${proc_state//[[:space:]]/}
  if [ -z "$proc_state" ] || [[ "$proc_state" == Z* ]]; then
    if wait "$log_pid" 2>/dev/null; then
      logs_streamed=1
    fi
    log_pid=""
  fi
}

fetch_snapshot_logs() {
  echo "--- $job ($execution) logs (snapshot) ---"
  timeout 20 az containerapp job logs show --name "$job" --resource-group "$rg" \
    --execution "$execution" --container "$container" --format text --tail 200 \
    || echo "::warning::Could not read snapshot logs for $job execution $execution (replica may have exited)"
}

finish_logs() {
  if [ -n "$log_pid" ]; then
    # Give the live follower a moment to flush trailing stdout lines before stopping it.
    sleep 2
    reap_finished_log_stream
    if [ -n "$log_pid" ]; then
      logs_streamed=1
      stop_log_stream
    fi
    echo "--- end $job ($execution) logs ---"
  fi
  if [ "$logs_streamed" -eq 0 ]; then
    fetch_snapshot_logs
  fi
}

execution=$(az containerapp job start --name "$job" --resource-group "$rg" --query name -o tsv)
echo "started $job execution $execution (container: $container)"

status=""
for _ in $(seq 1 240); do
  reap_finished_log_stream
  status=$(az containerapp job execution show --name "$job" --resource-group "$rg" \
    --job-execution-name "$execution" --query properties.status -o tsv)

  if [ "$status" = Running ] && [ -z "$log_pid" ] && [ "$logs_streamed" -eq 0 ] && [ "$follow_attempts" -lt 2 ]; then
    if [ "$log_banner_printed" -eq 0 ]; then
      echo "--- $job ($execution) logs ---"
      log_banner_printed=1
    fi
    follow_attempts=$((follow_attempts + 1))
    az containerapp job logs show --name "$job" --resource-group "$rg" \
      --execution "$execution" --container "$container" --follow --format text --tail 200 &
    log_pid=$!
  fi

  case "$status" in
    Succeeded)
      finish_logs
      echo "$job: $status"
      exit 0
      ;;
    Failed | Stopped | Degraded)
      finish_logs
      echo "::error::$job execution $execution ended with $status (see job logs above)"
      exit 1
      ;;
  esac
  sleep 5
done

finish_logs
echo "::error::$job execution $execution did not finish in 20 minutes (last status: ${status:-unknown})"
exit 1
