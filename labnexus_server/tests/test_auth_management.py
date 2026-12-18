"""Tests for auth bootstrap, share-token cleanup, and admin helpers."""

from datetime import UTC, datetime, timedelta
from unittest.mock import patch
from uuid import uuid4

import pytest
from fastapi_users.db import SQLAlchemyUserDatabase
from fastapi_users.exceptions import InvalidPasswordException, UserNotExists
from fastapi_users.password import PasswordHelper
from sqlalchemy import select

from labnexus_server.db.bootstrap import ensure_admin_user, ensure_anonymous_user
from labnexus_server.db.dao.workspace_dao import WorkSpaceDAO
from labnexus_server.db.models.users import (
    OAuthAccount,
    User,
    UserCreate,
    UserManager,
    UserRead,
    UserUpdate,
    is_admin_user,
)
from labnexus_server.db.models.workspace_models import (
    WorkSpaceModel,
    WorkspaceShareToken,
)
from labnexus_server.settings import settings


@pytest.mark.anyio
async def test_is_admin_user_requires_superuser() -> None:
    superuser = User(
        id=uuid4(),
        email="s@test.com",
        hashed_password="x",
        is_active=True,
        is_superuser=True,
        is_verified=True,
    )
    regular = User(
        id=uuid4(),
        email="r@test.com",
        hashed_password="x",
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )

    assert is_admin_user(superuser) is True
    assert is_admin_user(regular) is False


@pytest.mark.anyio
async def test_user_update_cannot_carry_a_role() -> None:
    """PATCH /users/me must not accept a privilege-bearing role field.

    A self-assignable ``role`` was the privilege-escalation hole: fastapi-users
    strips ``is_superuser`` from non-safe updates but never stripped ``role``,
    so ``{"role": "admin"}`` promoted the caller. The field is gone entirely.
    """
    assert "role" not in UserUpdate.model_fields
    assert "role" not in UserCreate.model_fields
    assert "role" not in UserRead.model_fields
    assert not hasattr(User, "role")

    update = UserUpdate(**{"role": "admin"})
    assert not hasattr(update, "role")
    assert "role" not in update.create_update_dict()
    assert "role" not in update.create_update_dict_superuser()


@pytest.mark.anyio
async def test_ensure_admin_user_creates_first_user(dbsession) -> None:
    user_db = SQLAlchemyUserDatabase(dbsession, User, OAuthAccount)
    user_manager = UserManager(user_db)

    with (
        patch.object(settings, "admin_email", "bootstrap-admin@test.com"),
        patch.object(settings, "admin_password", "Kestrel-Vault-42"),
    ):
        await ensure_admin_user(dbsession, user_manager)

    created = await user_manager.get_by_email("bootstrap-admin@test.com")
    assert created.is_superuser is True
    assert created.is_verified is True


@pytest.mark.anyio
async def test_ensure_admin_user_skips_a_weak_configured_password(dbsession) -> None:
    """A weak LABNEXUS_SERVER_ADMIN_PASSWORD must not become the admin's.

    Fail closed rather than crash: the process stays up so the operator can see
    the logged reason and fix the env var.
    """
    user_db = SQLAlchemyUserDatabase(dbsession, User, OAuthAccount)
    user_manager = UserManager(user_db)

    with (
        patch.object(settings, "admin_email", "weak-admin@test.com"),
        patch.object(settings, "admin_password", "admin"),
    ):
        await ensure_admin_user(dbsession, user_manager)

    with pytest.raises(UserNotExists):
        await user_manager.get_by_email("weak-admin@test.com")


@pytest.mark.anyio
async def test_ensure_anonymous_user_creates_system_user(dbsession) -> None:
    user_db = SQLAlchemyUserDatabase(dbsession, User, OAuthAccount)
    user_manager = UserManager(user_db)

    with patch.object(settings, "anonymous_user_email", "anon-test@labnexus.internal"):
        await ensure_anonymous_user(user_manager)

    anonymous = await user_manager.get_by_email("anon-test@labnexus.internal")
    assert anonymous.is_superuser is False


