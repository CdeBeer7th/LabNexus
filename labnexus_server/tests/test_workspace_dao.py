"""Tests for WorkSpaceDAO async relationship eager-loading."""

from uuid import uuid4

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.dao.workspace_dao import WorkSpaceDAO
from labnexus_server.db.models.users import User
from labnexus_server.db.models.workspace_models import WorkSpaceModel


async def _make_user(session: AsyncSession) -> User:
    """Insert a minimal active user and return it."""
    user = User(
        id=uuid4(),
        email=f"ws-{uuid4()}@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    session.add(user)
    await session.flush()
    return user


@pytest.mark.anyio
async def test_transfer_workspace_eager_loads_files(dbsession: AsyncSession) -> None:
    """Transfer returns a workspace with files eager-loaded (no MissingGreenlet)."""
    owner = await _make_user(dbsession)
    new_owner = await _make_user(dbsession)
    workspace = WorkSpaceModel(id=uuid4(), user_id=owner.id, name="ws")
    dbsession.add(workspace)
    await dbsession.flush()

    dao = WorkSpaceDAO(dbsession)
    transferred = await dao.transfer_workspace_ownership(
        workspace_id=workspace.id,
        new_owner_id=new_owner.id,
    )

    assert transferred is not None
    assert transferred.user_id == new_owner.id
    # Must not raise: the relationship is eager-loaded by the DAO.
    assert len(transferred.files or []) == 0


@pytest.mark.anyio
async def test_transfer_missing_workspace_returns_none(
    dbsession: AsyncSession,
) -> None:
    new_owner = await _make_user(dbsession)
    dao = WorkSpaceDAO(dbsession)
    result = await dao.transfer_workspace_ownership(
        workspace_id=uuid4(),
        new_owner_id=new_owner.id,
    )
    assert result is None
