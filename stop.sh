#!/usr/bin/env bash

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
START_DIR="${MYTHGRAM_START_DIR:-$(pwd)}"
BACKEND_PORT="${MYTHGRAM_BACKEND_PORT:-${WORKER_2:-1000}}"
FRONTEND_PORT="${MYTHGRAM_FRONTEND_PORT:-${WORKER_1:-2000}}"

echo "[Mythgram] Stopping services on ports $BACKEND_PORT and $FRONTEND_PORT..."

for name in backend frontend; do
  pidfile="$START_DIR/.mythgram/$name.pid"
  if [ -f "$pidfile" ]; then
    pid="$(cat "$pidfile")"
    kill -9 -- "-$pid" 2>/dev/null || true
    kill -9 "$pid" 2>/dev/null || true
    rm -f "$pidfile"
  fi
done

echo "[Mythgram] Stopped both backend ($BACKEND_PORT) and frontend ($FRONTEND_PORT)."
