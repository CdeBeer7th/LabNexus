"""Brute-force protection on the login routes (security review finding #4).

The pentest fired twenty wrong passwords at /auth/cookie/login: all twenty came
back 400 with no delay, no lockout and no CAPTCHA, and the correct password
worked immediately afterwards. These tests pin the throttle that closes that,
on both the stock routers and the app's own MFA-aware /auth/login.
"""

from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi_users.password import PasswordHelper
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.models.users import User
from labnexus_server.settings import settings
from labnexus_server.web.middleware.login_throttle import (
    LoginThrottle,
    account_login_throttle,
    clear_all,
    ip_login_throttle,
)

GOOD_PASSWORD = "Tr0ut-Meadow-Quilt"


@pytest.fixture(autouse=True)
def _clean_throttles():
    """The throttles are process-wide singletons; isolate each test."""
    clear_all()
    yield
    clear_all()


async def _make_login_user(dbsession: AsyncSession) -> User:
    user = User(
        id=uuid4(),
        email=f"login-{uuid4()}@test.com",
        hashed_password=PasswordHelper().hash(GOOD_PASSWORD),
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    dbsession.add(user)
    await dbsession.flush()
    return user


# ---------------------------------------------------------------------------
# LoginThrottle — the counting and backoff rules
# ---------------------------------------------------------------------------


def _throttle(**overrides) -> LoginThrottle:
    kwargs = dict(
        max_failures=3,
        window_seconds=900.0,
        base_lockout_seconds=60.0,
        max_lockout_seconds=240.0,
    )
    kwargs.update(overrides)
    return LoginThrottle(**kwargs)


def test_failures_below_the_threshold_do_not_lock() -> None:
    throttle = _throttle()
    for _ in range(2):
        assert throttle.record_failure("ip:1.2.3.4") == 0
    assert throttle.retry_after("ip:1.2.3.4") == 0


def test_threshold_failure_locks_out() -> None:
    throttle = _throttle()
    for _ in range(2):
        throttle.record_failure("ip:1.2.3.4")
    assert throttle.record_failure("ip:1.2.3.4") == 60
    assert throttle.retry_after("ip:1.2.3.4") > 0


def test_lockout_is_per_key() -> None:
    """One account's lockout must not spill onto another key."""
    throttle = _throttle()
    for _ in range(3):
        throttle.record_failure("account:victim@test.com")
    assert throttle.retry_after("account:victim@test.com") > 0
    assert throttle.retry_after("account:bystander@test.com") == 0
    assert throttle.retry_after("ip:1.2.3.4") == 0


def test_backoff_doubles_on_each_further_burst() -> None:
    throttle = _throttle()
    seen = []
    for _ in range(4):
        for _ in range(2):
            throttle.record_failure("ip:1.2.3.4")
        seen.append(throttle.record_failure("ip:1.2.3.4"))
    # 60, 120, 240, then capped at max_lockout_seconds.
    assert seen == [60, 120, 240, 240]


def test_success_clears_the_history() -> None:
    """A legitimate user's own successful logins must not accumulate."""
    throttle = _throttle()
    for _ in range(2):
        throttle.record_failure("account:me@test.com")
    throttle.reset("account:me@test.com")
    for _ in range(2):
        assert throttle.record_failure("account:me@test.com") == 0
    assert throttle.retry_after("account:me@test.com") == 0


def test_reaching_the_threshold_needs_a_fresh_burst() -> None:
    """After a lockout the counter restarts, rather than one late miss re-locking."""
    throttle = _throttle()
    for _ in range(3):
        throttle.record_failure("ip:1.2.3.4")
    assert throttle.record_failure("ip:1.2.3.4") == 0


# ---------------------------------------------------------------------------
# HTTP — /auth/login (the app's MFA-aware password route)
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_repeated_wrong_passwords_get_locked_out(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    """The pentest's loop, against the route the UI actually uses."""
    user = await _make_login_user(dbsession)

    statuses = []
    for i in range(settings.login_max_failures + 3):
        response = await client.post(
            "/auth/login",
            json={"email": user.email, "password": f"wrong{i}"},
        )
        statuses.append(response.status_code)

    assert (
        statuses[: settings.login_max_failures] == [400] * settings.login_max_failures
    )
    assert 429 in statuses, statuses
    assert statuses[-1] == 429


@pytest.mark.anyio
async def test_lockout_response_carries_retry_after(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    user = await _make_login_user(dbsession)
    for i in range(settings.login_max_failures):
        await client.post(
            "/auth/login", json={"email": user.email, "password": f"wrong{i}"}
        )

    response = await client.post(
        "/auth/login", json={"email": user.email, "password": "wrong-again"}
    )
    assert response.status_code == 429
    assert int(response.headers["Retry-After"]) > 0


@pytest.mark.anyio
async def test_correct_password_is_refused_while_locked_out(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    """The pentest's damning detail: the right password worked straight after."""
    user = await _make_login_user(dbsession)
    for i in range(settings.login_max_failures):
        await client.post(
            "/auth/login", json={"email": user.email, "password": f"wrong{i}"}
        )

    response = await client.post(
        "/auth/login", json={"email": user.email, "password": GOOD_PASSWORD}
    )
    assert response.status_code == 429


@pytest.mark.anyio
async def test_a_successful_login_clears_the_counter(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    """Someone who mistypes, succeeds, then mistypes again must not be locked."""
    user = await _make_login_user(dbsession)

    for i in range(settings.login_max_failures - 1):
        await client.post(
            "/auth/login", json={"email": user.email, "password": f"wrong{i}"}
        )

    ok = await client.post(
        "/auth/login", json={"email": user.email, "password": GOOD_PASSWORD}
    )
    assert ok.status_code == 200

    again = await client.post(
        "/auth/login", json={"email": user.email, "password": "wrong-again"}
    )
    assert again.status_code == 400


@pytest.mark.anyio
async def test_unknown_accounts_are_throttled_too(
    fastapi_app: FastAPI,
    client: AsyncClient,
) -> None:
    """Otherwise an attacker enumerates and guesses freely from one host."""
    statuses = []
    for i in range(settings.login_max_failures + 2):
        response = await client.post(
            "/auth/login",
            json={"email": f"nobody-{uuid4()}@test.com", "password": f"wrong{i}"},
        )
        statuses.append(response.status_code)
    assert statuses[-1] == 429


# ---------------------------------------------------------------------------
# HTTP — the stock fastapi-users login routers
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_stock_cookie_login_is_throttled(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    """The exact endpoint the report hammered twenty times."""
    user = await _make_login_user(dbsession)

    statuses = []
    for i in range(settings.login_max_failures + 3):
        response = await client.post(
            "/auth/cookie/login",
            data={"username": user.email, "password": f"wrong{i}"},
        )
        statuses.append(response.status_code)

    assert statuses[0] == 400
    assert statuses[-1] == 429
    assert statuses.count(400) <= settings.login_max_failures


@pytest.mark.anyio
async def test_stock_cookie_login_still_accepts_valid_credentials(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    """The throttle dependency reads the form body; the endpoint must still parse it."""
    user = await _make_login_user(dbsession)
    response = await client.post(
        "/auth/cookie/login",
        data={"username": user.email, "password": GOOD_PASSWORD},
    )
    assert response.status_code == 204
    assert "fastapiusersauth" in response.cookies


@pytest.mark.anyio
async def test_stock_jwt_login_is_throttled(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    user = await _make_login_user(dbsession)
    statuses = []
    for i in range(settings.login_max_failures + 3):
        response = await client.post(
            "/auth/jwt/login",
            data={"username": user.email, "password": f"wrong{i}"},
        )
        statuses.append(response.status_code)
    assert statuses[-1] == 429


# ---------------------------------------------------------------------------
# HTTP — the second factor
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_mfa_challenge_is_throttled(
    fastapi_app: FastAPI,
    client: AsyncClient,
) -> None:
    """Six-digit codes with unlimited guesses would undo the second factor."""
    statuses = []
    for _ in range(settings.mfa_max_failures + 2):
        response = await client.post(
            "/auth/mfa/challenge",
            json={
                "challenge_token": "not-a-real-token",
                "method": "totp",
                "code": "000000",
            },
        )
        statuses.append(response.status_code)

    assert statuses[0] == 401
    assert statuses[-1] == 429


# ---------------------------------------------------------------------------
# The IP and account scopes are deliberately not the same policy
# ---------------------------------------------------------------------------


def test_account_lockout_is_capped_shorter_than_ip_lockout() -> None:
    """An account key is the victim's resource, not the attacker's.

    Anyone who knows an email can fail logins against it on purpose, so a long
    escalating lockout there would swap a brute-force hole for an account
    denial-of-service one.
    """
    assert (
        account_login_throttle.max_lockout_seconds
        < ip_login_throttle.max_lockout_seconds
    )


def test_account_backoff_stops_at_its_cap() -> None:
    lockouts = []
    for _ in range(8):
        for _ in range(account_login_throttle.max_failures - 1):
            account_login_throttle.record_failure("account:victim@test.com")
        lockouts.append(
            account_login_throttle.record_failure("account:victim@test.com")
        )
    assert max(lockouts) <= account_login_throttle.max_lockout_seconds
    assert lockouts[-1] == account_login_throttle.max_lockout_seconds
