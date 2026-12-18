"""STRENDA provenance that EnzymeML cannot represent: storage, editing, export.

The values live in dedicated ``strenda_*`` columns, project under the
LabNexus-only ``strenda`` key, and must never reach an exported document.
"""

import copy
import uuid

import pyenzyme as pe
import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.dao.enzymeml_dao import EnzymeMLDAO
from labnexus_server.db.enzymeml_mapping import (
    ingest_document,
    project_document,
    strip_strenda_extension,
)
from labnexus_server.db.models.enzymeml_models import (
    EnzymeMLDocumentModel,
    EnzymeMLSpecies,
)
from labnexus_server.db.models.file_meta_models import FileDataStoreModel
from labnexus_server.db.models.users import User
from labnexus_server.db.models.workspace_models import WorkSpaceModel

DOC_STRENDA = {
    "assay_method": "Continuous spectrophotometric assay, NADH at 340 nm",
    "analysis_method": "Initial rates by linear regression over the first 60 s",
    "instrument_calibration": "Absorbance verified with NIST SRM 930e on 2026-11-01",
}
PROTEIN_STRENDA = {
    "gene_names": ["ADH1", "ADC"],
    "preparation": "Recombinant, His6-tag, Ni-NTA then size exclusion",
    "purity": ">95 % by SDS-PAGE",
}
SMALL_MOLECULE_STRENDA = {"purity": ">=98 % (HPLC), Sigma lot 123"}

V2_DOC = {
    "name": "Kinetics run",
    "version": "2.0",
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
            "constant": True,
            "vessel_id": "v0",
            "strenda": PROTEIN_STRENDA,
        }
    ],
    "small_molecules": [
        {
            "id": "s0",
            "name": "NADH",
            "constant": False,
            "vessel_id": "v0",
            "strenda": SMALL_MOLECULE_STRENDA,
        }
    ],
    "complexes": [],
    "reactions": [],
    "measurements": [],
    "equations": [],
    "parameters": [],
    "strenda": DOC_STRENDA,
}

V1_DOC = {
    "name": "v1 run",
    "version": 2,
    "vessel_dict": {"v0": {"id": "v0", "name": "cuvette", "volume": 1.0}},
    "protein_dict": {
        "p0": {"id": "p0", "name": "ADH", "strenda": {"purity": "90 %"}},
    },
    "reactant_dict": {
        "s0": {"id": "s0", "name": "NADH", "strenda": {"purity": "99 %"}},
    },
    "strenda": {"assay_method": "Stopped assay"},
}


# ── mapping (no database) ───────────────────────────────────────────────────


@pytest.mark.parametrize("document", [V2_DOC, V1_DOC], ids=["v2", "v1"])
def test_strenda_round_trips_through_columns(document) -> None:
    doc = EnzymeMLDocumentModel()
    ingest_document(doc, copy.deepcopy(document))
    projected = project_document(doc)

    assert projected["strenda"] == document["strenda"]
    # The values live in their own columns, not in the catch-all `extra`.
    assert "strenda" not in (doc.extra or {})
    for sp in doc.species:
        assert "strenda" not in (sp.extra or {})


def test_species_columns_are_populated() -> None:
    doc = EnzymeMLDocumentModel()
    ingest_document(doc, copy.deepcopy(V2_DOC))
    protein = next(s for s in doc.species if s.eml_id == "p0")
    molecule = next(s for s in doc.species if s.eml_id == "s0")

    assert protein.strenda_gene_names == ["ADH1", "ADC"]
    assert protein.strenda_preparation == PROTEIN_STRENDA["preparation"]
    assert protein.strenda_purity == PROTEIN_STRENDA["purity"]
    assert molecule.strenda_purity == SMALL_MOLECULE_STRENDA["purity"]
    assert doc.strenda_assay_method == DOC_STRENDA["assay_method"]


def test_blank_values_are_not_stored_or_projected() -> None:
    document = copy.deepcopy(V2_DOC)
    document["strenda"] = {"assay_method": "  ", "analysis_method": None}
    document["proteins"][0]["strenda"] = {"gene_names": [" ", ""], "purity": ""}
    doc = EnzymeMLDocumentModel()
    ingest_document(doc, document)
    projected = project_document(doc)

    assert "strenda" not in projected
    assert "strenda" not in projected["proteins"][0]


