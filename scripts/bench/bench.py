# /// script
# requires-python = ">=3.12"
# dependencies = ["httpx>=0.27,<1"]
# ///
"""Runtime benchmark for a LabNexus api, run against the isolated bench stack.

  uv run --script scripts/bench/bench.py setup    STATE --users 100
  uv run --script scripts/bench/bench.py prime    STATE x
  uv run --script scripts/bench/bench.py latency  STATE OUT.json
  uv run --script scripts/bench/bench.py parse    STATE OUT.json
  uv run --script scripts/bench/bench.py load     STATE OUT.json --levels 1,10,25,50,100 --duration 30
  uv run --script scripts/bench/bench.py memory   OUT.json          # one idle snapshot
  uv run --script scripts/bench/bench.py ontology OUT.json

`setup` must run while the api has CAP disabled (scripted logins carry no
proof-of-work token); everything after it is meant to run with BENCH_CAP=true so
each /api request pays production's reverify cost (row lock + geoip lookup).
Run from the repository root (fixtures are read from files/).
"""

from __future__ import annotations

import argparse
import asyncio
import copy
import json
import os
import random
import statistics
import subprocess
import threading
import time
from pathlib import Path

import httpx

BASE = os.environ.get("BENCH_BASE", "http://127.0.0.1:18000")
API_CONTAINER = os.environ.get("BENCH_API_CONTAINER", "labnexus-bench-api-1")
ADMIN = ("bench-admin@example.org", "Kinetic-Vortex-7319!")
USER_PW = "Kinetic-Vortex-7319!"

# fixture -> labnexus_plate_parsers.SpectrometerModel value (what the upload form accepts)
PLATE_FIXTURES = [
    ("files/readers/sample_spectrostar_nano.xlsx", "BMG Labtech SPECTROStar Nano"),
    ("files/readers/megellan/SLA01P01_OD.xlsx", "Tecan Magellan"),
    ("files/readers/miltiskan_skyhigh/Multiskan Sky.xlsx", "ThermoFischer Multiskan SkyHigh"),
    ("files/readers/tecan_spark/NAD1.xlsx", "Tecan Spark"),
    ("files/readers/multiskan_spectrum_1500.txt", "ThermoFischer Multiskan Spectrum 1500"),
    ("files/readers/BioTek_Epoch2.xlsx", "Agilent Biotek Epoch 2"),
    ("files/readers/megellan/sparkcontrol_megellan_highthroughput.xlsx", "Tecan Magellan"),  # sniffs as Magellan despite its name
    ("files/readers/spectra_max_190.txt", "Molecular Devices SpectraMax 190"),
]


def pct(xs: list[float]) -> dict:
    if not xs:
        return {"n": 0}
    s = sorted(xs)
    q = statistics.quantiles(s, n=100, method="inclusive") if len(s) > 1 else [s[0]] * 99
    return {
        "n": len(s),
        "mean_ms": round(statistics.fmean(s), 2),
        "p50_ms": round(statistics.median(s), 2),
        "p95_ms": round(q[94], 2),
        "p99_ms": round(q[98], 2),
        "min_ms": round(s[0], 2),
        "max_ms": round(s[-1], 2),
    }


# ── memory ───────────────────────────────────────────────────────────────────

_MEM_PROBE = r"""
import json, os, re
def rd(p):
    try:
        with open(p) as f: return f.read()
    except Exception: return ""
procs = []
for pid in os.listdir("/proc"):
    if not pid.isdigit(): continue
    st = rd(f"/proc/{pid}/status")
    if not st: continue
    g = lambda k: int(m.group(1)) if (m := re.search(rf"^{k}:\s+(\d+)", st, re.M)) else 0
    pss = 0
    for line in rd(f"/proc/{pid}/smaps_rollup").splitlines():
        if line.startswith("Pss:"): pss = int(line.split()[1])
    cmd = rd(f"/proc/{pid}/cmdline").replace("\0", " ").strip()
    procs.append({"pid": int(pid), "ppid": g("PPid"), "rss_kb": g("VmRSS"), "pss_kb": pss, "cmd": cmd})
cg = rd("/sys/fs/cgroup/memory.current").strip()
cpu = [l for l in rd("/sys/fs/cgroup/cpu.stat").splitlines() if l.startswith("usage_usec")]
print(json.dumps({"procs": procs, "cgroup_bytes": int(cg) if cg else None,
                  "cpu_usec": int(cpu[0].split()[1]) if cpu else None}))
"""


