"""Access control on POST /api/workspaces/share (security review finding #2).

The endpoint minted share tokens for any workspace id the caller supplied, so
an authenticated stranger could grant themselves edit rights on someone else's
workspace and have the raw token mailed to an address of their choosing. These
tests pin the ownership gate at both the HTTP and DAO layers — the token is
committed before the email is sent, so a request that is going to be refused
has to be refused before it reaches the DAO.
"""

from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.communication.mail import get_email_sender
from labnexus_server.db.dao.workspace_dao import WorkSpaceDAO, WorkspaceOwnershipError
from labnexus_server.db.models.users import User, get_jwt_strategy
from labnexus_server.db.models.workspace_models import (
    WorkSpaceModel,
    WorkspaceShareToken,
)

_AUTH_COOKIE_NAME = "fastapiusersauth"


async def _make_user(dbsession: AsyncSession) -> User:
    user = User(
        id=uuid4(),
        email=f"share-{uuid4()}@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    dbsession.add(user)
    await dbsession.flush()
    return user


async def _make_workspace(
    dbsession: AsyncSession, owner: User, **overrides
) -> WorkSpaceModel:
    defaults = dict(id=uuid4(), user_id=owner.id, name="victim-ws")
    defaults.update(overrides)
    ws = WorkSpaceModel(**defaults)
    dbsession.add(ws)
    await dbsession.flush()
    return ws


async def _authed_client(client: AsyncClient, user: User) -> AsyncClient:
    strategy = get_jwt_strategy()
    client.cookies.set(_AUTH_COOKIE_NAME, await strategy.write_token(user))
    return client


async def _token_count(dbsession: AsyncSession, workspace_id) -> int:
    result = await dbsession.execute(
        select(func.count())
        .select_from(WorkspaceShareToken)
        .where(WorkspaceShareToken.workspace_id == workspace_id)
    )
    return result.scalar_one()


def _payload(workspace_id, recipient: str) -> dict:
    return {
        "workspace_id": str(workspace_id),
        "recipient_email": recipient,
        "view_acccess": False,
        "edit_access": True,
    }


# ---------------------------------------------------------------------------
# HTTP layer
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_share_requires_auth(
    fastapi_app: FastAPI,
    client: AsyncClient,
) -> None:
    url = fastapi_app.url_path_for("share_workspace_token_via_email")
    response = await client.post(url, json=_payload(uuid4(), "who@test.com"))
    assert response.status_code == 401


@pytest.mark.anyio
async def test_share_rejects_a_stranger(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    """The pentest's exploit: no relationship to the workspace at all."""
    victim = await _make_user(dbsession)
    workspace = await _make_workspace(dbsession, victim)
    attacker = await _make_user(dbsession)
    await _authed_client(client, attacker)

    url = fastapi_app.url_path_for("share_workspace_token_via_email")
    response = await client.post(url, json=_payload(workspace.id, attacker.email))

    assert response.status_code == 403
    # The grant must not exist: it is committed before the email step, so a
    # token here would be a usable grant regardless of the HTTP status.
    assert await _token_count(dbsession, workspace.id) == 0


@pytest.mark.anyio
async def test_share_rejects_an_edit_collaborator(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    """Edit rights are not the right to hand out further rights."""
    owner = await _make_user(dbsession)
    collaborator = await _make_user(dbsession)
    workspace = await _make_workspace(
        dbsession, owner, user_edit_access=[collaborator.id]
    )
    await _authed_client(client, collaborator)

    url = fastapi_app.url_path_for("share_workspace_token_via_email")
    response = await client.post(url, json=_payload(workspace.id, "third@test.com"))

    assert response.status_code == 403
    assert await _token_count(dbsession, workspace.id) == 0


@pytest.mark.anyio
async def test_share_rejects_a_view_only_collaborator(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    owner = await _make_user(dbsession)
    viewer = await _make_user(dbsession)
    workspace = await _make_workspace(dbsession, owner, user_view_access=[viewer.id])
    await _authed_client(client, viewer)

    url = fastapi_app.url_path_for("share_workspace_token_via_email")
    response = await client.post(url, json=_payload(workspace.id, "third@test.com"))

    assert response.status_code == 403
    assert await _token_count(dbsession, workspace.id) == 0


@pytest.mark.anyio
async def test_share_reports_unknown_workspace_as_404(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    caller = await _make_user(dbsession)
    await _authed_client(client, caller)

    url = fastapi_app.url_path_for("share_workspace_token_via_email")
    response = await client.post(url, json=_payload(uuid4(), "third@test.com"))

    assert response.status_code == 404


@pytest.mark.anyio
async def test_owner_can_still_share(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
) -> None:
    """The gate must not break the legitimate path."""
    owner = await _make_user(dbsession)
    workspace = await _make_workspace(dbsession, owner)
    await _authed_client(client, owner)

    email_sender = AsyncMock()
    email_sender.send_email = AsyncMock(return_value=True)
    fastapi_app.dependency_overrides[get_email_sender] = lambda: email_sender

    url = fastapi_app.url_path_for("share_workspace_token_via_email")
    try:
        response = await client.post(
            url, json=_payload(workspace.id, "invitee@test.com")
        )
    finally:
        fastapi_app.dependency_overrides.pop(get_email_sender, None)

    assert response.status_code == 200
    assert await _token_count(dbsession, workspace.id) == 1
    email_sender.send_email.assert_awaited_once()


# ---------------------------------------------------------------------------
# DAO layer — defence in depth, since the DAO commits the grant
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_generate_share_token_refuses_a_non_owner(
    dbsession: AsyncSession,
) -> None:
    owner = await _make_user(dbsession)
    stranger = await _make_user(dbsession)
    workspace = await _make_workspace(dbsession, owner)
    dao = WorkSpaceDAO(dbsession)

    with pytest.raises(WorkspaceOwnershipError):
        await dao.generate_share_token(
            workspace_id=workspace.id,
            recipient_email="attacker@test.com",
            owner_id=stranger.id,
            permission_level="edit",
        )

    assert await _token_count(dbsession, workspace.id) == 0


@pytest.mark.anyio
async def test_generate_share_token_refuses_an_unknown_workspace(
    dbsession: AsyncSession,
) -> None:
    caller = await _make_user(dbsession)
    dao = WorkSpaceDAO(dbsession)

    with pytest.raises(WorkspaceOwnershipError):
        await dao.generate_share_token(
            workspace_id=uuid4(),
            recipient_email="attacker@test.com",
            owner_id=caller.id,
        )


@pytest.mark.anyio
async def test_generate_share_token_allows_the_owner(
    dbsession: AsyncSession,
) -> None:
    owner = await _make_user(dbsession)
    workspace = await _make_workspace(dbsession, owner)
    dao = WorkSpaceDAO(dbsession)

    raw_token = await dao.generate_share_token(
        workspace_id=workspace.id,
        recipient_email="invitee@test.com",
        owner_id=owner.id,
        permission_level="edit",
    )

    assert raw_token
    assert await _token_count(dbsession, workspace.id) == 1
