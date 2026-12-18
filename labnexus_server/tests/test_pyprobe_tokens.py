"""Tests for pyProbe access tokens: minting, listing, deletion, and the
``email + token`` exchange that hands a bench client a session JWT.

Also covers the default-workspace rule: a spectrometer upload that names no
workspace lands in the owner's "Pyprobe" workspace, created on first use.
"""

from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from fastapi import FastAPI
from httpx import AsyncClient

from labnexus_server.db.dao.pyprobe_token_dao import (
    PyProbeTokenDAO,
    hash_pyprobe_token,
)
from labnexus_server.db.dao.workspace_dao import (
    PYPROBE_WORKSPACE_NAME,
    WorkSpaceDAO,
)
from labnexus_server.db.models.pyprobe_models import PyProbeToken
from labnexus_server.db.models.users import User, current_active_user
from labnexus_server.web.api.pyprobe.tokens import (
    PYPROBE_CLAIM,
    mint_pyprobe_session_token,
    request_has_pyprobe_session,
)


async def _make_user(dbsession, *, email: str | None = None, **kwargs) -> User:
    user = User(
        id=uuid4(),
        email=email or f"pyprobe-{uuid4()}@test.com",
        hashed_password="hashed",
        is_active=kwargs.pop("is_active", True),
        is_superuser=False,
        is_verified=kwargs.pop("is_verified", True),
        **kwargs,
    )
    dbsession.add(user)
    await dbsession.flush()
    return user


# ── DAO ──────────────────────────────────────────────────────────────────────


@pytest.mark.anyio
async def test_create_token_stores_only_the_hash(dbsession) -> None:
    user = await _make_user(dbsession)
    dao = PyProbeTokenDAO(dbsession)

    record, raw = await dao.create_token(
        user_id=user.id,
        name="Bench 3",
        expires_in_days=30,
    )

    assert raw.startswith("lnxp_")
    assert record.token_hash == hash_pyprobe_token(raw)
    # The raw secret must be unrecoverable from the row.
    assert raw not in (record.token_hash, record.token_prefix)
    assert raw.startswith(record.token_prefix)
    assert record.expires_at > datetime.now(UTC)


@pytest.mark.anyio
async def test_find_valid_matches_only_the_right_token(dbsession) -> None:
    user = await _make_user(dbsession)
    dao = PyProbeTokenDAO(dbsession)
    _, raw = await dao.create_token(user_id=user.id, name="a", expires_in_days=7)

    found = await dao.find_valid(raw)
    assert found is not None
    assert found.user_id == user.id
    assert await dao.find_valid(raw + "x") is None


@pytest.mark.anyio
async def test_find_valid_ignores_expired_tokens(dbsession) -> None:
    user = await _make_user(dbsession)
    dao = PyProbeTokenDAO(dbsession)
    record, raw = await dao.create_token(
        user_id=user.id,
        name="stale",
        expires_in_days=1,
    )
    record.expires_at = datetime.now(UTC) - timedelta(seconds=1)
    await dbsession.flush()

    assert await dao.find_valid(raw) is None


@pytest.mark.anyio
async def test_delete_is_scoped_to_the_owner(dbsession) -> None:
    owner = await _make_user(dbsession)
    other = await _make_user(dbsession)
    dao = PyProbeTokenDAO(dbsession)
    record, _ = await dao.create_token(
        user_id=owner.id,
        name="mine",
        expires_in_days=7,
    )

    assert await dao.delete_for_user(record.id, other.id) is False
    assert await dao.get_for_user(record.id, owner.id) is not None
    assert await dao.delete_for_user(record.id, owner.id) is True
    assert await dao.get_for_user(record.id, owner.id) is None


# ── Session JWT helpers ──────────────────────────────────────────────────────


class _FakeRequest:
    def __init__(self, authorization: str | None = None) -> None:
        self.headers = (
            {}
            if authorization is None
            else {
                "Authorization": authorization,
            }
        )


