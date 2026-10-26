#!/usr/bin/env bash
# 启动临时 SQLite 服务并跑接入基准，避免污染开发库。
# 用法：scripts/run_benchmark.sh --points 20000 --batch-size 500 --concurrency 4
set -euo pipefail
cd "$(dirname "$0")/.."

PYTHON="${PYTHON:-../.venv/bin/python}"
PORT="${BENCH_PORT:-8799}"
DB="${BENCH_DB:-/tmp/ros-bench-$$.db}"
LOG="${BENCH_LOG:-/tmp/ros-bench-server.log}"
INGEST_KEY="${INGEST_API_KEY:-bench-key}"

export DATABASE_URL="sqlite:///$DB"
export SEED_DEMO=1
export USE_ALEMBIC=0
export INGEST_API_KEY="$INGEST_KEY"
export JWT_SECRET="bench-secret-please-override-0123456789abcdef"

"$PYTHON" -m uvicorn app.main:app --host 127.0.0.1 --port "$PORT" >"$LOG" 2>&1 &
SERVER_PID=$!
cleanup() {
  kill "$SERVER_PID" 2>/dev/null || true
  wait "$SERVER_PID" 2>/dev/null || true
  if [[ "${KEEP_DB:-0}" != "1" ]]; then
    rm -f "$DB"
  fi
}
trap cleanup EXIT

for _ in $(seq 1 60); do
  if curl -sf "http://127.0.0.1:$PORT/api/health" >/dev/null; then
    break
  fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    echo "服务启动失败，日志：$LOG" >&2
    tail -40 "$LOG" >&2
    exit 1
  fi
  sleep 1
done

"$PYTHON" scripts/load_test.py \
  --base-url "http://127.0.0.1:$PORT" \
  --api-key "$INGEST_KEY" \
  --station-code QS-WL-DOWN \
  --metric water_level_down \
  "$@"
