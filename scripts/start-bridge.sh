#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

: "${CODEX_BRIDGE_TOKEN:?CODEX_BRIDGE_TOKEN is required}"

if [[ ! -d node_modules ]]; then
  echo "node_modules is missing; run: npm install" >&2
  exit 1
fi

npm run build
exec node dist/server.js
