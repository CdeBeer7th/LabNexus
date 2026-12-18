"""API tests for the case-study analysis endpoints (kinetics/analysis_views.py).

The engines are tested in ``test_case_study_engines.py``; here the concern is
the HTTP layer: access control, persistence as one document revision, and the
stored-analysis chain (layout -> initial rates -> rate fits -> profile).
"""

from __future__ import annotations

import json
from typing import Any
from uuid import uuid4

import pytest
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.dao.enzymeml_dao import EnzymeMLDAO
from labnexus_server.db.models.file_meta_models import FileDataStoreModel
from labnexus_server.db.models.users import User, get_jwt_strategy
from labnexus_server.db.models.workspace_models import WorkSpaceModel
from labnexus_server.tests.test_case_study_engines import _mm_document, _plate_document

_AUTH_COOKIE_NAME = "fastapiusersauth"

# Specific rates follow v = 5 S / (0.1 + S) umol/min/mg; the blank drifts.
_EPS_L_COUPLING = 6.22 * 0.35 * 2
_PROTEIN = 0.05
_BLANK = -0.002
_SUBSTRATE = {
    "A1": 0.02,
    "B1": 0.05,
    "C1": 0.1,
    "D1": 0.2,
    "E1": 0.4,
    "F1": 0.8,
    "G1": 1.6,
}
_LAYOUT_CSV = (
    "well,role,PPan [mM],protein:CoaBC [mg / ml]\n"
    + "".join(f"{w},sample,{s},{_PROTEIN}\n" for w, s in _SUBSTRATE.items())
    + "H1,blank,0,0\n"
)


def _slopes() -> dict[str, float]:
    slopes = {
        w: -(5 * s / (0.1 + s)) * _PROTEIN * _EPS_L_COUPLING + _BLANK
        for w, s in _SUBSTRATE.items()
    }
    slopes["H1"] = _BLANK
    return slopes


async def _make_user(dbsession: AsyncSession) -> User:
    user = User(
        id=uuid4(),
        email=f"cases-{uuid4()}@test.com",
        hashed_password="hashed",  # noqa: S106
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    dbsession.add(user)
    await dbsession.flush()
    return user


async def _login(client: AsyncClient, user: User) -> None:
    client.cookies.set(_AUTH_COOKIE_NAME, await get_jwt_strategy().write_token(user))


async def _make_file(
    dbsession: AsyncSession, owner: User, document: dict[str, Any]
) -> str:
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
    )
    dbsession.add(row)
    await dbsession.flush()
    await EnzymeMLDAO(dbsession).replace_state(row.id, document, user_id=owner.id)
    return str(row.id)


async def _document(client: AsyncClient, file_id: str) -> dict[str, Any]:
    response = await client.get(f"/api/enzymeml/{file_id}/document")
    assert response.status_code == 200, response.text
    return response.json()


