"""Tests for relational EnzymeML storage: mapping fidelity, CRUD, undo/restore."""

import json
import uuid

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.dao.enzymeml_dao import (
    DanglingReferenceError,
    DocumentConflictError,
    EntityConflictError,
    EntityNotFoundError,
    EnzymeMLDAO,
)
from labnexus_server.db.enzymeml_mapping import (
    detect_version,
    ingest_document,
    project_document,
)
from labnexus_server.db.models.enzymeml_models import EnzymeMLDocumentModel
from labnexus_server.db.models.file_meta_models import FileDataStoreModel
from labnexus_server.db.models.users import User
from labnexus_server.db.models.workspace_models import WorkSpaceModel

V2_DOC = {
    "name": "Kinetics run",
    "version": "2.0",
    "description": "demo",
    "creators": [{"given_name": "Ada", "family_name": "L", "mail": "a@b.c"}],
    "vessels": [
        {
            "id": "v0",
            "name": "cuvette",
            "volume": 1.0,
            "unit": {
                "id": "u1",
                "name": "ml",
                "base_units": [{"kind": "litre", "exponent": 1, "scale": -3}],
            },
            "constant": True,
        }
    ],
    "proteins": [
        {
            "id": "p0",
            "name": "ADH",
            "constant": False,
            "vessel_id": "v0",
            "sequence": "MKT",
            "ecnumber": "1.1.1.1",
        }
    ],
    "small_molecules": [
        {
            "id": "s0",
            "name": "NADH",
            "constant": False,
            "vessel_id": "v0",
            "canonical_smiles": "CC",
        }
    ],
    "complexes": [
        {
            "id": "c0",
            "name": "ES",
            "constant": False,
            "vessel_id": "v0",
            "participants": ["p0", "s0"],
        }
    ],
    "reactions": [
        {
            "id": "r0",
            "name": "oxidation",
            "reversible": True,
            "reactants": [{"species_id": "s0", "stoichiometry": 1.0}],
            "products": [{"species_id": "c0", "stoichiometry": 1.0}],
            "modifiers": [{"species_id": "p0", "role": "catalyst"}],
            "kinetic_law": {
                "species_id": "s0",
                "equation": "vmax*S/(km+S)",
                "equation_type": "rateLaw",
                "variables": [{"id": "S", "name": "substrate", "symbol": "S"}],
            },
        }
    ],
    "measurements": [
        {
            "id": "m0",
            "name": "run1",
            "ph": 7.4,
            "temperature": 310.0,
            "temperature_unit": "K",
            "species_data": [
                {
                    "species_id": "s0",
                    "initial": 0.5,
                    "data_unit": "mM",
                    "time_unit": "s",
                    "data": [0.5, 0.4, 0.3],
                    "time": [0.0, 1.0, 2.0],
                }
            ],
        }
    ],
    "equations": [
        {
            "species_id": "s0",
            "equation": "-vmax*S/(km+S)",
            "equation_type": "ode",
            "variables": [{"id": "S", "name": "S", "symbol": "S"}],
        }
    ],
    "parameters": [
        {
            "id": "vmax",
            "name": "vmax",
            "symbol": "vmax",
            "value": 1.2,
            "initial_value": 1.0,
            "upper_bound": 10.0,
            "lower_bound": 0.0,
            "fit": True,
        }
    ],
    "references": ["doi:10.1"],
}

V1_DOC = {
    "name": "Legacy run",
    "pubmedid": "12345",
    "doi": "10.1/x",
    "author": {
        "a0": {"id": "a0", "given_name": "Bob", "family_name": "K", "mail": "b@k.c"}
    },
    "vessel_dict": {
        "v0": {
            "id": "v0",
            "name": "flask",
            "volume": 10.0,
            "unit": "ml",
            "constant": True,
        }
    },
    "protein_dict": {
        "p0": {
            "id": "p0",
            "name": "Enz",
            "sequence": "MK",
            "vessel_id": "v0",
            "init_conc": 0.1,
            "unit": "mmole / l",
        }
    },
    "reactant_dict": {
        "s0": {
            "id": "s0",
            "name": "Sub",
            "vessel_id": "v0",
            "init_conc": 1.0,
            "unit": "mmole / l",
            "smiles": "CCO",
        }
    },
    "reactions": {
        "r0": {
            "id": "r0",
            "name": "rxn",
            "reversible": False,
            "temperature": 298.0,
            "temperature_unit": "K",
            "ph": 7.0,
            "educts": [{"species_id": "s0", "stoichiometry": 1.0}],
            "products": [{"species_id": "p0", "stoichiometry": 1.0}],
            "modifiers": [],
            "model": {
                "name": "MichaelisMenten",
                "equation": "vmax*S/(km+S)",
                "parameters": [
                    {
                        "name": "vmax",
                        "value": 2.0,
                        "unit": "mmole / l / s",
                        "upper": 5.0,
                        "lower": 0.0,
                        "stdev": 0.2,
                    }
                ],
            },
        }
    },
    "measurement_dict": {
        "m0": {
            "id": "m0",
            "name": "meas1",
            "temperature": 298.0,
            "temperature_unit": "K",
            "ph": 7.0,
            "global_time": [0.0, 1.0, 2.0],
            "global_time_unit": "s",
            "species_dict": {
                "proteins": {
                    "p0": {
                        "init_conc": 0.1,
                        "measurement_id": "m0",
                        "protein_id": "p0",
                        "unit": "mmole / l",
                        "replicates": [],
                    }
                },
                "reactants": {
                    "s0": {
                        "init_conc": 1.0,
                        "measurement_id": "m0",
                        "reactant_id": "s0",
                        "unit": "mmole / l",
                        "replicates": [
                            {
                                "id": "repl0",
                                "species_id": "s0",
                                "measurement_id": "m0",
                                "data_unit": "mmole / l",
                                "time_unit": "s",
                                "time": [0.0, 1.0, 2.0],
                                "data": [1.0, 0.8, 0.6],
                            }
                        ],
                    }
                },
            },
        }
    },
}