def mem_snapshot() -> dict:
    out = subprocess.run(
        ["docker", "exec", API_CONTAINER, "python", "-c", _MEM_PROBE],
        capture_output=True, text=True, check=True,
    ).stdout
    d = json.loads(out)
    py = [p for p in d["procs"] if "python" in p["cmd"]]
    master = next((p for p in py if p["pid"] == 1), None) or min(py, key=lambda p: p["pid"])
    workers = [p for p in py if p["ppid"] == master["pid"]]
    return {
        "t": time.time(),
        "master": {"rss_mib": master["rss_kb"] / 1024, "pss_mib": master["pss_kb"] / 1024},
        "workers": [{"pid": w["pid"], "rss_mib": w["rss_kb"] / 1024, "pss_mib": w["pss_kb"] / 1024} for w in workers],
        "container_mib": (d["cgroup_bytes"] or 0) / 2**20,
        "cpu_usec": d.get("cpu_usec"),
    }


class MemSampler(threading.Thread):
    def __init__(self, every: float = 1.0) -> None:
        super().__init__(daemon=True)
        self.every, self.samples, self._stop = every, [], threading.Event()

    def run(self) -> None:
        while not self._stop.is_set():
            try:
                self.samples.append(mem_snapshot())
            except Exception as e:  # container restarting etc.
                self.samples.append({"error": str(e)})
            self._stop.wait(self.every)

    def stop(self) -> list[dict]:
        self._stop.set()
        self.join()
        return self.samples


def summarise_mem(samples: list[dict]) -> dict:
    ok = [s for s in samples if "workers" in s]
    if not ok:
        return {}
    w_rss = [w["rss_mib"] for s in ok for w in s["workers"]]
    w_pss = [w["pss_mib"] for s in ok for w in s["workers"]]
    cpu = [s for s in ok if s.get("cpu_usec")]
    cores = (
        (cpu[-1]["cpu_usec"] - cpu[0]["cpu_usec"]) / 1e6 / (cpu[-1]["t"] - cpu[0]["t"])
        if len(cpu) > 1 else None
    )
    return {
        "api_cpu_cores_mean": round(cores, 2) if cores is not None else None,
        "samples": len(ok),
        "workers": len(ok[-1]["workers"]),
        "worker_rss_mib_mean": round(statistics.fmean(w_rss), 1),
        "worker_rss_mib_max": round(max(w_rss), 1),
        "worker_pss_mib_mean": round(statistics.fmean(w_pss), 1),
        "worker_pss_mib_max": round(max(w_pss), 1),
        "master_rss_mib": round(ok[-1]["master"]["rss_mib"], 1),
        "container_mib_max": round(max(s["container_mib"] for s in ok), 1),
    }


# ── helpers ──────────────────────────────────────────────────────────────────


async def login(c: httpx.AsyncClient, email: str, pw: str) -> str:
    r = await c.post("/auth/jwt/login", data={"username": email, "password": pw})
    r.raise_for_status()
    return r.json()["access_token"]


def auth(tok: str) -> dict:
    return {"Authorization": f"Bearer {tok}"}


async def files_in(c: httpx.AsyncClient, tok: str) -> dict[str, str]:
    r = await c.get("/api/workspaces/", headers=auth(tok))
    r.raise_for_status()
    return {f["file_name"]: f["id"] for w in r.json() for f in w["files"]}


def abts_scaled(factor: int) -> dict:
    doc = json.loads(Path("files/notebooks/v2/data/abts_reaction.json").read_text())
    base = doc["measurements"]
    out = []
    for k in range(factor):
        for m in base:
            m2 = copy.deepcopy(m)
            m2["id"] = f"{m['id']}_r{k}"
            m2["name"] = f"{m.get('name', m['id'])} rep{k}"
            out.append(m2)
    doc["measurements"] = out
    doc["name"] = f"ABTS x{factor}"
    return doc


# ── setup ────────────────────────────────────────────────────────────────────