@pytest.mark.anyio
async def test_plate_chain_layout_rates_fits_profile(
    client: AsyncClient, dbsession: AsyncSession
) -> None:
    """Layout persists as one revision; each later step reads the stored one."""
    owner = await _make_user(dbsession)
    file_id = await _make_file(
        dbsession, owner, _plate_document(list(_slopes()), _slopes())
    )
    await _login(client, owner)
    base = f"/api/files/enzymeml/{file_id}"

    before = await _document(client, file_id)
    layout = await client.post(
        f"{base}/layout",
        json={
            "layout_csv": _LAYOUT_CSV,
            "persist": True,
            "expected_revision": before["revision"],
        },
    )
    assert layout.status_code == 200, layout.text
    body = layout.json()
    assert body["persisted"] is True
    assert body["revision"] == before["revision"] + 1
    assert body["audit"]["blank_measurements"] == ["well_H1"]
    after = await _document(client, file_id)
    assert after["revision"] == before["revision"] + 1
    assert any(p["id"] == "CoaBC" for p in after["document"]["proteins"])

    stale = await client.post(
        f"{base}/layout",
        json={
            "layout_csv": _LAYOUT_CSV,
            "persist": True,
            "expected_revision": before["revision"],
        },
    )
    assert stale.status_code in (200, 409), "an unchanged re-apply may be a no-op"

    rates = await client.post(
        f"{base}/initial-rates",
        json={
            "window": {"mode": "fixed", "t_start": 0, "t_end": 2},
            "signal_species": "NADH",
            "signal_direction": "decrease",
            "extinction_coefficient": 6.22,
            "path_length_cm": 0.35,
            "coupling_factor": 2,
            "protein_id": "CoaBC",
            "label": "PPCS run 1",
        },
    )
    assert rates.status_code == 200, rates.text
    rate_body = rates.json()
    by_id = {r["measurement_id"]: r for r in rate_body["rows"]}
    assert by_id["well_C1"]["specific_rate"] == pytest.approx(2.5, rel=1e-6)
    rates_id = rate_body["analysis_id"]

    fits = await client.post(
        f"{base}/rate-fits",
        json={
            "rates_analysis_id": rates_id,
            "models": [
                {"template": "michaelis_menten", "variables": {"A": "PPan"}},
                {"template": "substrate_inhibition", "variables": {"A": "PPan"}},
            ],
            "n_starts": 3,
        },
    )
    assert fits.status_code == 200, fits.text
    comparison = fits.json()
    assert len(comparison["fits"]) == 2
    mm = next(f for f in comparison["fits"] if f["model"]["name"] == "michaelis_menten")
    values = {p["symbol"]: p["value"] for p in mm["parameters"]}
    assert values["Vmax"] == pytest.approx(5.0, rel=1e-3)
    assert values["Km_A"] == pytest.approx(0.1, rel=1e-3)
    assert {"aic", "aicc", "bic", "chi2", "reduced_chi2"} <= set(mm)

    profile = await client.post(
        f"{base}/rate-fits/profile",
        json={
            "rates_analysis_id": rates_id,
            "model": {"template": "michaelis_menten", "variables": {"A": "PPan"}},
            "symbols": ["Km_A"],
            "n_points": 11,
            "n_starts": 2,
        },
    )
    assert profile.status_code == 200, profile.text
    assert profile.json()["profiles"][0]["symbol"] == "Km_A"

    listed = await client.get(f"{base}/analyses")
    assert listed.status_code == 200
    kinds = sorted(a["kind"] for a in listed.json())
    assert kinds.count("layout") >= 1
    assert {"initial_rates", "model_comparison", "profile"} <= set(kinds)
    one = await client.get(f"{base}/analyses/{rates_id}")
    assert one.status_code == 200
    assert one.json()["label"] == "PPCS run 1"
    assert one.json()["result"]["rows"]

    missing_rates = await client.post(
        f"{base}/rate-fits",
        json={
            "rates_analysis_id": str(uuid4()),
            "models": [{"template": "michaelis_menten"}],
        },
    )
    assert missing_rates.status_code == 404

    deleted = await client.delete(f"{base}/analyses/{rates_id}")
    assert deleted.status_code == 204
    gone = await client.get(f"{base}/analyses/{rates_id}")
    assert gone.status_code == 404