def _normalise(value):
    """Drop nulls and empty collections so absent-vs-empty doesn't fail a diff."""
    if isinstance(value, dict):
        return {
            k: _normalise(v)
            for k, v in value.items()
            if v is not None and v != [] and v != {}
        }
    if isinstance(value, list):
        return [_normalise(v) for v in value]
    return value


@pytest.mark.parametrize(
    ("document", "expected_version"),
    [(V2_DOC, "v2"), (V1_DOC, "v1")],
    ids=["v2", "v1"],
)
def test_document_round_trips_losslessly(document, expected_version) -> None:
    """Ingesting then projecting must reproduce the original document shape."""
    assert detect_version(document) == expected_version

    doc = EnzymeMLDocumentModel()
    ingest_document(doc, document)

    assert _normalise(project_document(doc)) == _normalise(document)


def test_v1_keeps_its_own_collection_spellings() -> None:
    """A v1 document must not come back normalised into v2 array form."""
    doc = EnzymeMLDocumentModel()
    ingest_document(doc, V1_DOC)
    projected = project_document(doc)

    assert "vessel_dict" in projected
    assert "measurement_dict" in projected
    assert isinstance(projected["vessel_dict"], dict)
    # v2-only spellings must be absent entirely.
    assert "small_molecules" not in projected
    assert "creators" not in projected


def test_unknown_fields_survive_a_round_trip() -> None:
    """Unmodelled keys ride along in `extra` rather than being dropped."""
    document = {
        **V2_DOC,
        "some_future_field": {"nested": [1, 2]},
        "vessels": [{**V2_DOC["vessels"][0], "custom_annotation": "keep me"}],
    }
    doc = EnzymeMLDocumentModel()
    ingest_document(doc, document)
    projected = project_document(doc)

    assert projected["some_future_field"] == {"nested": [1, 2]}
    assert projected["vessels"][0]["custom_annotation"] == "keep me"


# ── DAO tests (require a database) ──────────────────────────────────────────


@pytest.fixture
async def file_fixture(dbsession: AsyncSession) -> tuple[uuid.UUID, uuid.UUID]:
    """Create a user, workspace and file row; return (file_id, user_id)."""
    user_id, ws_id, file_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    dbsession.add(
        User(
            id=user_id,
            email=f"{user_id}@example.com",
            hashed_password="x",
            is_active=True,
            is_superuser=False,
            is_verified=True,
        )
    )
    dbsession.add(WorkSpaceModel(id=ws_id, user_id=user_id, name="ws"))
    dbsession.add(
        FileDataStoreModel(
            id=file_id,
            uploaded_date="now",
            last_modified="now",
            file_name="f.omex",
            file_type="omex",
            file_size=1.0,
            user_id=user_id,
            workspace_id=ws_id,
        )
    )
    await dbsession.flush()
    return file_id, user_id


@pytest.mark.anyio
async def test_replace_state_projects_back(dbsession, file_fixture) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)

    doc = await dao.replace_state(file_id, V2_DOC, user_id=user_id)
    assert doc.revision == 1

    state = await dao.get_state(file_id)
    assert state["name"] == "Kinetics run"
    assert [s["id"] for s in state["small_molecules"]] == ["s0"]


@pytest.mark.anyio
async def test_granular_crud(dbsession, file_fixture) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)

    entity, revision = await dao.create_entity(
        file_id,
        "small_molecule",
        {"id": "s1", "name": "NAD+", "vessel_id": "v0"},
        user_id=user_id,
    )
    assert entity["name"] == "NAD+"
    assert revision == 2

    entity, revision = await dao.update_entity(
        file_id,
        "small_molecule",
        "s1",
        {"id": "s1", "name": "NAD+ (oxidised)", "vessel_id": "v0", "constant": True},
        user_id=user_id,
    )
    assert entity["name"] == "NAD+ (oxidised)"
    assert entity["constant"] is True

    revision = await dao.delete_entity(file_id, "small_molecule", "s1", user_id=user_id)
    state = await dao.get_state(file_id)
    assert [s["id"] for s in state["small_molecules"]] == ["s0"]


@pytest.mark.anyio
async def test_nested_measurement_data_crud(dbsession, file_fixture) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)

    await dao.create_entity(
        file_id,
        "measurement_data",
        {
            "species_id": "p0",
            "initial": 0.01,
            "data": [0.01, 0.01],
            "time": [0.0, 1.0],
        },
        parent_eml_id="m0",
        user_id=user_id,
    )
    state = await dao.get_state(file_id)
    species = [d["species_id"] for d in state["measurements"][0]["species_data"]]
    assert species == ["s0", "p0"]


