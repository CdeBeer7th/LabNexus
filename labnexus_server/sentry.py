"""Sentry SDK initialization for error tracking and performance monitoring."""

from importlib import metadata

from loguru import logger

from labnexus_server.settings import settings


def init_sentry() -> None:
    """
    Initialize the Sentry SDK if a DSN is configured.

    No-op when `sentry_dsn` is unset (the default), so dev/test environments
    never report to Sentry unless a DSN is explicitly provided. Must be called
    once per process — including once per gunicorn worker, since each worker
    is a separate process after fork.
    """
    if not settings.sentry_dsn:
        return

    import sentry_sdk
    from sentry_sdk.integrations.fastapi import FastApiIntegration
    from sentry_sdk.integrations.loguru import LoguruIntegration
    from sentry_sdk.integrations.starlette import StarletteIntegration

    sentry_sdk.init(
        dsn=settings.sentry_dsn,
        environment=settings.environment,
        release=f"labnexus_server@{metadata.version('labnexus_server')}",
        traces_sample_rate=settings.sentry_traces_sample_rate,
        profiles_sample_rate=settings.sentry_profiles_sample_rate,
        send_default_pii=settings.sentry_send_default_pii,
        integrations=[
            StarletteIntegration(),
            FastApiIntegration(),
            LoguruIntegration(),
        ],
    )
    logger.info("Sentry SDK initialized (environment={})", settings.environment)
