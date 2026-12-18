"""Supporting data files are bundled into exported COMBINE archives."""

import io
import json
import tempfile
import zipfile
from pathlib import Path
from typing import Any
from uuid import UUID

import pandas as pd
import pyenzyme.v1 as pe1
import pytest
from fastapi import FastAPI
from httpx import AsyncClient
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.web.api.rest.export_files import (
    DataFile,
    attach_files_to_v1_document,
    files_from_uploaded_archive,
    media_type_for,
    unique_names,
    write_v2_omex,
)

PLATE = DataFile(
    "plate_run1.xlsx", b"PK\x03\x04fake-xlsx", "Plate-reader data file (Tecan Spark)"
)
NOTES = DataFile("notes.txt", b"hello", "Carried over from the uploaded archive")


def _members(archive: bytes) -> dict[str, bytes]:
    """Archive members keyed by normalised path (writers differ on a './' prefix)."""
    with zipfile.ZipFile(io.BytesIO(archive)) as zf:
        return {n.removeprefix("./"): zf.read(n) for n in zf.namelist()}


def test_unique_names_disambiguates_clashes() -> None:
    """Clashing archive names get a numbered suffix, in order."""
    a = DataFile("run.xlsx", b"1", "")
    b = DataFile("sub/run.xlsx", b"2", "")
    names = [f.name for f in unique_names([a, b, DataFile("other.csv", b"3", "")])]
    assert names == ["run.xlsx", "run (2).xlsx", "other.csv"]


def test_media_type_for_known_and_unknown_suffixes() -> None:
    """Manifest formats come from the suffix, with a binary fallback."""
    assert media_type_for("x.csv").endswith("text/csv")
    assert media_type_for("x.xlsx").endswith("spreadsheetml.sheet")
    assert media_type_for("x.bin").endswith("application/octet-stream")


def test_files_from_uploaded_archive_reads_files_members() -> None:
    """Only ./files/* members are carried over; non-zips are ignored."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as zf:
        zf.writestr("./files/notes.txt", b"hello")
        zf.writestr("model.xml", b"<sbml/>")
        zf.writestr("files/", b"")
    found = files_from_uploaded_archive(buf.getvalue())
    assert [(f.name, f.content) for f in found] == [("notes.txt", b"hello")]
    assert files_from_uploaded_archive(b"not a zip") == []
    assert files_from_uploaded_archive(None) == []


def test_v1_export_bundles_files_and_round_trips() -> None:
    """v1: files land in file_dict, ./files/ and the manifest, and re-import."""
    doc = pe1.EnzymeMLDocument(name="v1 export")
    doc.addVessel(pe1.Vessel(name="beaker", volume=1.0, unit="ml"))
    ids = attach_files_to_v1_document(doc, [PLATE, NOTES])
    assert ids == ["f0", "f1"]
    assert doc.file_dict["f0"]["name"] == "plate_run1.xlsx"
    assert doc.file_dict["f0"]["description"].startswith("Plate-reader data file")

    with tempfile.TemporaryDirectory() as tmp:
        doc.toFile(tmp, name="export")
        archive = (Path(tmp) / "export.omex").read_bytes()
    members = _members(archive)
    assert members["files/plate_run1.xlsx"] == PLATE.content
    assert members["files/notes.txt"] == NOTES.content
    manifest = members["manifest.xml"].decode()
    assert "./files/plate_run1.xlsx" in manifest and "./files/notes.txt" in manifest

    # A re-import restores the files to file_dict.
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "export.omex"
        path.write_bytes(archive)
        reread = pe1.EnzymeMLDocument.fromFile(str(path))
    assert sorted(f["name"] for f in reread.file_dict.values()) == [
        "notes.txt",
        "plate_run1.xlsx",
    ]


def test_v2_omex_keeps_pyenzyme_layout_and_adds_files() -> None:
    """v2: PyEnzyme's model.xml/data.tsv layout plus ./files/ members."""
    data = pd.DataFrame({"time": [0, 1], "s0": [1.0, 0.5]})
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "doc.omex"
        write_v2_omex(
            "<sbml xmlns='http://www.sbml.org/sbml/level3/version2/core'/>",
            data,
            out,
            [PLATE, PLATE],
        )
        members = _members(out.read_bytes())
    assert "model.xml" in members and "data.tsv" in members
    assert members["files/plate_run1.xlsx"] == PLATE.content
    assert members["files/plate_run1 (2).xlsx"] == PLATE.content
    manifest = members["manifest.xml"].decode()
    assert 'location="./model.xml"' in manifest and "spreadsheetml.sheet" in manifest