@pytest.mark.anyio
async def test_update_entity_that_owns_children(dbsession, file_fixture) -> None:
    """Replacing an entity with a child collection must not insert a stray parent.

    ``_overwrite_row`` copies state from a transient replacement row. Handing
    that row's children straight to the persistent target left their
    back-reference pointing at the transient parent, which SQLAlchemy then tried
    to INSERT — failing on a null ``document_id``. Only entities that own
    children hit it (measurement, reaction, equation, complex), so the
    small-molecule coverage above never caught it.
    """
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)

    measurement = (await dao.get_state(file_id))["measurements"][0]
    await dao.update_entity(
        file_id,
        "measurement",
        measurement["id"],
        {**measurement, "name": "renamed"},
        user_id=user_id,
    )

    after = (await dao.get_state(file_id))["measurements"][0]
    assert after["name"] == "renamed"
    # The children survive the replace rather than being dropped.
    assert [d["species_id"] for d in after["species_data"]] == [
        d["species_id"] for d in measurement["species_data"]
    ]


@pytest.mark.anyio
async def test_measurement_holds_two_series_for_one_species(
    dbsession, file_fixture
) -> None:
    """A species may carry several MeasurementData, told apart by ``data_type``.

    This is what a Beer-Lambert conversion produces: a concentration series
    stored beside the absorbance series it was derived from, on the same
    measurement and the same species.
    """
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)

    measurement = (await dao.get_state(file_id))["measurements"][0]
    source = measurement["species_data"][0]
    derived = {
        "species_id": source["species_id"],
        "data_type": "concentration",
        "data": [1e-4, 5e-5],
        "time": source.get("time"),
        "data_unit": {"name": "M"},
    }

    await dao.update_entity(
        file_id,
        "measurement",
        measurement["id"],
        {**measurement, "species_data": [*measurement["species_data"], derived]},
        user_id=user_id,
    )

    species_data = (await dao.get_state(file_id))["measurements"][0]["species_data"]
    assert len(species_data) == 2
    assert {d["data_type"] for d in species_data if d.get("data_type")} == {
        "concentration"
    } | {d["data_type"] for d in [source] if d.get("data_type")}
    assert all(d["species_id"] == source["species_id"] for d in species_data)


@pytest.mark.anyio
async def test_dangling_reference_is_rejected(dbsession, file_fixture) -> None:
    """A payload pointing at a non-existent species must not be persisted."""
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)

    with pytest.raises(DanglingReferenceError):
        await dao.create_entity(
            file_id,
            "measurement_data",
            {"species_id": "does_not_exist", "data": [], "time": []},
            parent_eml_id="m0",
            user_id=user_id,
        )


@pytest.mark.anyio
async def test_stale_revision_conflicts(dbsession, file_fixture) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)

    with pytest.raises(DocumentConflictError):
        await dao.create_entity(
            file_id,
            "vessel",
            {"id": "v9", "name": "beaker"},
            user_id=user_id,
            expected_revision=99,
        )


@pytest.mark.anyio
async def test_undo_reverts_the_last_revision(dbsession, file_fixture) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)
    await dao.delete_entity(file_id, "protein", "p0", user_id=user_id)

    state = await dao.get_state(file_id)
    assert state["proteins"] == []

    state, _ = await dao.undo(file_id, user_id=user_id)
    assert [p["id"] for p in state["proteins"]] == ["p0"]


@pytest.mark.anyio
async def test_restore_rolls_back_multiple_revisions(dbsession, file_fixture) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)

    await dao.create_entity(
        file_id, "small_molecule", {"id": "s1", "name": "A"}, user_id=user_id
    )
    await dao.create_entity(
        file_id, "small_molecule", {"id": "s2", "name": "B"}, user_id=user_id
    )
    await dao.delete_entity(file_id, "protein", "p0", user_id=user_id)

    state, revision = await dao.restore(file_id, 1, user_id=user_id)
    assert [s["id"] for s in state["small_molecules"]] == ["s0"]
    assert [p["id"] for p in state["proteins"]] == ["p0"]
    # History is appended to, not rewritten.
    assert revision == 5


@pytest.mark.anyio
async def test_restore_is_itself_undoable(dbsession, file_fixture) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)
    await dao.create_entity(
        file_id, "small_molecule", {"id": "s1", "name": "A"}, user_id=user_id
    )

    await dao.restore(file_id, 1, user_id=user_id)
    state, _ = await dao.undo(file_id, user_id=user_id)

    assert [s["id"] for s in state["small_molecules"]] == ["s0", "s1"]


@pytest.mark.anyio
async def test_changelog_records_every_mutation(dbsession, file_fixture) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id, user_label="ada")
    await dao.create_entity(
        file_id, "vessel", {"id": "v1", "name": "beaker"}, user_id=user_id
    )

    entries = await dao.list_changes(file_id)
    assert [e.operation for e in entries] == ["create", "replace"]
    assert entries[0].entity_type == "vessel"
    assert entries[0].entity_eml_id == "v1"
    # The prior state is captured so the change can be inverted.
    assert entries[0].before is None
    assert entries[0].after["name"] == "beaker"


@pytest.mark.anyio
async def test_missing_entity_raises(dbsession, file_fixture) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)

    with pytest.raises(EntityNotFoundError):
        await dao.delete_entity(file_id, "vessel", "nope", user_id=user_id)


