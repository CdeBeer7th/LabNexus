"""Upload, verify and display Opentrons protocols, and reuse them in documents.

=================================== ==========================================
``POST /files/opentrons/upload``     store a protocol, simulate it, report on it
``GET  /files/opentrons/{id}``       the stored report
``POST /files/opentrons/{id}/verify``    simulate again and replace the report
``POST /files/opentrons/{id}/enzymeml``  preview the EnzymeML v2 document
``POST /files/opentrons/{id}/document``  write it: new document, or one revision
                                     of an existing one
=================================== ==========================================

A protocol that fails simulation is still stored: seeing *why* it fails is half
the point. It cannot be turned into a document, though, because the wells would
describe an experiment that never ran. The uploaded code is never executed in
this process (see ``deploy/opentrons/README.md``).
"""

from __future__ import annotations

import json
from typing import Annotated, Any
from uuid import UUID

import pyenzyme as pe
from fastapi import APIRouter, Depends, File, HTTPException, UploadFile
from loguru import logger
from pydantic import BaseModel, ValidationError

from labnexus_server.db.dao.enzymeml_dao import EnzymeMLDAO
from labnexus_server.db.dao.experiments_dao import DataStoreDAO
from labnexus_server.db.dao.workspace_dao import WorkSpaceDAO
from labnexus_server.db.models.file_meta_models import FileDataStoreModel
from labnexus_server.db.models.users import User, current_active_user
from labnexus_server.opentrons_bridge import (
    SPEC_TYPE,
    MappingOptions,
    ProtocolMappingError,
    ProtocolReport,
    SimulatorClient,
    build_report,
    map_protocol,
    merge_into,
)
from labnexus_server.opentrons_bridge.mapping import MappedProtocol
from labnexus_server.opentrons_bridge.report import looks_like_protocol
from labnexus_server.web.api.kinetics.analysis_views import (
    apply_and_broadcast,
    document_operations,
    load_v2_document,
)
from labnexus_server.web.api.kinetics.views import _validate_document
from labnexus_server.web.api.rest.access import (
    require_file_access,
    require_workspace_access,
)
from labnexus_server.web.api.rest.views import _store_new_enzymeml_file
from labnexus_server.web.api.spectrometers.views import protocol_file_reference
from labnexus_server.web.blocking import run_blocking

router = APIRouter()

MAX_PROTOCOL_BYTES = 5 * 1024**2
MAX_LABWARE_BYTES = 1024**2
MAX_LABWARE_FILES = 20


class ProtocolResponse(BaseModel):
    """A stored protocol and its report."""

    file_id: str
    file_name: str
    workspace_id: str | None
    report: ProtocolReport


class DocumentRequest(MappingOptions):
    """Mapping choices plus where the result goes."""

    #: Existing v2 document to add to; a new one is created when absent.
    omex_file_id: UUID | None = None


class PreviewResponse(BaseModel):
    """What would be written."""

    document: dict[str, Any]
    requires_curation: list[str]
    notes: list[str]
    validation: dict[str, Any]


class DocumentResponse(BaseModel):
    """What was written."""

    file_id: str
    workspace_id: str | None
    created: bool
    revision: int | None
    vessels_added: int
    species_added: int
    measurements_added: int
    requires_curation: list[str]


# ── storage helpers ─────────────────────────────────────────────────────────


async def _read_text(upload: UploadFile, limit: int) -> tuple[str, str]:
    name = (upload.filename or "").replace("\\", "/").rsplit("/", 1)[-1][-200:]
    content = await upload.read(limit + 1)
    if len(content) > limit:
        raise HTTPException(
            status_code=413, detail=f"{name} is larger than {limit // 1024**2} MB."
        )
    try:
        return name, content.decode("utf-8-sig")
    except UnicodeDecodeError as exc:
        raise HTTPException(
            status_code=422, detail=f"{name} is not a text file."
        ) from exc


async def _verify(file_name: str, text: str, labware: dict[str, str]) -> ProtocolReport:
    raw = await SimulatorClient().simulate(file_name, text, labware)
    try:
        return await run_blocking(build_report, file_name, text, list(labware), raw)
    except ValidationError as exc:
        # Simulator output outside the report's bounds: no structure, no verdict.
        logger.warning("Unusable simulator result for {}: {}", file_name, exc)
        return await run_blocking(
            build_report, file_name, text, list(labware), {"failure": "crashed"}
        )


async def _protocol_file(
    file_id: UUID,
    user: User,
    datastore_dao: DataStoreDAO,
    workspace_dao: WorkSpaceDAO,
    *,
    require_edit: bool,
) -> FileDataStoreModel:
    row, _ = await require_file_access(
        file_id, user, datastore_dao, workspace_dao, require_edit=require_edit
    )
    if row.spec_type != SPEC_TYPE:
        raise HTTPException(
            status_code=404, detail="This file is not an Opentrons protocol."
        )
    return row


