from collections.abc import AsyncGenerator

from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import HTTPConnection


async def get_db_session(connection: HTTPConnection) -> AsyncGenerator[AsyncSession]:
    """
    Create and get database session for HTTP or WebSocket requests.

    :param connection: current HTTP or WebSocket connection.
    :yield: database session.
    """
    session: AsyncSession = connection.app.state.db_session_factory()

    try:
        yield session
    finally:
        await session.commit()
        await session.close()
