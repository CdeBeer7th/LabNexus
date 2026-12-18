#!/usr/bin/env python3
"""Time `docker compose up -d` -> first HTTP 200 from /health on the bench stack.

Modes
  fresh : `down -v` first, so Postgres runs initdb and the api migrates an
          empty database to head (first deployment on a new host).
  warm  : `down` (volumes kept), so the database is already initialised and
          migrated (an ordinary restart / redeploy).

Images must already be present locally; build time is measured separately.
Stdlib only.  Usage: coldstart.py <fresh|warm> <repeats> <out.json>
"""

import json
import os
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
COMPOSE = ["docker", "compose", "-p", "labnexus-bench", "-f", str(HERE / "compose.bench.yml")]
PORT = int(os.environ.get("BENCH_PORT", "18000"))
URL = f"http://127.0.0.1:{PORT}/health"


def sh(*args: str) -> str:
    return subprocess.run([*COMPOSE, *args], check=True, capture_output=True, text=True).stdout


def health_ok() -> bool:
    try:
        with urllib.request.urlopen(URL, timeout=0.5) as r:
            return r.status == 200
    except Exception:
        return False


def container_id(service: str) -> str:
    return sh("ps", "-q", service).strip()


def one(mode: str) -> dict:
    sh("down", "-v") if mode == "fresh" else sh("down")
    t0 = time.monotonic()
    wall0 = time.time()
    up = subprocess.Popen([*COMPOSE, "up", "-d"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    db_healthy_at = None
    api_started_at = None
    while True:
        now = time.monotonic()
        if db_healthy_at is None:
            cid = subprocess.run([*COMPOSE, "ps", "-q", "db"], capture_output=True, text=True).stdout.strip()
            if cid:
                st = subprocess.run(
                    ["docker", "inspect", "-f", "{{.State.Health.Status}}", cid],
                    capture_output=True, text=True,
                ).stdout.strip()
                if st == "healthy":
                    db_healthy_at = now - t0
        if api_started_at is None:
            cid = subprocess.run([*COMPOSE, "ps", "-q", "api"], capture_output=True, text=True).stdout.strip()
            if cid:
                running = subprocess.run(
                    ["docker", "inspect", "-f", "{{.State.Running}}", cid], capture_output=True, text=True
                ).stdout.strip()
                if running == "true":
                    api_started_at = now - t0
        if health_ok():
            total = time.monotonic() - t0
            break
        if now - t0 > 600:
            raise SystemExit("timed out waiting for /health")
        time.sleep(0.05)
    up.wait()
    return {
        "mode": mode,
        "started_utc": wall0,
        "compose_up_to_db_healthy_s": db_healthy_at,
        "compose_up_to_api_container_running_s": api_started_at,
        "compose_up_to_first_200_s": total,
        "api_boot_s": total - api_started_at if api_started_at else None,
    }


def main() -> None:
    mode, reps, out = sys.argv[1], int(sys.argv[2]), Path(sys.argv[3])
    runs = []
    for i in range(reps):
        r = one(mode)
        print(json.dumps(r), flush=True)
        runs.append(r)
    out.write_text(json.dumps(runs, indent=2))


if __name__ == "__main__":
    main()
