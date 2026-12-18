"""Run blocking parse/serialise work off the event loop (pentest finding #7).

openpyxl workbooks, PyEnzyme 1/2 (libsbml, libcombine) and large pydantic
dumps are CPU-bound and hold the GIL. Called inline from an ``async def``
handler they freeze every other request on the worker for their whole
duration; ``run_blocking`` hands them to a worker thread instead, so the loop
keeps serving cheap requests (health checks, revision polls) in between.

The threads share one capacity limiter, separate from anyio's default pool
(which also runs sync dependencies). The work is CPU-bound and holds the GIL,
so running every concurrent upload at once buys no throughput: in
``scripts/bench/LOOP_BLOCK.md`` four unbounded threads delivered 35 % less
export throughput than inline, a limit of one 15 %. The limit also caps how
many parsed workbooks/documents a worker holds in memory under an upload
flood. ``settings.blocking_work_concurrency`` (default 1 per worker) sets it;
scale throughput with ``workers_count`` (processes), not with this.
"""

from collections.abc import Callable
from functools import cache, partial

import anyio.to_thread
from anyio import CapacityLimiter

from labnexus_server.settings import settings


@cache
def _get_limiter() -> CapacityLimiter:
    # Created on first use, from inside a running event loop.
    return CapacityLimiter(max(1, settings.blocking_work_concurrency))


async def run_blocking[**P, T](
    func: Callable[P, T], *args: P.args, **kwargs: P.kwargs
) -> T:
    """Await ``func(*args, **kwargs)`` on a worker thread.

    Exceptions (including ``HTTPException``) propagate unchanged.
    """
    return await anyio.to_thread.run_sync(
        partial(func, *args, **kwargs), limiter=_get_limiter()
    )
