"""Duplicate check and reader-mismatch refusal behind the batch import."""

import hashlib
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from httpx import AsyncClient, Response
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.models.users import User, get_jwt_strategy
from labnexus_server.db.models.workspace_models import WorkSpaceModel

_READERS = Path(__file__).resolve().parents[2] / "files" / "readers"
_NAD1 = _READERS / "tecan_spark" / "NAD1.xlsx"
_NAD2 = _READERS / "tecan_spark" / "NAD2.xlsx"
_SPARK = "Tecan Spark"


async def _workspace(client: AsyncClient, dbsession: AsyncSession) -> str:
    """Log a new user in and return a workspace of theirs."""
    user = User(
        id=uuid4(),
        email=f"batch-{uuid4()}@test.com",
        hashed_password="hashed",  # noqa: S106
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    dbsession.add(user)
    await dbsession.flush()
    ws = WorkSpaceModel(id=uuid4(), user_id=user.id, name="ws")
    dbsession.add(ws)
    await dbsession.flush()
    client.cookies.set("fastapiusersauth", await get_jwt_strategy().write_token(user))
    return str(ws.id)


async def _upload(
    client: AsyncClient, ws: str, path: Path, name: str, **form: Any
) -> Response:
    return await client.post(
        f"/api/files/spectrometer/upload?workspace_id={ws}",
        data={"model": _SPARK, **form},
        files={"file": (name, path.read_bytes())},
    )


def _candidate(path: Path) -> dict[str, Any]:
    contents = path.read_bytes()
    return {"size": len(contents), "sha256": hashlib.sha256(contents).hexdigest()}


async def _check(client: AsyncClient, ws: str, *paths: Path) -> Response:
    return await client.post(
        "/api/files/spectrometer/duplicates",
        json={"workspace_id": ws, "files": [_candidate(p) for p in paths]},
    )


@pytest.mark.anyio
async def test_identical_content_is_found_under_another_name(
    client: AsyncClient, dbsession: AsyncSession
) -> None:
    ws = await _workspace(client, dbsession)
    assert (await _check(client, ws, _NAD1)).json() == {"matches": [], "file_names": []}

    stored = await _upload(client, ws, _NAD1, "renamed.xlsx")
    assert stored.status_code == 200, stored.text

    body = (await _check(client, ws, _NAD1, _NAD2)).json()
    assert body["file_names"] == ["renamed.xlsx"]
    [match] = body["matches"]
    assert match["file_id"] == stored.json()["file_id"]
    assert match["file_name"] == "renamed.xlsx"
    assert match["sha256"] == _candidate(_NAD1)["sha256"]


@pytest.mark.anyio
async def test_check_is_scoped_to_an_editable_workspace(
    client: AsyncClient, dbsession: AsyncSession
) -> None:
    first = await _workspace(client, dbsession)
    await _upload(client, first, _NAD1, "NAD1.xlsx")

    second = await _workspace(client, dbsession)  # logs a second user in
    assert (await _check(client, second, _NAD1)).json()["matches"] == []
    assert (await _check(client, first, _NAD1)).status_code == 403


@pytest.mark.anyio
async def test_mismatch_is_refused_only_on_request(
    client: AsyncClient, dbsession: AsyncSession
) -> None:
    ws = await _workspace(client, dbsession)
    wrong = {"model": "Tecan Magellan", "reject_mismatch": "true"}

    refused = await _upload(client, ws, _NAD1, "NAD1.xlsx", **wrong)
    assert refused.status_code == 409
    assert refused.json()["sniff"]["instrument"] == _SPARK
    assert (await _check(client, ws, _NAD1)).json()["matches"] == []

    agreed = await _upload(client, ws, _NAD1, "NAD1.xlsx", reject_mismatch="true")
    assert agreed.status_code == 200, agreed.text
