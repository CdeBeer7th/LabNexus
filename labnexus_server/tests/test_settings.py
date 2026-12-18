"""Tests for Settings.frontend_url.

Used to build links in reset-password, email-verification, workspace-share,
and OAuth-redirect URLs. All of these are frontend SPA routes, only ever
served by the Vite dev server in development, never by the FastAPI backend
itself.
"""

from labnexus_server.settings import Settings


def test_frontend_url_dev_uses_frontend_port_not_api_port() -> None:
    """frontend_url's dev branch must use frontend_port, not port.

    The Vite dev server (e.g. 5173) serves these routes; the FastAPI
    backend (e.g. 8000) has no /recovery/{token}, /verify/{token}, or
    /auth/{provider} routes and 404s on all of them.
    """
    settings = Settings(
        environment="dev",
        host="127.0.0.1",
        port=8000,
        frontend_port=5173,
    )

    assert settings.frontend_url == "http://127.0.0.1:5173"


def test_frontend_url_prod_uses_traefik_host_over_local_host() -> None:
    """In prod, traefik_host wins over host when both are set."""
    settings = Settings(
        environment="prod",
        host="127.0.0.1",
        traefik_host="labnexus.example.com",
    )

    assert settings.frontend_url == "https://labnexus.example.com"


def test_frontend_url_prod_falls_back_to_host_without_traefik_host() -> None:
    """In prod, host is used when traefik_host isn't configured."""
    settings = Settings(
        environment="prod",
        host="192.0.2.10",
        traefik_host=None,
    )

    assert settings.frontend_url == "https://192.0.2.10"
