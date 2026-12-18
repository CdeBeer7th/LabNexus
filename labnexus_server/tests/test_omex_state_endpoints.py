"""Access control and error mapping for GET /api/files/omex/*_state.

Pentest finding #10: a missing file used to surface as a 500.
"""

import json
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.models.file_meta_models import FileDataStoreModel
from labnexus_server.db.models.users import User, get_jwt_strategy
from labnexus_server.db.models.workspace_models import WorkSpaceModel

_AUTH_COOKIE_NAME = "fastapiusersauth"
_ENDPOINTS = ("get_original_omex_data", "get_updated_omex_data")


async def _make_user(dbsession: AsyncSession) -> User:
    user = User(
        id=uuid4(),
        email=f"state-{uuid4()}@test.com",
        hashed_password="hashed",  # noqa: S106
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    dbsession.add(user)
    await dbsession.flush()
    return user


async def _login(client: AsyncClient, user: User) -> None:
    token = await get_jwt_strategy().write_token(user)
    client.cookies.set(_AUTH_COOKIE_NAME, token)


async def _make_file(
    dbsession: AsyncSession, owner: User, state: str | None
) -> FileDataStoreModel:
    ws = WorkSpaceModel(id=uuid4(), user_id=owner.id, name="ws")
    dbsession.add(ws)
    await dbsession.flush()
    row = FileDataStoreModel(
        id=uuid4(),
        uploaded_date="2026-01-01",
        last_modified="2026-01-01",
        file_name="doc.json",
        file_type="json",
        file_size=1.0,
        user_id=owner.id,
        workspace_id=ws.id,
        original_state=state,
        updated_annotation_state=state,
    )
    dbsession.add(row)
    await dbsession.flush()
    return row


@pytest.mark.anyio
@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_missing_file_returns_404(
    endpoint: str,
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    """An unknown file id is a 404, not a 500."""
    await _login(client, await _make_user(dbsession))
    url = fastapi_app.url_path_for(endpoint)
    response = await client.get(url, params={"selected_omex_id": str(uuid4())})
    assert response.status_code == 404
    assert response.json()["detail"] == "File not found"


@pytest.mark.anyio
@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_stranger_gets_403(
    endpoint: str,
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    """A user outside the workspace is refused."""
    owner = await _make_user(dbsession)
    row = await _make_file(dbsession, owner, json.dumps({"name": "doc"}))
    await _login(client, await _make_user(dbsession))
    url = fastapi_app.url_path_for(endpoint)
    response = await client.get(url, params={"selected_omex_id": str(row.id)})
    assert response.status_code == 403


@pytest.mark.anyio
@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_owner_gets_state(
    endpoint: str,
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    """The owner gets the decoded document state."""
    owner = await _make_user(dbsession)
    row = await _make_file(dbsession, owner, json.dumps({"name": "doc"}))
    await _login(client, owner)
    url = fastapi_app.url_path_for(endpoint)
    response = await client.get(url, params={"selected_omex_id": str(row.id)})
    assert response.status_code == 200
    assert response.json() == {"name": "doc"}


@pytest.mark.anyio
@pytest.mark.parametrize("endpoint", _ENDPOINTS)
async def test_file_without_state_returns_404(
    endpoint: str,
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    """A raw upload (e.g. a plate-reader file) has no document state."""
    owner = await _make_user(dbsession)
    row = await _make_file(dbsession, owner, None)
    await _login(client, owner)
    url = fastapi_app.url_path_for(endpoint)
    response = await client.get(url, params={"selected_omex_id": str(row.id)})
    assert response.status_code == 404


@pytest.mark.anyio
async def test_measurements_endpoint_removed(
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    """The unused, broken measurements endpoint is gone."""
    await _login(client, await _make_user(dbsession))
    response = await client.get(
        "/api/files/omex/measurements", params={"selected_omex_id": str(uuid4())}
    )
    assert response.status_code == 404
