# Deployment and runtime performance — measured 2026-11-09

Measures deployment footprint and runtime performance.
Raw data: `results/2026-11-09/*.json`; summary:
`python3 scripts/bench/summarise.py scripts/bench/results/2026-11-09`.

> **Read first.** The first run (image `dad2ac4e`) exposed a connection-pool
> deadlock under concurrency (Finding 1). It is fixed in
> `web/middleware/user_session_tracking.py`, and the whole suite was re-run on
> the fixed image (`b0d33310`, built from `master` @ `5b48928` + the fix): see
> **[Headline figures](#headline-figures-fixed-release)** — those are the
> numbers to quote. The pre-fix tables further down are kept as the record of
> the defect. Raw data for the re-run: `results/2026-11-09-fixed/`.

## Headline figures (fixed release)

Image `labnexus_server:bench` `sha256:b0d33310…`, built 2026-11-09 20:36
+02:00, 1.28 GB; same host, stack, settings and method as below.
Re-run with `scripts/bench/run_all.sh <dir> <tag>` (ontology not repeated: it
does not involve the server).

| Measure | Result |
|---|---|
| `compose up` → first 200, fresh install (empty DB, migrate from zero) | **18.1 s** median (16.7–18.8 s, n = 5) |
| `compose up` → first 200, restart (existing DB) | **13.7 s** median (13.1–14.6 s, n = 5) |
| api boot alone (fresh / warm) | 11.4 s / 6.5 s |
| Memory per worker, idle → under load (max) | 412–436 MiB RSS (345–369 MiB PSS) → 454 MiB; api container (3 workers) 1.0–1.1 GiB |
| Image build, incremental (code change, warm BuildKit cache) | 38 s |

| Operation (single client) | Response | p50 | p95 |
|---|---|---|---|
| `GET /health` | 4 B | 2.1 ms | 2.7 ms |
| Revision poll | 63 B | 18 ms | 27 ms |
| Workspace list | 1 kB | 29 ms | 41 ms |
| Document load, v2 ethanol | 15 kB | 31 ms | 33 ms |
| Document load, v1 OMEX Model_4 | 27 kB | 35 ms | 39 ms |
| Document load, v2 ABTS (24 measurements) | 91 kB | 36 ms | 39 ms |
| Document load, v2 ABTS ×10 | 849 kB | 118 ms | 361 ms |

| Instrument file (upload: parse + validate + store) | Size | p50 | p95 | parser alone p50 |
|---|---|---|---|---|
| BMG SPECTROstar Nano (xlsx) | 5.6 kB | 23 ms | 23 ms | 3.8 ms |
| Tecan Magellan (xlsx) | 19 kB | 39 ms | 41 ms | 17 ms |
| Thermo Multiskan SkyHigh (xlsx) | 32 kB | 62 ms | 83 ms | 37 ms |
| Tecan Spark (xlsx) | 52 kB | 43 ms | 48 ms | 16 ms |
| Thermo Multiskan Spectrum 1500 (txt) | 71 kB | 33 ms | 41 ms | 3.1 ms |
| Agilent BioTek Epoch 2 (xlsx) | 72 kB | 112 ms | 120 ms | 77 ms |
| Tecan Magellan, high-throughput (xlsx) | 87 kB | 87 ms | 92 ms | 57 ms |
| Molecular Devices SpectraMax 190 (txt) | 697 kB | 141 ms | 151 ms | 50 ms |

| Concurrent users | Throughput | p50 | p95 | Errors | api CPU |
|---|---|---|---|---|---|
| 1 | 29.6 req/s | 34 ms | 53 ms | 0 | 0.9 cores |
| 2 | 45.2 | 37 | 63 | 0 | 1.4 |
| 5 | 81.2 | 47 | 98 | 0 | 2.2 |
| 10 | 40.2 | 214 | 523 | 0 | 1.7 |
| 25 | 81.6 | 231 | 769 | 0 | 2.8 |
| 50 | 47.4 | 949 | 2 134 | 0 | 2.1 |
| 100 | 75.9 | 1 030 | 2 914 | 0 | 2.9 |

No errors at any level (pre-fix: 36 % HTTP 500 at 100 users). Throughput
saturates at **≈ 40–82 req/s** with 3 workers from 5 users up; beyond that
latency grows by queueing. The level-to-level swing is not the deadlock (no
30 s stalls, no pool timeouts): at the low levels (10, 50 users) the api used
only 1.7–2.1 of 3 cores, so some contention remains — open question, see
Caveats. Single-client latencies fell by ≈ 20 ms versus the pre-fix image
because responses no longer wait for the visit write.

Ontology search round trips (browser → public services) are unchanged by the
fix; see the pre-fix section.

## Hardware and software

| | |
|---|---|
| Host | Bare metal (no hypervisor), Gigabyte B85M-HD3 desktop board |
| CPU | Intel Core i7-4790 (Haswell, 2014), 4 cores / 8 threads, 3.6 GHz base / 4.0 GHz turbo, 8 MiB L3, AVX2 |
| Memory | 7.6 GiB DDR3 (≈2.6 GiB free during the run: production stack co-resident), 31 GiB swap (unused) |
| Storage | 240 GB SATA SSD (Seagate ST240HM000), ext4 |
| OS | Arch Linux, kernel 7.1.8-arch1-3 |
| Container runtime | Docker Engine 29.7.2, Docker Compose 5.4.0 |
| api image | `labnexus_server:latest` `sha256:dad2ac4e…`, built 2026-11-09 14:41 +02:00, 1.65 GB — the image serving production at the time |
| api runtime | Python 3.13.18, gunicorn 23.0.0 + uvicorn 0.48.0 workers (**3 workers**, as in production `.env`), FastAPI 0.136.3, Starlette 1.2.1, SQLAlchemy 2.0.50 / asyncpg 0.31.0 (default pool: 5 + 10 overflow per worker), Pydantic 2.13.4, PyEnzyme 2.2.2, labnexus-plate-parsers 0.1.0, openpyxl 3.1.5, pandas 2.2.3 |
| Database / cache | PostgreSQL 16.15 (`postgres:16-bookworm`), Valkey 9.1.1 |
| Other images | `ui_build` 735 MB (build stage only), `labnexus-web` nginx 69 MB |

## Method

* **Isolated stack** (`compose.bench.yml`, project `labnexus-bench`): same api
  image, same healthcheck intervals as `compose.yml`, own Postgres/Valkey
  volumes, published on `127.0.0.1:18000` only, no production `.env`. The
  production stack on the same host was left running and untouched (idle,
  < 1 % CPU) — it shares the machine, which is the realistic single-host case.
* **Production request path for `/api`**: measurements run with
  `CAP_ENABLED=true` and `CAP_REGION_CHECK_ENABLED=true` as in production, so
  every `/api` call pays the reverify check (row lock + GeoIP); the rate cap
  is lifted so load does not trigger challenges. Traefik/TLS is **not** in the
  path (client → api directly); add one proxy hop in production.
* **Client** on the same host (Python 3.14, httpx, HTTP/1.1 keep-alive), so it
  competes with the server for the 8 hardware threads.
* **Cold start** (`coldstart.py`): wall time from `docker compose up -d` to the
  first HTTP 200 on `/health`, polled every 50 ms. *fresh* = `down -v` first
  (Postgres initdb + `alembic upgrade head` from empty + admin bootstrap);
  *warm* = volumes kept (ordinary restart/redeploy). Images already present;
  image build/pull time is **not** included. n = 5 each.
* **Latency** (`bench.py latency`): one client, 20 warm-up then 200 sequential
  requests per operation, admin account.
* **Instrument parse** (`bench.py parse`, `parse_inproc.py`): 3 warm-up + 20
  `POST /api/files/spectrometer/upload` per fixture (parse + validate + store +
  respond), and separately the parser alone inside the api image (30 runs).
* **Load** (`bench.py load`): closed loop, N distinct verified users (each its
  own account, workspace and 91 kB EnzymeML v2 document), zero think time,
  30 s per level after a 3 s warm-up. Request mix modelled on an open canvas:
  50 % document load, 30 % revision poll, 20 % workspace list. Memory, api CPU
  (cgroup) and Postgres connection states sampled every second.
* **Ontology search** (`bench.py ontology`): the UI calls the public services
  *from the browser* (`ui/src/utils/metadata-search.ts`); the LabNexus server
  is not involved. Timed here with the same request chains as the UI, from the
  host's location (South Africa), 3 queries × 10 repeats per source, 1 s apart.

## Pre-fix results (image `dad2ac4e`, `results/2026-11-09/`)

### Deployment

| | median | range (n = 5) |
|---|---|---|
| `compose up` → first 200, **fresh** (empty DB, migrate from zero) | **18.7 s** | 17.4–19.9 s |
| `compose up` → first 200, **warm** (existing DB) | **13.7 s** | 13.6–13.8 s |
| …of which: Postgres healthy | 3.3 s | 3.2–5.4 s |
| …api container started (after Valkey/Postgres healthchecks) | 7.2 s | 7.1–7.7 s |
| …api boot, fresh (imports, 3 workers, migrations from empty) | 11.5 s | 10.2–12.8 s |
| …api boot, warm | 6.5 s | 6.5–6.6 s |

~4 s of every start is Compose waiting for Valkey's first healthcheck
(`interval: 5s`); a `start_interval: 1s` would cut it.

### Memory

| | idle | under load (max, 1–100 users) |
|---|---|---|
| gunicorn master | 45 MiB RSS | 46 MiB |
| per worker | **420 MiB RSS** (345 MiB PSS) | **454 MiB RSS** |
| api container, 3 workers (cgroup) | 1.03 GiB | 1.11 GiB |
| PostgreSQL / Valkey containers | 28 MiB / 9 MiB | — |

Each additional worker costs ≈ 0.35–0.45 GiB; memory does not grow with load.

### Latency, single client

| Operation | Response | p50 | p95 |
|---|---|---|---|
| `GET /health` (no auth, no DB) | 4 B | 2.3 ms | 2.9 ms |
| Revision poll (`/api/enzymeml/{id}/revision`) | 63 B | 18 ms | 20 ms |
| Workspace list | 1 kB | 52 ms | 73 ms |
| Document load, v2, ethanol degradation | 15 kB | 51 ms | 65 ms |
| Document load, v1 OMEX (Model_4) | 27 kB | 60 ms | 70 ms |
| Document load, v2, ABTS (24 measurements) | 91 kB | 58 ms | 71 ms |
| Document load, v2, ABTS ×10 (240 measurements) | 849 kB | 128 ms | 373 ms |

Isolated outliers of 0.8–1.7 s occur (≤ 1 in 200).

### Instrument file parse, by file size

| Instrument (fixture) | File | Upload end-to-end p50 / p95 | Parser alone p50 / p95 |
|---|---|---|---|
| BMG SPECTROstar Nano (xlsx) | 5.6 kB | 40 / 45 ms | 3.8 / 4.2 ms |
| Tecan Magellan (xlsx) | 19 kB | 55 / 58 ms | 17 / 19 ms |
| Thermo Multiskan SkyHigh (xlsx) | 32 kB | 75 / 104 ms | 37 / 43 ms |
| Tecan Spark (xlsx) | 52 kB | 65 / 73 ms | 16 / 18 ms |
| Thermo Multiskan Spectrum 1500 (txt) | 71 kB | 65 / 106 ms | 3.1 / 3.1 ms |
| Agilent BioTek Epoch 2 (xlsx) | 72 kB | 128 / 183 ms | 77 / 84 ms |
| Tecan Magellan, high-throughput (xlsx) | 87 kB | 100 / 105 ms | 57 / 60 ms |
| Molecular Devices SpectraMax 190 (txt) | 697 kB | 159 / 168 ms | 49 / 54 ms |

Parse cost follows format more than size: text exports parse at 14–23 MB/s,
workbooks are dominated by openpyxl. All under 0.2 s end to end.

### Sustained throughput, concurrent simulated users

**Release as built** (`load.json`):

| Users | Throughput | p50 | p95 | Errors | api CPU | PG connections (idle-in-tx) |
|---|---|---|---|---|---|---|
| 1 | 23.5 req/s | 34 ms | 72 ms | 0 | 0.6 cores | 6 (1) |
| 2 | 35.5 | 50 | 86 | 0 | 1.1 | 8 (3) |
| 5 | 64.5 | 64 | 129 | 0 | 1.7 | 11 (6) |
| 10 | **83.4** | 85 | 270 | 0 | 2.3 | 21 (10) |
| 25 | 8.2 | 470 | 29 606 | 0 | 0.8 | 30 (19) |
| 50 | 65.1 | 227 | 749 | 0.6 % | 2.0 | 44 (36) |
| 100 | **2.4** | 30 635 | 30 766 | **35.6 %** (HTTP 500) | 0.2 | **45 (45)** |

**Diagnostic variant** — identical image, one middleware change bind-mounted
(`compose.experiment-detached-tracking.yml`, Finding 1) (`load_detached.json`):

| Users | Throughput | p50 | p95 | Errors | api CPU |
|---|---|---|---|---|---|
| 1 | 27.7 req/s | 28 ms | 55 ms | 0 | 0.6 cores |
| 2 | 48.6 | 26 | 56 | 0 | 1.1 |
| 5 | 50.0 | 75 | 232 | 0 | 2.1 |
| 10 | 81.6 | 82 | 278 | 0 | 2.6 |
| 25 | 62.3 | 316 | 937 | 0 | 2.2 |
| 50 | 42.4 | 1 041 | 2 694 | 0 | 1.9 |
| 100 | 80.4 | 1 094 | 2 874 | 0 | 2.8 |

With the deadlock removed there are no errors up to 100 users. Throughput
saturates at roughly **60–85 req/s** with 3 workers, CPU-bound (≈ 50 ms of
Python per 91 kB document assembly); beyond ≈ 10 users latency rises by
queueing, not by failure. Saturated levels vary ±30 % run to run (client and
server share the host).

### Ontology search round trip (browser → public service; not server-side)

| Source (UI request chain) | p50 | p95 | n (errors) |
|---|---|---|---|
| Rhea search (1 call) | 0.55 s | 0.77 s | 30 (0) |
| UniProtKB search (1 call) | 0.96 s | 1.37 s | 30 (0) |
| PubChem (exact ∥ word CIDs → properties → synonyms) | 2.97 s | 5.77 s | 30 (0) |
| ChEBI via EBI OLS4 (search + 8 parallel term fetches) | 7.25 s | 16.5 s | 29 (1 dropped connection) |

These are dominated by the remote services and by distance from them;
LabNexus contributes nothing to them. ChEBI's per-hit term fetch is the
largest single cost.

## Findings

1. **Connection-pool deadlock under concurrency — fixed.**
   `UserSessionTrackingMiddleware.dispatch` (`web/middleware/user_session_tracking.py`)
   awaits a *second* pooled connection after `call_next()`, while the request's
   own session — opened by `get_db_session`, holding the reverify
   `SELECT … FOR UPDATE` transaction — is only committed and released *after*
   the response is sent. Once a worker has ≥ 15 requests in flight (pool 5 +
   overflow 10), every connection is held "idle in transaction" by a request
   that is waiting for another connection; nothing proceeds until SQLAlchemy's
   30 s pool timeout, which surfaces as HTTP 500. Observed at 100 users: 45/45
   connections idle in transaction, api CPU 0.17 cores, 2.4 req/s, 36 % errors;
   intermittently at 25 users. Detaching the visit write (experiment file)
   removes it entirely. **Fix:** the middleware now schedules the visit write as
   a detached task and returns at once; writes are coalesced per user and capped
   at `MAX_PENDING_VISIT_WRITES = 4` per worker (below the pool size), so
   telemetry can never take every connection. Regression tests:
   `tests/test_user_session_tracking_middleware.py`.
2. **Read-after-write race (bug, same root cause) — still open.** Because `get_db_session`
   commits in its `finally` after the response has been sent, a client that
   acts immediately on a response can miss the row it just created: 16 of 40
   back-to-back `POST /api/workspace/createblank` → upload pairs returned 404
   on one keep-alive connection. The same timing makes a user's first two
   `/api` requests collide on `ix_captcha_verification_user_id` (HTTP 500)
   when the reverify row does not exist yet. It also means write-path latencies
   above exclude the commit.
3. **Revision poll 404s on a never-opened document.** `GET …/revision`
   returns 404 "No EnzymeML document for file" until the document has been
   loaded once (the UI always loads first, so harmless in practice).
4. **The Magellan fixture `sparkcontrol_megellan_highthroughput.xlsx` is a
   Magellan export**, not SparkControl (sniffer: strong, `<>` grid marker);
   parsing it as SparkControl fails with HTTP 500.

## Caveats

* The fixed image was built from `master` @ `5b48928` plus the fix; re-run
  `run_all.sh` on the exact submitted release image before submission.
* Saturated throughput still swings ≈ 2× between levels with spare CPU at the
  low points. Candidates: the per-request reverify `SELECT … FOR UPDATE` and
  connection hold time until the post-response commit (Finding 2). Not
  investigated further.
* Load client and production stack share the host; dedicated-client numbers
  will be somewhat better. No TLS/proxy hop in the measured path.
* Cold start excludes image build. To add it: `docker compose build --no-cache api`
  and `docker compose run --rm ui` timed separately (CPU-heavy; avoid on a
  live host).

## Reproduce

```bash
git submodule update --init vendor/labnexus_plate_parsers
docker build --target prod -t labnexus_server:bench .      # or measure :latest
scripts/bench/run_all.sh scripts/bench/results/$(date +%F) bench
```

`run_all.sh` brings up the isolated `labnexus-bench` stack, runs every step in
the order used here (setup with CAP off, then production reverify on), prints
the summary, and removes the stack and its volume on exit. `BENCH_ONTOLOGY=0`
skips the public-service timings; `BENCH_LEVELS` / `BENCH_DURATION` tune the
load sweep.