async def cmd_setup(state_path: Path, n_users: int) -> None:
    async with httpx.AsyncClient(base_url=BASE, timeout=120) as c:
        admin = await login(c, *ADMIN)
        ws = (await c.post("/api/workspace/createblank", json={"name": "bench-docs"}, headers=auth(admin))).json()["id"]
        # get_db_session commits *after* the response is sent, so an immediate
        # follow-up can 404 on the row it just created (read-after-write race).
        await asyncio.sleep(0.5)

        # Document-size gradient, all in the admin's workspace.
        eth = json.loads(Path("files/notebooks/v2/ethanol_degradation.jsonld").read_text())
        abts = json.loads(Path("files/notebooks/v2/data/abts_reaction.json").read_text())
        for name, body in [("ethanol.json", eth), ("abts.json", abts), ("abts_x10.json", abts_scaled(10))]:
            r = await c.post(
                "/api/files/upload/enzymeml-json2",
                params={"workspace_id": ws, "filename": name},
                json=body, headers=auth(admin),
            )
            r.raise_for_status()
        with open("files/omex/Model_4.omex", "rb") as fh:
            r = await c.post(
                "/api/files/upload/omex", params={"workspace_id": ws},
                files={"file": ("Model_4.omex", fh, "application/octet-stream")}, headers=auth(admin),
            )
            r.raise_for_status()
        await asyncio.sleep(1.0)
        docs = await files_in(c, admin)
        assert len(docs) == 4, docs

        users = []
        sem = asyncio.Semaphore(8)

        async def mk(i: int) -> None:
            async with sem:
                email = f"loaduser{i:03d}@example.org"
                r = await c.post("/auth/register", json={"email": email, "password": USER_PW})
                r.raise_for_status()
                uid = r.json()["id"]
                (await c.post(f"/api/admin/users/{uid}/verify", headers=auth(admin))).raise_for_status()
                await asyncio.sleep(0.5)
                tok = await login(c, email, USER_PW)
                uws = (await c.post("/api/workspace/createblank", json={"name": f"ws{i}"}, headers=auth(tok))).json()["id"]
                for _ in range(30):  # 404 until the workspace commit lands (read-after-write note above)
                    await asyncio.sleep(0.5)
                    r = await c.post(
                        "/api/files/upload/enzymeml-json2",
                        params={"workspace_id": uws, "filename": "abts.json"},
                        json=abts, headers=auth(tok),
                    )
                    if r.status_code != 404:
                        break
                r.raise_for_status()
                for _ in range(50):  # wait out the post-response commit
                    f = await files_in(c, tok)
                    if "abts.json" in f:
                        break
                    await asyncio.sleep(0.2)
                users.append({"email": email, "token": tok, "workspace": uws, "doc": f["abts.json"]})

        await asyncio.gather(*(mk(i) for i in range(n_users)))
        users.sort(key=lambda u: u["email"])
        state = {"admin_token": admin, "admin_workspace": ws, "docs": docs, "users": users}
        state_path.write_text(json.dumps(state, indent=2))
        print(f"setup: {len(users)} users, docs={list(docs)}")


# ── single-client latency ────────────────────────────────────────────────────


async def timed(c: httpx.AsyncClient, method: str, url: str, **kw) -> tuple[float, httpx.Response]:
    t = time.perf_counter()
    r = await c.request(method, url, **kw)
    return (time.perf_counter() - t) * 1000, r


async def cmd_latency(state: dict, out: Path, n: int = 200, warm: int = 20) -> None:
    res: dict = {"n": n, "warmup": warm, "ops": {}}
    tok = state["admin_token"]
    async with httpx.AsyncClient(base_url=BASE, timeout=120) as c:
        targets = [("health", "GET", "/health", {})]
        targets.append(("workspace list", "GET", "/api/workspaces/", {"headers": auth(tok)}))
        for name, fid in state["docs"].items():
            targets.append((f"document load: {name}", "GET", f"/api/enzymeml/{fid}/document", {"headers": auth(tok)}))
        targets.append(("revision poll", "GET", f"/api/enzymeml/{state['docs']['abts.json']}/revision", {"headers": auth(tok)}))
        for label, m, url, kw in targets:
            for _ in range(warm):
                (await c.request(m, url, **kw)).raise_for_status()
            xs, size = [], 0
            for _ in range(n):
                ms, r = await timed(c, m, url, **kw)
                r.raise_for_status()
                xs.append(ms)
                size = len(r.content)
            res["ops"][label] = {**pct(xs), "response_bytes": size}
            print(label, res["ops"][label], flush=True)
    out.write_text(json.dumps(res, indent=2))