@pytest.mark.anyio
async def test_collect_linked_data_files_dedupes_and_skips_empty() -> None:
    """Each linked file once, empty ones skipped, provenance in the description."""
    from types import SimpleNamespace
    from uuid import uuid4

    from labnexus_server.web.api.rest.export_files import collect_linked_data_files

    a, b, empty = uuid4(), uuid4(), uuid4()
    rows = {
        a: SimpleNamespace(
            file_name="a.xlsx", file_content=b"A", spec_type="Tecan Spark"
        ),
        b: SimpleNamespace(file_name="b.txt", file_content=b"B", spec_type=None),
        empty: SimpleNamespace(file_name="e.txt", file_content=None, spec_type=None),
    }

    class FakeDAO:
        async def get_spectrometer_links_for_omex(
            self, omex_id: object
        ) -> list[SimpleNamespace]:
            return [SimpleNamespace(spectrometer_file_id=i) for i in (a, a, b, empty)]

        async def get_file_by_id(self, file_id: object) -> SimpleNamespace | None:
            return rows.get(file_id)

    files = await collect_linked_data_files(FakeDAO(), uuid4())  # type: ignore[arg-type]
    assert [(f.name, f.content) for f in files] == [("a.xlsx", b"A"), ("b.txt", b"B")]
    assert "(Tecan Spark)" in files[0].description and str(a) in files[0].description


# --- v2: bundled files are named in model.xml as URLs -----------------------

SPACED = DataFile("plate run.xlsx", b"PK\x03\x04spaced", "Plate-reader data file")


def _model_cvterms(sbml: str) -> list[tuple[int, str]]:
    """``(model qualifier, resource URI)`` for every CVTerm on the SBML model."""
    import libsbml

    model = libsbml.readSBMLFromString(sbml).getModel()
    return [
        (term.getModelQualifierType(), term.getResourceURI(i))
        for term in model.getCVTerms()
        for i in range(term.getNumResources())
    ]


def test_data_file_uri_is_relative_and_encoded() -> None:
    """The URL points into the archive and survives spaces/brackets."""
    from labnexus_server.web.api.rest.export_files import data_file_uri

    assert data_file_uri("plate_run1.xlsx") == "./files/plate_run1.xlsx"
    assert data_file_uri("plate run (2).xlsx") == "./files/plate%20run%20%282%29.xlsx"


def test_annotate_sbml_references_is_a_noop_without_input() -> None:
    """Nothing to name leaves PyEnzyme's SBML byte-for-byte untouched."""
    from labnexus_server.web.api.rest.export_files import annotate_sbml_references

    sbml = "<sbml xmlns='http://www.sbml.org/sbml/level3/version2/core'/>"
    assert annotate_sbml_references(sbml, [], []) == sbml


