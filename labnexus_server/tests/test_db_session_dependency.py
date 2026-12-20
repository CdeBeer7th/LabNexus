"""get_db_session always returns its connection to the pool."""

from types import SimpleNamespace
from typing import Any

import pytest

from labnexus_server.db.dependencies import get_db_session


class _FakeSession:
    def __init__(self, commit_error: BaseException | None = None) -> None:
        self.commit_error = commit_error
        self.committed = False
        self.closed = False

    async def commit(self) -> None:
        if self.commit_error is not None:
            raise self.commit_error
        self.committed = True

    async def close(self) -> None:
        self.closed = True


def _connection(session: _FakeSession) -> Any:
    state = SimpleNamespace(db_session_factory=lambda: session)
    return SimpleNamespace(app=SimpleNamespace(state=state))


@pytest.mark.anyio
async def test_commits_and_closes() -> None:
    session = _FakeSession()
    gen = get_db_session(_connection(session))
    yielded: object = await gen.__anext__()
    assert yielded is session
    with pytest.raises(StopAsyncIteration):
        await gen.__anext__()
    assert session.committed
    assert session.closed


@pytest.mark.anyio
async def test_commits_when_the_handler_raised() -> None:
    session = _FakeSession()
    gen = get_db_session(_connection(session))
    await gen.__anext__()
    with pytest.raises(ValueError):
        await gen.athrow(ValueError("handler failed"))
    assert session.committed
    assert session.closed


@pytest.mark.anyio
async def test_closes_when_the_commit_fails() -> None:
    session = _FakeSession(commit_error=RuntimeError("commit failed"))
    gen = get_db_session(_connection(session))
    await gen.__anext__()
    with pytest.raises(RuntimeError):
        await gen.__anext__()
    assert session.closed