@pytest.mark.anyio
async def test_simulate_and_transform_persist_as_revisions(
    client: AsyncClient, dbsession: AsyncSession
) -> None:
    owner = await _make_user(dbsession)
    file_id = await _make_file(dbsession, owner, _mm_document())
    await _login(client, owner)
    base = f"/api/files/enzymeml/{file_id}"
    start = await _document(client, file_id)
    count = len(start["document"]["measurements"])

    preview = await client.post(
        f"{base}/simulate", json={"from_measurements": True, "store": False}
    )
    assert preview.status_code == 200, preview.text
    assert preview.json()["persisted"] is False
    assert (await _document(client, file_id))["revision"] == start["revision"]

    simulated = await client.post(
        f"{base}/simulate",
        json={
            "conditions": [{"initial": {"S": 50, "E": 0.05}, "times": [0, 60, 120]}],
            "persist": True,
        },
    )
    assert simulated.status_code == 200, simulated.text
    after = await _document(client, file_id)
    assert after["revision"] == start["revision"] + 1
    assert len(after["document"]["measurements"]) == count + 1
    new = after["document"]["measurements"][-1]
    assert all(e["is_simulated"] for e in new["species_data"])

    bad = await client.post(
        f"{base}/simulate", json={"parameters": {"nope": 1}, "from_measurements": True}
    )
    assert bad.status_code == 422

    transformed = await client.post(
        f"{base}/transforms",
        json={
            "operations": [{"op": "time_offset", "value": 30, "group_ids": ["S20.0"]}],
            "persist": True,
        },
    )
    assert transformed.status_code == 200, transformed.text
    record = transformed.json()
    assert record["steps"][0]["series"] > 0
    final = await _document(client, file_id)
    assert final["revision"] == after["revision"] + 1
    shifted = next(
        m for m in final["document"]["measurements"] if m.get("group_id") == "S20.0"
    )
    assert shifted["species_data"][0]["time"][0] == pytest.approx(30.0)
    stored = await client.get(f"{base}/analyses", params={"kind": "transform"})
    assert len(stored.json()) == 1

    nothing = await client.post(
        f"{base}/transforms",
        json={"operations": [{"op": "time_zero", "group_ids": ["none"]}]},
    )
    assert nothing.status_code == 422


@pytest.mark.anyio
async def test_table_import_is_flagged_and_creates_species(
    client: AsyncClient, dbsession: AsyncSession
) -> None:
    owner = await _make_user(dbsession)
    file_id = await _make_file(dbsession, owner, _plate_document(["A1"], {"A1": -0.05}))
    await _login(client, owner)
    content = b"t,3PG,2PG\n0,10,0\n60,8,1.5\n120,6,3\n"
    mapping = {
        "time_column": "t",
        "columns_are": "species",
        "species_columns": [
            {"column": "3PG", "species_id": "pg3"},
            {"column": "2PG", "species_id": "pg2"},
        ],
    }
    response = await client.post(
        f"/api/files/enzymeml/{file_id}/import-table",
        files={"file": ("course.csv", content, "text/csv")},
        data={"mapping": json.dumps(mapping), "persist": "true"},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["persisted"] is True
    assert "not an instrument export" in body["requires_curation"][0]
    assert any("curate their identity" in c for c in body["requires_curation"])
    document = (await _document(client, file_id))["document"]
    assert {"pg3", "pg2"} <= {s["id"] for s in document["small_molecules"]}

    broken = await client.post(
        f"/api/files/enzymeml/{file_id}/import-table",
        files={"file": ("course.csv", content, "text/csv")},
        data={"mapping": json.dumps({"time_column": "missing", "species_id": "x"})},
    )
    assert broken.status_code == 422


@pytest.mark.anyio
async def test_strangers_are_refused(
    client: AsyncClient, dbsession: AsyncSession
) -> None:
    owner = await _make_user(dbsession)
    file_id = await _make_file(dbsession, owner, _plate_document(["A1"], {"A1": -0.05}))
    await _login(client, await _make_user(dbsession))
    base = f"/api/files/enzymeml/{file_id}"
    assert (
        await client.post(f"{base}/layout", json={"layout_csv": _LAYOUT_CSV})
    ).status_code == 403
    assert (await client.post(f"{base}/initial-rates", json={})).status_code == 403
    assert (
        await client.post(
            f"{base}/transforms", json={"operations": [{"op": "time_zero"}]}
        )
    ).status_code == 403
    assert (await client.get(f"{base}/analyses")).status_code == 403
    assert (await client.delete(f"{base}/analyses/{uuid4()}")).status_code == 403


@pytest.mark.anyio
async def test_rate_law_templates_listed(
    client: AsyncClient, dbsession: AsyncSession
) -> None:
    await _login(client, await _make_user(dbsession))
    response = await client.get("/api/kinetics/rate-law-templates")
    assert response.status_code == 200
    assert "michaelis_menten" in response.json()
