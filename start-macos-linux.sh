#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "[REFEREE-0] Node.js 20 or newer is required: https://nodejs.org/" >&2
  exit 1
fi

if [ ! -f .env ]; then
  cp .env.example .env
  echo "[REFEREE-0] Created .env. Add API keys for LIVE mode, or continue with DEMO mode."
fi

echo "[REFEREE-0] Open http://127.0.0.1:4173 in your browser."
node server.mjs
