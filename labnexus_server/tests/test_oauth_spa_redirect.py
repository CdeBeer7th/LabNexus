"""Tests for /auth/{provider} -> SPA /oauth/callback/{provider} redirects."""

import pytest
from fastapi import FastAPI
from httpx import ASGITransport, AsyncClient

from labnexus_server.web.api.users.views import (
    _make_oauth_spa_redirect,
    oauth_clients,
)
from labnexus_server.web.application import get_app


def _redirect_test_app() -> FastAPI:
    app = FastAPI()
    app.add_api_route(
        "/auth/google",
        _make_oauth_spa_redirect("google"),
        methods=["GET"],
    )
    return app


@pytest.mark.anyio
async def test_oauth_spa_redirect_forwards_google_callback_params() -> None:
    """Google OAuth query parameters should preserve code/state and strip extras."""
    app = _redirect_test_app()
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        follow_redirects=False,
    ) as client:
        response = await client.get(
            "/auth/google",
            params={
                "state": "test-state",
                "iss": "https://accounts.google.com",
                "code": "4/0Abc",
                "scope": "email profile openid",
                "authuser": "0",
                "prompt": "consent",
            },
        )

    assert response.status_code == 302
    assert (
        response.headers["location"]
        == "/oauth/callback/google?state=test-state&code=4%2F0Abc"
    )
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.anyio
async def test_oauth_spa_redirect_forwards_error_params() -> None:
    """OAuth error parameters should be forwarded to the SPA callback route."""
    app = _redirect_test_app()
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        follow_redirects=False,
    ) as client:
        response = await client.get(
            "/auth/google",
            params={
                "error": "access_denied",
                "error_description": "User cancelled",
            },
        )

    assert response.status_code == 302
    assert (
        response.headers["location"]
        == "/oauth/callback/google?error=access_denied&error_description=User+cancelled"
    )
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.anyio
async def test_oauth_spa_redirect_without_query_params() -> None:
    """Bare provider redirect without query params should omit trailing '?'."""
    app = _redirect_test_app()
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        follow_redirects=False,
    ) as client:
        response = await client.get("/auth/google")

    assert response.status_code == 302
    assert response.headers["location"] == "/oauth/callback/google"
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.anyio
async def test_oauth_spa_redirect_unconfigured_provider_returns_404() -> None:
    """Unconfigured provider paths must still return 404."""
    app = _redirect_test_app()
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        follow_redirects=False,
    ) as client:
        response = await client.get(
            "/auth/unknown",
            params={"code": "123", "state": "abc"},
        )

    assert response.status_code == 404


@pytest.mark.anyio
async def test_get_app_mounts_google_oauth_spa_redirect() -> None:
    """The FastAPI app should mount /auth/google redirect when Google is configured."""
    if "google" not in oauth_clients:
        pytest.skip("Google OAuth client not configured")

    app = get_app()
    async with AsyncClient(
        transport=ASGITransport(app=app),
        base_url="http://test",
        follow_redirects=False,
    ) as client:
        response = await client.get(
            "/auth/google",
            params={"state": "s", "code": "c"},
        )

    assert response.status_code == 302
    assert response.headers["location"] == "/oauth/callback/google?state=s&code=c"
    assert response.headers["cache-control"] == "no-store"