@pytest.mark.anyio
async def test_v1_document_survives_granular_edits(dbsession, file_fixture) -> None:
    """Editing a v1 document must not silently convert it to v2 shape."""
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V1_DOC, user_id=user_id)

    await dao.update_entity(
        file_id,
        "vessel",
        "v0",
        {"id": "v0", "name": "renamed flask", "volume": 10.0, "unit": "ml"},
        user_id=user_id,
    )

    state = await dao.get_state(file_id)
    assert "vessel_dict" in state
    assert state["vessel_dict"]["v0"]["name"] == "renamed flask"


# ── endpoint tests ──────────────────────────────────────────────────────────

_AUTH_COOKIE_NAME = "fastapiusersauth"


async def _authed(client, user) -> None:
    """Stamp a valid session cookie for ``user`` onto ``client``."""
    from labnexus_server.db.models.users import get_jwt_strategy

    token = await get_jwt_strategy().write_token(user)
    client.cookies.set(_AUTH_COOKIE_NAME, token)


@pytest.fixture
async def api_fixture(dbsession: AsyncSession):
    """A verified owner plus a workspace and file, with the document stored."""
    user = User(
        id=uuid.uuid4(),
        email=f"eml-{uuid.uuid4()}@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    ws_id, file_id = uuid.uuid4(), uuid.uuid4()
    dbsession.add(user)
    dbsession.add(WorkSpaceModel(id=ws_id, user_id=user.id, name="ws"))
    dbsession.add(
        FileDataStoreModel(
            id=file_id,
            uploaded_date="now",
            last_modified="now",
            file_name="f.omex",
            file_type="omex",
            file_size=1.0,
            user_id=user.id,
            workspace_id=ws_id,
        )
    )
    await dbsession.flush()
    await EnzymeMLDAO(dbsession).replace_state(file_id, V2_DOC, user_id=user.id)
    return user, file_id


@pytest.mark.anyio
async def test_document_endpoint_requires_auth(client, api_fixture) -> None:
    _, file_id = api_fixture
    response = await client.get(f"/api/enzymeml/{file_id}/document")
    assert response.status_code == 401


@pytest.mark.anyio
async def test_get_document_endpoint(client, api_fixture) -> None:
    user, file_id = api_fixture
    await _authed(client, user)

    response = await client.get(f"/api/enzymeml/{file_id}/document")
    assert response.status_code == 200
    body = response.json()
    assert body["revision"] == 1
    assert body["source_version"] == "v2"
    assert body["document"]["name"] == "Kinetics run"


@pytest.mark.anyio
async def test_list_entities_endpoint_narrows_by_species_kind(
    client, api_fixture
) -> None:
    """`proteins` and `small_molecules` share a table; the API must not mix them."""
    user, file_id = api_fixture
    await _authed(client, user)

    response = await client.get(f"/api/enzymeml/{file_id}/entities/protein")
    assert response.status_code == 200
    body = response.json()
    assert [e["id"] for e in body["entities"]] == ["p0"]


@pytest.mark.anyio
async def test_entity_crud_endpoints(client, api_fixture) -> None:
    user, file_id = api_fixture
    await _authed(client, user)
    base = f"/api/enzymeml/{file_id}/entities/small_molecule"

    created = await client.post(
        base, json={"id": "s1", "name": "NAD+", "vessel_id": "v0"}
    )
    assert created.status_code == 201, created.text
    assert created.json()["revision"] == 2

    updated = await client.patch(
        f"{base}/s1", json={"id": "s1", "name": "NAD+ oxidised", "vessel_id": "v0"}
    )
    assert updated.status_code == 200
    assert updated.json()["entity"]["name"] == "NAD+ oxidised"

    deleted = await client.delete(f"{base}/s1")
    assert deleted.status_code == 200

    document = await client.get(f"/api/enzymeml/{file_id}/document")
    ids = [s["id"] for s in document.json()["document"]["small_molecules"]]
    assert ids == ["s0"]


@pytest.mark.anyio
async def test_unknown_entity_type_is_rejected(client, api_fixture) -> None:
    user, file_id = api_fixture
    await _authed(client, user)

    response = await client.get(f"/api/enzymeml/{file_id}/entities/banana")
    assert response.status_code == 404


@pytest.mark.anyio
async def test_invalid_payload_is_rejected(client, api_fixture) -> None:
    """DTO validation must reject a malformed entity before it reaches the DB."""
    user, file_id = api_fixture
    await _authed(client, user)

    response = await client.post(
        f"/api/enzymeml/{file_id}/entities/measurement",
        json={"id": "m9", "ph": 99},
    )
    assert response.status_code == 422


@pytest.mark.anyio
async def test_mismatched_series_lengths_are_rejected(client, api_fixture) -> None:
    user, file_id = api_fixture
    await _authed(client, user)

    response = await client.post(
        f"/api/enzymeml/{file_id}/entities/measurement_data?parent_id=m0",
        json={"species_id": "p0", "data": [1.0, 2.0], "time": [0.0]},
    )
    assert response.status_code == 422


@pytest.mark.anyio
async def test_stale_revision_returns_conflict(client, api_fixture) -> None:
    user, file_id = api_fixture
    await _authed(client, user)

    response = await client.post(
        f"/api/enzymeml/{file_id}/entities/vessel?expected_revision=99",
        json={"id": "v9", "name": "beaker"},
    )
    assert response.status_code == 409


@pytest.mark.anyio
async def test_changes_undo_and_restore_endpoints(client, api_fixture) -> None:
    user, file_id = api_fixture
    await _authed(client, user)

    await client.post(
        f"/api/enzymeml/{file_id}/entities/vessel", json={"id": "v1", "name": "beaker"}
    )

    changes = await client.get(f"/api/enzymeml/{file_id}/changes")
    assert changes.status_code == 200
    assert changes.json()["entries"][0]["entity_id"] == "v1"

    undone = await client.post(f"/api/enzymeml/{file_id}/undo")
    assert undone.status_code == 200
    assert [v["id"] for v in undone.json()["document"]["vessels"]] == ["v0"]

    restored = await client.post(f"/api/enzymeml/{file_id}/restore/2")
    assert restored.status_code == 200
    assert [v["id"] for v in restored.json()["document"]["vessels"]] == ["v0", "v1"]


@pytest.mark.anyio
async def test_restore_out_of_range_is_rejected(client, api_fixture) -> None:
    user, file_id = api_fixture
    await _authed(client, user)

    response = await client.post(f"/api/enzymeml/{file_id}/restore/999")
    assert response.status_code == 400


@pytest.mark.anyio
async def test_legacy_whole_document_save_updates_relational_rows(
    client, api_fixture, dbsession
) -> None:
    """`POST /api/update_omex_state` must write through to the `eml_*` tables.

    It is the pre-existing whole-document save path. If it wrote only the JSON
    blob, the relational rows — the source of truth — would go stale and the two
    representations would diverge.
    """
    user, file_id = api_fixture
    await _authed(client, user)

    edited = {**V2_DOC, "name": "Renamed via legacy path"}
    response = await client.post(
        "/api/update_omex_state", json={"file_id": str(file_id), **edited}
    )
    assert response.status_code == 200, response.text

    dao = EnzymeMLDAO(dbsession)
    state = await dao.get_state(file_id)
    assert state["name"] == "Renamed via legacy path"

    # And the derived blob must agree with what the rows project.
    import json as _json

    row = await dbsession.get(FileDataStoreModel, file_id)
    await dbsession.refresh(row)
    assert _json.loads(row.updated_annotation_state) == state


@pytest.mark.anyio
async def test_derived_cache_tracks_granular_writes(dbsession, file_fixture) -> None:
    """The cached blob must stay identical to what the rows project."""
    import json as _json

    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)

    await dao.create_entity(
        file_id, "vessel", {"id": "v1", "name": "beaker"}, user_id=user_id
    )
    await dao.delete_entity(file_id, "vessel", "v1", user_id=user_id)
    await dao.undo(file_id, user_id=user_id)

    row = await dbsession.get(FileDataStoreModel, file_id)
    await dbsession.refresh(row)
    assert _json.loads(row.updated_annotation_state) == await dao.get_state(file_id)