def test_v2_omex_names_files_as_urls_and_still_reimports() -> None:
    """model.xml names each bundled file (deduped name) and the doc references.

    Uses a real v2 document with measurements: PyEnzyme keeps its measurement
    annotation on the same <model> element, so the re-import must still yield
    every measurement.
    """
    import libsbml
    import pyenzyme as pe

    from labnexus_server.web.api.rest.views import _strip_ld_fields

    root = next(
        (p for p in Path(__file__).resolve().parents if (p / "files").is_dir()), None
    )
    path = root / "files/notebooks/v2/data/abts_reaction.json" if root else None
    if path is None or not path.is_file():
        pytest.skip("abts_reaction.json not present")
    doc = pe.EnzymeMLDocument.model_validate(
        _strip_ld_fields(json.loads(path.read_text(encoding="utf-8")))
    )
    doc.references = ["https://example.org/api/files/spectrometer/1"]
    sbml, data = pe.to_sbml(doc)

    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "doc.omex"
        write_v2_omex(sbml, data, out, [PLATE, PLATE, SPACED], doc.references)
        members = _members(out.read_bytes())
        reread = pe.read_enzymeml(str(out))

    assert _model_cvterms(members["model.xml"].decode()) == [
        (libsbml.BQM_IS_DERIVED_FROM, "./files/plate_run1.xlsx"),
        (libsbml.BQM_IS_DERIVED_FROM, "./files/plate_run1%20%282%29.xlsx"),
        (libsbml.BQM_IS_DERIVED_FROM, "./files/plate%20run.xlsx"),
        (libsbml.BQM_IS_DESCRIBED_BY, "https://example.org/api/files/spectrometer/1"),
    ]
    # Every URL resolves to a member of the archive.
    assert {"files/plate_run1.xlsx", "files/plate_run1 (2).xlsx"} <= members.keys()
    assert "files/plate run.xlsx" in members
    assert len(reread.measurements) == len(doc.measurements) > 0
    assert [s.id for s in reread.small_molecules] == [s.id for s in doc.small_molecules]


# --- Export endpoint: files come from the database ---------------------------


async def _seed_linked_export(
    dbsession: AsyncSession,
    client: AsyncClient,
    fastapi_app: FastAPI,
    state: dict[str, Any],
) -> UUID:
    """Owner + workspace + document (``state``) + a linked plate-reader file."""
    from uuid import uuid4

    from labnexus_server.db.dao.experiments_dao import DataStoreDAO
    from labnexus_server.db.models.users import User, get_jwt_strategy

    user = User(
        id=uuid4(),
        email=f"export-{uuid4()}@test.com",
        hashed_password="hashed",  # noqa: S106 - placeholder, never checked
        is_active=True,
        is_superuser=False,
        is_verified=True,
    )
    dbsession.add(user)
    await dbsession.flush()
    client.cookies.set("fastapiusersauth", await get_jwt_strategy().write_token(user))
    resp = await client.post(
        fastapi_app.url_path_for("create_blank_workspace_model"),
        json={"name": "Export"},
    )
    assert resp.status_code == 200, resp.text
    ws_id = resp.json()["id"]

    dao = DataStoreDAO(dbsession)
    doc_id = await dao.add_file(
        name="doc.omex",
        file_type="application/json",
        file_size=1,
        file_content=b"{}",
        user_id=user.id,
        workspace_id=ws_id,
        updated_state=state,
    )
    spec_id = await dao.add_file(
        name="plate run.xlsx",
        file_type="spectrometer",
        file_size=len(SPACED.content),
        file_content=SPACED.content,
        user_id=user.id,
        workspace_id=ws_id,
        spec_type="Tecan Spark",
    )
    await dbsession.flush()  # add_file only stages; the link FKs both rows
    await dao.create_spectrometer_link(
        spectrometer_file_id=spec_id,
        omex_file_id=doc_id,
        well_mapping="A1",
        group_index=0,
        label="A1",
    )
    await dbsession.flush()
    return doc_id


@pytest.mark.anyio
async def test_v1_omex_export_bundles_linked_files_from_db(
    fastapi_app: FastAPI, client: AsyncClient, dbsession: AsyncSession
) -> None:
    """v1: the linked file's stored bytes land under ./files/ and re-import."""
    v1 = pe1.EnzymeMLDocument(name="v1 export")
    v1.addVessel(pe1.Vessel(name="beaker", volume=1.0, unit="ml"))
    state = json.loads(v1.json())
    doc_id = await _seed_linked_export(dbsession, client, fastapi_app, state)

    resp = await client.post(
        fastapi_app.url_path_for("create_entire_omex_file_from_state"),
        json={"file_id": str(doc_id), "file_format": "omex"},
    )
    assert resp.status_code == 200, resp.text
    members = _members(resp.content)
    assert "experiment.xml" in members
    assert members["files/plate run.xlsx"] == SPACED.content

    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "export.omex"
        path.write_bytes(resp.content)
        reread = pe1.EnzymeMLDocument.fromFile(str(path))
    assert [f["name"] for f in reread.file_dict.values()] == ["plate run.xlsx"]