@pytest.mark.anyio
async def test_clean_all_expired_share_tokens_removes_expired(dbsession) -> None:
    owner = User(
        id=uuid4(),
        email="owner@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    dbsession.add(owner)
    await dbsession.flush()
    workspace = WorkSpaceModel(id=uuid4(), user_id=owner.id, name="ws")
    dbsession.add(workspace)
    await dbsession.flush()

    expired = WorkspaceShareToken(
        id=uuid4(),
        workspace_id=workspace.id,
        recipient_email="expired@test.com",
        token_hash="abc",
        salt="salt",
        permission_level="view",
        expires_at=datetime.now(UTC) - timedelta(hours=1),
    )
    valid = WorkspaceShareToken(
        id=uuid4(),
        workspace_id=workspace.id,
        recipient_email="valid@test.com",
        token_hash="def",
        salt="salt",
        permission_level="view",
        expires_at=datetime.now(UTC) + timedelta(hours=1),
    )
    dbsession.add_all([expired, valid])
    await dbsession.commit()

    dao = WorkSpaceDAO(dbsession)
    removed = await dao.clean_all_expired_share_tokens()
    assert removed == 1

    remaining = await dbsession.execute(select(WorkspaceShareToken))
    tokens = remaining.scalars().all()
    assert len(tokens) == 1
    assert tokens[0].recipient_email == "valid@test.com"


@pytest.mark.anyio
async def test_ensure_admin_user_promotes_existing(dbsession) -> None:
    user_db = SQLAlchemyUserDatabase(dbsession, User, OAuthAccount)
    user_manager = UserManager(user_db)

    existing = User(
        id=uuid4(),
        email="promote-me@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=False,
        is_verified=False,
    )
    dbsession.add(existing)
    await dbsession.commit()

    with (
        patch.object(settings, "admin_email", "promote-me@test.com"),
        patch.object(settings, "admin_password", "ignored"),
    ):
        await ensure_admin_user(dbsession, user_manager)

    updated = await user_manager.get_by_email("promote-me@test.com")
    assert updated.is_superuser is True
    assert updated.is_verified is True


# ---------------------------------------------------------------------------
# UserManager.update — who has to prove they know the current password
# ---------------------------------------------------------------------------


async def _password_user(dbsession) -> User:
    user = User(
        id=uuid4(),
        email=f"pwchange-{uuid4()}@test.com",
        hashed_password=PasswordHelper().hash("Tr0ut-Meadow-Quilt"),
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    dbsession.add(user)
    await dbsession.flush()
    return user


@pytest.mark.anyio
async def test_self_service_change_requires_the_current_password(dbsession) -> None:
    """PATCH /users/me (safe=True) must not accept a bare new password."""
    user_db = SQLAlchemyUserDatabase(dbsession, User, OAuthAccount)
    manager = UserManager(user_db)
    user = await _password_user(dbsession)

    with pytest.raises(InvalidPasswordException):
        await manager.update(UserUpdate(password="Kestrel-Vault-42"), user, safe=True)


@pytest.mark.anyio
async def test_self_service_change_accepts_the_correct_current_password(
    dbsession,
) -> None:
    user_db = SQLAlchemyUserDatabase(dbsession, User, OAuthAccount)
    manager = UserManager(user_db)
    user = await _password_user(dbsession)

    updated = await manager.update(
        UserUpdate(password="Kestrel-Vault-42", current_password="Tr0ut-Meadow-Quilt"),
        user,
        safe=True,
    )
    verified, _ = manager.password_helper.verify_and_update(
        "Kestrel-Vault-42", updated.hashed_password
    )
    assert verified


@pytest.mark.anyio
async def test_admin_set_password_does_not_require_the_current_password(
    dbsession,
) -> None:
    """Admins are authorised as admins, not as the account's owner.

    POST /api/admin/users/{id}/set-password calls update(safe=False) with no
    current_password — demanding one there made the endpoint impossible to use.
    """
    user_db = SQLAlchemyUserDatabase(dbsession, User, OAuthAccount)
    manager = UserManager(user_db)
    target = await _password_user(dbsession)

    updated = await manager.update(
        UserUpdate(password="Kestrel-Vault-42"), target, safe=False
    )
    verified, _ = manager.password_helper.verify_and_update(
        "Kestrel-Vault-42", updated.hashed_password
    )
    assert verified


@pytest.mark.anyio
async def test_admin_set_password_still_enforces_the_policy(dbsession) -> None:
    """Exempt from proving ownership, not from the password rules."""
    user_db = SQLAlchemyUserDatabase(dbsession, User, OAuthAccount)
    manager = UserManager(user_db)
    target = await _password_user(dbsession)

    with pytest.raises(InvalidPasswordException):
        await manager.update(UserUpdate(password="admin"), target, safe=False)