# ── document metadata ───────────────────────────────────────────────────────


@pytest.mark.anyio
async def test_update_document_metadata_records_and_stamps(
    dbsession, file_fixture
) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)
    doc = await dao.get_document(file_id)
    assert doc is not None
    stamped = doc.modified
    assert stamped and stamped.endswith("+00:00")  # server-side, UTC ISO 8601

    meta, revision = await dao.update_document_metadata(
        file_id,
        {
            "name": "  Renamed run  ",
            "description": "Now with a description",
            "references": [
                "https://doi.org/10.1000/xyz123",
                "https://doi.org/10.1000/xyz123",  # duplicate is dropped
                " https://pubmed.ncbi.nlm.nih.gov/12345/ ",
            ],
        },
        user_id=user_id,
    )
    assert revision == 2
    assert meta["name"] == "Renamed run"
    assert meta["references"] == [
        "https://doi.org/10.1000/xyz123",
        "https://pubmed.ncbi.nlm.nih.gov/12345/",
    ]
    assert meta["modified"] and meta["modified"] >= stamped

    state = await dao.get_state(file_id)
    assert state["name"] == "Renamed run"
    assert state["references"] == meta["references"]
    assert state["modified"] == meta["modified"]

    # No-op patches do not create a revision.
    _, same = await dao.update_document_metadata(file_id, {"name": "Renamed run"})
    assert same == 2

    with pytest.raises(ValueError):
        await dao.update_document_metadata(file_id, {"modified": "2020-01-01"})

    entries = await dao.list_changes(file_id)
    latest = entries[0]
    assert latest.entity_type == "document"
    assert latest.operation == "update"
    assert "name" in latest.summary and "references" in latest.summary


@pytest.mark.anyio
async def test_document_metadata_is_undoable(dbsession, file_fixture) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)
    await dao.update_document_metadata(file_id, {"name": "Renamed"}, user_id=user_id)
    state, revision = await dao.undo(file_id, user_id=user_id)
    assert revision == 3
    assert state["name"] == "Kinetics run"


@pytest.mark.anyio
async def test_document_references_add_and_remove(dbsession, file_fixture) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)
    ref = "https://labnexus.example/api/files/spectrometer/abc"
    meta, rev1 = await dao.add_document_references(file_id, [ref], user_id=user_id)
    assert ref in meta["references"]
    _, rev2 = await dao.add_document_references(file_id, [ref], user_id=user_id)
    assert rev2 == rev1  # already present → no new revision
    meta, rev3 = await dao.remove_document_references(file_id, [ref], user_id=user_id)
    assert ref not in meta["references"] and rev3 == rev1 + 1


