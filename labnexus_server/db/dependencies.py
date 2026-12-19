from collections.abc import AsyncGenerator

import anyio
from sqlalchemy.ext.asyncio import AsyncSession
from starlette.requests import HTTPConnection


async def get_db_session(connection: HTTPConnection) -> AsyncGenerator[AsyncSession]:
    """
    Create and get database session for HTTP or WebSocket requests.

    The session is committed when the request finishes, also when the handler
    raised. Its connection always goes back to the pool, even if the commit
    fails or the request is cancelled (e.g. the client disconnected); otherwise
    the pooled asyncpg connection is only reclaimed by the garbage collector,
    which SQLAlchemy logs as an error.

    :param connection: current HTTP or WebSocket connection.
    :yield: database session.
    """
    session: AsyncSession = connection.app.state.db_session_factory()

    try:
        yield session
    finally:
        # Commit even when the handler raised: some endpoints record state
        # (e.g. attempt counters) before rejecting the request.
        try:
            await session.commit()
        finally:
            with anyio.CancelScope(shield=True):
                await session.close()
