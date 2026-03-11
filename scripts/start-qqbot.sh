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

: "${QQBOT_APP_ID:?QQBOT_APP_ID is required}"
: "${QQBOT_APP_SECRET:?QQBOT_APP_SECRET is required}"
: "${CODEX_BRIDGE_TOKEN:?CODEX_BRIDGE_TOKEN is required}"

exec go run .