def test_unknown_strenda_subkeys_survive() -> None:
    document = copy.deepcopy(V2_DOC)
    document["proteins"][0]["strenda"] = {"purity": "90 %", "future": "kept"}
    doc = EnzymeMLDocumentModel()
    ingest_document(doc, document)

    assert project_document(doc)["proteins"][0]["strenda"] == {
        "purity": "90 %",
        "future": "kept",
    }


@pytest.mark.parametrize("document", [V2_DOC, V1_DOC], ids=["v2", "v1"])
def test_strip_removes_every_strenda_key(document) -> None:
    stripped = strip_strenda_extension(copy.deepcopy(document))

    assert "strenda" not in repr(stripped)
    # Everything else is untouched, and the input is not mutated.
    assert stripped["name"] == document["name"]
    assert "strenda" in document


def test_stripped_v2_document_parses_as_enzymeml() -> None:
    """What the export path hands to PyEnzyme is plain EnzymeML v2."""
    doc = EnzymeMLDocumentModel()
    ingest_document(doc, copy.deepcopy(V2_DOC))
    stripped = strip_strenda_extension(project_document(doc))

    parsed = pe.EnzymeMLDocument.model_validate(stripped)
    assert parsed.proteins[0].name == "ADH"
    assert "strenda" not in parsed.model_dump_json()


# ── DAO (require a database) ────────────────────────────────────────────────


@pytest.fixture
async def file_fixture(dbsession: AsyncSession) -> tuple[uuid.UUID, uuid.UUID]:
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
async def test_strenda_is_persisted_in_columns(dbsession, file_fixture) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, copy.deepcopy(V2_DOC), user_id=user_id)

    stored = (
        await dbsession.execute(
            select(EnzymeMLSpecies.strenda_gene_names).where(
                EnzymeMLSpecies.eml_id == "p0"
            )
        )
    ).scalar_one()
    assert stored == ["ADH1", "ADC"]

    state = await dao.get_state(file_id)
    assert state["strenda"] == DOC_STRENDA
    assert state["proteins"][0]["strenda"] == PROTEIN_STRENDA
    assert state["small_molecules"][0]["strenda"] == SMALL_MOLECULE_STRENDA


@pytest.mark.anyio
async def test_entity_update_edits_species_provenance(dbsession, file_fixture) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, copy.deepcopy(V2_DOC), user_id=user_id)

    entity, _ = await dao.update_entity(
        file_id,
        "small_molecule",
        "s0",
        {
            "id": "s0",
            "name": "NADH",
            "vessel_id": "v0",
            "constant": False,
            "strenda": {"purity": "97 %"},
        },
        user_id=user_id,
    )
    assert entity["strenda"] == {"purity": "97 %"}

    state, _ = await dao.undo(file_id, user_id=user_id)
    assert state["small_molecules"][0]["strenda"] == SMALL_MOLECULE_STRENDA


@pytest.mark.anyio
async def test_document_strenda_patch_and_undo(dbsession, file_fixture) -> None:
    file_id, user_id = file_fixture
    dao = EnzymeMLDAO(dbsession)
    await dao.replace_state(file_id, copy.deepcopy(V2_DOC), user_id=user_id)

    meta, revision = await dao.update_document_metadata(
        file_id,
        {"strenda": {"assay_method": "  Discontinuous HPLC assay  "}},
        user_id=user_id,
    )
    assert revision == 2
    # The object is replaced as a whole: omitted sub-keys are cleared.
    assert meta["strenda"] == {"assay_method": "Discontinuous HPLC assay"}
    assert (await dao.get_state(file_id))["strenda"] == meta["strenda"]

    # Re-sending the same value is a no-op.
    _, same = await dao.update_document_metadata(
        file_id, {"strenda": {"assay_method": "Discontinuous HPLC assay"}}
    )
    assert same == 2

    state, _ = await dao.undo(file_id, user_id=user_id)
    assert state["strenda"] == DOC_STRENDA

    meta, _ = await dao.update_document_metadata(file_id, {"strenda": None})
    assert meta["strenda"] is None
    assert "strenda" not in await dao.get_state(file_id)