@pytest.mark.anyio
async def test_entity_writes_stamp_modified(dbsession, file_fixture) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)
    doc = await dao.get_document(file_id)
    first = doc.modified
    await dao.update_entity(
        file_id,
        "vessel",
        "v0",
        {
            "id": "v0",
            "name": "Bigger beaker",
            "volume": 2.0,
            "unit": {"name": "l"},
            "constant": True,
        },
        user_id=user_id,
    )
    state = await dao.get_state(file_id)
    assert state["modified"] >= first
    assert state["created"]


@pytest.mark.anyio
async def test_v1_numeric_root_fields_are_stored_and_projected(
    dbsession, file_fixture
) -> None:
    """PyEnzyme 1.x emits `version: 2`, `level: 3` and a numeric pubmedid; the
    text columns must accept them and v1 projection must hand `version` back
    as the integer PyEnzyme expects."""
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    state = {**V1_DOC, "version": 2, "level": 3, "pubmedid": 12345}
    await dao.replace_state(file_id, state, user_id=user_id)
    out = await dao.get_state(file_id)
    assert out["version"] == 2
    assert out["level"] == 3
    assert out["pubmedid"] == "12345"


# ── batches, undo semantics, broadcast shape, legacy backfill ───────────────


@pytest.mark.anyio
async def test_batch_lands_as_one_revision_and_undo_reverts_it(
    client, api_fixture
) -> None:
    """One canvas gesture → one revision, so a single undo reverts all of it."""
    user, file_id = api_fixture
    await _authed(client, user)

    response = await client.post(
        f"/api/enzymeml/{file_id}/batch",
        json={
            "operations": [
                {
                    "op": "create",
                    "entity_type": "parameter",
                    "payload": {"id": "k_new", "name": "k_new", "symbol": "k_new"},
                },
                {
                    "op": "update",
                    "entity_type": "vessel",
                    "entity_id": "v0",
                    "payload": {"id": "v0", "name": "flask"},
                },
                {
                    "op": "update",
                    "entity_type": "document",
                    "payload": {"name": "Renamed"},
                },
            ]
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["revision"] == 2
    assert body["applied"] == 3
    assert body["modified"]

    changes = (await client.get(f"/api/enzymeml/{file_id}/changes")).json()
    assert changes["revision"] == 2
    assert changes["can_undo"] is True
    assert sorted(e["seq"] for e in changes["entries"] if e["revision"] == 2) == [
        0,
        1,
        2,
    ]

    undone = await client.post(f"/api/enzymeml/{file_id}/undo")
    assert undone.status_code == 200, undone.text
    assert undone.json()["revision"] == 3
    assert undone.json()["restored_to"] == 1
    doc = undone.json()["document"]
    assert doc["name"] == "Kinetics run"
    assert [v["name"] for v in doc["vessels"]] == ["cuvette"]
    assert "k_new" not in [p["id"] for p in doc["parameters"]]


@pytest.mark.anyio
async def test_batch_is_all_or_nothing(client, api_fixture) -> None:
    user, file_id = api_fixture
    await _authed(client, user)

    response = await client.post(
        f"/api/enzymeml/{file_id}/batch",
        json={
            "operations": [
                {
                    "op": "update",
                    "entity_type": "vessel",
                    "entity_id": "v0",
                    "payload": {"id": "v0", "name": "flask"},
                },
                {
                    "op": "update",
                    "entity_type": "vessel",
                    "entity_id": "missing",
                    "payload": {"id": "missing", "name": "x"},
                },
            ]
        },
    )
    assert response.status_code == 404

    doc = (await client.get(f"/api/enzymeml/{file_id}/document")).json()
    assert doc["revision"] == 1
    assert doc["document"]["vessels"][0]["name"] == "cuvette"
    changes = (await client.get(f"/api/enzymeml/{file_id}/changes")).json()
    assert changes["total"] == 1


@pytest.mark.anyio
async def test_undo_refuses_when_only_the_import_remains(client, api_fixture) -> None:
    """Undoing the import would bump the revision and change nothing."""
    user, file_id = api_fixture
    await _authed(client, user)

    changes = (await client.get(f"/api/enzymeml/{file_id}/changes")).json()
    assert changes["can_undo"] is False

    response = await client.post(f"/api/enzymeml/{file_id}/undo")
    assert response.status_code == 404
    revision = (await client.get(f"/api/enzymeml/{file_id}/revision")).json()
    assert revision["revision"] == 1


@pytest.mark.anyio
async def test_granular_broadcast_is_serialised(
    client, api_fixture, monkeypatch
) -> None:
    """Peers `JSON.parse` the `data` field: it must be a string, like every
    other broadcaster sends, or no granular edit ever reaches them live."""
    from labnexus_server.web.api.rest import enzymeml_views

    user, file_id = api_fixture
    await _authed(client, user)
    sent: list[dict] = []

    async def fake_count(_file_id):
        return 2

    async def fake_broadcast(message, _file_id):
        sent.append(message)

    monkeypatch.setattr(enzymeml_views.manager, "count_viewers", fake_count)
    monkeypatch.setattr(enzymeml_views.manager, "broadcast", fake_broadcast)

    response = await client.post(
        f"/api/enzymeml/{file_id}/entities/vessel", json={"id": "v9", "name": "beaker"}
    )
    assert response.status_code == 201
    assert len(sent) == 1
    assert isinstance(sent[0]["data"], str)
    assert json.loads(sent[0]["data"])["vessels"][-1]["id"] == "v9"
    assert sent[0]["revision"] == 2


@pytest.mark.anyio
async def test_history_endpoints_backfill_a_legacy_file(client, dbsession) -> None:
    """A file stored before the relational schema has only the JSON blob."""
    user = User(
        id=uuid.uuid4(),
        email=f"legacy-{uuid.uuid4()}@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    ws_id, file_id = uuid.uuid4(), uuid.uuid4()
    dbsession.add(user)
    dbsession.add(WorkSpaceModel(id=ws_id, user_id=user.id, name="ws"))
    dbsession.add(
        FileDataStoreModel(
            id=file_id,
            uploaded_date="now",
            last_modified="now",
            file_name="old.omex",
            file_type="omex",
            file_size=1.0,
            user_id=user.id,
            workspace_id=ws_id,
            updated_annotation_state=json.dumps(V2_DOC),
        )
    )
    await dbsession.flush()
    await _authed(client, user)

    changes = await client.get(f"/api/enzymeml/{file_id}/changes")
    assert changes.status_code == 200, changes.text
    assert changes.json()["revision"] == 1
    assert changes.json()["can_undo"] is False


@pytest.mark.anyio
async def test_revision_of_a_just_imported_file_is_zero(client, dbsession) -> None:
    """Uploads store only the blob; the poll must not 404 before the first write."""
    user = User(
        id=uuid.uuid4(),
        email=f"fresh-{uuid.uuid4()}@test.com",
        hashed_password="hashed",
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    ws_id, file_id = uuid.uuid4(), uuid.uuid4()
    dbsession.add(user)
    dbsession.add(WorkSpaceModel(id=ws_id, user_id=user.id, name="ws"))
    dbsession.add(
        FileDataStoreModel(
            id=file_id,
            uploaded_date="now",
            last_modified="now",
            file_name="new.omex",
            file_type="omex",
            file_size=1.0,
            user_id=user.id,
            workspace_id=ws_id,
            updated_annotation_state=json.dumps(V2_DOC),
        )
    )
    await dbsession.flush()
    await _authed(client, user)

    response = await client.get(f"/api/enzymeml/{file_id}/revision")
    assert response.status_code == 200, response.text
    assert response.json()["revision"] == 0

    # The probe is read-only: the first real access still builds revision 1,
    # which a poller seeded with 0 sees as newer.
    doc = (await client.get(f"/api/enzymeml/{file_id}/document")).json()
    assert doc["revision"] == 1
    revision = (await client.get(f"/api/enzymeml/{file_id}/revision")).json()
    assert revision["revision"] == 1

    # That client's first edit is still based on revision 0. The import is not
    # somebody else's change, so it must not be refused as stale.
    response = await client.post(
        f"/api/enzymeml/{file_id}/batch",
        params={"base_revision": 0},
        json={"operations": [_vessel_update("flask")]},
    )
    assert response.status_code == 200, response.text
    assert response.json()["revision"] == 2


# ── per-entity concurrency (base_revision) ──────────────────────────────────


def _vessel_update(name: str) -> dict:
    return {
        "op": "update",
        "entity_type": "vessel",
        "entity_id": "v0",
        "payload": {"id": "v0", "name": name},
    }


def _protein_update(name: str) -> dict:
    payload = dict(V2_DOC["proteins"][0], name=name)
    return {
        "op": "update",
        "entity_type": "protein",
        "entity_id": "p0",
        "payload": payload,
    }


@pytest.mark.anyio
async def test_base_revision_merges_edits_to_different_entities(
    dbsession, file_fixture
) -> None:
    """Two editors on revision 1, touching different entities: both land."""
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)

    _, rev_a, _ = await dao.apply_operations(
        file_id, [_vessel_update("flask")], user_id=user_id, base_revision=1
    )
    _, rev_b, _ = await dao.apply_operations(
        file_id, [_protein_update("LDH")], user_id=user_id, base_revision=1
    )
    assert (rev_a, rev_b) == (2, 3)
    state = await dao.get_state(file_id)
    assert state["vessels"][0]["name"] == "flask"
    assert state["proteins"][0]["name"] == "LDH"


@pytest.mark.anyio
async def test_base_revision_refuses_a_stale_edit_to_the_same_entity(
    dbsession, file_fixture
) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)
    await dao.apply_operations(
        file_id, [_vessel_update("flask")], user_id=user_id, base_revision=1
    )

    with pytest.raises(EntityConflictError) as excinfo:
        await dao.apply_operations(
            file_id,
            [_protein_update("LDH"), _vessel_update("beaker")],
            user_id=user_id,
            base_revision=1,
        )
    assert excinfo.value.conflicts == ["vessel v0"]
    # All-or-nothing: the non-conflicting protein edit did not land either.
    state = await dao.get_state(file_id)
    assert state["vessels"][0]["name"] == "flask"
    assert state["proteins"][0]["name"] == "ADH"
    assert await dao.get_revision(file_id) == 2

    # Rebased on the revision that changed it, the same edit is accepted.
    _, revision, _ = await dao.apply_operations(
        file_id, [_vessel_update("beaker")], user_id=user_id, base_revision=2
    )
    assert revision == 3


@pytest.mark.anyio
async def test_base_revision_checks_metadata_per_field(dbsession, file_fixture) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)
    rename = {"op": "update", "entity_type": "document", "payload": {"name": "A"}}
    await dao.apply_operations(file_id, [rename], user_id=user_id, base_revision=1)

    describe = {
        "op": "update",
        "entity_type": "document",
        "payload": {"description": "other field"},
    }
    _, revision, _ = await dao.apply_operations(
        file_id, [describe], user_id=user_id, base_revision=1
    )
    assert revision == 3

    rename_again = {"op": "update", "entity_type": "document", "payload": {"name": "B"}}
    with pytest.raises(EntityConflictError) as excinfo:
        await dao.apply_operations(
            file_id, [rename_again], user_id=user_id, base_revision=1
        )
    assert excinfo.value.conflicts == ["document.name"]


@pytest.mark.anyio
async def test_base_revision_treats_a_whole_document_write_as_touching_everything(
    dbsession, file_fixture
) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)
    await dao.replace_state(file_id, dict(V2_DOC, name="replaced"), user_id=user_id)

    with pytest.raises(EntityConflictError):
        await dao.apply_operations(
            file_id, [_protein_update("LDH")], user_id=user_id, base_revision=1
        )


