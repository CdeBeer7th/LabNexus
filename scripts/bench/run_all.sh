#!/usr/bin/env bash
# Full benchmark run against the isolated bench stack. Run from the repo root.
#
#   scripts/bench/run_all.sh <results-dir> [image-tag]
#
# image-tag defaults to "latest" (labnexus_server:<tag>). The stack is torn
# down (volumes included) at the end. Production containers are not touched.
set -euo pipefail

OUT=${1:?results directory}
export LABNEXUS_SERVER_VERSION=${2:-latest}
STATE=$(mktemp --suffix=.json)       # holds bearer tokens; never committed
BENCH="docker compose -p labnexus-bench -f scripts/bench/compose.bench.yml"
mkdir -p "$OUT"
trap '$BENCH down -v >/dev/null 2>&1 || true; rm -f "$STATE"' EXIT

echo "== image labnexus_server:$LABNEXUS_SERVER_VERSION"
docker image inspect "labnexus_server:$LABNEXUS_SERVER_VERSION" \
  --format '{{.Id}} {{.Created}} {{.Size}}' | tee "$OUT/image.txt"

echo "== cold start, fresh (also leaves an empty CAP-off stack for setup)"
python3 scripts/bench/coldstart.py fresh 5 "$OUT/cold_fresh.json"
uv run --script scripts/bench/bench.py setup "$STATE" --users 100

echo "== cold start, warm (CAP/reverify on from here, as in production)"
BENCH_CAP=true python3 scripts/bench/coldstart.py warm 5 "$OUT/cold_warm.json"
uv run --script scripts/bench/bench.py prime "$STATE" x
uv run --script scripts/bench/bench.py memory "$OUT/mem_idle_pre.json" >/dev/null

echo "== latency / parse"
uv run --script scripts/bench/bench.py latency "$STATE" "$OUT/latency.json"
uv run --script scripts/bench/bench.py parse "$STATE" "$OUT/parse.json"
docker cp files/readers labnexus-bench-api-1:/tmp/readers
docker cp scripts/bench/parse_inproc.py labnexus-bench-api-1:/tmp/parse_inproc.py
docker exec labnexus-bench-api-1 python /tmp/parse_inproc.py /tmp/readers 30 > "$OUT/parse_inproc.json"

echo "== load"
uv run --script scripts/bench/bench.py load "$STATE" "$OUT/load.json" \
  --levels "${BENCH_LEVELS:-1,2,5,10,25,50,100}" --duration "${BENCH_DURATION:-30}"
uv run --script scripts/bench/bench.py memory "$OUT/mem_idle_post.json" >/dev/null

if [ "${BENCH_ONTOLOGY:-1}" = 1 ]; then
  echo "== ontology (public services, from this host)"
  uv run --script scripts/bench/bench.py ontology "$OUT/ontology.json"
fi

python3 scripts/bench/summarise.py "$OUT"
