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

bridge_pid=""
qqbot_pid=""
health_url="http://${CODEX_BRIDGE_HOST:-127.0.0.1}:${CODEX_BRIDGE_PORT:-3457}/health"
stopping="0"

cleanup() {
  local exit_code=$?
  trap - EXIT INT TERM
  stopping="1"
  if [[ -n "$bridge_pid" ]] && kill -0 "$bridge_pid" 2>/dev/null; then
    kill "$bridge_pid" 2>/dev/null || true
  fi
  if [[ -n "$qqbot_pid" ]] && kill -0 "$qqbot_pid" 2>/dev/null; then
    kill "$qqbot_pid" 2>/dev/null || true
  fi
  wait 2>/dev/null || true
  exit "$exit_code"
}

trap cleanup EXIT INT TERM

while true; do
  "$ROOT_DIR/scripts/start-bridge.sh" &
  bridge_pid=$!

  for _ in $(seq 1 30); do
    if curl -fsS "$health_url" >/dev/null 2>&1; then
      break
    fi
    if ! kill -0 "$bridge_pid" 2>/dev/null; then
      echo "bridge exited before health check passed" >&2
      break
    fi
    sleep 1
  done

  if ! curl -fsS "$health_url" >/dev/null 2>&1; then
    echo "bridge health check failed: $health_url" >&2
    if kill -0 "$bridge_pid" 2>/dev/null; then
      kill "$bridge_pid" 2>/dev/null || true
      wait "$bridge_pid" 2>/dev/null || true
    fi
    if [[ "$stopping" == "1" ]]; then
      exit 1
    fi
    sleep 2
    continue
  fi

  "$ROOT_DIR/scripts/start-qqbot.sh" &
  qqbot_pid=$!

  wait -n "$bridge_pid" "$qqbot_pid"
  exit_code=$?

  if [[ "$stopping" == "1" ]]; then
    exit "$exit_code"
  fi

  echo "one child exited; restarting bridge and qqbot..." >&2

  if kill -0 "$bridge_pid" 2>/dev/null; then
    kill "$bridge_pid" 2>/dev/null || true
  fi
  if kill -0 "$qqbot_pid" 2>/dev/null; then
    kill "$qqbot_pid" 2>/dev/null || true
  fi
  wait 2>/dev/null || true
  bridge_pid=""
  qqbot_pid=""
  sleep 2
done