# ── plate-reader parse ───────────────────────────────────────────────────────


async def cmd_parse(state: dict, out: Path, n: int = 20, warm: int = 3) -> None:
    tok, ws = state["admin_token"], state["admin_workspace"]
    res = []
    async with httpx.AsyncClient(base_url=BASE, timeout=300) as c:
        for path, model in PLATE_FIXTURES:
            data = Path(path).read_bytes()
            name = Path(path).name

            async def up() -> tuple[float, httpx.Response]:
                return await timed(
                    c, "POST", "/api/files/spectrometer/upload",
                    params={"workspace_id": ws}, data={"model": model},
                    files={"file": (name, data, "application/octet-stream")}, headers=auth(tok),
                )

            ms, r = await up()
            if r.status_code != 200:
                res.append({"file": name, "model": model, "bytes": len(data), "error": f"{r.status_code} {r.text[:200]}"})
                print(res[-1], flush=True)
                continue
            for _ in range(warm - 1):
                await up()
            xs = []
            for _ in range(n):
                ms, r = await up()
                r.raise_for_status()
                xs.append(ms)
            res.append({"file": name, "model": model, "bytes": len(data), "response_bytes": len(r.content), **pct(xs)})
            print(res[-1], flush=True)
    out.write_text(json.dumps(res, indent=2))


# ── concurrent load ──────────────────────────────────────────────────────────

# A canvas session: mostly re-reading the open document and the 5 s revision
# poll, with the workspace list from navigation.
MIX = [("document load", 0.5), ("revision poll", 0.3), ("workspace list", 0.2)]


DB_CONTAINER = os.environ.get("BENCH_DB_CONTAINER", "labnexus-bench-db-1")
_PG_STATES = (
    "select coalesce(state,'?'), count(*) from pg_stat_activity "
    "where datname='labnexus_server' and pid<>pg_backend_pid() group by 1"
)


class PgSampler(threading.Thread):
    """Postgres connection states once a second (pool-pressure evidence)."""

    def __init__(self) -> None:
        super().__init__(daemon=True)
        self.samples: list[dict[str, int]] = []
        self._stop = threading.Event()

    def run(self) -> None:
        while not self._stop.is_set():
            out = subprocess.run(
                ["docker", "exec", DB_CONTAINER, "psql", "-U", "labnexus_server", "-At", "-F", "=", "-c", _PG_STATES],
                capture_output=True, text=True,
            ).stdout
            self.samples.append({k: int(v) for k, v in (ln.split("=") for ln in out.splitlines() if "=" in ln) if v.isdigit()})
            self._stop.wait(1.0)

    def stop(self) -> dict:
        self._stop.set()
        self.join()
        tot = [sum(s.values()) for s in self.samples] or [0]
        iit = [s.get("idle in transaction", 0) for s in self.samples] or [0]
        return {"connections_max": max(tot), "connections_mean": round(statistics.fmean(tot), 1),
                "idle_in_transaction_max": max(iit)}


