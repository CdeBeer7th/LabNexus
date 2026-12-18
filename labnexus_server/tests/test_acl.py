"""Integration tests for workspace/file ACL (web/api/rest/access.py) —
require_workspace_access, require_file_access, and the underlying
user_has_workspace_access predicate.
"""

from uuid import uuid4

import pytest
from fastapi import HTTPException

from labnexus_server.db.dao.experiments_dao import DataStoreDAO
from labnexus_server.db.dao.workspace_dao import WorkSpaceDAO
from labnexus_server.db.models.file_meta_models import FileDataStoreModel
from labnexus_server.db.models.users import User
from labnexus_server.db.models.workspace_models import WorkSpaceModel
from labnexus_server.web.api.rest.access import (
    require_file_access,
    require_workspace_access,
    user_has_workspace_access,
)


async def _make_user(dbsession) -> User:
    user = User(
        id=uuid4(),
        email=f"acl-{uuid4()}@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    dbsession.add(user)
    await dbsession.flush()
    return user


async def _make_workspace(dbsession, owner: User, **overrides) -> WorkSpaceModel:
    defaults = dict(
        id=uuid4(),
        user_id=owner.id,
        name="ws",
    )
    defaults.update(overrides)
    ws = WorkSpaceModel(**defaults)
    dbsession.add(ws)
    await dbsession.flush()
    return ws


async def _make_file(
    dbsession, workspace: WorkSpaceModel, owner: User
) -> FileDataStoreModel:
    file_row = FileDataStoreModel(
        id=uuid4(),
        uploaded_date="2026-01-01",
        last_modified="2026-01-01",
        file_name="doc.json",
        file_type="json",
        file_size=1.0,
        user_id=owner.id,
        workspace_id=workspace.id,
    )
    dbsession.add(file_row)
    await dbsession.flush()
    return file_row


# ---------------------------------------------------------------------------
# user_has_workspace_access
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_owner_has_view_and_edit_access(dbsession) -> None:
    owner = await _make_user(dbsession)
    ws = await _make_workspace(dbsession, owner)

    assert user_has_workspace_access(ws, owner.id) is True
    assert user_has_workspace_access(ws, owner.id, require_edit=True) is True


@pytest.mark.anyio
async def test_edit_access_user_has_view_and_edit(dbsession) -> None:
    owner = await _make_user(dbsession)
    editor = await _make_user(dbsession)
    ws = await _make_workspace(dbsession, owner, user_edit_access=[editor.id])

    assert user_has_workspace_access(ws, editor.id) is True
    assert user_has_workspace_access(ws, editor.id, require_edit=True) is True


@pytest.mark.anyio
async def test_view_only_user_cannot_edit(dbsession) -> None:
    owner = await _make_user(dbsession)
    viewer = await _make_user(dbsession)
    ws = await _make_workspace(dbsession, owner, user_view_access=[viewer.id])

    assert user_has_workspace_access(ws, viewer.id) is True
    assert user_has_workspace_access(ws, viewer.id, require_edit=True) is False


@pytest.mark.anyio
async def test_stranger_has_no_access(dbsession) -> None:
    owner = await _make_user(dbsession)
    stranger = await _make_user(dbsession)
    ws = await _make_workspace(dbsession, owner)

    assert user_has_workspace_access(ws, stranger.id) is False
    assert user_has_workspace_access(ws, stranger.id, require_edit=True) is False


# ---------------------------------------------------------------------------
# require_workspace_access
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_require_workspace_access_404_when_missing(dbsession) -> None:
    user = await _make_user(dbsession)
    dao = WorkSpaceDAO(dbsession)

    with pytest.raises(HTTPException) as exc_info:
        await require_workspace_access(uuid4(), user, dao)
    assert exc_info.value.status_code == 404


@pytest.mark.anyio
async def test_require_workspace_access_403_for_stranger(dbsession) -> None:
    owner = await _make_user(dbsession)
    stranger = await _make_user(dbsession)
    ws = await _make_workspace(dbsession, owner)
    dao = WorkSpaceDAO(dbsession)

    with pytest.raises(HTTPException) as exc_info:
        await require_workspace_access(ws.id, stranger, dao)
    assert exc_info.value.status_code == 403


@pytest.mark.anyio
async def test_require_workspace_access_403_when_view_only_needs_edit(
    dbsession,
) -> None:
    owner = await _make_user(dbsession)
    viewer = await _make_user(dbsession)
    ws = await _make_workspace(dbsession, owner, user_view_access=[viewer.id])
    dao = WorkSpaceDAO(dbsession)

    with pytest.raises(HTTPException) as exc_info:
        await require_workspace_access(ws.id, viewer, dao, require_edit=True)
    assert exc_info.value.status_code == 403


@pytest.mark.anyio
async def test_require_workspace_access_allows_owner(dbsession) -> None:
    owner = await _make_user(dbsession)
    ws = await _make_workspace(dbsession, owner)
    dao = WorkSpaceDAO(dbsession)

    result = await require_workspace_access(ws.id, owner, dao, require_edit=True)
    assert result.id == ws.id


# ---------------------------------------------------------------------------
# require_file_access
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_require_file_access_404_when_file_missing(dbsession) -> None:
    user = await _make_user(dbsession)
    datastore_dao = DataStoreDAO(dbsession)
    workspace_dao = WorkSpaceDAO(dbsession)

    with pytest.raises(HTTPException) as exc_info:
        await require_file_access(uuid4(), user, datastore_dao, workspace_dao)
    assert exc_info.value.status_code == 404


@pytest.mark.anyio
async def test_require_file_access_403_for_stranger(dbsession) -> None:
    owner = await _make_user(dbsession)
    stranger = await _make_user(dbsession)
    ws = await _make_workspace(dbsession, owner)
    file_row = await _make_file(dbsession, ws, owner)
    datastore_dao = DataStoreDAO(dbsession)
    workspace_dao = WorkSpaceDAO(dbsession)

    with pytest.raises(HTTPException) as exc_info:
        await require_file_access(file_row.id, stranger, datastore_dao, workspace_dao)
    assert exc_info.value.status_code == 403


@pytest.mark.anyio
async def test_require_file_access_403_when_view_only_needs_edit(dbsession) -> None:
    owner = await _make_user(dbsession)
    viewer = await _make_user(dbsession)
    ws = await _make_workspace(dbsession, owner, user_view_access=[viewer.id])
    file_row = await _make_file(dbsession, ws, owner)
    datastore_dao = DataStoreDAO(dbsession)
    workspace_dao = WorkSpaceDAO(dbsession)

    with pytest.raises(HTTPException) as exc_info:
        await require_file_access(
            file_row.id, viewer, datastore_dao, workspace_dao, require_edit=True
        )
    assert exc_info.value.status_code == 403


@pytest.mark.anyio
async def test_require_file_access_allows_edit_access_user(dbsession) -> None:
    owner = await _make_user(dbsession)
    editor = await _make_user(dbsession)
    ws = await _make_workspace(dbsession, owner, user_edit_access=[editor.id])
    file_row = await _make_file(dbsession, ws, owner)
    datastore_dao = DataStoreDAO(dbsession)
    workspace_dao = WorkSpaceDAO(dbsession)

    row, returned_ws = await require_file_access(
        file_row.id, editor, datastore_dao, workspace_dao, require_edit=True
    )
    assert row.id == file_row.id
    assert returned_ws.id == ws.id
