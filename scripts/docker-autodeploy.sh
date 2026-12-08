#!/usr/bin/env bash
# Pure-bash Docker auto-deploy watcher for Hem Energipanel (macOS & Linux, zero host Node needed).
# Polls GitHub (origin/main) every 20s and watches .data/trigger-update every 2s.
# When a new commit arrives on main, pulls and runs: docker compose up -d --build

set -u

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
DATA_DIR="$APP_DIR/.data"
STATUS_FILE="$DATA_DIR/deploy-status.json"
TRIGGER_FILE="$DATA_DIR/trigger-update"
export PATH="$HOME/.docker/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

mkdir -p "$DATA_DIR"
cd "$APP_DIR" || exit 1

DOCKER_BIN="$(command -v docker || true)"
if [ -z "$DOCKER_BIN" ]; then
  echo "[DockerAutoDeploy] Hittade inte docker i PATH ($PATH)." >&2
  exit 1
fi

UPDATING="false"
LAST_STATUS="Redo — bevakar GitHub main var 20:e sekund (Docker)."
LAST_UPDATED_AT="null"
CURRENT_COMMIT="$(git rev-parse --short HEAD 2>/dev/null || echo okänd)"

log() {
  echo "[DockerAutoDeploy $(date +%H:%M:%S)] $*"
}

write_status() {
  local now_iso
  now_iso="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  local escaped_status
  escaped_status="$(printf '%s' "$LAST_STATUS" | sed 's/\\/\\\\/g; s/"/\\"/g')"
  cat > "$STATUS_FILE" <<EOF
{
  "autoDeployActive": true,
  "mode": "docker",
  "pid": $$,
  "commit": "$CURRENT_COMMIT",
  "updating": $UPDATING,
  "lastStatus": "$escaped_status",
  "lastUpdatedAt": $LAST_UPDATED_AT,
  "heartbeatAt": "$now_iso"
}
EOF
}

deploy_if_needed() {
  local manual="${1:-0}"
  if [ "$UPDATING" = "true" ]; then
    return
  fi
  UPDATING="true"
  if [ "$manual" = "1" ]; then
    LAST_STATUS="Söker efter uppdateringar från GitHub…"
    write_status
  fi

  if ! git fetch origin main >/dev/null 2>&1; then
    LAST_STATUS="Kunde inte nå GitHub just nu — provar igen snart."
    UPDATING="false"
    write_status
    return
  fi

  local local_sha remote_sha
  local_sha="$(git rev-parse HEAD 2>/dev/null || echo "")"
  remote_sha="$(git rev-parse origin/main 2>/dev/null || echo "")"
  CURRENT_COMMIT="${local_sha:0:7}"

  if [ -n "$local_sha" ] && [ "$local_sha" = "$remote_sha" ]; then
    if [ "$manual" = "1" ]; then
      LAST_STATUS="Redan senaste versionen ($CURRENT_COMMIT)."
    fi
    UPDATING="false"
    write_status
    return
  fi

  log "Ny commit hittad (${local_sha:0:7} -> ${remote_sha:0:7})! Hämtar och bygger Docker-container..."
  LAST_STATUS="Bygger och startar om Docker (${remote_sha:0:7})…"
  write_status

  if git pull --ff-only origin main && "$DOCKER_BIN" compose up -d --build; then
    CURRENT_COMMIT="$(git rev-parse --short HEAD 2>/dev/null || echo okänd)"
    LAST_UPDATED_AT="\"$(date -u +%Y-%m-%dT%H:%M:%SZ)\""
    LAST_STATUS="Uppdaterad till $CURRENT_COMMIT via Docker."
    log "Klart! Container ombyggd och igång på $CURRENT_COMMIT."
  else
    LAST_STATUS="Uppdatering/bygge misslyckades — kolla .data/autodeploy.log."
    log "Fel vid git pull eller docker compose up --build."
  fi

  UPDATING="false"
  write_status
}

# Initial boot: pull latest & ensure container is up
log "Startar Docker auto-deploy i $APP_DIR (commit $CURRENT_COMMIT)..."
LAST_STATUS="Startar Docker-container ($CURRENT_COMMIT)…"
write_status
git pull --ff-only origin main >/dev/null 2>&1 || true
CURRENT_COMMIT="$(git rev-parse --short HEAD 2>/dev/null || echo okänd)"
"$DOCKER_BIN" compose up -d --build
LAST_STATUS="Redo — bevakar GitHub main var 20:e sekund (Docker)."
write_status

ticks=0
while true; do
  sleep 2
  ticks=$((ticks + 1))

  if [ -f "$TRIGGER_FILE" ]; then
    rm -f "$TRIGGER_FILE"
    log "Manuell uppdatering begärd från webbläsaren."
    deploy_if_needed 1
    ticks=0
  elif [ "$ticks" -ge 10 ]; then
    deploy_if_needed 0
    ticks=0
  else
    write_status
  fi
done
