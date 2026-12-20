#!/usr/bin/env bash
# Launch Blender 5.3 with the MCP for Blender addon enabled (auto-starts socket
# server on 127.0.0.1:9876). Note: BlenderMCP requires GUI mode (not --background).
set -euo pipefail

BLENDER_BIN="${BLENDER_BIN:-$HOME/.local/bin/blender}"
if [[ ! -x "$BLENDER_BIN" ]]; then
  BLENDER_BIN="$(command -v blender)"
fi

if [[ -z "${WAYLAND_DISPLAY:-}" && -S "/run/user/$(id -u)/wayland-1" ]]; then
  export WAYLAND_DISPLAY="wayland-1"
fi
export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"

exec "$BLENDER_BIN" "$@"
