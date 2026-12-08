#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="$HOME/.docker/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"
OS_NAME="$(uname -s)"
LOG_FILE="$APP_DIR/.data/autodeploy.log"

mkdir -p "$APP_DIR/.data"

# Pick Docker mode if Docker is available and host Node is absent (or --docker passed)
NODE_BIN="$(command -v node || true)"
DOCKER_BIN="$(command -v docker || true)"
MODE="node"
if [ "${1:-}" = "--docker" ] || { [ -z "$NODE_BIN" ] && [ -n "$DOCKER_BIN" ]; }; then
  MODE="docker"
elif [ -z "$NODE_BIN" ] && [ -z "$DOCKER_BIN" ]; then
  echo "Hittade varken node eller docker i PATH ($PATH)." >&2
  exit 1
fi

# Stop any old watcher processes
pkill -f "scripts/auto-deploy.mjs" 2>/dev/null || true
pkill -f "scripts/docker-autodeploy.sh" 2>/dev/null || true
if [ "$MODE" = "node" ]; then
  (cd "$APP_DIR" && docker compose down 2>/dev/null) || true
  pkill -f "server/index.ts" 2>/dev/null || true
fi
sleep 1

if [ "$MODE" = "docker" ]; then
  PROG_ARRAY="    <string>/bin/bash</string>
    <string>$APP_DIR/scripts/docker-autodeploy.sh</string>"
  EXEC_START="/bin/bash $APP_DIR/scripts/docker-autodeploy.sh"
  WATCH_PATTERN="scripts/docker-autodeploy.sh"
else
  PROG_ARRAY="    <string>$NODE_BIN</string>
    <string>$APP_DIR/scripts/auto-deploy.mjs</string>"
  EXEC_START="$NODE_BIN $APP_DIR/scripts/auto-deploy.mjs"
  WATCH_PATTERN="scripts/auto-deploy.mjs"
fi

if [ "$OS_NAME" = "Darwin" ]; then
  PLIST_DIR="$HOME/Library/LaunchAgents"
  PLIST_FILE="$PLIST_DIR/com.home-energy.autodeploy.plist"
  mkdir -p "$PLIST_DIR"

  launchctl unload "$PLIST_FILE" 2>/dev/null || true

  cat > "$PLIST_FILE" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.home-energy.autodeploy</string>
  <key>ProgramArguments</key>
  <array>
$PROG_ARRAY
  </array>
  <key>WorkingDirectory</key>
  <string>$APP_DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$PATH</string>
    <key>NODE_ENV</key>
    <string>production</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$LOG_FILE</string>
  <key>StandardErrorPath</key>
  <string>$LOG_FILE</string>
</dict>
</plist>
EOF

  launchctl load -w "$PLIST_FILE" 2>/dev/null || true
  sleep 2

  if ! pgrep -f "$WATCH_PATTERN" >/dev/null 2>&1; then
    echo "Startar $MODE auto-deploy direkt i bakgrunden (nohup)..."
    (cd "$APP_DIR" && PATH="$PATH" nohup $EXEC_START >> "$LOG_FILE" 2>&1 </dev/null &)
    sleep 4
  fi

  echo ""
  echo "Klart (macOS · läge: $MODE)! Hem Energipanel auto-uppdaterar från GitHub var 20:e sek."
  echo "Loggfil: $LOG_FILE"
  echo "--- Senaste loggrader ---"
  tail -n 15 "$LOG_FILE" 2>/dev/null || true
else
  SERVICE_DIR="$HOME/.config/systemd/user"
  SERVICE_FILE="$SERVICE_DIR/home-energy.service"
  mkdir -p "$SERVICE_DIR"

  cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=Hem Energipanel (Auto-uppdaterande · $MODE)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
ExecStart=$EXEC_START
Restart=always
RestartSec=3
Environment=PATH=$PATH
Environment=NODE_ENV=production

[Install]
WantedBy=default.target
EOF

  systemctl --user daemon-reload
  systemctl --user enable --now home-energy.service
  if command -v loginctl >/dev/null 2>&1; then
    loginctl enable-linger "$USER" 2>/dev/null || true
  fi
  echo "Klart (Linux · läge: $MODE)! Auto-uppdatering aktiv i bakgrunden."
fi
