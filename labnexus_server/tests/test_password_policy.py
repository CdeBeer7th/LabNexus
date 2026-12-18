"""Tests for the server-side password policy (security review finding #3).

The policy previously lived only in the React client, so these cover both the
pure rules and the HTTP path the pentest used to bypass them: posting straight
to /auth/register.
"""

from unittest.mock import AsyncMock, patch
from uuid import uuid4

import pytest
from fastapi import FastAPI
from fastapi_users.exceptions import InvalidPasswordException
from httpx import AsyncClient

from labnexus_server.db.models.users import User, UserCreate, UserManager
from labnexus_server.password_policy import (
    MAX_LENGTH,
    MIN_LENGTH,
    PasswordPolicyError,
    validate_password_policy,
)

#: Long, mixed-class, not derived from any test email, and no dictionary root.
STRONG_PASSWORD = "Tr0ut-Meadow-Quilt"


# ---------------------------------------------------------------------------
# validate_password_policy — the rules themselves
# ---------------------------------------------------------------------------


def test_strong_password_is_accepted() -> None:
    validate_password_policy(STRONG_PASSWORD, "someone@example.org")


@pytest.mark.parametrize(
    "password",
    [
        "a",  # the exact 1-character password the pentest registered
        "Ab1!",
        "Ab1!567",  # one short of the minimum
    ],
)
def test_short_passwords_are_rejected(password: str) -> None:
    with pytest.raises(PasswordPolicyError) as exc:
        validate_password_policy(password, "someone@example.org")
    assert f"at least {MIN_LENGTH} characters" in exc.value.reason


def test_minimum_length_is_eight() -> None:
    assert MIN_LENGTH == 8
    validate_password_policy("Kx7#mQp2", "someone@example.org")


def test_overlong_password_is_rejected() -> None:
    with pytest.raises(PasswordPolicyError) as exc:
        validate_password_policy("Aa1!" * 40, "someone@example.org")
    assert f"at most {MAX_LENGTH}" in exc.value.reason


@pytest.mark.parametrize(
    "password",
    [
        "alllowercaseletters",  # one class
        "ALLUPPERCASELETTERS",  # one class
        "1234567890123456",  # one class
        "lowerandUPPERonly",  # two classes
    ],
)
def test_insufficient_character_variety_is_rejected(password: str) -> None:
    with pytest.raises(PasswordPolicyError) as exc:
        validate_password_policy(password, "someone@example.org")
    assert "lowercase letters, uppercase letters, digits, symbols" in exc.value.reason


def test_three_of_four_classes_is_enough() -> None:
    """A passphrase with no symbol still passes on length + three classes."""
    validate_password_policy("Marmalade7Ferry", "someone@example.org")


def test_repeated_characters_are_rejected() -> None:
    """Satisfies the class rule but has almost no entropy."""
    with pytest.raises(PasswordPolicyError) as exc:
        validate_password_policy("aaaaaaA1!", "someone@example.org")
    assert "different characters" in exc.value.reason


def test_surrounding_whitespace_is_rejected() -> None:
    with pytest.raises(PasswordPolicyError) as exc:
        validate_password_policy(" Tr0ut-Meadow ", "someone@example.org")
    assert "whitespace" in exc.value.reason


# ---------------------------------------------------------------------------
# Guessing resistance: dictionary roots, leetspeak and keyboard walks
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "password",
    [
        "Password1!",
        "P@ssw0rd2024",  # leetspeak plus a year of decoration
        "Passw0rd!",
        "Qwerty123!",
        "Letmein99!",
        "Adm1nistrator!",
        "LabNexus2026!",  # the product's own name
        "Welcome123!",
        "Ch4ngeMe99!",
    ],
)
def test_common_roots_are_rejected_through_decoration(password: str) -> None:
    with pytest.raises(PasswordPolicyError) as exc:
        validate_password_policy(password, "someone@example.org")
    assert "too common" in exc.value.reason


# ---------------------------------------------------------------------------
# Passwords derived from the account's own identifier
# ---------------------------------------------------------------------------


def test_password_equal_to_email_is_rejected() -> None:
    """The second case the pentest registered successfully."""
    email = "weak2@sandbox-test.com"
    with pytest.raises(PasswordPolicyError) as exc:
        validate_password_policy(email, email)
    assert "email address" in exc.value.reason


def test_password_containing_email_local_part_is_rejected() -> None:
    with pytest.raises(PasswordPolicyError) as exc:
        validate_password_policy("Marigold7!", "marigold@example.org")
    assert "email address" in exc.value.reason


def test_password_containing_a_local_part_fragment_is_rejected() -> None:
    with pytest.raises(PasswordPolicyError) as exc:
        validate_password_policy("Jansen42!Xy", "jansen.pieter@example.org")
    assert "email address" in exc.value.reason


def test_identifier_check_is_skipped_without_an_email() -> None:
    validate_password_policy(STRONG_PASSWORD, None)


# ---------------------------------------------------------------------------
# UserManager.validate_password — the fastapi-users integration
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_user_manager_rejects_weak_password() -> None:
    manager = UserManager(AsyncMock())
    candidate = UserCreate(email="new-user@test.com", password="a")
    with pytest.raises(InvalidPasswordException) as exc:
        await manager.validate_password("a", candidate)
    assert f"at least {MIN_LENGTH} characters" in exc.value.reason


@pytest.mark.anyio
async def test_user_manager_accepts_strong_password() -> None:
    manager = UserManager(AsyncMock())
    candidate = UserCreate(email="new-user@test.com", password=STRONG_PASSWORD)
    await manager.validate_password(STRONG_PASSWORD, candidate)


@pytest.mark.anyio
async def test_user_manager_checks_against_an_existing_users_email() -> None:
    """Password changes and resets pass the User model, not the create schema."""
    manager = UserManager(AsyncMock())
    user = User(
        id=uuid4(),
        email="marigold@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    with pytest.raises(InvalidPasswordException) as exc:
        await manager.validate_password("Marigold7!", user)
    assert "email address" in exc.value.reason


# ---------------------------------------------------------------------------
# HTTP: the exact requests the pentest used
# ---------------------------------------------------------------------------


@pytest.mark.anyio
async def test_register_rejects_one_character_password(
    fastapi_app: FastAPI,
    client: AsyncClient,
) -> None:
    """`curl -d '{"email":..., "password":"a"}' /auth/register` returned 201."""
    response = await client.post(
        "/auth/register",
        json={"email": f"weak-{uuid4()}@test.com", "password": "a"},
    )
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "REGISTER_INVALID_PASSWORD"


@pytest.mark.anyio
async def test_register_rejects_password_equal_to_email(
    fastapi_app: FastAPI,
    client: AsyncClient,
) -> None:
    email = f"weak-{uuid4()}@test.com"
    response = await client.post(
        "/auth/register",
        json={"email": email, "password": email},
    )
    assert response.status_code == 400
    assert response.json()["detail"]["code"] == "REGISTER_INVALID_PASSWORD"


@pytest.mark.anyio
async def test_register_accepts_a_compliant_password(
    fastapi_app: FastAPI,
    client: AsyncClient,
) -> None:
    """The policy must not lock out legitimate registrations."""
    with patch(
        "labnexus_server.db.models.users.get_email_sender",
        return_value=None,
    ):
        response = await client.post(
            "/auth/register",
            json={"email": f"good-{uuid4()}@test.com", "password": STRONG_PASSWORD},
        )
    assert response.status_code == 201
