#!/usr/bin/env bash
# Wait for Container Apps revisions (worker, api, gateway, web) to reach Healthy and for the
# external api/gateway health probes to respond. Used after deploy and after rollback.
set -euo pipefail

prefix="$1"
rg="$2"

for app in worker api gateway web; do
  revision=$(az containerapp show --name "$prefix-$app" --resource-group "$rg" --query properties.latestRevisionName -o tsv)
  state=''
  for _ in $(seq 1 36); do
    state=$(az containerapp revision show --name "$prefix-$app" --resource-group "$rg" --revision "$revision" --query properties.healthState -o tsv)
    [ "$state" = Healthy ] && { echo "$revision healthy"; break; }
    sleep 5
  done
  [ "$state" = Healthy ] || { echo "::error::$revision is $state, not Healthy"; exit 1; }
done

for app in api gateway; do
  host=$(az containerapp show --name "$prefix-$app" --resource-group "$rg" --query properties.configuration.ingress.fqdn -o tsv)
  path=$([ "$app" = api ] && echo /health || echo /healthz)
  ready=0
  for _ in $(seq 1 36); do
    if curl -fsS -m 20 "https://$host$path" >/dev/null; then
      echo "$app ready"
      ready=1
      break
    fi
    sleep 5
  done
  if [ "$ready" -ne 1 ]; then
    echo "::error::$app did not become healthy"
    exit 1
  fi
done