@pytest.mark.anyio
async def test_pyprobe_session_token_is_recognised(dbsession) -> None:
    user = await _make_user(dbsession)
    token = mint_pyprobe_session_token(user, 600)

    assert request_has_pyprobe_session(_FakeRequest(f"Bearer {token}")) is True
    assert request_has_pyprobe_session(_FakeRequest()) is False
    assert request_has_pyprobe_session(_FakeRequest(f"Bearer {token}x")) is False
    # A claim in an unsigned token must not be enough to waive CAPTCHA.
    import jwt as pyjwt

    forged = pyjwt.encode(
        {"sub": str(user.id), "aud": ["fastapi-users:auth"], PYPROBE_CLAIM: True},
        "not-the-server-secret-but-long-enough-for-hs256",
        algorithm="HS256",
    )
    assert request_has_pyprobe_session(_FakeRequest(f"Bearer {forged}")) is False


# ── Token management API ─────────────────────────────────────────────────────


@pytest.mark.anyio
async def test_token_lifecycle_via_api(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession,
) -> None:
    user = await _make_user(dbsession)
    fastapi_app.dependency_overrides[current_active_user] = lambda: user

    created = await client.post(
        "/api/pyprobe/tokens",
        json={"name": "Bench 3", "expires_in_days": 30},
    )
    assert created.status_code == 201
    body = created.json()
    assert body["token"].startswith("lnxp_")
    assert body["expired"] is False

    listed = await client.get("/api/pyprobe/tokens")
    assert listed.status_code == 200
    rows = listed.json()
    assert [r["id"] for r in rows] == [body["id"]]
    # The secret is shown exactly once, at creation.
    assert "token" not in rows[0]

    deleted = await client.delete(f"/api/pyprobe/tokens/{body['id']}")
    assert deleted.status_code == 204
    assert (await client.get("/api/pyprobe/tokens")).json() == []
    # Deleting again is a 404, not a silent success.
    assert (await client.delete(f"/api/pyprobe/tokens/{body['id']}")).status_code == 404


@pytest.mark.anyio
async def test_cannot_delete_another_users_token(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession,
) -> None:
    owner = await _make_user(dbsession)
    other = await _make_user(dbsession)
    fastapi_app.dependency_overrides[current_active_user] = lambda: owner
    created = await client.post("/api/pyprobe/tokens", json={"name": "mine"})
    token_id = created.json()["id"]

    fastapi_app.dependency_overrides[current_active_user] = lambda: other
    assert (await client.get("/api/pyprobe/tokens")).json() == []
    assert (await client.delete(f"/api/pyprobe/tokens/{token_id}")).status_code == 404


@pytest.mark.anyio
async def test_token_ttl_is_bounded(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession,
) -> None:
    user = await _make_user(dbsession)
    fastapi_app.dependency_overrides[current_active_user] = lambda: user

    for days in (0, 366):
        response = await client.post(
            "/api/pyprobe/tokens",
            json={"name": "bad ttl", "expires_in_days": days},
        )
        assert response.status_code == 422


# ── The exchange endpoint ────────────────────────────────────────────────────


async def _mint_via_api(client: AsyncClient, name: str = "bench") -> dict:
    response = await client.post("/api/pyprobe/tokens", json={"name": name})
    assert response.status_code == 201
    return response.json()


