# /// script
# requires-python = ">=3.12"
# dependencies = ["httpx>=0.27,<1"]
# ///
"""Event-loop blocking benchmark for pentest finding #7.

Measures what one worker does to *unrelated* requests while it is busy parsing
uploads or building exports: a single probe client polls a cheap endpoint
while N clients hammer a heavy one. If the heavy work runs on the event loop,
every probe waits for the parse in front of it; if it runs in the threadpool,
the probe is served between parses.

Point it at a single-worker api (that is where a loop stall is visible as such;
with several workers it is diluted, not removed):

  LABNEXUS_SERVER_WORKERS_COUNT=1 uv run python -m labnexus_server   # :8000
  uv run --script scripts/bench/loop_block.py OUT.json --base http://127.0.0.1:8000

The api must have CAP off and a bootstrap admin (``ADMIN`` below). Run from the
repository root (fixtures are read from files/).

Phases:
  parse   sequential plate uploads, one per fixture (same as bench.py parse) --
          checks the threadpool hop does not slow a lone request.
  probe   probe latency alone, then under concurrent heavy load, per scenario:
            upload  -- spectrometer upload of the heaviest workbook (Epoch 2)
            export  -- v1 OMEX export of Model_4 (PyEnzyme 1 + libcombine)
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import statistics
import time
from pathlib import Path

import httpx

ADMIN = (
    os.environ.get("BENCH_ADMIN_EMAIL", "bench-admin@example.org"),
    os.environ.get("BENCH_ADMIN_PASSWORD", "Kinetic-Vortex-7319!"),
)

PLATE_FIXTURES = [
    ("files/readers/sample_spectrostar_nano.xlsx", "BMG Labtech SPECTROStar Nano"),
    ("files/readers/megellan/SLA01P01_OD.xlsx", "Tecan Magellan"),
    ("files/readers/miltiskan_skyhigh/Multiskan Sky.xlsx", "ThermoFischer Multiskan SkyHigh"),
    ("files/readers/tecan_spark/NAD1.xlsx", "Tecan Spark"),
    ("files/readers/multiskan_spectrum_1500.txt", "ThermoFischer Multiskan Spectrum 1500"),
    ("files/readers/BioTek_Epoch2.xlsx", "Agilent Biotek Epoch 2"),
    ("files/readers/megellan/sparkcontrol_megellan_highthroughput.xlsx", "Tecan Magellan"),
    ("files/readers/spectra_max_190.txt", "Molecular Devices SpectraMax 190"),
]
HEAVY_PLATE = ("files/readers/BioTek_Epoch2.xlsx", "Agilent Biotek Epoch 2")


def pct(xs: list[float]) -> dict:
    if not xs:
        return {"n": 0}
    s = sorted(xs)
    q = statistics.quantiles(s, n=100, method="inclusive") if len(s) > 1 else [s[0]] * 99
    return {
        "n": len(s),
        "p50_ms": round(statistics.median(s), 2),
        "p95_ms": round(q[94], 2),
        "p99_ms": round(q[98], 2),
        "max_ms": round(s[-1], 2),
    }


def auth(tok: str) -> dict:
    return {"Authorization": f"Bearer {tok}"}


async def timed(c: httpx.AsyncClient, method: str, url: str, **kw) -> float:
    t = time.perf_counter()
    r = await c.request(method, url, **kw)
    r.raise_for_status()
    return (time.perf_counter() - t) * 1000


async def setup(c: httpx.AsyncClient) -> dict:
    r = await c.post("/auth/jwt/login", data={"username": ADMIN[0], "password": ADMIN[1]})
    r.raise_for_status()
    tok = r.json()["access_token"]
    ws = (await c.post("/api/workspace/createblank", json={"name": "loop-block"}, headers=auth(tok))).json()["id"]
    await asyncio.sleep(0.5)  # get_db_session commits after the response
    with open("files/omex/Model_4.omex", "rb") as fh:
        (await c.post(
            "/api/files/upload/omex", params={"workspace_id": ws},
            files={"file": ("Model_4.omex", fh, "application/octet-stream")}, headers=auth(tok),
        )).raise_for_status()
    await asyncio.sleep(0.5)
    files = (await c.get("/api/workspaces/", headers=auth(tok))).json()
    omex_id = next(f["id"] for w in files for f in w["files"] if f["file_name"] == "Model_4.omex")
    return {"token": tok, "workspace": ws, "omex_id": omex_id}


async def phase_parse(c: httpx.AsyncClient, st: dict, n: int, warm: int) -> list[dict]:
    out = []
    for path, model in PLATE_FIXTURES:
        data, name = Path(path).read_bytes(), Path(path).name
        kw = {
            "params": {"workspace_id": st["workspace"]}, "data": {"model": model},
            "files": {"file": (name, data, "application/octet-stream")}, "headers": auth(st["token"]),
        }
        for _ in range(warm):
            await timed(c, "POST", "/api/files/spectrometer/upload", **kw)
        xs = [await timed(c, "POST", "/api/files/spectrometer/upload", **kw) for _ in range(n)]
        out.append({"file": name, "bytes": len(data), **pct(xs)})
        print("parse", out[-1], flush=True)
    return out


def heavy_request(st: dict, scenario: str):
    if scenario == "upload":
        data, name = Path(HEAVY_PLATE[0]).read_bytes(), Path(HEAVY_PLATE[0]).name
        return "POST", "/api/files/spectrometer/upload", {
            "params": {"workspace_id": st["workspace"]}, "data": {"model": HEAVY_PLATE[1]},
            "files": {"file": (name, data, "application/octet-stream")}, "headers": auth(st["token"]),
        }
    return "POST", "/api/files/export/omex", {
        "json": {"file_id": st["omex_id"], "file_format": "omex"}, "headers": auth(st["token"]),
    }


async def probe_under_load(
    base: str, st: dict, scenario: str | None, heavy_clients: int, seconds: float, health_only: bool = False
) -> dict:
    """Probe ``/health`` and an authed ``/api`` GET while heavy clients run.

    ``health_only`` drops the authed probe, which costs ~0.1 s of CPU itself and
    so competes with the heavy clients once it is no longer starved.
    """
    stop = asyncio.Event()
    probes: dict[str, list[float]] = {"health": [], "workspace list": []}
    heavy: list[float] = []

    async def prober() -> None:
        async with httpx.AsyncClient(base_url=base, timeout=120) as c:
            while not stop.is_set():
                probes["health"].append(await timed(c, "GET", "/health"))
                if not health_only:
                    probes["workspace list"].append(
                        await timed(c, "GET", "/api/workspaces/", headers=auth(st["token"]))
                    )
                await asyncio.sleep(0.05)

    async def worker() -> None:
        m, url, kw = heavy_request(st, scenario)
        async with httpx.AsyncClient(base_url=base, timeout=300) as c:
            while not stop.is_set():
                heavy.append(await timed(c, m, url, **kw))

    tasks = [asyncio.create_task(prober())]
    if scenario:
        tasks += [asyncio.create_task(worker()) for _ in range(heavy_clients)]
    t0 = time.perf_counter()
    await asyncio.sleep(seconds)
    stop.set()
    await asyncio.gather(*tasks)
    wall = time.perf_counter() - t0
    res = {
        "scenario": scenario or "idle",
        "heavy_clients": heavy_clients if scenario else 0,
        "health_only": health_only,
        "probe": {k: pct(v) for k, v in probes.items() if v},
    }
    if scenario:
        res["heavy"] = {**pct(heavy), "throughput_rps": round(len(heavy) / wall, 2)}
    print("probe", json.dumps(res), flush=True)
    return res


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("out", type=Path)
    ap.add_argument("--base", default="http://127.0.0.1:8000")
    ap.add_argument("--clients", type=int, default=4)
    ap.add_argument("--seconds", type=float, default=20)
    ap.add_argument("--n", type=int, default=20)
    ap.add_argument(
        "--health-only", action="store_true",
        help="probe /health only and skip the parse phase (run against a fresh worker)",
    )
    a = ap.parse_args()
    # gunicorn_runner recycles a worker after max_requests=1000(+jitter); a
    # recycle mid-scenario drops connections and stalls probes for ~5 s. One
    # invocation stays well under it -- restart the api between the two modes.
    parse: list[dict] = []
    async with httpx.AsyncClient(base_url=a.base, timeout=300) as c:
        st = await setup(c)
        if not a.health_only:
            parse = await phase_parse(c, st, a.n, warm=3)
    probe = []
    if not a.health_only:
        probe.append(await probe_under_load(a.base, st, None, 0, a.seconds / 2))
    for scenario in ("upload", "export"):
        probe.append(
            await probe_under_load(a.base, st, scenario, a.clients, a.seconds, a.health_only)
        )
    a.out.write_text(json.dumps({"parse": parse, "probe": probe}, indent=2))


if __name__ == "__main__":
    asyncio.run(main())