def _stored_report(row: FileDataStoreModel) -> ProtocolReport:
    try:
        return ProtocolReport.model_validate_json(str(row.original_state))
    except ValidationError as exc:
        raise HTTPException(
            status_code=409,
            detail="The stored report cannot be read. Check the protocol again.",
        ) from exc


def _response(row: FileDataStoreModel, report: ProtocolReport) -> ProtocolResponse:
    return ProtocolResponse(
        file_id=str(row.id),
        file_name=row.file_name,
        workspace_id=str(row.workspace_id) if row.workspace_id else None,
        report=report,
    )


# ── protocols ───────────────────────────────────────────────────────────────


@router.post("/files/opentrons/upload")
async def upload_protocol(
    *,
    workspace_id: UUID,
    file: Annotated[UploadFile, File(description="Protocol, .py or .json")],
    labware: Annotated[
        list[UploadFile] | None, File(description="Custom labware definitions, .json")
    ] = None,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> ProtocolResponse:
    """Store a protocol together with the report of simulating it."""
    await require_workspace_access(workspace_id, user, workspace_dao, require_edit=True)
    name, text = await _read_text(file, MAX_PROTOCOL_BYTES)
    if not name.lower().endswith((".py", ".json")):
        raise HTTPException(
            status_code=422, detail="Upload a .py or .json Opentrons protocol."
        )
    if not await run_blocking(looks_like_protocol, name, text):
        raise HTTPException(
            status_code=422, detail=f"{name} does not look like an Opentrons protocol."
        )
    uploads = labware or []
    if len(uploads) > MAX_LABWARE_FILES:
        raise HTTPException(
            status_code=422,
            detail=f"At most {MAX_LABWARE_FILES} labware definitions are accepted.",
        )
    definitions = {}
    for upload in uploads:
        labware_name, definition = await _read_text(upload, MAX_LABWARE_BYTES)
        if not labware_name.lower().endswith(".json"):
            raise HTTPException(
                status_code=422, detail=f"{labware_name} is not a .json definition."
            )
        definitions[labware_name] = definition

    # Give the connection back to the pool while the simulator works.
    await datastore_dao.session.commit()
    report = await _verify(name, text, definitions)
    file_id = await datastore_dao.add_file(
        name=name,
        file_type=name.rsplit(".", 1)[1].lower(),
        file_size=len(text.encode()),
        file_content=text.encode(),
        user_id=user.id,
        workspace_id=workspace_id,
        original_state=report.model_dump_json(),
        json_string=json.dumps({"labware": definitions}),
        spec_type=SPEC_TYPE,
    )
    await datastore_dao.session.flush()
    logger.info("Opentrons protocol {} stored: {}", file_id, report.verdict.status)
    return ProtocolResponse(
        file_id=str(file_id),
        file_name=name,
        workspace_id=str(workspace_id),
        report=report,
    )


@router.get("/files/opentrons/{file_id}")
async def get_protocol(
    file_id: UUID,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> ProtocolResponse:
    """Return the stored report of a protocol."""
    row = await _protocol_file(
        file_id, user, datastore_dao, workspace_dao, require_edit=False
    )
    return _response(row, _stored_report(row))


@router.post("/files/opentrons/{file_id}/verify")
async def verify_protocol(
    file_id: UUID,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> ProtocolResponse:
    """Simulate a stored protocol again.

    When the simulator cannot be used right now, an earlier verdict is kept.
    """
    row = await _protocol_file(
        file_id, user, datastore_dao, workspace_dao, require_edit=True
    )
    text = bytes(row.file_content or b"").decode("utf-8")
    labware = json.loads(row.json_string or "{}").get("labware", {})
    await datastore_dao.session.commit()
    report = await _verify(row.file_name, text, labware)
    if report.verdict.error_type in ("unavailable", "busy"):
        raise HTTPException(status_code=503, detail=report.verdict.message)
    await datastore_dao.update_spectrometer_data(file_id, report.model_dump_json())
    return _response(row, report)


# ── documents ───────────────────────────────────────────────────────────────


async def _map(
    row: FileDataStoreModel,
    options: MappingOptions,
    current: dict[str, Any] | None,
) -> MappedProtocol:
    report = _stored_report(row)
    if report.verdict.status == "invalid":
        raise HTTPException(
            status_code=422,
            detail=(
                "This protocol fails simulation, so its wells describe an experiment "
                "that cannot run. Fix the protocol and upload it again."
            ),
        )
    known = {
        str(species["id"]): str(species.get("name") or "")
        for collection in ("small_molecules", "proteins", "complexes")
        for species in (current or {}).get(collection) or []
        if species.get("id")
    }
    try:
        return await run_blocking(
            map_protocol,
            report,
            options,
            references=[protocol_file_reference(row.id)],
            known_species=known,
            known_vessels={
                str(v["id"]): str(v.get("name") or "")
                for v in (current or {}).get("vessels") or []
                if v.get("id")
            },
        )
    except ProtocolMappingError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc


@router.post("/files/opentrons/{file_id}/enzymeml")
async def preview_document(
    *,
    file_id: UUID,
    body: DocumentRequest,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    enzymeml_dao: EnzymeMLDAO = Depends(),
) -> PreviewResponse:
    """Return the EnzymeML v2 document for these choices without storing it."""
    row = await _protocol_file(
        file_id, user, datastore_dao, workspace_dao, require_edit=False
    )
    current = None
    if body.omex_file_id:
        current, _ = await load_v2_document(
            body.omex_file_id,
            user,
            datastore_dao,
            workspace_dao,
            enzymeml_dao,
            require_edit=False,
        )
    mapped = await _map(row, body, current)
    return PreviewResponse(
        document=mapped.document,
        requires_curation=mapped.requires_curation,
        notes=mapped.notes,
        validation=await run_blocking(_validate_document, mapped.document),
    )


@router.post("/files/opentrons/{file_id}/document")
async def write_document(
    *,
    file_id: UUID,
    body: DocumentRequest,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    enzymeml_dao: EnzymeMLDAO = Depends(),
) -> DocumentResponse:
    """Create a v2 document from the protocol, or add it to an existing one.

    Adding is one revision, so "undo last change" on the canvas reverts all of
    it. Either way the protocol is linked to the document, which puts the file
    into its OMEX export.
    """
    row = await _protocol_file(
        file_id, user, datastore_dao, workspace_dao, require_edit=True
    )
    revision = None
    workspace_id: UUID | None
    if body.omex_file_id is None:
        target_id, workspace_id, mapped = await _create_document(
            row, body, user, datastore_dao
        )
        document = mapped.document
        vessels = len(document["vessels"])
        species = len(document["small_molecules"]) + len(document["proteins"])
        measurements = len(document["measurements"])
    else:
        target_id = body.omex_file_id
        target, _ = await require_file_access(
            target_id, user, datastore_dao, workspace_dao, require_edit=True
        )
        workspace_id = target.workspace_id
        current, _ = await load_v2_document(
            target_id,
            user,
            datastore_dao,
            workspace_dao,
            enzymeml_dao,
            require_edit=True,
        )
        mapped = await _map(row, body, current)
        merged = await run_blocking(merge_into, current, mapped.document)
        added = set(merged.vessels)
        operations: list[dict[str, Any]] = [
            {"op": "create", "entity_type": "vessel", "payload": v}
            for v in merged.document["vessels"]
            if v["id"] in added
        ]
        operations += document_operations(current, merged.document)
        if merged.document["references"] != (current.get("references") or []):
            operations.append(
                {
                    "op": "update",
                    "entity_type": "document",
                    "payload": {"references": merged.document["references"]},
                }
            )
        revision = await apply_and_broadcast(target_id, operations, enzymeml_dao, user)
        vessels, species = len(merged.vessels), len(merged.species)
        measurements = merged.measurements

    links = await datastore_dao.get_spectrometer_links_for_omex(target_id)
    if all(link.spectrometer_file_id != row.id for link in links):
        await datastore_dao.create_spectrometer_link(
            spectrometer_file_id=row.id,
            omex_file_id=target_id,
            well_mapping=None,
            group_index=None,
            label=SPEC_TYPE,
        )
    return DocumentResponse(
        file_id=str(target_id),
        workspace_id=str(workspace_id) if workspace_id else None,
        created=body.omex_file_id is None,
        revision=revision,
        vessels_added=vessels,
        species_added=species,
        measurements_added=measurements,
        requires_curation=mapped.requires_curation,
    )


def _dump_document(document: dict[str, Any]) -> str:
    """Round-trip through PyEnzyme, as every other v2 upload does."""
    return pe.EnzymeMLDocument.model_validate(document).model_dump_json()


async def _create_document(
    row: FileDataStoreModel,
    body: DocumentRequest,
    user: User,
    datastore_dao: DataStoreDAO,
) -> tuple[UUID, UUID, MappedProtocol]:
    if row.workspace_id is None:
        raise HTTPException(status_code=422, detail="The protocol has no workspace.")
    mapped = await _map(row, body, None)
    json_string = await run_blocking(_dump_document, mapped.document)
    stem = "".join(
        c for c in mapped.document["name"] if c.isalnum() or c in " _-"
    ).strip()
    target_id = await _store_new_enzymeml_file(
        datastore_dao,
        name=f"{stem[:150] or 'protocol'}.json",
        file_type="application/json",
        file_content=json_string.encode(),
        json_string=json_string,
        xml_string="",
        user_id=user.id,
        workspace_id=row.workspace_id,
        spec_type="EnzymeMLV2 JSON",
    )
    await datastore_dao.session.flush()
    return target_id, row.workspace_id, mapped
