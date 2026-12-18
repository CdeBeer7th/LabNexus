"""Tests for the security response headers middleware."""

from typing import Any

import pytest
from httpx import ASGITransport, AsyncClient
from starlette.applications import Starlette
from starlette.responses import PlainTextResponse
from starlette.routing import Route

from labnexus_server.web.middleware import security_headers
from labnexus_server.web.middleware.security_headers import SecurityHeadersMiddleware


def _build_app() -> Starlette:
    async def _ok(_request: Any) -> PlainTextResponse:
        return PlainTextResponse("ok")

    app = Starlette(routes=[Route("/", _ok)])
    app.add_middleware(SecurityHeadersMiddleware)
    return app


async def _get_headers(app: Starlette) -> dict[str, str]:
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        resp = await ac.get("/")
    return {k.lower(): v for k, v in resp.headers.items()}


@pytest.mark.anyio
async def test_baseline_headers_present(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(security_headers.settings, "csp_enforce", False)
    monkeypatch.setattr(security_headers.settings, "environment", "dev")
    headers = await _get_headers(_build_app())

    assert headers["x-content-type-options"] == "nosniff"
    assert headers["referrer-policy"] == "strict-origin-when-cross-origin"
    assert headers["x-frame-options"] == "DENY"
    assert "geolocation=()" in headers["permissions-policy"]
    assert "camera=()" in headers["permissions-policy"]
    assert "microphone=()" in headers["permissions-policy"]


@pytest.mark.anyio
async def test_csp_report_only_by_default(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(security_headers.settings, "csp_enforce", False)
    monkeypatch.setattr(security_headers.settings, "environment", "dev")
    headers = await _get_headers(_build_app())

    assert "content-security-policy-report-only" in headers
    assert "content-security-policy" not in headers
    csp = headers["content-security-policy-report-only"]
    assert "frame-ancestors 'none'" in csp
    assert "'wasm-unsafe-eval'" in csp
    assert "style-src 'self' 'unsafe-inline'" in csp


@pytest.mark.anyio
async def test_csp_enforced_when_enabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(security_headers.settings, "csp_enforce", True)
    monkeypatch.setattr(security_headers.settings, "environment", "dev")
    headers = await _get_headers(_build_app())

    assert "content-security-policy" in headers
    assert "content-security-policy-report-only" not in headers


@pytest.mark.anyio
async def test_hsts_only_outside_dev(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(security_headers.settings, "csp_enforce", False)

    monkeypatch.setattr(security_headers.settings, "environment", "dev")
    dev_headers = await _get_headers(_build_app())
    assert "strict-transport-security" not in dev_headers

    monkeypatch.setattr(security_headers.settings, "environment", "prod")
    prod_headers = await _get_headers(_build_app())
    assert "strict-transport-security" in prod_headers
    assert "max-age=" in prod_headers["strict-transport-security"]
