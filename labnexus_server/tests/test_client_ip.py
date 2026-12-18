"""Tests for trusted-proxy client-IP resolution in web/middleware/geoip.py."""

import pytest

from labnexus_server.web.middleware import geoip
from labnexus_server.web.middleware.geoip import _peer_is_trusted, get_client_ip


class _FakeClient:
    def __init__(self, host: str) -> None:
        self.host = host


class _FakeRequest:
    """Minimal stand-in exposing the .client / .headers surface get_client_ip uses."""

    def __init__(self, peer: str | None, headers: dict[str, str] | None = None) -> None:
        self.client = _FakeClient(peer) if peer else None
        self.headers = headers or {}


@pytest.fixture
def proxy_settings(monkeypatch: pytest.MonkeyPatch):
    """Set trusted-proxy settings on the geoip module's settings singleton."""

    def _apply(count: int, ips: list[str] | None = None) -> None:
        monkeypatch.setattr(geoip.settings, "trusted_proxy_count", count)
        monkeypatch.setattr(geoip.settings, "trusted_proxy_ips", ips or [])

    return _apply


def test_unconfigured_ignores_forwarded_headers(proxy_settings) -> None:
    """Fail closed: with no trusted hops, a spoofed XFF is ignored."""
    proxy_settings(count=0)
    req = _FakeRequest(
        peer="203.0.113.9",
        headers={"x-forwarded-for": "1.2.3.4", "x-real-ip": "5.6.7.8"},
    )
    assert get_client_ip(req) == "203.0.113.9"


def test_unconfigured_no_peer_returns_sentinel(proxy_settings) -> None:
    proxy_settings(count=0)
    assert get_client_ip(_FakeRequest(peer=None)) == "0.0.0.0"


def test_trusted_single_hop_takes_rightmost(proxy_settings) -> None:
    """With one trusted hop, the attacker-prepended left entry is ignored."""
    proxy_settings(count=1)
    req = _FakeRequest(
        peer="10.0.0.2",
        headers={"x-forwarded-for": "9.9.9.9, 8.8.8.8"},
    )
    assert get_client_ip(req) == "8.8.8.8"


def test_trusted_two_hops(proxy_settings) -> None:
    proxy_settings(count=2)
    req = _FakeRequest(
        peer="10.0.0.2",
        headers={"x-forwarded-for": "1.1.1.1, 2.2.2.2, 3.3.3.3"},
    )
    # 3 hops in chain, take 2 from the right → index 1.
    assert get_client_ip(req) == "2.2.2.2"


def test_chain_shorter_than_hop_count_clamps_left(proxy_settings) -> None:
    proxy_settings(count=3)
    req = _FakeRequest(peer="10.0.0.2", headers={"x-forwarded-for": "4.4.4.4"})
    assert get_client_ip(req) == "4.4.4.4"


def test_allowlist_honors_only_trusted_peer(proxy_settings) -> None:
    proxy_settings(count=1, ips=["10.0.0.0/24"])
    trusted = _FakeRequest(peer="10.0.0.5", headers={"x-forwarded-for": "8.8.8.8"})
    assert get_client_ip(trusted) == "8.8.8.8"


def test_allowlist_rejects_untrusted_peer(proxy_settings) -> None:
    """Peer not in the allow-list → forwarded headers ignored, peer returned."""
    proxy_settings(count=1, ips=["10.0.0.0/24"])
    untrusted = _FakeRequest(peer="6.6.6.6", headers={"x-forwarded-for": "8.8.8.8"})
    assert get_client_ip(untrusted) == "6.6.6.6"


def test_falls_back_to_real_ip_when_no_xff(proxy_settings) -> None:
    proxy_settings(count=1)
    req = _FakeRequest(peer="10.0.0.2", headers={"x-real-ip": "7.7.7.7"})
    assert get_client_ip(req) == "7.7.7.7"


def test_peer_is_trusted_matches_cidr_and_exact() -> None:
    assert _peer_is_trusted("172.16.5.5", ["172.16.0.0/12"]) is True
    assert _peer_is_trusted("192.168.1.1", ["192.168.1.1"]) is True
    assert _peer_is_trusted("8.8.8.8", ["172.16.0.0/12"]) is False
    assert _peer_is_trusted(None, ["172.16.0.0/12"]) is False
    assert _peer_is_trusted("not-an-ip", ["172.16.0.0/12"]) is False