@pytest.mark.anyio
async def test_v2_omex_export_names_linked_files_as_urls(
    fastapi_app: FastAPI, client: AsyncClient, dbsession: AsyncSession
) -> None:
    """v2: the linked file is bundled and model.xml names it by URL."""
    import libsbml
    import pyenzyme as pe

    v2 = pe.EnzymeMLDocument(name="v2 export")
    v2.add_to_vessels(id="v0", name="beaker", volume=1.0, unit="ml")
    v2.add_to_small_molecules(id="s0", name="ABTS", vessel_id="v0")
    v2.references = ["https://example.org/paper"]
    state = json.loads(v2.model_dump_json())
    doc_id = await _seed_linked_export(dbsession, client, fastapi_app, state)

    resp = await client.post(
        fastapi_app.url_path_for("create_entire_omex_file_from_state"),
        json={"file_id": str(doc_id), "file_format": "omex"},
    )
    assert resp.status_code == 200, resp.text
    members = _members(resp.content)
    assert members["files/plate run.xlsx"] == SPACED.content
    assert _model_cvterms(members["model.xml"].decode()) == [
        (libsbml.BQM_IS_DERIVED_FROM, "./files/plate%20run.xlsx"),
        (libsbml.BQM_IS_DESCRIBED_BY, "https://example.org/paper"),
    ]


# --- STRENDA provenance never leaves LabNexus --------------------------------


@pytest.mark.anyio
@pytest.mark.parametrize("file_format", ["json", "jsonld", "yaml", "xml", "omex"])
async def test_v2_export_omits_strenda_provenance(
    fastapi_app: FastAPI,
    client: AsyncClient,
    dbsession: AsyncSession,
    file_format: str,
) -> None:
    """The LabNexus-only ``strenda`` values are absent from every v2 format."""
    import pyenzyme as pe

    v2 = pe.EnzymeMLDocument(name="v2 export")
    v2.add_to_vessels(id="v0", name="beaker", volume=1.0, unit="ml")
    v2.add_to_proteins(id="p0", name="ADH", vessel_id="v0")
    v2.add_to_small_molecules(id="s0", name="ABTS", vessel_id="v0")
    state = json.loads(v2.model_dump_json())
    state["strenda"] = {"assay_method": "SECRET-ASSAY"}
    state["proteins"][0]["strenda"] = {"purity": "SECRET-PURITY"}
    state["small_molecules"][0]["strenda"] = {"purity": "SECRET-PURITY"}
    doc_id = await _seed_linked_export(dbsession, client, fastapi_app, state)

    resp = await client.post(
        fastapi_app.url_path_for("create_entire_omex_file_from_state"),
        json={"file_id": str(doc_id), "file_format": file_format},
    )
    assert resp.status_code == 200, resp.text
    payloads = (
        _members(resp.content).values() if file_format == "omex" else [resp.content]
    )
    for payload in payloads:
        assert b"SECRET-" not in payload
        assert b"strenda" not in payload


@pytest.mark.anyio
async def test_v1_export_omits_strenda_provenance(
    fastapi_app: FastAPI, client: AsyncClient, dbsession: AsyncSession
) -> None:
    v1 = pe1.EnzymeMLDocument(name="v1 export")
    v1.addVessel(pe1.Vessel(name="beaker", volume=1.0, unit="ml"))
    state = json.loads(v1.json())
    state["strenda"] = {"assay_method": "SECRET-ASSAY"}
    doc_id = await _seed_linked_export(dbsession, client, fastapi_app, state)

    resp = await client.post(
        fastapi_app.url_path_for("create_entire_omex_file_from_state"),
        json={"file_id": str(doc_id), "file_format": "json"},
    )
    assert resp.status_code == 200, resp.text
    assert b"SECRET-" not in resp.content
    assert b"strenda" not in resp.content
