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


async def _stored(client: AsyncClient, ws: str, path: Path) -> str:
    response = await _upload(client, ws, path, path.name)
    assert response.status_code == 200, response.text
    return str(response.json()["file_id"])


async def _document(client: AsyncClient, ws: str) -> str:
    """Store an empty v2 document and return its id."""
    response = await client.post(
        f"/api/files/upload/enzymeml-json2?workspace_id={ws}&filename=doc.json",
        json={"name": "doc", "version": "2.0"},
    )
    assert response.status_code == 200, response.text
    return str(response.json()["new_id"])


@pytest.mark.anyio
async def test_batch_mapping_matches_single_and_isolates_failures(
    client: AsyncClient, dbsession: AsyncSession
) -> None:
    ws = await _workspace(client, dbsession)
    first, second = await _stored(client, ws, _NAD1), await _stored(client, ws, _NAD2)
    missing = str(uuid4())
    options = {"document_name": "plate"}

    response = await client.post(
        "/api/files/spectrometer/enzymeml",
        json={
            "files": [
                {"spec_id": i, "request": options} for i in (first, missing, second)
            ]
        },
    )
    assert response.status_code == 200, response.text
    one, none, two = response.json()["results"]
    assert none["error"]["status"] == 404
    assert "result" not in none
    for entry, spec_id in ((one, first), (two, second)):
        single = await client.post(
            f"/api/files/spectrometer/{spec_id}/enzymeml", json=options
        )
        assert entry["spec_id"] == spec_id
        assert entry["result"].keys() == single.json().keys()
        assert entry["result"]["audit"] == single.json()["audit"]
        assert entry["result"]["measurement_count"] > 0


@pytest.mark.anyio
async def test_batch_mapping_hides_other_users_files(
    client: AsyncClient, dbsession: AsyncSession
) -> None:
    ws = await _workspace(client, dbsession)
    spec_id = await _stored(client, ws, _NAD1)
    await _workspace(client, dbsession)  # logs a second user in

    response = await client.post(
        "/api/files/spectrometer/enzymeml", json={"files": [{"spec_id": spec_id}]}
    )
    [entry] = response.json()["results"]
    assert entry["error"]["status"] == 403
    assert "result" not in entry


@pytest.mark.anyio
@pytest.mark.parametrize("write_references", [True, False])
async def test_batch_links_write_at_most_one_revision(
    client: AsyncClient, dbsession: AsyncSession, write_references: bool
) -> None:
    ws = await _workspace(client, dbsession)
    specs = [await _stored(client, ws, p) for p in (_NAD1, _NAD2)]
    doc = await _document(client, ws)
    # The first write to a new document also ingests it, as a revision of its own.
    primed = await client.patch(
        f"/api/enzymeml/{doc}/document", json={"description": "primed"}
    )
    assert primed.status_code == 200, primed.text
    before = (await client.get(f"/api/enzymeml/{doc}/revision")).json()["revision"]

    response = await client.post(
        f"/api/files/enzymeml/{doc}/spectrometer-links",
        json={
            "links": [
                {"spectrometer_file_id": s, "label": "Whole plate"} for s in specs
            ],
            "write_references": write_references,
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["created"] == 2
    assert list(body["references"]) == specs

    links = (await client.get(f"/api/files/enzymeml/{doc}/spectrometer-links")).json()
    assert {link["spectrometer_file_id"] for link in links} == set(specs)
    after = (await client.get(f"/api/enzymeml/{doc}/revision")).json()["revision"]
    assert after - before == (1 if write_references else 0)


@pytest.mark.anyio
async def test_batch_links_are_refused_whole_without_access(
    client: AsyncClient, dbsession: AsyncSession
) -> None:
    ws = await _workspace(client, dbsession)
    foreign = await _stored(client, ws, _NAD1)
    ws = await _workspace(client, dbsession)  # logs a second user in
    own, doc = await _stored(client, ws, _NAD2), await _document(client, ws)

    url = f"/api/files/enzymeml/{doc}/spectrometer-links"
    response = await client.post(
        url, json={"links": [{"spectrometer_file_id": s} for s in (own, foreign)]}
    )
    assert response.status_code == 403
    assert (await client.get(url)).json() == []
