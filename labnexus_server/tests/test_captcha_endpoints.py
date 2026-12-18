"""Tests for CAPTCHA-protected endpoints and reverify routing."""

import pytest
from httpx import ASGITransport, AsyncClient

from labnexus_server.settings import settings
from labnexus_server.web.api.users import views as user_views
from labnexus_server.web.middleware.captcha import CaptchaASGIMiddleware


@pytest.mark.anyio
async def test_email_verify_allowed_when_captcha_disabled(
    client: AsyncClient,
) -> None:
    """Pre-registration email check works without cap_token when CAPTCHA is off."""
    if settings.cap_enabled:
        pytest.skip("CAPTCHA is enabled in this environment")

    response = await client.post(
        "/auth/user/email/verify",
        json={"email": "nobody@example.invalid"},
    )
    # Invalid SMTP or unavailable — generic 400, not captcha 422
    assert response.status_code in {200, 400, 503}


@pytest.mark.anyio
async def test_email_verify_not_captcha_gated_when_captcha_enabled(
    fastapi_app,  # noqa: ANN001 — pytest fixture
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Email verify is NOT captcha-gated even when the middleware is active.

    Cap tokens are single-use and the signup flow needs the single solved token
    for /auth/register, so the pre-flight email check must pass through the
    middleware without requiring (and consuming) a cap_token.
    """
    monkeypatch.setattr(settings, "cap_enabled", True)
    monkeypatch.setattr(settings, "cap_site_key", "test-site-key")
    monkeypatch.setattr(settings, "cap_secret_key", "test-secret")

    wrapped = CaptchaASGIMiddleware(fastapi_app)
    transport = ASGITransport(app=wrapped)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post(
            "/auth/user/email/verify",
            json={"email": "test@example.com"},
        )

    # Reaches the handler instead of the 422 captcha rejection. The handler
    # returns 200/400 (valid/unavailable) or 503 (mail service unconfigured).
    assert response.status_code != 422
    assert response.status_code in {200, 400, 503}


@pytest.mark.anyio
async def test_mfa_email_otp_send_requires_cap_token_when_enabled(
    fastapi_app,  # noqa: ANN001 — pytest fixture
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """/auth/mfa/email-otp/send must require a cap_token.

    It's the login flow's remaining "email a code" moment — sending the
    second-factor OTP for a challenge already backed by a correct password —
    so like /auth/forgot-password, it must be captcha-gated. The middleware
    runs before the route body is parsed, so a bogus challenge_token doesn't
    matter here.
    """
    monkeypatch.setattr(settings, "cap_enabled", True)
    monkeypatch.setattr(settings, "cap_site_key", "test-site-key")
    monkeypatch.setattr(settings, "cap_secret_key", "test-secret")

    wrapped = CaptchaASGIMiddleware(fastapi_app)
    transport = ASGITransport(app=wrapped)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post(
            "/auth/mfa/email-otp/send",
            json={"challenge_token": "bogus"},
        )

    assert response.status_code == 422
    assert response.json()["detail"] == "CAPTCHA token is required."


@pytest.mark.anyio
async def test_request_verify_token_requires_cap_token_when_enabled(
    fastapi_app,  # noqa: ANN001 — pytest fixture
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """/auth/request-verify-token must require a cap_token.

    fastapi-users' verify router emails a fresh verification link to any
    registered address — the same spam/abuse surface as
    /auth/forgot-password, and called from both the post-signup "resend
    verification" action and the login page's existing-but-unverified
    "resend verification" action.
    """
    monkeypatch.setattr(settings, "cap_enabled", True)
    monkeypatch.setattr(settings, "cap_site_key", "test-site-key")
    monkeypatch.setattr(settings, "cap_secret_key", "test-secret")

    wrapped = CaptchaASGIMiddleware(fastapi_app)
    transport = ASGITransport(app=wrapped)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        response = await client.post(
            "/auth/request-verify-token",
            json={"email": "test@example.com"},
        )

    assert response.status_code == 422
    assert response.json()["detail"] == "CAPTCHA token is required."


@pytest.mark.anyio
async def test_email_verify_rate_limited_per_ip(
    client: AsyncClient,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The pre-flight email check is throttled per IP and returns 429 over limit."""
    limiter = user_views._email_verify_limiter
    monkeypatch.setattr(limiter, "max_requests", 2)
    # Start from a clean window so prior tests don't taint the counter.
    with limiter._lock:  # noqa: SLF001 — deliberate test-only reset
        limiter._hits.clear()

    payload = {"email": "nobody@example.invalid"}
    first = await client.post("/auth/user/email/verify", json=payload)
    second = await client.post("/auth/user/email/verify", json=payload)
    third = await client.post("/auth/user/email/verify", json=payload)

    assert first.status_code != 429
    assert second.status_code != 429
    assert third.status_code == 429
    assert third.json()["detail"] == "Too many requests. Please try again later."
