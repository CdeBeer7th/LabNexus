from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager
from pathlib import Path

import sqlalchemy as sa
from alembic import command
from alembic.config import Config
from fastapi import FastAPI
from fastapi_users.db import SQLAlchemyUserDatabase
from loguru import logger
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from labnexus_server.communication.backplane import build_backplane
from labnexus_server.communication.websockets import get_connection_manager
from labnexus_server.db.bootstrap import (
    ensure_admin_user,
    ensure_anonymous_user,
    ensure_system_settings,
    start_share_token_cleanup,
)
from labnexus_server.db.models import load_all_models
from labnexus_server.db.models.users import OAuthAccount, User, UserManager
from labnexus_server.db.utils import ensure_database_exists
from labnexus_server.settings import settings


def _setup_db(app: FastAPI) -> None:  # pragma: no cover
    """
    Creates connection to the database.

    This function creates SQLAlchemy engine instance,
    session_factory for creating sessions
    and stores them in the application's state property.

    :param app: fastAPI application.
    """
    engine = create_async_engine(str(settings.db_url), echo=settings.db_echo)
    session_factory = async_sessionmaker(
        engine,
        expire_on_commit=False,
    )
    app.state.db_engine = engine
    app.state.db_session_factory = session_factory


# Databases provisioned by the old ``create_all()`` startup path already contain
# every schema change up to and including this revision, and their migrations
# are not safe to replay. Adopting such a database stamps it here, so only the
# revisions after it are applied. Anything added from now on lands after it and
# therefore runs normally.
ADOPTED_SCHEMA_REVISION = "a26f60e26101"


def _alembic_config() -> Config:
    """Build an Alembic config that does not depend on the process CWD."""
    config = Config()
    config.set_main_option(
        "script_location",
        str(Path(__file__).resolve().parents[1] / "db" / "migrations"),
    )
    return config


def _upgrade_schema(connection: sa.Connection) -> None:  # pragma: no cover
    """Stamp a pre-Alembic database if needed, then upgrade it to head."""
    config = _alembic_config()
    config.attributes["connection"] = connection

    inspector = sa.inspect(connection)
    if inspector.has_table("user") and not inspector.has_table("alembic_version"):
        logger.info(
            "Database predates Alembic; adopting it at revision {}",
            ADOPTED_SCHEMA_REVISION,
        )
        command.stamp(config, ADOPTED_SCHEMA_REVISION)

    command.upgrade(config, "head")


# Arbitrary but fixed key for the Postgres advisory lock that serialises the
# schema migration and bootstrap rows across gunicorn workers. Every worker runs
# this startup hook; without the lock two workers race alembic's
# ``UPDATE alembic_version`` and one of them dies with "expected to match one
# row ... 0 found".
_STARTUP_LOCK_KEY = 0x4C4E5853  # "LNXS"


@asynccontextmanager
async def _startup_lock() -> AsyncIterator[None]:  # pragma: no cover
    """Hold a session-level advisory lock for the duration of the block."""
    engine = create_async_engine(str(settings.db_url))
    try:
        async with engine.connect() as connection:
            await connection.execute(
                text("SELECT pg_advisory_lock(:key)"),
                {"key": _STARTUP_LOCK_KEY},
            )
            try:
                yield
            finally:
                await connection.execute(
                    text("SELECT pg_advisory_unlock(:key)"),
                    {"key": _STARTUP_LOCK_KEY},
                )
    finally:
        await engine.dispose()


async def _migrate_schema() -> None:  # pragma: no cover
    """Bring the database schema up to the latest revision."""
    load_all_models()
    engine = create_async_engine(str(settings.db_url))
    try:
        async with engine.begin() as connection:
            await connection.run_sync(_upgrade_schema)
    finally:
        await engine.dispose()
    logger.info("Database schema is up to date")


def register_startup_event(
    app: FastAPI,
) -> Callable[[], Awaitable[None]]:  # pragma: no cover
    """
    Actions to run on application startup.

    This function uses fastAPI app to store data
    in the state, such as db_engine.

    :param app: the fastAPI application.
    :return: function that actually performs actions.
    """

    @app.on_event("startup")
    async def _startup() -> None:
        # Guard first, before any side effect: with several gunicorn workers
        # the in-process WebSocket registry cannot reach the other workers, so
        # collaborators would silently diverge. Refuse rather than degrade.
        if settings.workers_count > 1 and not settings.redis_url:
            raise RuntimeError(
                f"LABNEXUS_SERVER_WORKERS_COUNT={settings.workers_count} needs a "
                "cross-worker backplane: set LABNEXUS_SERVER_REDIS_URL "
                "(e.g. redis://valkey:6379/0) or run a single worker."
            )
        app.middleware_stack = None
        await ensure_database_exists()
        _setup_db(app)
        # One worker at a time through migration + bootstrap rows; the others
        # block on the advisory lock and then find nothing left to do.
        async with _startup_lock():
            await _migrate_schema()
            async with app.state.db_session_factory() as db_session:
                user_db = SQLAlchemyUserDatabase(db_session, User, OAuthAccount)
                user_manager = UserManager(user_db)
                await ensure_admin_user(db_session, user_manager)
                await ensure_anonymous_user(user_manager)
                await ensure_system_settings(db_session)
        app.middleware_stack = app.build_middleware_stack()

        app.state.share_token_cleanup_task = start_share_token_cleanup(
            app.state.db_session_factory,
        )

        manager = get_connection_manager()
        manager.presence_ttl = settings.presence_ttl
        manager.set_backplane(build_backplane(settings.redis_url))
        await manager.start()
        logger.info(
            "WebSocket backplane: {}",
            "valkey" if settings.redis_url else "in-process (single worker)",
        )

        if settings.environment == "dev":
            logger.info("Frontend dev address: {}", settings.frontend_dev_address)
        else:
            logger.info("Frontend URL: {}", settings.frontend_url)

    return _startup


def register_shutdown_event(
    app: FastAPI,
) -> Callable[[], Awaitable[None]]:  # pragma: no cover
    """
    Actions to run on application's shutdown.

    :param app: fastAPI application.
    :return: function that actually performs actions.
    """

    @app.on_event("shutdown")
    async def _shutdown() -> None:
        cleanup_task = getattr(app.state, "share_token_cleanup_task", None)
        if cleanup_task is not None:
            cleanup_task.cancel()
        await get_connection_manager().stop()
        await app.state.db_engine.dispose()

    return _shutdown