async def run_level(state: dict, conc: int, duration: float) -> dict:
    users = state["users"][:conc]
    lat: dict[str, list[float]] = {k: [] for k, _ in MIX}
    errors: dict[str, int] = {}
    error_samples: dict[str, str] = {}
    reconnects = 0
    names, weights = zip(*MIX)
    limits = httpx.Limits(max_connections=conc + 4, max_keepalive_connections=conc + 4)
    async with httpx.AsyncClient(base_url=BASE, timeout=60, limits=limits) as c:
        stop_at = time.perf_counter() + duration

        async def user_loop(u: dict) -> None:
            nonlocal reconnects
            rnd = random.Random(u["email"])
            h = auth(u["token"])
            urls = {
                "document load": f"/api/enzymeml/{u['doc']}/document",
                "revision poll": f"/api/enzymeml/{u['doc']}/revision",
                "workspace list": "/api/workspaces/",
            }
            while time.perf_counter() < stop_at:
                op = rnd.choices(names, weights)[0]
                try:
                    try:
                        ms, r = await timed(c, "GET", urls[op], headers=h)
                    except httpx.RemoteProtocolError:
                        # A pooled keep-alive socket the server had already
                        # closed; browsers retry these transparently, so do we.
                        reconnects += 1
                        ms, r = await timed(c, "GET", urls[op], headers=h)
                    if r.status_code == 200:
                        lat[op].append(ms)
                    else:
                        key = f"{op}: HTTP {r.status_code}"
                        errors[key] = errors.get(key, 0) + 1
                        error_samples.setdefault(key, r.text[:300])
                except Exception as e:
                    key = f"{op}: {type(e).__name__}"
                    errors[key] = errors.get(key, 0) + 1
                    error_samples.setdefault(key, str(e)[:300])

        t0 = time.perf_counter()
        await asyncio.gather(*(user_loop(u) for u in users))
        elapsed = time.perf_counter() - t0
    done = sum(len(v) for v in lat.values())
    alls = [x for v in lat.values() for x in v]
    n_err = sum(errors.values())
    return {
        "concurrency": conc,
        "duration_s": round(elapsed, 2),
        "requests_ok": done,
        "requests_failed": n_err,
        "error_rate": round(n_err / max(1, done + n_err), 4),
        "keepalive_retries": reconnects,
        "errors": errors,
        "error_samples": error_samples,
        "throughput_rps": round(done / elapsed, 1),
        "all": pct(alls),
        "per_op": {k: pct(v) for k, v in lat.items()},
    }


async def cmd_load(state: dict, out: Path, levels: list[int], duration: float) -> None:
    res = {"mix": MIX, "duration_s": duration, "levels": []}
    for conc in levels:
        await run_level(state, conc, 3)  # warm the pool
        sampler, pg = MemSampler(1.0), PgSampler()
        sampler.start()
        pg.start()
        lvl = await run_level(state, conc, duration)
        lvl["memory"] = summarise_mem(sampler.stop())
        lvl["postgres"] = pg.stop()
        res["levels"].append(lvl)
        print(json.dumps({k: lvl[k] for k in ("concurrency", "throughput_rps", "error_rate", "errors", "keepalive_retries")}),
              lvl["all"].get("p50_ms"), lvl["all"].get("p95_ms"), lvl["postgres"],
              "cpu", lvl["memory"].get("api_cpu_cores_mean"), flush=True)
        out.write_text(json.dumps(res, indent=2))
        await asyncio.sleep(10)


# ── ontology search (browser -> public APIs, as the UI does it) ──────────────

UA = {"User-Agent": "labnexus-bench/1.0 (performance measurement)"}
PAGE = 8


async def chebi(c: httpx.AsyncClient, q: str) -> int:
    r = await c.get("https://www.ebi.ac.uk/ols4/api/search", params={"q": q, "ontology": "chebi", "rows": PAGE, "start": 0})
    r.raise_for_status()
    docs = r.json()["response"]["docs"]
    await asyncio.gather(*(
        c.get("https://www.ebi.ac.uk/ols4/api/ontologies/chebi/terms", params={"iri": d["iri"]}) for d in docs
    ))
    return len(docs)


async def uniprot(c: httpx.AsyncClient, q: str) -> int:
    r = await c.get("https://rest.uniprot.org/uniprotkb/search", params={
        "query": q, "format": "json", "size": PAGE,
        "fields": "id,gene_names,organism_name,protein_name,sequence,ec"})
    r.raise_for_status()
    return len(r.json()["results"])


async def pubchem(c: httpx.AsyncClient, q: str) -> int:
    base = "https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound"
    ex, wd = await asyncio.gather(
        c.get(f"{base}/name/{q}/cids/JSON"), c.get(f"{base}/name/{q}/cids/JSON", params={"name_type": "word"})
    )
    cids = (ex.json().get("IdentifierList", {}).get("CID", []) if ex.status_code == 200 else [])
    cids += [x for x in (wd.json().get("IdentifierList", {}).get("CID", []) if wd.status_code == 200 else []) if x not in cids]
    page = ",".join(map(str, cids[:PAGE]))
    if not page:
        return 0
    (await c.get(f"{base}/cid/{page}/property/IUPACName,ConnectivitySMILES,InChI,InChIKey/JSON")).raise_for_status()
    (await c.get(f"{base}/cid/{page}/synonyms/JSON")).raise_for_status()
    return min(len(cids), PAGE)


