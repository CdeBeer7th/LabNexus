"""Print the summary figures from a results directory (stdlib only).

  python3 scripts/bench/summarise.py scripts/bench/results/2026-11-09
"""

import json
import statistics as st
import sys
from pathlib import Path

R = Path(sys.argv[1])


def load(name: str):
    f = R / f"{name}.json"
    return json.loads(f.read_text()) if f.exists() else None


for f in ["cold_fresh", "cold_warm"]:
    d = load(f) or []
    for k in [] if not d else ["compose_up_to_db_healthy_s", "compose_up_to_api_container_running_s", "api_boot_s", "compose_up_to_first_200_s"]:
        xs = [r[k] for r in d]
        print(f"{f:11s} {k:40s} median {st.median(xs):5.1f}  range {min(xs):5.1f}-{max(xs):5.1f}  (n={len(xs)})")

for m in filter(None, [load("mem_idle_pre"), load("mem_idle_post")]):
  print("idle: master RSS %.0f MiB; workers RSS %s MiB, PSS %s MiB; api container %.0f MiB" % (
    m["master"]["rss_mib"], [round(w["rss_mib"]) for w in m["workers"]],
    [round(w["pss_mib"]) for w in m["workers"]], m["container_mib"]))

for op, v in (load("latency") or {"ops": {}})["ops"].items():
    print(f"latency {op:32s} p50 {v['p50_ms']:7.1f}  p95 {v['p95_ms']:7.1f}  bytes {v['response_bytes']}")

inproc = {r["file"]: r for r in load("parse_inproc") or []}
for r in load("parse") or []:
    i = inproc.get(r["file"], {})
    print(f"parse {r['file']:44s} {r['bytes']:7d} B  http p50 {r['p50_ms']:6.1f} p95 {r['p95_ms']:6.1f}  parser-only p50 {i.get('p50_ms')} p95 {i.get('p95_ms')}")

for f in ["load", "load_detached"]:
    if load(f) is None:
        continue
    print(f)
    for lv in load(f)["levels"]:
        doc = lv["per_op"]["document load"]
        print("  c=%3d rps=%5.1f all p50=%7.0f p95=%7.0f err=%5.1f%%  doc p50/p95=%s/%s  cpu=%s cores  worker RSS max=%s  pg conns=%s idle-in-tx=%s" % (
            lv["concurrency"], lv["throughput_rps"], lv["all"]["p50_ms"], lv["all"]["p95_ms"], 100 * lv["error_rate"],
            doc.get("p50_ms"), doc.get("p95_ms"), lv["memory"]["api_cpu_cores_mean"], lv["memory"]["worker_rss_mib_max"],
            lv["postgres"]["connections_max"], lv["postgres"]["idle_in_transaction_max"]))

for r in load("ontology") or []:
    print(f"ontology {r['source']:55s} n={r['n']} err={r['errors']} p50 {r['p50_ms']:.0f} p95 {r['p95_ms']:.0f}")
