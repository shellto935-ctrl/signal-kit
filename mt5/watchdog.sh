#!/usr/bin/env bash
# SignalKit MT5 watchdog for the Prized VPS ("pineapple").
#
# Checks every 5 minutes whether terminal64.exe is running; if it died
# (box pause/resume, crash, update restart), restarts MT5 with the EA
# config so the demo test keeps running 24h.
#
# Credentials are NEVER hardcoded here. Create this file yourself:
#   ~/.signalkit-mt5.env   (chmod 600)
# containing exactly:
#   MT5_LOGIN=<demo login>
#   MT5_PASSWORD=<demo password>
#   MT5_SERVER=MetaQuotes-Demo
# The generated .ini is chmod 600 and deleted ~25s after start.
#
# Install (on the VPS):
#   cp watchdog.sh ~/watchdog.sh && chmod +x ~/watchdog.sh
#   crontab -e   ->  */5 * * * * /home/shellto/watchdog.sh >> /tmp/watchdog.log 2>&1
# (use your real $HOME path in the crontab line)
set -u

ENV_FILE="$HOME/.signalkit-mt5.env"
WINEPREFIX_DIR="$HOME/.mt5"
MT5_EXE="$WINEPREFIX_DIR/drive_c/Program Files/MetaTrader 5/terminal64.exe"
INI_FILE="$HOME/mt5ea.ini"
DISPLAY_NUM=":10"
LOCK_FILE="/tmp/signalkit-watchdog.lock"

log() { echo "$(date '+%F %T') watchdog: $*"; }

# Don't stack up if a previous run is still starting MT5.
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  log "another watchdog run in progress, skipping"
  exit 0
fi

if pgrep -f "terminal64.exe" >/dev/null 2>&1; then
  exit 0   # MT5 alive, nothing to do (silent in cron log)
fi

log "terminal64.exe not running, restarting MT5"

# Xvfb display must exist or Wine exits ("no driver could be loaded").
# Close fd 9 so long-lived children do not inherit the flock (21 Dec bug:
# lock held permanently, cron watchdog could never restart MT5).
if ! pgrep -f "Xvfb $DISPLAY_NUM" >/dev/null 2>&1; then
  nohup Xvfb "$DISPLAY_NUM" -screen 0 1280x800x24 >/tmp/xvfb.log 2>&1 9>&- &
  sleep 2
fi

if [ ! -f "$ENV_FILE" ]; then
  log "ERROR: $ENV_FILE missing. Create it (chmod 600) with MT5_LOGIN/MT5_PASSWORD/MT5_SERVER."
  exit 1
fi
# Refuse to read credentials from a world-readable file.
perms="$(stat -c '%a' "$ENV_FILE" 2>/dev/null || echo '?')"
if [ "$perms" != "600" ]; then
  log "ERROR: $ENV_FILE permissions are $perms, must be 600. Run: chmod 600 $ENV_FILE"
  exit 1
fi
# shellcheck disable=SC1090
. "$ENV_FILE"
if [ -z "${MT5_LOGIN:-}" ] || [ -z "${MT5_PASSWORD:-}" ] || [ -z "${MT5_SERVER:-}" ]; then
  log "ERROR: MT5_LOGIN/MT5_PASSWORD/MT5_SERVER not all set in $ENV_FILE"
  exit 1
fi
if [ ! -f "$MT5_EXE" ]; then
  log "ERROR: MT5 not found at $MT5_EXE"
  exit 1
fi

umask 077
printf '[Common]\nLogin=%s\nPassword=%s\nServer=%s\n[StartUp]\nExpert=SignalKitEA\nSymbol=EURUSD\nPeriod=M15\nExpertParameters=SignalKitEA.set\n[Experts]\nAllowLiveTrading=1\nEnabled=1\n' \
  "$MT5_LOGIN" "$MT5_PASSWORD" "$MT5_SERVER" > "$INI_FILE"
chmod 600 "$INI_FILE"
unset MT5_PASSWORD

INI_WIN="$(WINEPREFIX="$WINEPREFIX_DIR" winepath -w "$INI_FILE" 9>&-)"
DISPLAY="$DISPLAY_NUM" WINEPREFIX="$WINEPREFIX_DIR" \
  nohup wine "$MT5_EXE" "/config:$INI_WIN" \
  >/tmp/mt5.log 2>&1 9>&- &

sleep 25
rm -f "$INI_FILE"

if pgrep -f "terminal64.exe" >/dev/null 2>&1; then
  log "MT5 restarted OK (EA on EURUSD M15 chart, scanning SymbolsList)"
else
  log "ERROR: MT5 did not stay up, check /tmp/mt5.log"
  exit 1
fi
