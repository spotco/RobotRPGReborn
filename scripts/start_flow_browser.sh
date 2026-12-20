#!/usr/bin/env bash
# Launch a dedicated Chromium window for Google Flow / Nano Banana on spzeni
# with remote debugging bound strictly to loopback (127.0.0.1:9222).
# Uses a separate user-data-dir (required by Chromium 136+ for remote debugging)
# so your main browser session stays untouched.
set -euo pipefail

PORT="${FLOW_DEBUG_PORT:-9222}"
PROFILE_DIR="${FLOW_PROFILE_DIR:-$HOME/.local/share/robotrpg-tools/flow-chrome-profile}"
CHROME_BIN="${CHROME_BIN:-$(command -v brave-browser || command -v brave || command -v chromium || command -v google-chrome)}"
URL="${1:-https://flow.google.com/}"

mkdir -p "$PROFILE_DIR"

if curl -fsS --max-time 2 "http://127.0.0.1:${PORT}/json/version" >/dev/null 2>&1; then
  echo "Flow browser already listening on http://127.0.0.1:${PORT}"
  exit 0
fi

if [[ -z "${WAYLAND_DISPLAY:-}" && -S "/run/user/$(id -u)/wayland-1" ]]; then
  export WAYLAND_DISPLAY="wayland-1"
fi
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"

exec "$CHROME_BIN" \
  ${WAYLAND_DISPLAY:+--ozone-platform=wayland} \
  --user-data-dir="$PROFILE_DIR" \
  --remote-debugging-port="$PORT" \
  --remote-debugging-address=127.0.0.1 \
  --no-first-run \
  --no-default-browser-check \
  "$URL"
