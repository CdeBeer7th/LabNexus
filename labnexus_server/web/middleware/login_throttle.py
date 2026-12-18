"""Brute-force protection for the password and MFA login routes.

Security review finding #4: `/auth/login`, `/auth/cookie/login` and
`/auth/jwt/login` were stock, unthrottled endpoints — twenty wrong passwords in
a row drew no delay, no lockout and no CAPTCHA, and the correct password
succeeded immediately afterwards. `/auth/mfa/challenge` was worse in kind: a
six-digit second factor with unlimited guesses.

This is deliberately *not* :class:`SlidingWindowRateLimiter`. That one counts
requests, which is the right shape for an expensive endpoint but the wrong one
for guessing protection: it would throttle a busy office's successful logins
just as hard as an attacker's misses. Guessing protection has to count
**failures**, reset them on success, and escalate — so that an attacker's cost
grows while a legitimate user who mistypes twice notices nothing.

Every attempt is scored against two independent keys, an IP and an account, so
neither a single host working through many accounts nor a botnet working
through one account stays under the limit.

NOTE: state is per-process, exactly like :mod:`rate_limit`. Under multiple
Gunicorn workers each worker keeps its own counters, so the effective budget is
multiplied by the worker count. That still bounds online guessing by orders of
magnitude; back it with Redis if an exact global budget is needed.
"""

from __future__ import annotations

import math
import time
import uuid
from collections import deque
from collections.abc import Iterable, Sequence
from contextvars import ContextVar
from dataclasses import dataclass, field
from threading import Lock

from fastapi import HTTPException, Request

from labnexus_server.settings import settings
from labnexus_server.web.middleware.geoip import get_client_ip

# Sweep idle buckets every N operations to bound memory against many distinct
# IPs, mirroring rate_limit._GC_INTERVAL.
_GC_INTERVAL = 1024


@dataclass
class _Bucket:
    """Failure history and current lockout for one key."""

    failures: deque[float] = field(default_factory=deque)
    locked_until: float = 0.0
    # Number of lockouts served so far; drives the exponential backoff.
    level: int = 0


class LoginThrottle:
    """Failure-counting throttle with escalating temporary lockout."""

    def __init__(
        self,
        *,
        max_failures: int,
        window_seconds: float,
        base_lockout_seconds: float,
        max_lockout_seconds: float,
    ) -> None:
        self.max_failures = max(1, max_failures)
        self.window_seconds = window_seconds
        self.base_lockout_seconds = base_lockout_seconds
        self.max_lockout_seconds = max_lockout_seconds
        self._buckets: dict[str, _Bucket] = {}
        self._lock = Lock()
        self._ops_since_gc = 0

    def retry_after(self, key: str) -> int:
        """Seconds until ``key`` may try again; 0 when it is not locked out."""
        now = time.monotonic()
        with self._lock:
            bucket = self._buckets.get(key)
            if bucket is None or bucket.locked_until <= now:
                return 0
            return max(1, math.ceil(bucket.locked_until - now))

    def record_failure(self, key: str) -> int:
        """Count a failed attempt; return the lockout imposed, else 0."""
        now = time.monotonic()
        with self._lock:
            self._maybe_gc(now)
            bucket = self._buckets.setdefault(key, _Bucket())

            cutoff = now - self.window_seconds
            while bucket.failures and bucket.failures[0] <= cutoff:
                bucket.failures.popleft()
            bucket.failures.append(now)

            if len(bucket.failures) < self.max_failures:
                return 0

            # Threshold reached: start a lockout and clear the history, so the
            # next one costs another full burst of failures rather than being
            # triggered by a single late attempt.
            bucket.failures.clear()
            bucket.level += 1
            lockout = min(
                self.base_lockout_seconds * (2 ** (bucket.level - 1)),
                self.max_lockout_seconds,
            )
            bucket.locked_until = now + lockout
            return max(1, math.ceil(lockout))

    def reset(self, key: str) -> None:
        """Forget everything about ``key`` after a successful authentication."""
        with self._lock:
            self._buckets.pop(key, None)

    def clear(self) -> None:
        """Drop all state. For tests and for an operator-initiated unlock."""
        with self._lock:
            self._buckets.clear()

    def _maybe_gc(self, now: float) -> None:
        """Drop buckets that are idle and unlocked. Caller holds the lock."""
        self._ops_since_gc += 1
        if self._ops_since_gc < _GC_INTERVAL:
            return
        self._ops_since_gc = 0
        cutoff = now - self.window_seconds
        stale = [
            k
            for k, b in self._buckets.items()
            if b.locked_until <= now and (not b.failures or b.failures[-1] <= cutoff)
        ]
        for k in stale:
            self._buckets.pop(k, None)


