# Blocking parse work off the event loop — measured 2026-11-21

Background: async handlers called
openpyxl, PyEnzyme 1/2 (libsbml/libcombine) and large pydantic dumps directly,
so one upload or export froze every other request on its worker. The fix routes
that work through `labnexus_server/web/blocking.py:run_blocking` (a worker
thread behind a per-worker capacity limiter, default 1).

Raw data: `results/2026-11-21/*.json`. Harness: `loop_block.py`.

## What was measured

`loop_block.py` against **one** worker (a stall is only visible as such with one;
with several it is diluted, not removed), native `uv run python -m labnexus_server`
under gunicorn + uvicorn, CAP off, PostgreSQL 16 on the same host.

* **parse** — sequential `POST /api/files/spectrometer/upload`, one per fixture,
  same fixtures and form as `bench.py parse` (worktree-perf-bench), n = 40 × 2 runs.
* **probe under load** — 4 clients loop a heavy request for 20 s while one client
  polls cheap ones, so probe latency is the time an unrelated user waits:
  * *upload*: spectrometer upload of `BioTek_Epoch2.xlsx` (the slowest parser)
  * *export*: v1 OMEX export of `Model_4.omex` (PyEnzyme 1 + libcombine)
  * probes: `/health` (no auth, no DB) and `GET /api/workspaces/` (~0.1 s of its
    own CPU). A second run probes `/health` only, so the probe itself takes
    almost no CPU away from the heavy clients.

Each mode ran against a fresh worker: `gunicorn_runner` recycles a worker after
1000 (+jitter) requests, and a recycle mid-scenario drops connections.

**Host**: cloud VM, 4 vCPU Intel Xeon @ 2.10 GHz, 16 GiB; Python 3.13, PyEnzyme
2.2.2, labnexus-plate-parsers 0.1.0. Client on the same host. Absolute numbers
are **not** comparable with `RESULTS.md` on worktree-perf-bench (i7-4790, Docker,
3 workers, CAP on); compare `master` with `offload` on this page.

## Results

### Unrelated requests while heavy work runs (the finding)

| Load (4 clients) | Probe | master p50 / p95 / max | offload p50 / p95 / max |
|---|---|---|---|
| none | `/health` | 3 / 4 / 12 ms | 3 / 4 / 5 ms |
| none | workspace list | 107 / 133 / 134 ms | 109 / 135 / 138 ms |
| upload | `/health` | 149 / 421 / 830 ms | **11 / 47 / 407 ms** |
| upload | workspace list | 782 / 1023 / 1073 ms | **270 / 364 / 511 ms** |
| export | `/health` | 1331 / 1701 / 1763 ms | **18 / 58 / 80 ms** |
| export | workspace list | 3816 / 4810 / 4966 ms | **653 / 1096 / 1106 ms** |
| upload | `/health` (health-only run) | 268 / 346 / 663 ms | **15 / 45 / 447 ms** |
| export | `/health` (health-only run) | 1672 / 2157 / 2221 ms | **24 / 53 / 74 ms** |

On master a health check waited behind whatever parse or export was in
progress: 1.3 to 1.7 s at p50 during exports. With the offload it is served
between them. The workspace list still slows down under load, because it needs
CPU of its own and shares one core's worth of GIL with the heavy thread, but it
no longer waits for the whole parse.

### Heavy-request throughput (the cost)

| Scenario | master | offload (limit 1) | offload, unbounded |
|---|---|---|---|
| upload, health-only probe | 11.0 req/s | 8.7 req/s (−21 %) | 8.5 req/s (−23 %) |
| export, health-only probe | 2.09 req/s | 1.77 req/s (−15 %) | 1.36 req/s (−35 %) |
| upload, both probes | 9.6 req/s | 7.7 req/s | 8.1 req/s |
| export, both probes | 1.99 req/s | 1.64 req/s | 1.32 req/s |

Running the work in a thread costs throughput at saturation. The loop thread
and the worker thread now take turns on the GIL, where before the loop simply
ran the parse to the end. Letting all four requests parse at once (*unbounded*,
i.e. Starlette's `run_in_threadpool`) is worse again, because CPU-bound threads
only contend with each other. That is why `run_blocking` uses its own limiter
with a default of 1. To raise throughput, add worker processes
(`LABNEXUS_SERVER_WORKERS_COUNT`), not threads.

In the both-probes rows the probes now get served, and each workspace list costs
about 0.1 s of CPU, so part of the drop there is the probe getting its share.

### A single request on its own (no regression)

Upload end-to-end p50, mean of two runs of n = 40:

| Fixture | Size | master | offload |
|---|---|---|---|
| BMG SPECTROstar Nano (xlsx) | 5.6 kB | 19 ms | 20 ms |
| Tecan Magellan (xlsx) | 19 kB | 33 ms | 35 ms |
| Thermo Multiskan SkyHigh (xlsx) | 32 kB | 52 ms | 57 ms |
| Tecan Spark (xlsx) | 52 kB | 37 ms | 38 ms |
| Thermo Multiskan Spectrum 1500 (txt) | 71 kB | 25 ms | 25 ms |
| Agilent BioTek Epoch 2 (xlsx) | 72 kB | 100 ms | 94 ms |
| Tecan Magellan, high-throughput (xlsx) | 87 kB | 89 ms | 75 ms |
| Molecular Devices SpectraMax 190 (txt) | 697 kB | 143 ms | 142 ms |

The differences are within run-to-run noise (the Magellan high-throughput file
gave 74 and 104 ms on master's two runs). The thread hand-off costs tens of
microseconds, small next to the parse.

## Reproduce

```bash
git submodule update --init vendor/labnexus_plate_parsers
export LABNEXUS_SERVER_WORKERS_COUNT=1 LABNEXUS_SERVER_CAP_ENABLED=false \
  LABNEXUS_SERVER_ADMIN_EMAIL=bench-admin@example.org \
  LABNEXUS_SERVER_ADMIN_PASSWORD='Kinetic-Vortex-7319!' \
  LABNEXUS_SERVER_USERS_SECRET=bench-users-secret-not-for-production-0123456789 \
  LABNEXUS_SERVER_SHARE_TOKEN_SECRET=bench-share-secret-not-for-production-0123456789
O=scripts/bench/results/$(date +%F); mkdir -p $O
# fresh DB + api for each line; stop the api between them
uv run python -m labnexus_server &   # then:
uv run --script scripts/bench/loop_block.py $O/offload.json
uv run python -m labnexus_server &   # restart, then:
uv run --script scripts/bench/loop_block.py $O/offload_health.json --health-only
# LABNEXUS_SERVER_BLOCKING_WORK_CONCURRENCY=4 is equivalent to the "unbounded" column
# (measured with Starlette's run_in_threadpool; with 4 clients, 4 threads either way)
```
