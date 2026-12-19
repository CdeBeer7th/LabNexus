"""Opentrons protocol import: volume tracking, report, mapping and endpoints."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pyenzyme as pe
import pytest
from httpx import AsyncClient
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.dao.enzymeml_dao import EnzymeMLDAO
from labnexus_server.db.models.file_meta_models import SpectrometerMeasurementLink
from labnexus_server.db.models.workspace_models import WorkSpaceModel
from labnexus_server.opentrons_bridge import (
    MappingOptions,
    ProtocolMappingError,
    ProtocolReport,
    SimulatorClient,
    SourceBinding,
    VesselBinding,
    build_report,
    map_protocol,
    merge_into,
)
from labnexus_server.opentrons_bridge.tracking import track
from labnexus_server.tests.test_case_study_api import _login, _make_file, _make_user
from labnexus_server.web.api.kinetics.views import _validate_document

_DIR = Path(__file__).parent / "opentrons"
_SIMULATED: dict[str, Any] = json.loads((_DIR / "simulated.json").read_text())


def _report(name: str) -> ProtocolReport:
    return build_report(name, (_DIR / name).read_text(), [], _SIMULATED[name])


def _wells(report: ProtocolReport) -> dict[str, dict[str, float]]:
    """Well -> {source name: µL} of the only destination plate."""
    names = {s.key: s.name for s in report.sources}
    (plate,) = report.plates
    return {
        w: {names[k]: v for k, v in state.contents.items()}
        for w, state in plate.wells.items()
    }


# ── verdicts ────────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("name", "status", "method"),
    [
        ("ot2_screen.py", "valid", "simulate"),
        ("flex_partial.py", "valid", "simulate"),
        ("designer_v8.json", "valid", "analysis"),
        ("slot_conflict.py", "invalid", "simulate"),
        ("future_api.py", "unverified", "simulate"),
    ],
)
def test_verdict(name: str, status: str, method: str) -> None:
    verdict = _report(name).verdict
    assert (verdict.status, verdict.method) == (status, method)


def test_invalid_protocol_says_where_and_why() -> None:
    message = _report("slot_conflict.py").verdict.message
    assert message.startswith("Line 9: LocationIsOccupiedError")


def test_metadata_is_read_without_a_simulator() -> None:
    name = "ot2_screen.py"
    report = build_report(
        name, (_DIR / name).read_text(), [], {"failure": "unavailable"}
    )
    assert report.verdict.status == "unverified"
    assert report.verdict.method is None
    assert (report.name, report.api_level) == ("Substrate screen", "2.10")
    assert report.plates == []


def test_malformed_simulator_output_does_not_raise() -> None:
    raw = {
        "simulate": {"ok": True, "air_aspirates": ["x"]},
        "analysis": {"commands": [{"type": "aspirate", "status": "succeeded"}]},
    }
    report = build_report("p.py", "def run(ctx): pass", [], raw)
    assert "could not be interpreted" in report.notes[0]


# ── volume tracking ─────────────────────────────────────────────────────────


def test_air_gaps_and_mixing_do_not_change_volumes() -> None:
    wells = _wells(_report("ot2_screen.py"))
    assert [sum(wells[f"{r}1"].values()) for r in "ABCDEFGH"] == [
        70, 80, 90, 100, 110, 120, 130, 140,
    ]  # fmt: skip
    assert sorted(wells["H1"].values()) == [50, 90]


def test_serial_dilution_with_eight_channels() -> None:
    wells = _wells(_report("ot2_dilution.py"))
    assert len(wells) == 32
    for row in "ABCDEFGH":
        assert wells[f"{row}1"] == {"NADH": 100}
        assert wells[f"{row}2"] == {"Buffer": 50, "NADH": 50}
        assert wells[f"{row}3"] == {"Buffer": 75, "NADH": 25}
        assert wells[f"{row}4"] == {"Buffer": 175, "NADH": 25}


def test_single_nozzle_layout() -> None:
    wells = _wells(_report("flex_partial.py"))
    assert len(wells) == 17, "two full columns and one single well"
    assert sum(wells["C5"].values()) == 25, "the 5 µL air gap is not liquid"
    assert sum(wells["B1"].values()) == 25


def test_in_place_commands() -> None:
    wells = _wells(_report("flex_liquid_class.py"))
    assert {w: sum(c.values()) for w, c in wells.items()} == {"A1": 50, "B1": 50}


def test_drawing_past_empty_counts_as_the_same_liquid() -> None:
    plate = {"wells": {"A1": [0, 0, 3, 3, 360], "B1": [0, -9, 3, 3, 360]}}
    step = {"status": "succeeded", "pipetteId": "p", "labwareId": "x"}
    analysis = {
        "definitions": {"x": plate},
        "pipettes": [{"id": "p", "pipetteName": "p300_single"}],
        "commands": [
            {"type": "loadLiquid", "status": "succeeded", "labwareId": "x",
             "liquidId": "L", "volumeByWell": {"A1": 10}},
            *[
                s
                for _ in range(2)
                for s in (
                    {**step, "type": "aspirate", "wellName": "A1", "volume": 10},
                    {**step, "type": "dispense", "wellName": "B1", "volume": 10},
                )
            ],
        ],
    }  # fmt: skip
    result = track(analysis, [], 2)
    assert result.wells["x", "B1"] == {"L": 20}
    assert "beyond the volume" in result.notes[0]


# ── mapping ─────────────────────────────────────────────────────────────────


def _dilution_options(**extra: Any) -> MappingOptions:
    report = _report("ot2_dilution.py")
    keys = {s.name: s.key for s in report.sources}
    return MappingOptions(
        sources=[
            SourceBinding(key=keys["Buffer"], role="skip"),
            SourceBinding(key=keys["NADH"], stock=2, **extra),
        ]
    )


def test_stock_concentration_becomes_initial_concentrations() -> None:
    mapped = map_protocol(_report("ot2_dilution.py"), _dilution_options())
    document = mapped.document
    assert _validate_document(document)["errors"] == []
    pe.EnzymeMLDocument.model_validate(document)
    initial = {
        m["name"]: m["species_data"][0]["initial"] for m in document["measurements"]
    }
    assert [initial[f"A{c}"] for c in (1, 2, 3, 4)] == [2, 1, 0.5, 0.25]
    assert document["measurements"][0]["temperature"] == 37
    assert len({m["group_id"] for m in document["measurements"]}) == 4
    assert [s["name"] for s in document["small_molecules"]] == ["NADH"]


def test_missing_facts_are_reported_not_invented() -> None:
    mapped = map_protocol(_report("ot2_screen.py"), MappingOptions())
    entries = [e for m in mapped.document["measurements"] for e in m["species_data"]]
    assert all(set(e) == {"species_id"} for e in entries)
    gaps = " ".join(mapped.requires_curation)
    assert "No stock concentration" in gaps
    assert "known only by position" in gaps
    assert mapped.document["creators"] == [
        {"given_name": "Ada", "family_name": "Scientist", "mail": "ada@example.org"}
    ]
    assert map_protocol(
        _report("ot2_dilution.py"), MappingOptions()
    ).document["creators"] == []  # fmt: skip


def test_nothing_to_map() -> None:
    with pytest.raises(ProtocolMappingError):
        map_protocol(_report("future_api.py"), MappingOptions())


def test_merge_reuses_species_and_never_overwrites() -> None:
    report = _report("ot2_dilution.py")
    current = map_protocol(report, _dilution_options()).document
    known = {"NADH": "NADH"}
    vessels = {v["id"]: v["name"] for v in current["vessels"]}
    again = map_protocol(
        report, _dilution_options(), known_species=known, known_vessels=vessels
    ).document
    merged = merge_into(current, again)
    assert merged.species == []
    assert merged.vessels == []
    ids = [m["id"] for m in merged.document["measurements"]]
    assert len(ids) == len(set(ids)) == 64
    assert len({m["group_id"] for m in merged.document["measurements"]}) == 8
    with pytest.raises(ProtocolMappingError, match="not in the target"):
        map_protocol(report, _dilution_options(species_id="nope"))


def test_variable_names_are_the_default_species_names() -> None:
    report = _report("ot2_variables.py")
    assert [s.suggested_name for s in report.sources] == [
        "enzyme", "nadh", "buffer", "substrates_1", "substrates_2", "rack D6",
    ]  # fmt: skip
    enzyme = report.sources[0].key
    options = MappingOptions(sources=[SourceBinding(key=enzyme, name="Lactase")])
    mapped = map_protocol(report, options)
    names = [s["name"] for s in mapped.document["small_molecules"]]
    assert names[:2] == ["Lactase", "nadh"], "typed names win"
    assert [v["name"] for v in mapped.document["vessels"]] == ["assay"]
    assert "1 liquid(s) are known only by position" in " ".join(
        mapped.requires_curation
    )
    # API levels below 2.14 have no labware ids in the protocol's own objects.
    old = _report("ot2_screen.py")
    assert [s.suggested_name for s in old.sources] == ["rack A1", "rack B1"]


def test_adding_only_some_parts() -> None:
    report = _report("ot2_dilution.py")

    def parts(*include: Any, **known: Any) -> dict[str, Any]:
        return map_protocol(
            report, MappingOptions(include=list(include)), **known
        ).document

    only = parts("vessels")
    assert len(only["vessels"]) == 1
    assert only["small_molecules"] == only["measurements"] == []
    pe.EnzymeMLDocument.model_validate(only)

    only = parts("species")
    assert only["vessels"] == only["measurements"] == []
    assert all("vessel_id" not in s for s in only["small_molecules"])
    bound = parts("species", known_vessels={"v9": "Plate"})
    assert {s["vessel_id"] for s in bound["small_molecules"]} == {"v9"}

    only = parts("measurements", known_species={"s1": "nadh"})
    assert only["vessels"] == only["small_molecules"] == []
    used = {e["species_id"] for m in only["measurements"] for e in m["species_data"]}
    assert used == {"s1"}, "unknown liquids are left out, not created"
    with pytest.raises(ProtocolMappingError, match="No liquid is a species"):
        parts("measurements")
    with pytest.raises(ProtocolMappingError, match="nothing to add"):
        parts("vessels", known_vessels={"v9": "plate"})


def test_vessels_can_be_named_bound_or_left_out() -> None:
    report = _report("ot2_dilution.py")
    plate = report.plates[0].labware_id

    def vessels(**choice: Any) -> dict[str, Any]:
        options = MappingOptions(vessels=[VesselBinding(labware_id=plate, **choice)])
        return map_protocol(report, options, known_vessels={"v9": "Mine"}).document

    assert vessels(name="Run 3")["vessels"][0]["name"] == "Run 3"
    bound = vessels(vessel_id="v9")
    assert bound["vessels"] == []
    assert {s["vessel_id"] for s in bound["small_molecules"]} == {"v9"}
    assert vessels(role="skip")["vessels"] == []
    with pytest.raises(ProtocolMappingError, match="not in the target"):
        vessels(vessel_id="nope")


# ── endpoints ───────────────────────────────────────────────────────────────


@pytest.fixture
def simulator(monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """Answer from the recorded results; set ``failure`` to take it down."""
    state: dict[str, Any] = {"failure": None, "labware": None}

    async def simulate(
        self: SimulatorClient, file_name: str, protocol: str, labware: dict[str, str]
    ) -> dict[str, Any]:
        state["labware"] = labware
        if state["failure"]:
            return {"failure": state["failure"]}
        return _SIMULATED[file_name]

    monkeypatch.setattr(SimulatorClient, "simulate", simulate)
    return state


async def _upload(
    client: AsyncClient, workspace_id: Any, name: str, **extra: Any
) -> Any:
    return await client.post(
        f"/api/files/opentrons/upload?workspace_id={workspace_id}",
        files=[("file", (name, (_DIR / name).read_bytes())), *extra.get("more", [])],
    )


async def _workspace(
    client: AsyncClient, dbsession: AsyncSession
) -> tuple[Any, WorkSpaceModel]:
    owner = await _make_user(dbsession)
    ws = WorkSpaceModel(id=uuid4(), user_id=owner.id, name="ws")
    dbsession.add(ws)
    await dbsession.flush()
    await _login(client, owner)
    return owner, ws


@pytest.mark.anyio
async def test_upload_view_and_create_document(
    client: AsyncClient, dbsession: AsyncSession, simulator: dict[str, Any]
) -> None:
    _, ws = await _workspace(client, dbsession)
    uploaded = await _upload(
        client,
        ws.id,
        "ot2_dilution.py",
        more=[("labware", ("custom.json", b"{}"))],
    )
    assert uploaded.status_code == 200, uploaded.text
    assert simulator["labware"] == {"custom.json": "{}"}
    body = uploaded.json()
    assert body["report"]["verdict"]["status"] == "valid"
    base = f"/api/files/opentrons/{body['file_id']}"
    assert (await client.get(base)).json() == body

    options = _dilution_options().model_dump()
    preview = await client.post(f"{base}/enzymeml", json=options)
    assert preview.status_code == 200, preview.text
    assert preview.json()["validation"]["errors"] == []

    created = await client.post(f"{base}/document", json=options)
    assert created.status_code == 200, created.text
    result = created.json()
    assert (result["created"], result["measurements_added"]) == (True, 32)

    revision = await client.get(f"/api/enzymeml/{result['file_id']}/document")
    assert revision.status_code == 200, revision.text
    assert len(revision.json()["document"]["measurements"]) == 32
    linked = await dbsession.execute(
        select(SpectrometerMeasurementLink.label).where(
            SpectrometerMeasurementLink.omex_file_id == result["file_id"]
        )
    )
    assert linked.scalars().all() == ["Opentrons Protocol"]


@pytest.mark.anyio
async def test_add_to_existing_document_is_one_revision(
    client: AsyncClient, dbsession: AsyncSession, simulator: dict[str, Any]
) -> None:
    owner, ws = await _workspace(client, dbsession)
    document = {
        "name": "mine",
        "version": "2.0",
        "creators": [],
        "vessels": [],
        "small_molecules": [{"id": "s1", "name": "nadh", "constant": False}],
        "measurements": [{"id": "m1", "name": "m1", "species_data": []}],
        "references": ["https://doi.org/10.1/x"],
    }
    target = await _make_file(dbsession, owner, document)
    file_id = (await _upload(client, ws.id, "ot2_dilution.py")).json()["file_id"]
    before = (await client.get(f"/api/enzymeml/{target}/document")).json()

    body = {**_dilution_options().model_dump(), "omex_file_id": target}
    added = await client.post(f"/api/files/opentrons/{file_id}/document", json=body)
    assert added.status_code == 200, added.text
    assert added.json()["created"] is False
    after = (await client.get(f"/api/enzymeml/{target}/document")).json()
    assert after["revision"] == before["revision"] + 1 == added.json()["revision"]
    state = after["document"]
    assert [s["id"] for s in state["small_molecules"]] == ["s1"], "matched by name"
    assert len(state["measurements"]) == 33
    assert state["measurements"][0]["id"] == "m1"
    assert state["references"][0] == "https://doi.org/10.1/x"
    assert state["references"][1].endswith(f"/api/files/opentrons/{file_id}")


@pytest.mark.anyio
async def test_add_only_a_vessel(
    client: AsyncClient, dbsession: AsyncSession, simulator: dict[str, Any]
) -> None:
    owner, ws = await _workspace(client, dbsession)
    target = await _make_file(
        dbsession,
        owner,
        {
            "name": "mine",
            "version": "2.0",
            "creators": [],
            "vessels": [],
            "small_molecules": [{"id": "s1", "name": "nadh", "constant": False}],
        },
    )
    file_id = (await _upload(client, ws.id, "ot2_variables.py")).json()["file_id"]
    url = f"/api/files/opentrons/{file_id}/document"
    body = {"include": ["vessels"], "omex_file_id": target}
    result = (await client.post(url, json=body)).json()
    counts = ("vessels_added", "species_added", "measurements_added")
    assert [result[c] for c in counts] == [1, 0, 0]
    state = (await client.get(f"/api/enzymeml/{target}/document")).json()["document"]
    assert [v["name"] for v in state["vessels"]] == ["assay"]
    assert [s["id"] for s in state["small_molecules"]] == ["s1"]
    assert not state.get("measurements")
    again = await client.post(url, json=body)
    assert again.status_code == 422, "already there"


@pytest.mark.anyio
async def test_invalid_protocol_is_shown_but_not_converted(
    client: AsyncClient, dbsession: AsyncSession, simulator: dict[str, Any]
) -> None:
    _, ws = await _workspace(client, dbsession)
    body = (await _upload(client, ws.id, "slot_conflict.py")).json()
    assert body["report"]["verdict"]["status"] == "invalid"
    refused = await client.post(
        f"/api/files/opentrons/{body['file_id']}/document", json={}
    )
    assert refused.status_code == 422
    assert "fails simulation" in refused.json()["detail"]


@pytest.mark.anyio
async def test_verify_again_after_an_outage(
    client: AsyncClient, dbsession: AsyncSession, simulator: dict[str, Any]
) -> None:
    _, ws = await _workspace(client, dbsession)
    simulator["failure"] = "unavailable"
    body = (await _upload(client, ws.id, "ot2_screen.py")).json()
    assert body["report"]["verdict"]["status"] == "unverified"
    url = f"/api/files/opentrons/{body['file_id']}"
    assert (await client.post(f"{url}/verify")).status_code == 503

    simulator["failure"] = None
    checked = await client.post(f"{url}/verify")
    assert checked.json()["report"]["verdict"]["status"] == "valid"
    assert (await client.get(url)).json() == checked.json()


@pytest.mark.anyio
async def test_upload_rejections_and_access(
    client: AsyncClient, dbsession: AsyncSession, simulator: dict[str, Any]
) -> None:
    _, ws = await _workspace(client, dbsession)
    url = f"/api/files/opentrons/upload?workspace_id={ws.id}"
    for name, content in [
        ("a.txt", b"def run(ctx): pass"),
        ("a.py", b"print('hello')"),
        ("a.json", b'{"name": "not a protocol"}'),
        ("a.py", b"\xff\xfe\x00"),
    ]:
        response = await client.post(url, files={"file": (name, content)})
        assert response.status_code == 422, name

    file_id = (await _upload(client, ws.id, "ot2_screen.py")).json()["file_id"]
    await _login(client, await _make_user(dbsession))
    assert (await client.get(f"/api/files/opentrons/{file_id}")).status_code == 403
    assert (await _upload(client, ws.id, "ot2_screen.py")).status_code == 403


@pytest.mark.anyio
async def test_backfill_is_a_no_op_once_rows_exist(dbsession: AsyncSession) -> None:
    """Concurrent first reads of a document used to insert its rows twice."""
    owner = await _make_user(dbsession)
    document = {"name": "d", "version": "2.0", "creators": [], "vessels": []}
    file_id = UUID(await _make_file(dbsession, owner, document))
    dao = EnzymeMLDAO(dbsession)
    first = await dao.get_revision(file_id)
    assert (await dao.backfill_from_blob(file_id)) is not None
    assert await dao.get_revision(file_id) == first
