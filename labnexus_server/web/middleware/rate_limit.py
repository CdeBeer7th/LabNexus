"""In-memory per-IP rate limiting for unauthenticated endpoints.

This provides a coarse abuse-mitigation layer for routes that cannot rely on
the authenticated, DB-backed CAPTCHA re-verification in ``reverify.py`` (which
keys off ``current_active_user``). The pre-registration email check is the main
consumer: it is unauthenticated and triggers an outbound SMTP ``RCPT`` probe, so
it must be throttled.

NOTE: state is per-process. Under multiple Gunicorn workers each worker keeps
its own counters, so the effective limit is roughly multiplied by the worker
count. This is acceptable as a coarse throttle; it is not a precise distributed
quota. Swap in a shared store (Redis) if exact global limits become necessary.
"""

import time
from collections import defaultdict, deque
from collections.abc import Awaitable, Callable
from threading import Lock

from fastapi import HTTPException, Request

from labnexus_server.web.middleware.geoip import get_client_ip

# Sweep empty buckets every N checks to bound memory against many distinct IPs.
_GC_INTERVAL = 1024


class SlidingWindowRateLimiter:
    """Thread-safe in-memory sliding-window rate limiter keyed by client IP."""

    def __init__(self, max_requests: int, window_seconds: float) -> None:
        self.max_requests = max_requests
        self.window_seconds = window_seconds
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = Lock()
        self._checks_since_gc = 0

    def check(self, key: str) -> bool:
        """Record a hit for ``key``; return True if it is within the limit."""
        now = time.monotonic()
        cutoff = now - self.window_seconds
        with self._lock:
            hits = self._hits[key]
            while hits and hits[0] <= cutoff:
                hits.popleft()

            self._maybe_gc(cutoff)

            if len(hits) >= self.max_requests:
                # Keep the empty-bucket invariant tidy when rejecting.
                if not hits:
                    self._hits.pop(key, None)
                return False

            hits.append(now)
            return True

    def _maybe_gc(self, cutoff: float) -> None:
        """Drop buckets whose newest hit has aged out. Caller holds the lock."""
        self._checks_since_gc += 1
        if self._checks_since_gc < _GC_INTERVAL:
            return
        self._checks_since_gc = 0
        stale = [k for k, h in self._hits.items() if not h or h[-1] <= cutoff]
        for k in stale:
            self._hits.pop(k, None)


def rate_limit_by_ip(
    limiter: SlidingWindowRateLimiter,
) -> Callable[[Request], Awaitable[None]]:
    """Build a FastAPI dependency that enforces ``limiter`` per client IP."""

    async def _dependency(request: Request) -> None:
        if not limiter.check(get_client_ip(request)):
            raise HTTPException(
                status_code=429,
                detail="Too many requests. Please try again later.",
            )

    return _dependency