#: Guessing from one host: escalates hard, since the IP is the attacker's own
#: resource and locking it out costs no legitimate user anything they can avoid.
ip_login_throttle = LoginThrottle(
    max_failures=settings.login_max_failures,
    window_seconds=settings.login_failure_window,
    base_lockout_seconds=settings.login_lockout_base_seconds,
    max_lockout_seconds=settings.login_lockout_max_seconds,
)

#: Guessing against one account, from anywhere. Capped short on purpose: an
#: account key is the *victim's* resource, and anyone who knows an email address
#: can fail logins against it deliberately. A long escalating lockout here would
#: trade a brute-force hole for an account-denial-of-service one.
account_login_throttle = LoginThrottle(
    max_failures=settings.login_max_failures,
    window_seconds=settings.login_failure_window,
    base_lockout_seconds=settings.login_lockout_base_seconds,
    max_lockout_seconds=settings.login_account_lockout_max_seconds,
)

#: Second factor: /auth/mfa/challenge. Keyed by IP and by the user the
#: challenge token names, which a caller can only obtain by passing the
#: password step first — so the DoS concern above does not apply.
mfa_challenge_throttle = LoginThrottle(
    max_failures=settings.mfa_max_failures,
    window_seconds=settings.login_failure_window,
    base_lockout_seconds=settings.login_lockout_base_seconds,
    max_lockout_seconds=settings.login_lockout_max_seconds,
)

#: One throttle and the key to score against it. Attempts are judged against
#: several of these at once, each with its own policy.
Scope = tuple[LoginThrottle, str]


def password_login_scopes(
    request: Request, identifier: str | None
) -> tuple[Scope, ...]:
    """Scopes a password attempt is scored against: the client IP and account."""
    scopes: list[Scope] = [(ip_login_throttle, f"ip:{get_client_ip(request)}")]
    if identifier:
        scopes.append((account_login_throttle, f"account:{identifier.strip().lower()}"))
    return tuple(scopes)


def mfa_challenge_scopes(
    request: Request,
    user_id: uuid.UUID | str | None = None,
) -> tuple[Scope, ...]:
    """Scopes a second-factor attempt is scored against."""
    scopes: list[Scope] = [(mfa_challenge_throttle, f"ip:{get_client_ip(request)}")]
    if user_id is not None:
        scopes.append((mfa_challenge_throttle, f"user:{user_id}"))
    return tuple(scopes)


def assert_not_locked_out(scopes: Iterable[Scope]) -> None:
    """Reject the attempt with 429 if any scope is currently locked out."""
    delay = max((throttle.retry_after(key) for throttle, key in scopes), default=0)
    if delay:
        raise HTTPException(
            status_code=429,
            detail="Too many failed attempts. Please try again later.",
            headers={"Retry-After": str(delay)},
        )


def record_failure(scopes: Iterable[Scope]) -> None:
    """Score a failed attempt against every scope."""
    for throttle, key in scopes:
        throttle.record_failure(key)


def reset_failures(scopes: Iterable[Scope]) -> None:
    """Clear the failure history for every scope after a success."""
    for throttle, key in scopes:
        throttle.reset(key)


def clear_all() -> None:
    """Drop all throttle state. For tests and operator-initiated unlocks."""
    for throttle in (ip_login_throttle, account_login_throttle, mfa_challenge_throttle):
        throttle.clear()


# ---------------------------------------------------------------------------
# Bridging the stock fastapi-users login routes
#
# `get_auth_router`'s login endpoint delegates to `UserManager.authenticate`,
# which is where the outcome of an attempt is known but which receives only the
# credentials — no Request, so no client IP. The route dependency below runs
# first, resolves the scopes and parks them here for `authenticate` to score
# against. A ContextVar is the right carrier: it is set and read within one
# request's task, so concurrent logins cannot see each other's scopes.
# ---------------------------------------------------------------------------

_bound_scopes: ContextVar[tuple[Scope, ...]] = ContextVar(
    "login_throttle_scopes", default=()
)


def bound_login_scopes() -> tuple[Scope, ...]:
    """Scopes parked by :func:`throttle_password_login` for this request."""
    return _bound_scopes.get()


async def throttle_password_login(request: Request) -> None:
    """Route dependency for the stock /auth/{jwt,cookie}/login endpoints.

    Reads the username from the login form to build the account scope. Starlette
    caches the parsed form on the request, so the endpoint's own
    ``OAuth2PasswordRequestForm`` still sees the body.
    """
    identifier: str | None = None
    try:
        form = await request.form()
        raw = form.get("username")
        identifier = raw if isinstance(raw, str) else None
    except Exception:
        # A malformed body is the endpoint's problem to report; throttle on IP.
        identifier = None

    scopes = password_login_scopes(request, identifier)
    _bound_scopes.set(scopes)
    assert_not_locked_out(scopes)


def score_password_login(scopes: Sequence[Scope], *, succeeded: bool) -> None:
    """Record the outcome of an attempt against ``scopes``."""
    if not scopes:
        return
    if succeeded:
        reset_failures(scopes)
    else:
        record_failure(scopes)
