from importlib import metadata
from pathlib import Path

from fastapi import FastAPI
from fastapi.staticfiles import StaticFiles
from loguru import logger
from starlette.types import ASGIApp

from labnexus_server.logging import configure_logging
from labnexus_server.sentry import init_sentry
from labnexus_server.settings import settings
from labnexus_server.web.api.router import api_router
from labnexus_server.web.lifetime import register_shutdown_event, register_startup_event
from labnexus_server.web.middleware.request_logging import RequestLoggingMiddleware
from labnexus_server.web.middleware.security_headers import SecurityHeadersMiddleware
from labnexus_server.web.middleware.user_session_tracking import (
    UserSessionTrackingMiddleware,
)

APP_ROOT = Path(__file__).parent.parent


def get_app() -> FastAPI:
    """
    Get FastAPI application.

    This is the main constructor of an application.

    :return: application.
    """
    init_sentry()
    configure_logging()
    logger.info(f"Starting labnexus_server application. Mode: {settings.environment}")
    app = FastAPI(
        title="labnexus_server",
        version=metadata.version("labnexus_server"),
        docs_url="/devdocs" if settings.environment == "dev" else None,
        openapi_url="/api/openapi.json" if settings.environment == "dev" else None,
    )

    # Adds startup and shutdown events.
    register_startup_event(app)
    register_shutdown_event(app)

    # Deliberate error route used to confirm that the Sentry pipeline actually
    # ingests unhandled exceptions. Registered in dev only: in production it is
    # an unauthenticated 500 generator and a free source of noise.
    if settings.environment == "dev":

        @app.get("/sentry-debug")
        async def trigger_error() -> None:
            """Raise on purpose so Sentry ingestion can be verified."""
            raise ZeroDivisionError("Deliberate error to verify Sentry ingestion")

    app.add_middleware(UserSessionTrackingMiddleware)
    app.add_middleware(RequestLoggingMiddleware)
    # Added last so it is outermost and stamps headers on every response,
    # including those short-circuited by inner middleware.
    if settings.security_headers_enabled:
        app.add_middleware(SecurityHeadersMiddleware)
    # Main router for the API.
    app.include_router(router=api_router)
    app.mount(
        "/staticz",
        StaticFiles(directory=APP_ROOT / "static"),
        name="staticz",
    )
    logger.info(f"Static files root path: {APP_ROOT / 'static'}")

    return app


def get_asgi_app() -> ASGIApp:
    """
    Get the ASGI application served by uvicorn/gunicorn.

    Wraps the FastAPI app with CAPTCHA middleware when enabled.

    :return: ASGI application.
    """
    app = get_app()
    if settings.cap_enabled:
        from labnexus_server.web.middleware.captcha import CaptchaASGIMiddleware

        logger.info("CapJS CAPTCHA middleware enabled")
        return CaptchaASGIMiddleware(app)
    return app
