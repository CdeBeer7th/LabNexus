from loguru import logger
from sqlalchemy import text
from sqlalchemy.engine import make_url
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine

from labnexus_server.settings import settings


def _quote_db_identifier(engine: AsyncEngine) -> str:
    """Return the configured database name safely quoted as an SQL identifier.

    Database names cannot be passed as bind parameters in DDL, so use the
    dialect's identifier preparer (which quotes and escapes) instead of
    interpolating the raw name into an f-string.
    """
    return engine.dialect.identifier_preparer.quote(settings.db_base)


async def ensure_database_exists() -> None:
    """Create the configured application database when it is missing."""
    admin_url = make_url(str(settings.db_url.with_path("/postgres")))
    engine = create_async_engine(admin_url, isolation_level="AUTOCOMMIT")

    try:
        async with engine.connect() as conn:
            exists = await conn.execute(
                text("SELECT 1 FROM pg_database WHERE datname = :name"),
                {"name": settings.db_base},
            )
            if exists.scalar() == 1:
                return

            logger.info("Creating missing database {}", settings.db_base)
            await conn.execute(
                text(
                    f"CREATE DATABASE {_quote_db_identifier(engine)} "
                    'ENCODING "utf8" TEMPLATE template1',
                ),
            )
    finally:
        await engine.dispose()


async def create_database() -> None:
    """Create a database."""
    db_url = make_url(str(settings.db_url.with_path("/postgres")))
    engine = create_async_engine(db_url, isolation_level="AUTOCOMMIT")

    async with engine.connect() as conn:
        database_existance = await conn.execute(
            text("SELECT 1 FROM pg_database WHERE datname = :name"),
            {"name": settings.db_base},
        )
        database_exists = database_existance.scalar() == 1

    if database_exists:
        await drop_database()

    async with engine.connect() as conn:
        await conn.execute(
            text(
                f"CREATE DATABASE {_quote_db_identifier(engine)} "
                'ENCODING "utf8" TEMPLATE template1',
            ),
        )


async def drop_database() -> None:
    """Drop current database."""
    db_url = make_url(str(settings.db_url.with_path("/postgres")))
    engine = create_async_engine(db_url, isolation_level="AUTOCOMMIT")
    async with engine.connect() as conn:
        await conn.execute(
            text(
                "SELECT pg_terminate_backend(pg_stat_activity.pid) "
                "FROM pg_stat_activity "
                "WHERE pg_stat_activity.datname = :name "
                "AND pid <> pg_backend_pid();",
            ),
            {"name": settings.db_base},
        )
        await conn.execute(text(f"DROP DATABASE {_quote_db_identifier(engine)}"))