async def rhea(c: httpx.AsyncClient, q: str) -> int:
    r = await c.get("https://www.rhea-db.org/rhea", params={"query": q, "format": "json", "limit": PAGE, "offset": 0})
    r.raise_for_status()
    return len(r.json().get("results", []))


ONTO = [
    ("ChEBI via OLS4 (search + 8 term fetches)", chebi, ["glucose", "NADH", "ethanol"]),
    ("PubChem (exact||word CIDs -> properties -> synonyms)", pubchem, ["glucose", "NADH", "ethanol"]),
    ("UniProtKB search", uniprot, ["alcohol dehydrogenase", "laccase", "beta-galactosidase"]),
    ("Rhea search", rhea, ["alcohol dehydrogenase", "laccase", "glucose"]),
]


async def cmd_ontology(out: Path, reps: int = 10) -> None:
    res = []
    async with httpx.AsyncClient(timeout=60, headers=UA, follow_redirects=True) as c:
        for label, fn, queries in ONTO:
            xs, hits, errs = [], [], 0
            for i in range(reps):
                for q in queries:
                    t = time.perf_counter()
                    try:
                        hits.append(await fn(c, q))
                        xs.append((time.perf_counter() - t) * 1000)
                    except Exception as e:
                        errs += 1
                        print(label, q, "error", e, flush=True)
                    await asyncio.sleep(1.0)  # be polite to public services
            res.append({"source": label, "queries": queries, "errors": errs, **pct(xs)})
            print(res[-1], flush=True)
    out.write_text(json.dumps(res, indent=2))


async def cmd_prime(state: dict) -> None:
    """Create each account's captcha_verification row before measuring.

    The first /api request per user inserts that row, and because the session
    commits after the response is sent, a second request that arrives first
    collides on its unique index (500). One request per user, then a pause.
    """
    async with httpx.AsyncClient(base_url=BASE, timeout=60) as c:
        toks = [state["admin_token"]] + [u["token"] for u in state["users"]]
        docs = [None] + [u["doc"] for u in state["users"]]
        for t, doc in zip(toks, docs):
            # Opening the document once materialises it (the revision poll
            # 404s on a document that has never been loaded); the UI always
            # loads before it polls.
            paths = ["/api/workspaces/"] + ([f"/api/enzymeml/{doc}/document"] if doc else [])
            for path in paths:
                for _ in range(5):
                    r = await c.get(path, headers=auth(t))
                    if r.status_code == 200:
                        break
                    await asyncio.sleep(0.5)
                else:
                    raise SystemExit(f"prime failed: {path} {r.status_code} {r.text[:200]}")
        await asyncio.sleep(1)
    print(f"primed {len(toks)} accounts")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd")
    ap.add_argument("a")  # STATE (or OUT for memory/ontology)
    ap.add_argument("b", nargs="?")
    ap.add_argument("--users", type=int, default=100)
    ap.add_argument("--levels", default="1,10,25,50,100")
    ap.add_argument("--duration", type=float, default=30)
    ap.add_argument("--reps", type=int, default=10)
    ns = ap.parse_args()
    if ns.cmd == "setup":
        asyncio.run(cmd_setup(Path(ns.a), ns.users))
    elif ns.cmd == "memory":
        Path(ns.a).write_text(json.dumps(mem_snapshot(), indent=2))
        print(Path(ns.a).read_text())
    elif ns.cmd == "ontology":
        asyncio.run(cmd_ontology(Path(ns.a), ns.reps))
    else:
        state = json.loads(Path(ns.a).read_text())
        out = Path(ns.b)
        if ns.cmd == "prime":
            asyncio.run(cmd_prime(state))
        elif ns.cmd == "latency":
            asyncio.run(cmd_latency(state, out))
        elif ns.cmd == "parse":
            asyncio.run(cmd_parse(state, out))
        elif ns.cmd == "load":
            asyncio.run(cmd_load(state, out, [int(x) for x in ns.levels.split(",")], ns.duration))


if __name__ == "__main__":
    main()
