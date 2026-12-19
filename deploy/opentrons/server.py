"""Tiny HTTP front for ``worker.py``: one throwaway process per protocol.

``POST /simulate`` with ``{"file_name", "protocol", "labware"}`` returns the
worker's JSON, or ``{"failure": "timeout" | "crashed", "detail"}``.
``GET /health`` answers 200.

Isolation, from the outside in:

* the container has no network (``network_mode: none``), a read-only root and
  no capabilities beyond SETUID/SETGID; the API reaches it through a unix socket
  in a shared volume whose directory only root may enter;
* every job runs under a uid used by no other job, so concurrent protocols
  cannot read or signal each other, or this server;
* ``reap`` then kills whatever is left running under that uid and deletes its
  files, so nothing survives into the next job.

Only the standard library is used: this process is root, so the less the better.
"""

import itertools
import json
import os
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from socketserver import ThreadingMixIn, UnixStreamServer

LISTEN = os.environ.get("SIMULATOR_LISTEN", "unix:/run/opentrons/simulator.sock")
TIMEOUT = int(os.environ.get("SIMULATOR_TIMEOUT", "60"))
CONCURRENCY = int(os.environ.get("SIMULATOR_CONCURRENCY", "2"))
MAX_REQUEST = 32 * 1024**2
MAX_RESULT = 32 * 1024**2
WORKER = Path(__file__).with_name("worker.py")

_slots = threading.BoundedSemaphore(CONCURRENCY)
_uids = itertools.cycle(range(20_000, 60_000))

REAP = """
import os, shutil, signal
try: os.kill(-1, signal.SIGKILL)
except ProcessLookupError: pass
for entry in os.scandir("/tmp"):
    if entry.stat(follow_symlinks=False).st_uid == os.getuid():
        if entry.is_dir(follow_symlinks=False): shutil.rmtree(entry.path, True)
        else: os.unlink(entry.path)
"""


def identity(uid: int) -> dict:
    """Popen arguments that drop the child to ``uid``, with a clean environment."""
    return {
        "user": uid,
        "group": uid,
        "extra_groups": [],
        "cwd": "/tmp",  # noqa: S108 - the container's private tmpfs
        "env": {
            "PATH": os.environ.get("PATH", ""),
            "SIMULATOR_TIMEOUT": str(TIMEOUT),
            "OPENBLAS_NUM_THREADS": "1",
        },
    }


def reap(uid: int) -> None:
    """Kill every process of ``uid`` and delete its files."""
    subprocess.run(  # noqa: S603
        [sys.executable, "-I", "-c", REAP],
        **identity(uid),
        stderr=subprocess.DEVNULL,
        timeout=10,
        check=False,
    )


def run_job(job: bytes) -> bytes:
    """Run one worker; returns the JSON response body."""
    uid = next(_uids)
    process = subprocess.Popen(  # noqa: S603
        [sys.executable, "-I", str(WORKER)],
        **identity(uid),
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.DEVNULL,
    )
    timed_out = threading.Event()

    def expire() -> None:
        timed_out.set()
        reap(uid)

    timer = threading.Timer(TIMEOUT, expire)
    timer.start()
    try:
        try:
            process.stdin.write(job)
            process.stdin.close()
        except BrokenPipeError:
            pass
        output = process.stdout.read(MAX_RESULT + 1)
    finally:
        timer.cancel()
        reap(uid)
        process.stdout.close()
        code = process.wait()
    if timed_out.is_set():
        detail = f"the simulation did not finish within {TIMEOUT} s"
        return json.dumps({"failure": "timeout", "detail": detail}).encode()
    try:
        if len(output) > MAX_RESULT:
            raise ValueError
        json.loads(output)
    except ValueError:
        detail = f"the simulation process ended unexpectedly (exit code {code})"
        return json.dumps({"failure": "crashed", "detail": detail}).encode()
    return output


class Handler(BaseHTTPRequestHandler):
    """Two routes, JSON in and out."""

    def _reply(self, status: int, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        ok = self.path == "/health"
        self._reply(200 if ok else 404, b'{"status":"ok"}' if ok else b"{}")

    def do_POST(self) -> None:
        length = int(self.headers.get("Content-Length") or 0)
        if self.path != "/simulate" or not 0 < length <= MAX_REQUEST:
            self._reply(404 if self.path != "/simulate" else 413, b"{}")
            return
        job = self.rfile.read(length)
        if not _slots.acquire(timeout=TIMEOUT / 2):
            self._reply(503, b'{"failure":"busy"}')
            return
        try:
            self._reply(200, run_job(job))
        finally:
            _slots.release()

    def address_string(self) -> str:
        return "api"  # a unix socket peer has no address


class UnixServer(ThreadingMixIn, UnixStreamServer):
    """``ThreadingHTTPServer`` on a unix socket."""

    daemon_threads = True


def main() -> None:
    """Bind and serve."""
    if os.geteuid() != 0:
        sys.exit("must start as root, to give every protocol its own uid")
    scheme, _, target = LISTEN.partition(":")
    if scheme == "unix":
        path = Path(target)
        path.parent.chmod(0o700)
        path.unlink(missing_ok=True)
        server = UnixServer(str(path), Handler)
    else:
        host, _, port = target.rpartition(":")
        server = ThreadingHTTPServer((host, int(port)), Handler)
    print(f"opentrons simulator listening on {LISTEN}", flush=True)  # noqa: T201
    server.serve_forever()


if __name__ == "__main__":
    main()