@pytest.mark.anyio
async def test_batch_endpoint_maps_a_stale_entity_to_409(client, api_fixture) -> None:
    user, file_id = api_fixture
    await _authed(client, user)
    url = f"/api/enzymeml/{file_id}/batch"

    first = await client.post(
        url, params={"base_revision": 1}, json={"operations": [_vessel_update("a")]}
    )
    assert first.status_code == 200, first.text
    other = await client.post(
        url, params={"base_revision": 1}, json={"operations": [_protein_update("b")]}
    )
    assert other.status_code == 200, other.text
    stale = await client.post(
        url, params={"base_revision": 1}, json={"operations": [_vessel_update("c")]}
    )
    assert stale.status_code == 409
    assert "vessel v0" in stale.json()["detail"]


@pytest.mark.anyio
async def test_replace_document_endpoint_is_strict_about_base_revision(
    client, api_fixture
) -> None:
    user, file_id = api_fixture
    await _authed(client, user)
    url = f"/api/enzymeml/{file_id}/document"

    ok = await client.put(url, params={"base_revision": 1}, json=dict(V2_DOC, name="x"))
    assert ok.status_code == 200, ok.text
    assert ok.json()["revision"] == 2
    stale = await client.put(
        url, params={"base_revision": 1}, json=dict(V2_DOC, name="y")
    )
    assert stale.status_code == 409


