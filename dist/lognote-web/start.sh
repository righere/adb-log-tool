#!/usr/bin/env bash
# LogNote Web sidecar launcher (macOS / Linux).
# Starts the HTTP + WebSocket sidecar and opens the browser. Ctrl-C to stop.

set -euo pipefail
cd "$(dirname "$0")"

PORT="${PORT:-18733}"
export PORT

echo "LogNote Web  →  http://127.0.0.1:${PORT}"

# Open browser in the background (non-blocking).
(
  sleep 0.6
  if command -v open >/dev/null 2>&1; then
    open "http://127.0.0.1:${PORT}"
  elif command -v xdg-open >/dev/null 2>&1; then
    xdg-open "http://127.0.0.1:${PORT}"
  fi
) &

exec ./lognote-server
