#!/usr/bin/env bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
NODE_BIN="$(command -v node)"
NPM_BIN="$(command -v npm)"
BIN_PATH="$(dirname "$NODE_BIN"):$(dirname "$NPM_BIN"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
OS_NAME="$(uname -s)"

mkdir -p "$APP_DIR/.data"

# Stop any old manual or docker instances on port 3050 first
(cd "$APP_DIR" && docker compose down 2>/dev/null) || true
pkill -f "scripts/auto-deploy.mjs" 2>/dev/null || true
pkill -f "server/index.ts" 2>/dev/null || true
sleep 1

if [ "$OS_NAME" = "Darwin" ]; then
  # macOS LaunchAgent (runs automatically in background & survives reboot)
  PLIST_DIR="$HOME/Library/LaunchAgents"
  PLIST_FILE="$PLIST_DIR/com.home-energy.autodeploy.plist"
  LOG_FILE="$APP_DIR/.data/autodeploy.log"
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
    <string>$NODE_BIN</string>
    <string>$APP_DIR/scripts/auto-deploy.mjs</string>
  </array>
  <key>WorkingDirectory</key>
  <string>$APP_DIR</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$BIN_PATH</string>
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

  # Over SSH on macOS, launchctl may not attach to the GUI session; ensure it is running now
  if ! pgrep -f "scripts/auto-deploy.mjs" >/dev/null 2>&1; then
    echo "launchctl startade inte över SSH — startar auto-deploy direkt i bakgrunden (nohup)..."
    (cd "$APP_DIR" && PATH="$BIN_PATH" NODE_ENV=production nohup "$NODE_BIN" "$APP_DIR/scripts/auto-deploy.mjs" >> "$LOG_FILE" 2>&1 </dev/null &)
    sleep 3
  fi

  echo ""
  echo "Klart (macOS)! Hem Energipanel kör nu med automatisk GitHub-uppdatering (var 20:e sek)."
  echo "Loggfil: $LOG_FILE"
  echo "--- Senaste loggrader ---"
  tail -n 15 "$LOG_FILE" 2>/dev/null || true
else
  # Linux systemd user service
  SERVICE_DIR="$HOME/.config/systemd/user"
  SERVICE_FILE="$SERVICE_DIR/home-energy.service"
  mkdir -p "$SERVICE_DIR"

  cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=Hem Energipanel (Auto-uppdaterande)
After=network-online.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
ExecStart=$NODE_BIN $APP_DIR/scripts/auto-deploy.mjs
Restart=always
RestartSec=3
Environment=PATH=$BIN_PATH
Environment=NODE_ENV=production

[Install]
WantedBy=default.target
EOF

  systemctl --user daemon-reload
  systemctl --user enable --now home-energy.service

  if command -v loginctl >/dev/null 2>&1; then
    loginctl enable-linger "$USER" 2>/dev/null || true
  fi

  echo ""
  echo "Klart (Linux systemd)! Hem Energipanel kör nu med automatisk GitHub-uppdatering i bakgrunden."
  echo "Kolla loggar med: journalctl --user -u home-energy.service -f"
fi