# ── WebSocket edit frames ───────────────────────────────────────────────────


async def _frame(dao, file_id, user_id, frame):
    from labnexus_server.web.api.websockets.edits import apply_edit_frame

    return await apply_edit_frame(
        dao,
        json.dumps(frame),
        file_id=file_id,
        user_id=user_id,
        user_label="Ada",
        workspace_id=None,
    )


@pytest.mark.anyio
async def test_ws_ops_frame_is_granular_and_acked(dbsession, file_fixture) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)

    result = await _frame(
        dao,
        file_id,
        user_id,
        {
            "type": "ops",
            "client_seq": 1,
            "base_revision": 1,
            "operations": [_vessel_update("flask")],
        },
    )
    assert result.reply["status"] == "ack"
    assert result.reply["client_seq"] == 1
    assert result.reply["revision"] == 2
    # Landed directly on the client's base: its own copy is current.
    assert "data" not in result.reply
    assert result.changed_revision == 2

    # Recorded per entity, not as a whole-document replace.
    entries = await dao.list_changes(file_id)
    assert (entries[0].operation, entries[0].entity_type) == ("update", "vessel")


@pytest.mark.anyio
async def test_ws_ack_carries_state_when_another_write_came_between(
    dbsession, file_fixture
) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)
    await dao.apply_operations(file_id, [_protein_update("LDH")], user_id=user_id)

    result = await _frame(
        dao,
        file_id,
        user_id,
        {
            "type": "ops",
            "client_seq": 2,
            "base_revision": 1,
            "operations": [_vessel_update("flask")],
        },
    )
    assert result.reply["status"] == "ack"
    assert result.reply["revision"] == 3
    merged = json.loads(result.reply["data"])
    assert merged["proteins"][0]["name"] == "LDH"
    assert merged["vessels"][0]["name"] == "flask"


@pytest.mark.anyio
async def test_ws_dangling_reference_is_rejected(dbsession, file_fixture) -> None:
    """The socket path now gets the reference check the REST path always had."""
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, V2_DOC, user_id=user_id)

    bad = dict(V2_DOC["proteins"][0], vessel_id="nope")
    result = await _frame(
        dao,
        file_id,
        user_id,
        {
            "type": "ops",
            "client_seq": 3,
            "base_revision": 1,
            "operations": [
                {
                    "op": "update",
                    "entity_type": "protein",
                    "entity_id": "p0",
                    "payload": bad,
                }
            ],
        },
    )
    assert result.reply["status"] == "rejected"
    assert result.reply["reason"] == "invalid"
    assert result.reply["client_seq"] == 3
    assert result.changed_revision is None


@pytest.mark.anyio
async def test_ws_unknown_frame_is_an_error(dbsession, file_fixture) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    result = await _frame(dao, file_id, user_id, dict(V2_DOC))  # legacy raw doc
    assert result.reply["status"] == "error"
    assert result.changed_revision is None
