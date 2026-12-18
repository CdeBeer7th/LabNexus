"""Admin user-management endpoints (``/api/admin/users``)."""

import uuid

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.models.users import User, get_jwt_strategy

_AUTH_COOKIE_NAME = "fastapiusersauth"


async def _user(session: AsyncSession, *, superuser: bool, verified: bool) -> User:
    user = User(
        id=uuid.uuid4(),
        email=f"{uuid.uuid4()}@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=superuser,
        is_verified=verified,
    )
    session.add(user)
    await session.flush()
    return user


async def _login_as(client, user: User) -> None:
    client.cookies.set(_AUTH_COOKIE_NAME, await get_jwt_strategy().write_token(user))


@pytest.mark.anyio
async def test_admin_can_verify_a_user_by_override(client, dbsession) -> None:
    admin = await _user(dbsession, superuser=True, verified=True)
    target = await _user(dbsession, superuser=False, verified=False)
    await _login_as(client, admin)

    response = await client.post(f"/api/admin/users/{target.id}/verify")
    assert response.status_code == 200, response.text
    assert response.json()["is_verified"] is True
    assert response.json()["id"] == str(target.id)

    await dbsession.refresh(target)
    assert target.is_verified is True

    # Idempotent: verifying an already-verified account is not an error.
    again = await client.post(f"/api/admin/users/{target.id}/verify")
    assert again.status_code == 200
    assert again.json()["is_verified"] is True


@pytest.mark.anyio
async def test_verify_override_requires_admin(client, dbsession) -> None:
    plain = await _user(dbsession, superuser=False, verified=True)
    target = await _user(dbsession, superuser=False, verified=False)
    await _login_as(client, plain)

    response = await client.post(f"/api/admin/users/{target.id}/verify")
    assert response.status_code == 403

    await dbsession.refresh(target)
    assert target.is_verified is False


@pytest.mark.anyio
async def test_verify_override_unknown_user_is_404(client, dbsession) -> None:
    admin = await _user(dbsession, superuser=True, verified=True)
    await _login_as(client, admin)

    response = await client.post(f"/api/admin/users/{uuid.uuid4()}/verify")
    assert response.status_code == 404
