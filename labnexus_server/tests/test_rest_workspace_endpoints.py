"""Integration tests for the /api/workspace* REST endpoints — authentication
gating and basic CRUD/edge-case behavior (views.py via the `client` fixture).
"""

from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.models.users import User, get_jwt_strategy
from labnexus_server.db.models.workspace_models import WorkSpaceModel

_AUTH_COOKIE_NAME = "fastapiusersauth"


async def _make_verified_user(dbsession: AsyncSession) -> User:
    user = User(
        id=uuid4(),
        email=f"rest-{uuid4()}@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    dbsession.add(user)
    await dbsession.flush()
    return user


async def _authed_client(client: AsyncClient, user: User) -> AsyncClient:
    """Stamp a valid, non-MFA session cookie onto `client` for `user`."""
    strategy = get_jwt_strategy()
    token = await strategy.write_token(user)
    client.cookies.set(_AUTH_COOKIE_NAME, token)
    return client


@pytest.mark.anyio
async def test_get_workspaces_requires_auth(
    fastapi_app: FastAPI,
    client: AsyncClient,
) -> None:
    """No auth cookie at all — must not silently return data."""
    url = fastapi_app.url_path_for("get_user_workspaces")
    response = await client.get(url)
    assert response.status_code == 401


@pytest.mark.anyio
async def test_get_workspaces_rejects_garbage_cookie(
    fastapi_app: FastAPI,
    client: AsyncClient,
) -> None:
    """A malformed/forged cookie value must be rejected, not just ignored-as-anonymous."""
    client.cookies.set(_AUTH_COOKIE_NAME, "not-a-real-jwt")
    url = fastapi_app.url_path_for("get_user_workspaces")
    response = await client.get(url)
    assert response.status_code == 401


@pytest.mark.anyio
async def test_get_workspaces_empty_for_new_user(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    user = await _make_verified_user(dbsession)
    await _authed_client(client, user)

    url = fastapi_app.url_path_for("get_user_workspaces")
    response = await client.get(url)
    assert response.status_code == 200
    assert response.json() == []


@pytest.mark.anyio
async def test_create_blank_workspace_then_list_it(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    user = await _make_verified_user(dbsession)
    await _authed_client(client, user)

    create_url = fastapi_app.url_path_for("create_blank_workspace_model")
    create_resp = await client.post(create_url, json={"name": "My Workspace"})
    assert create_resp.status_code == 200
    ws_id = create_resp.json()["id"]
    assert ws_id

    list_url = fastapi_app.url_path_for("get_user_workspaces")
    list_resp = await client.get(list_url)
    assert list_resp.status_code == 200
    payload = list_resp.json()
    assert len(payload) == 1
    assert payload[0]["id"] == ws_id
    assert payload[0]["name"] == "My Workspace"
    assert payload[0]["owned"] is True


@pytest.mark.anyio
async def test_create_workspace_requires_auth(
    fastapi_app: FastAPI,
    client: AsyncClient,
) -> None:
    create_url = fastapi_app.url_path_for("create_blank_workspace_model")
    response = await client.post(create_url, json={"name": "Nope"})
    assert response.status_code == 401


@pytest.mark.anyio
async def test_delete_workspace_403_for_nonexistent(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    """delete_workspace_model filters by (user_id, workspace_id) together, so a
    nonexistent workspace and one owned by someone else are indistinguishable —
    both come back as an empty result set and a 403, never a 404.
    """
    user = await _make_verified_user(dbsession)
    await _authed_client(client, user)

    delete_url = fastapi_app.url_path_for("delete_workspace_model")
    response = await client.post(delete_url, json={"id": str(uuid4())})
    assert response.status_code == 403


@pytest.mark.anyio
async def test_delete_workspace_403_for_non_owner(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    owner = await _make_verified_user(dbsession)
    stranger = await _make_verified_user(dbsession)
    ws = WorkSpaceModel(id=uuid4(), user_id=owner.id, name="owner's workspace")
    dbsession.add(ws)
    await dbsession.flush()

    await _authed_client(client, stranger)
    delete_url = fastapi_app.url_path_for("delete_workspace_model")
    response = await client.post(delete_url, json={"id": str(ws.id)})
    assert response.status_code == 403


@pytest.mark.anyio
async def test_delete_workspace_succeeds_for_owner(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    owner = await _make_verified_user(dbsession)
    ws = WorkSpaceModel(id=uuid4(), user_id=owner.id, name="to be deleted")
    dbsession.add(ws)
    await dbsession.flush()

    await _authed_client(client, owner)
    delete_url = fastapi_app.url_path_for("delete_workspace_model")
    response = await client.post(delete_url, json={"id": str(ws.id)})
    assert response.status_code == 204