@pytest.mark.anyio
async def test_exchange_returns_a_usable_session(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession,
) -> None:
    user = await _make_user(dbsession)
    fastapi_app.dependency_overrides[current_active_user] = lambda: user
    created = await _mint_via_api(client)
    fastapi_app.dependency_overrides.pop(current_active_user)

    response = await client.post(
        "/auth/pyprobe/token",
        json={"email": user.email, "token": created["token"]},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["token_type"] == "bearer"
    assert body["user_id"] == str(user.id)
    assert body["default_workspace_name"] == PYPROBE_WORKSPACE_NAME
    assert 0 < body["expires_in"] <= 43200
    assert request_has_pyprobe_session(
        _FakeRequest(f"Bearer {body['access_token']}"),
    )

    # Exchanging stamps last_used_at so a stale token is identifiable.
    refreshed = await dbsession.get(PyProbeToken, created["id"])
    await dbsession.refresh(refreshed)
    assert refreshed.last_used_at is not None


@pytest.mark.anyio
async def test_exchange_rejects_wrong_email_and_bad_token(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession,
) -> None:
    user = await _make_user(dbsession)
    fastapi_app.dependency_overrides[current_active_user] = lambda: user
    created = await _mint_via_api(client)
    fastapi_app.dependency_overrides.pop(current_active_user)

    wrong_email = await client.post(
        "/auth/pyprobe/token",
        json={"email": "someone.else@test.com", "token": created["token"]},
    )
    assert wrong_email.status_code == 401

    wrong_token = await client.post(
        "/auth/pyprobe/token",
        json={"email": user.email, "token": "lnxp_not-a-real-token"},
    )
    assert wrong_token.status_code == 401
    # Same opaque message either way — no oracle for which half was wrong.
    assert wrong_email.json()["detail"] == wrong_token.json()["detail"]


@pytest.mark.anyio
async def test_exchange_email_match_is_case_insensitive(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession,
) -> None:
    user = await _make_user(dbsession)
    fastapi_app.dependency_overrides[current_active_user] = lambda: user
    created = await _mint_via_api(client)
    fastapi_app.dependency_overrides.pop(current_active_user)

    response = await client.post(
        "/auth/pyprobe/token",
        json={"email": user.email.upper(), "token": created["token"]},
    )
    assert response.status_code == 200


@pytest.mark.anyio
async def test_exchange_rejects_inactive_user(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession,
) -> None:
    user = await _make_user(dbsession)
    fastapi_app.dependency_overrides[current_active_user] = lambda: user
    created = await _mint_via_api(client)
    fastapi_app.dependency_overrides.pop(current_active_user)

    user.is_active = False
    await dbsession.flush()

    response = await client.post(
        "/auth/pyprobe/token",
        json={"email": user.email, "token": created["token"]},
    )
    assert response.status_code == 401


@pytest.mark.anyio
async def test_session_never_outlives_the_access_token(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession,
) -> None:
    user = await _make_user(dbsession)
    fastapi_app.dependency_overrides[current_active_user] = lambda: user
    created = await _mint_via_api(client)
    fastapi_app.dependency_overrides.pop(current_active_user)

    record = await dbsession.get(PyProbeToken, created["id"])
    record.expires_at = datetime.now(UTC) + timedelta(minutes=5)
    await dbsession.flush()

    response = await client.post(
        "/auth/pyprobe/token",
        json={"email": user.email, "token": created["token"]},
    )
    assert response.status_code == 200
    assert response.json()["expires_in"] <= 300


# ── Default workspace ────────────────────────────────────────────────────────


@pytest.mark.anyio
async def test_pyprobe_workspace_is_created_once(dbsession) -> None:
    user = await _make_user(dbsession)
    dao = WorkSpaceDAO(dbsession)

    first = await dao.get_or_create_pyprobe_workspace(user)
    second = await dao.get_or_create_pyprobe_workspace(user)

    assert first.name == PYPROBE_WORKSPACE_NAME
    assert first.id == second.id
    assert first.user_id == user.id


@pytest.mark.anyio
async def test_pyprobe_workspace_is_per_user(dbsession) -> None:
    one = await _make_user(dbsession)
    two = await _make_user(dbsession)
    dao = WorkSpaceDAO(dbsession)

    assert (await dao.get_or_create_pyprobe_workspace(one)).id != (
        await dao.get_or_create_pyprobe_workspace(two)
    ).id


# ── End to end ───────────────────────────────────────────────────────────────


@pytest.mark.anyio
async def test_bench_client_round_trip(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession,
) -> None:
    """Mint in the browser, exchange at the bench, then call /api as pyProbe.

    The last step runs with no dependency override: the bearer token has to
    satisfy the real ``current_active_user``, which is the whole point.
    """
    user = await _make_user(dbsession)
    fastapi_app.dependency_overrides[current_active_user] = lambda: user
    created = await _mint_via_api(client, name="Bench 3")
    fastapi_app.dependency_overrides.pop(current_active_user)

    exchange = await client.post(
        "/auth/pyprobe/token",
        json={"email": user.email, "token": created["token"]},
    )
    assert exchange.status_code == 200
    session_jwt = exchange.json()["access_token"]

    authed = await client.get(
        "/api/pyprobe/tokens",
        headers={"Authorization": f"Bearer {session_jwt}"},
    )
    assert authed.status_code == 200
    assert [row["id"] for row in authed.json()] == [created["id"]]

    # Revoking the access token kills the bench client's next exchange, even
    # though the session JWT it already holds is still within its lifetime.
    fastapi_app.dependency_overrides[current_active_user] = lambda: user
    assert (
        await client.delete(f"/api/pyprobe/tokens/{created['id']}")
    ).status_code == 204
    fastapi_app.dependency_overrides.pop(current_active_user)

    replay = await client.post(
        "/auth/pyprobe/token",
        json={"email": user.email, "token": created["token"]},
    )
    assert replay.status_code == 401


@pytest.mark.anyio
async def test_spectrometer_upload_defaults_to_pyprobe_workspace(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession,
) -> None:
    """An upload with no workspace_id lands in the owner's Pyprobe workspace."""
    from labnexus_plate_parsers import UnifiedPlateReaderOutput

    from labnexus_server.db.models.file_meta_models import FileDataStoreModel

    user = await _make_user(dbsession)
    fastapi_app.dependency_overrides[current_active_user] = lambda: user

    # An empty-but-valid UnifiedPlateReaderOutput: this test is about where
    # the file lands, not about parsing, so the pre-parsed path is used.
    structured = UnifiedPlateReaderOutput().model_dump_json()
    response = await client.post(
        "/api/files/spectrometer/upload",
        data={"model": "Tecan Spark", "structured": structured},
        files={"file": ("run.xlsx", b"raw-bytes", "application/vnd.ms-excel")},
    )
    assert response.status_code == 200, response.text

    stored = await dbsession.get(FileDataStoreModel, response.json()["file_id"])
    workspace = await WorkSpaceDAO(dbsession).get_or_create_pyprobe_workspace(user)
    assert stored.workspace_id == workspace.id
    assert workspace.name == PYPROBE_WORKSPACE_NAME


@pytest.mark.anyio
async def test_spectrometer_upload_returns_its_own_file_id(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession,
) -> None:
    """The returned file_id is the uploaded file's, not the user's newest file.

    Stands in for a concurrent pyProbe sync: another file of the same user
    whose uploaded_date sorts after this upload's must not be returned.
    """
    import uuid

    from labnexus_plate_parsers import UnifiedPlateReaderOutput

    from labnexus_server.db.models.file_meta_models import FileDataStoreModel

    user = await _make_user(dbsession)
    fastapi_app.dependency_overrides[current_active_user] = lambda: user

    other_id = uuid.uuid4()
    dbsession.add(
        FileDataStoreModel(
            id=other_id,
            uploaded_date="9999-12-31 23:59:59",
            last_modified="9999-12-31 23:59:59",
            file_name="other.xlsx",
            file_type="xlsx",
            file_size=1,
            file_content=b"x",
            user_id=user.id,
        )
    )
    await dbsession.flush()

    structured = UnifiedPlateReaderOutput().model_dump_json()
    response = await client.post(
        "/api/files/spectrometer/upload",
        data={"model": "Tecan Spark", "structured": structured},
        files={"file": ("mine.xlsx", b"raw-bytes", "application/vnd.ms-excel")},
    )
    assert response.status_code == 200, response.text

    file_id = response.json()["file_id"]
    assert file_id != str(other_id)
    stored = await dbsession.get(FileDataStoreModel, file_id)
    assert stored.file_name == "mine.xlsx"
