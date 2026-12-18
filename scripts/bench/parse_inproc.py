"""Time labnexus_plate_parsers.parse() alone (no HTTP, auth or DB), per fixture.

Runs inside the api image so the parser is exactly the deployed one:

  docker cp files/readers labnexus-bench-api-1:/tmp/readers
  docker cp scripts/bench/parse_inproc.py labnexus-bench-api-1:/tmp/
  docker exec labnexus-bench-api-1 python /tmp/parse_inproc.py /tmp/readers
"""

import json
import statistics
import sys
import time
from pathlib import Path

from labnexus_plate_parsers import parse
from labnexus_plate_parsers.models import SpectrometerModel as M

FIXTURES = [
    ("sample_spectrostar_nano.xlsx", M.spectroStarNano),
    ("megellan/SLA01P01_OD.xlsx", M.tecanMagellan),
    ("miltiskan_skyhigh/Multiskan Sky.xlsx", M.multiSkanSkyHigh),
    ("tecan_spark/NAD1.xlsx", M.tecanSpark),
    ("multiskan_spectrum_1500.txt", M.multiskanSpectrum1500),
    ("BioTek_Epoch2.xlsx", M.biotekEpoch2),
    ("megellan/sparkcontrol_megellan_highthroughput.xlsx", M.tecanMagellan),
    ("spectra_max_190.txt", M.spectraMax190),
]


def main() -> None:
    root = Path(sys.argv[1])
    n = int(sys.argv[2]) if len(sys.argv) > 2 else 30
    out = []
    for rel, model in FIXTURES:
        data = (root / rel).read_bytes()
        name = Path(rel).name
        for _ in range(3):
            res = parse(model, data, name)
        xs = []
        for _ in range(n):
            t = time.perf_counter()
            res = parse(model, data, name)
            xs.append((time.perf_counter() - t) * 1000)
        q = statistics.quantiles(xs, n=100, method="inclusive")
        out.append({
            "file": name, "model": model.value, "bytes": len(data),
            "json_bytes": len(res.model_dump_json()),
            "p50_ms": round(statistics.median(xs), 2), "p95_ms": round(q[94], 2),
        })
        print(json.dumps(out[-1]), file=sys.stderr, flush=True)
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main()
