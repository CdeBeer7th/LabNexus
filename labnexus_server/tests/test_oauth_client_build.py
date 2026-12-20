"""ORCID's discovery fetch must not be able to stop the api from starting."""

from typing import Any

import pytest
from httpx_oauth.clients import openid

from labnexus_server.settings import settings
from labnexus_server.web.api.users import views


@pytest.fixture
def orcid_configured(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings, "orcid_client_id", "APP-TEST")
    monkeypatch.setattr(settings, "orcid_client_secret", "test-secret")


def test_orcid_unreachable_skips_orcid_only(
    orcid_configured: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls = 0

    def unreachable(*_args: Any, **_kwargs: Any) -> None:
        nonlocal calls
        calls += 1
        raise openid.OpenIDConfigurationError(
            "_ssl.c:1069: The handshake operation timed out",
        )

    monkeypatch.setattr(views.openid, "OpenID", unreachable)
    monkeypatch.setattr(settings, "google_client_id", "google-id")
    monkeypatch.setattr(settings, "google_client_secret", "google-secret")

    clients = views._build_oauth_clients()  # noqa: SLF001

    assert "orcid" not in clients
    assert "google" in clients
    assert calls == views._ORCID_DISCOVERY_ATTEMPTS  # noqa: SLF001


def test_orcid_recovers_on_retry(
    orcid_configured: None,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    sentinel = object()
    outcomes: list[object] = [
        openid.OpenIDConfigurationError("timed out"),
        sentinel,
    ]

    def flaky(*_args: Any, **_kwargs: Any) -> object:
        outcome = outcomes.pop(0)
        if isinstance(outcome, Exception):
            raise outcome
        return outcome

    monkeypatch.setattr(views.openid, "OpenID", flaky)

    clients = views._build_oauth_clients()  # noqa: SLF001
    assert clients["orcid"] is sentinel
