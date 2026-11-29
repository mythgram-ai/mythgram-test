#!/usr/bin/env bash
set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
export MYTHGRAM_START_DIR="$(pwd)"

mkdir -p "$MYTHGRAM_START_DIR/.mythgram/logs"

BACKEND_PORT="${MYTHGRAM_BACKEND_PORT:-${WORKER_2:-1000}}"
FRONTEND_PORT="${MYTHGRAM_FRONTEND_PORT:-${WORKER_1:-2000}}"

echo "[Mythgram] Starting backend on port $BACKEND_PORT and frontend on port $FRONTEND_PORT..."
echo "[Mythgram] Default Workspace & DataDir base: $MYTHGRAM_START_DIR"

# Stop any existing instances recorded by a previous start.
for name in backend frontend; do
  pidfile="$MYTHGRAM_START_DIR/.mythgram/$name.pid"
  if [ -f "$pidfile" ]; then
    pid="$(cat "$pidfile")"
    kill -9 -- "-$pid" 2>/dev/null || true
    kill -9 "$pid" 2>/dev/null || true
    rm -f "$pidfile"
  fi
done

cd "$SCRIPT_DIR"

# Start backend in its own process group so stop.sh can terminate all children.
setsid env PORT="$BACKEND_PORT" npx tsx src/index.ts > "$MYTHGRAM_START_DIR/.mythgram/logs/backend.log" 2>&1 < /dev/null &
BACKEND_PID=$!
echo "$BACKEND_PID" > "$MYTHGRAM_START_DIR/.mythgram/backend.pid"

# Start frontend in its own process group.
cd "$SCRIPT_DIR/webui"
setsid env PORT="$FRONTEND_PORT" MYTHGRAM_BACKEND_URL="http://127.0.0.1:$BACKEND_PORT" npm run dev > "$MYTHGRAM_START_DIR/.mythgram/logs/frontend.log" 2>&1 < /dev/null &
FRONTEND_PID=$!
echo "$FRONTEND_PID" > "$MYTHGRAM_START_DIR/.mythgram/frontend.pid"

echo "[Mythgram] Backend PID: $BACKEND_PID (http://localhost:$BACKEND_PORT)"
echo "[Mythgram] Frontend PID: $FRONTEND_PID (http://localhost:$FRONTEND_PORT)"
