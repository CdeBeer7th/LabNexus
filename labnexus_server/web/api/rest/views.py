import io
import json
import os
import shutil
import tempfile
import xml.etree.ElementTree as ET
import zipfile
from datetime import datetime
from pathlib import Path
from typing import Annotated, Any
from uuid import UUID, uuid4

import fastapi_users
import numpy as np
import pandas as pd
import pyenzyme as pe
import pyenzyme.v1 as pe1
from fastapi import (
    APIRouter,
    BackgroundTasks,
    File,
    HTTPException,
    Request,
    UploadFile,
)
from fastapi.param_functions import Depends
from fastapi.responses import FileResponse, Response
from loguru import logger
from pyenzyme.tools import to_dict_wo_json_ld
from pyenzyme.v1.enzymeml.models import KineticModel
from yaml import dump

from labnexus_server.communication.mail import get_email_sender
from labnexus_server.communication.websockets import get_connection_manager
from labnexus_server.db.dao.enzymeml_dao import EnzymeMLDAO
from labnexus_server.db.dao.experiments_dao import (
    DataStoreDAO,
)
from labnexus_server.db.dao.workspace_dao import (
    WorkSpaceDAO,
    WorkspaceOwnershipError,
)
from labnexus_server.db.enzymeml_mapping import strip_strenda_extension
from labnexus_server.db.models.users import (
    User,
    current_active_user,
    get_user_manager,
)
from labnexus_server.settings import settings
from labnexus_server.web.api.rest.access import (
    require_file_access,
    require_workspace_access,
    require_workspace_owner,
    user_has_workspace_access,
)
from labnexus_server.web.api.rest.enzymeml_validation import (
    hard_validate,
    soft_validate,
)
from labnexus_server.web.api.rest.export_files import (
    DataFile,
    attach_files_to_v1_document,
    collect_linked_data_files,
    files_from_uploaded_archive,
    write_v2_omex,
)
from labnexus_server.web.api.rest.schema import (
    AnnotationStateResponse,
    Author,
    ConvertedFileResponse,
    FileDeleteDTO,
    FileExporter,
    FileGetter,
    FileMetaEntry,
    FilesDictResponse,
    FileState,
    NewFileResponse,
    PlateDataResponse,
    RawJsonDataResponse,
    SpectrometerModel,
    StatusResponse,
    StoredFileResponse,
    ViewerCountResponse,
    WorkSpaceBlankDTO,
    WorkSpaceDeleteDTO,
    WorkspaceFileInfo,
    WorkspaceIdResponse,
    WorkspaceListItem,
    WorkspaceRevokeDTO,
    WorkSpaceSchemaDTO,
    WorkspaceShareDTO,
)
from labnexus_server.web.blocking import run_blocking

router = APIRouter()
manager = get_connection_manager()

_ENZYMEML_SPEC_TYPES: frozenset[str] = frozenset(
    {
        "enzymeml",
        "fresh_enzymeml",
        "EnzymeML Omex",
        "EnzymeMLV1 Omex",
        "EnzymeMLV2 Omex",
        "EnzymeMLV2 Definition",
        "EnzymeML Definition",
        "EnzymeMLV2 JSON",
        "EnzymeMLV1 JSON",
    }
)


async def _get_files_for_workspace(
    workspace_id: UUID, datastore_dao: DataStoreDAO
) -> list[dict]:
    files = await datastore_dao.get_files_by_workspace_id(workspace_id)
    return [
        {
            "id": str(f.id),
            "file_name": f.file_name,
            "type": f.spec_type,
            "last_modified": f.last_modified,
            "size": f.file_size,
            "is_structured": f.original_state is not None,
            "is_enzymeml": f.spec_type in _ENZYMEML_SPEC_TYPES,
        }
        for f in files
    ]


def cleanup_file(file_path: str):
    """Background task to cleanup the temporary file."""
    try:
        os.remove(file_path)
    except Exception as e:
        logger.error(f"Error removing temporary file: {e}")


# ── Export helpers ───────────────────────────────────────────────────────────

# Top-level EnzymeML collections. Native PyEnzyme 2.x stores these as arrays;
# the v1-adapted internal editing format stores them as {id: obj} dicts. Shape,
# never the ``version`` string, is the authoritative discriminator — both carry
# ``version: "2.0"``. Mirrors ``detectEnzymeMLVersion`` in the UI adapter and the
# shape handling in ``enzymeml_validation``.
_STATE_COLLECTION_KEYS: tuple[str, ...] = (
    "vessels",
    "small_molecules",
    "proteins",
    "reactants",
    "complexes",
    "reactions",
    "measurements",
    "equations",
    "parameters",
)

# JSON-LD scaffolding keys (both the PyEnzyme field names and their ``@`` JSON
# aliases). Stored annotation state round-tripped through the editor carries
# these only partially — stale ``@id`` values, missing ``@context`` — so they are
# stripped before re-parsing and PyEnzyme regenerates a complete, self-consistent
# set on serialisation.
_LD_KEYS: frozenset[str] = frozenset(
    {"ld_id", "ld_type", "ld_context", "@id", "@type", "@context"}
)


def _detect_state_version(state: dict[str, Any]) -> str:
    """Return ``"v2"`` for array-shaped collections, ``"v1"`` otherwise."""
    if any(isinstance(state.get(key), list) for key in _STATE_COLLECTION_KEYS):
        return "v2"
    return "v1"


def _strip_ld_fields(obj: Any) -> Any:
    """Recursively drop JSON-LD keys so PyEnzyme regenerates them from scratch."""
    if isinstance(obj, dict):
        return {k: _strip_ld_fields(v) for k, v in obj.items() if k not in _LD_KEYS}
    if isinstance(obj, list):
        return [_strip_ld_fields(v) for v in obj]
    return obj


def _download_response(
    content: bytes | str, filename: str, media_type: str
) -> Response:
    """Build an in-memory attachment response (no temp file touches disk)."""
    if isinstance(content, str):
        content = content.encode("utf-8")
    return Response(
        content=content,
        media_type=media_type,
        headers={"Content-Disposition": f'attachment; filename="{filename}"'},
    )


def _strip_v1_timeseries(doc: dict[str, Any]) -> None:
    """Empty replicate ``data``/``time`` arrays in a PyEnzyme 1.x document dump.

    Used for the "minimal" YAML export (experimental design without the bulky
    measurement time-series). Scoped to the measurement subtree so unrelated
    fields named ``data``/``time`` elsewhere are untouched.
    """

    def _walk(node: Any) -> None:
        if isinstance(node, dict):
            for key, value in node.items():
                if key in ("data", "time") and isinstance(value, list):
                    node[key] = []
                else:
                    _walk(value)
        elif isinstance(node, list):
            for item in node:
                _walk(item)

    _walk(doc.get("measurement_dict") or doc.get("measurements") or {})


def _v1_document_json(enzmldoc: Any, indent: int | None = None) -> str:
    """JSON for a PyEnzyme 1.x document, whichever Pydantic API it exposes.

    PyEnzyme 1.x models predate Pydantic 2 and only offer ``.json()``; calling
    ``model_dump_json`` on them raised, which broke every v1 JSON/YAML export.
    """
    if hasattr(enzmldoc, "model_dump_json"):
        return enzmldoc.model_dump_json(indent=indent)
    return enzmldoc.json(indent=indent)


def _drop_null_fields(node: Any) -> Any:
    """Recursively drop mapping entries whose value is ``None``.

    PyEnzyme serialises every unset optional as an explicit ``null``, but the
    cached JSON-Schema in ``files/specs/enzymeml-v2.json`` types optionals as
    bare scalars (``"type": "string"``) with no ``null`` alternative. The
    frontend compiles that same schema into AJV, so an exported document came
    back from soft validation with hundreds of ``must be string`` errors --
    ``abts_reaction.json`` alone produced 460 of them -- none of which
    indicated anything wrong with the document.

    Omitting the key says exactly what ``null`` was meant to say, and satisfies
    both validators. Only mappings are pruned: list elements are left alone so
    that measurement ``data``/``time`` arrays keep their length and index
    alignment.
    """
    if isinstance(node, dict):
        return {k: _drop_null_fields(v) for k, v in node.items() if v is not None}
    if isinstance(node, list):
        return [_drop_null_fields(item) for item in node]
    return node


def _serialize_v2_export(
    state_dict: dict[str, Any],
    base_name: str,
    file_format: str,
    data_files: list[DataFile] | None = None,
) -> Response:
    """Serialise a native EnzymeML v2 annotation state to the requested format.

    The stored state is stripped of its (partial) JSON-LD fields and re-parsed
    with PyEnzyme 2.x so that ``@id``/``@type``/``@context`` are regenerated
    completely and consistently before serialisation. All text formats are built
    entirely in memory; only the OMEX archive touches disk (libcombine requires a
    real path) and its bytes are read back and the file removed immediately.
    """
    try:
        clean = _strip_ld_fields(state_dict)
        enzmldoc = pe.EnzymeMLDocument.model_validate(clean)
    except Exception as e:
        logger.error(f"v2 export: failed to parse annotation state: {e}")
        raise HTTPException(
            status_code=422,
            detail="Document could not be parsed as an EnzymeML v2 document.",
        ) from e

    if file_format == "jsonld":
        # Full JSON-LD document with regenerated linked-data scaffolding.
        return _download_response(
            pe.write_enzymeml(enzmldoc),
            f"{base_name}.jsonld",
            "application/ld+json",
        )

    if file_format == "json":
        # Plain machine-readable JSON with the JSON-LD noise removed.
        payload = json.dumps(_drop_null_fields(to_dict_wo_json_ld(enzmldoc)), indent=2)
        return _download_response(payload, f"{base_name}.json", "application/json")

    if file_format in ("yaml", "yamlmin"):
        doc = _drop_null_fields(to_dict_wo_json_ld(enzmldoc))
        if file_format == "yamlmin":
            # Design only: drop the bulky per-species time-series arrays.
            for meas in doc.get("measurements") or []:
                for sd in meas.get("species_data") or []:
                    sd["data"] = []
                    sd["time"] = []
        return _download_response(
            dump(doc).strip(), f"{base_name}.yaml", "application/x-yaml"
        )

    if file_format == "xml":
        sbml, _ = pe.to_sbml(enzmldoc)
        return _download_response(sbml, f"{base_name}.xml", "text/xml")

    if file_format == "omex":
        sbml, data = pe.to_sbml(enzmldoc)
        temp_dir = tempfile.mkdtemp()
        try:
            out_path = Path(temp_dir) / f"{base_name}.omex"
            # Linked plate-reader files ride along under ./files/, so the
            # archive holds the raw data the document was built from, and
            # model.xml names each one by URL. pe.to_sbml drops `references`,
            # so they are written back as model annotations too.
            write_v2_omex(sbml, data, out_path, data_files, enzmldoc.references)
            archive_bytes = out_path.read_bytes()
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)
        return _download_response(
            archive_bytes, f"{base_name}.omex", "application/octet-stream"
        )

    raise HTTPException(
        status_code=400, detail=f"Unsupported export format: {file_format}"
    )


def detect_encoding(file_path):
    """Efficiently detect file encoding by reading only a sample of the file."""
    # List of common encodings to try
    encodings = ["utf-8", "latin1", "ISO-8859-1", "cp1252"]
    # Read only first 8KB for encoding detection instead of entire file
    sample_size = 8192

    for encoding in encodings:
        try:
            with open(file_path, encoding=encoding) as f:
                f.read(sample_size)
            return encoding
        except UnicodeDecodeError:
            continue
    raise Exception("Unable to determine the correct encoding.")


@router.post("/files/omex/create")
async def create_new_eml(
    file_name: str,
    workspace_id: UUID,
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    user: User = Depends(current_active_user),
) -> NewFileResponse:
    await require_workspace_access(workspace_id, user, workspace_dao, require_edit=True)
    # Remove all special characters from file name except for underscores, space and hyphens
    file_name = "".join(
        c for c in file_name if c.isalnum() or c in (" ", "_", "-")
    ).rstrip()
    logger.info(file_name)
    try:
        new_id = await datastore_dao.create_new_omex(
            f"{file_name}", user.id, workspace_id
        )
        return NewFileResponse(
            status="Successfully created new doc", new_id=str(new_id)
        )
    except Exception as e:
        logger.error(f"create_new_eml failed: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to create file.")


@router.post("/update_omex_state")
async def update_omex_state(
    request: Request,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    enzymeml_dao: EnzymeMLDAO = Depends(),
) -> StatusResponse:
    try:
        updated_state: dict[str, Any] = await request.json()
        file_id = updated_state["file_id"]
        updated_state.pop("file_id")

        file_row = await datastore_dao.get_file_by_id(file_id)
        ws = await workspace_dao.get_by_id(file_row.workspace_id)

        if not user_has_workspace_access(ws, user.id, require_edit=True):
            raise HTTPException(
                status_code=403, detail="User does not have permission to edit."
            )

        # Log structural problems but never block the save: the client's
        # validators already surface them as warnings, and refusing a save here
        # would strand a user holding an in-progress edit.
        soft_validate(updated_state, context=f"POST update_omex_state {file_id}")

        # Write through the relational tables rather than straight to the blob:
        # they are the source of truth, and `replace_state` refreshes the
        # cached blob from them. Writing the blob directly here would leave the
        # rows stale and the two representations divergent.
        await enzymeml_dao.replace_state(
            UUID(file_id),
            updated_state,
            user_id=user.id,
            user_label=user.display_name,
            workspace_id=file_row.workspace_id,
            summary="Saved document",
        )
        serialized = json.dumps(updated_state)
        logger.info("Updated state.")

        # Any viewer at all: presence counts people, so with "> 1" the
        # author's own second tab never heard about the save.
        viewer_count = await manager.count_viewers(UUID(file_id))
        if viewer_count >= 1:
            await manager.broadcast(
                {
                    "status": "update",
                    "data": serialized,
                    "user": str(user.id),
                    "revision": await enzymeml_dao.get_revision(UUID(file_id)),
                },
                UUID(file_id),
            )

        return StatusResponse(detail="Successfully updated omex file state!")

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"update_omex_state failed: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to update file state.")


@router.get("/files/{file_id}/viewers")
async def get_file_viewer_count(
    file_id: UUID,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> ViewerCountResponse:
    """Return the number of users currently viewing/editing a file."""
    await require_file_access(file_id, user, datastore_dao, workspace_dao)
    count = await manager.count_viewers(file_id)
    return ViewerCountResponse(viewer_count=count)


def _load_state(raw: str | None, selected_omex_id: UUID, label: str) -> dict[str, Any]:
    """Decode a stored document state, mapping absent/corrupt data to HTTP errors."""
    if raw is None:
        raise HTTPException(status_code=404, detail="File has no document state.")
    try:
        return json.loads(raw)
    except (TypeError, ValueError) as e:
        logger.error(f"{label} failed for {selected_omex_id}: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to retrieve file state.")


@router.get("/files/omex/original_state", response_model=None)
async def get_original_omex_data(
    selected_omex_id: UUID,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> dict[str, Any]:
    row, _ = await require_file_access(
        selected_omex_id, user, datastore_dao, workspace_dao
    )
    return _load_state(row.original_state, selected_omex_id, "get_original_omex_data")


@router.get("/files/omex/updated_state", response_model=None)
async def get_updated_omex_data(
    selected_omex_id: UUID,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> dict[str, Any]:
    row, _ = await require_file_access(
        selected_omex_id, user, datastore_dao, workspace_dao
    )
    return _load_state(
        row.updated_annotation_state, selected_omex_id, "get_updated_omex_data"
    )


@router.get("/workspaces/")
async def get_user_workspaces(
    workspace_dao: WorkSpaceDAO = Depends(),
    datastore_dao: DataStoreDAO = Depends(),
    user: User = Depends(current_active_user),
) -> list[WorkspaceListItem]:
    combined = await workspace_dao.get_shared_and_owned_workspaces(user.id)
    wse, wsv, wss = combined[0], combined[1], combined[2]

    payload: list[WorkspaceListItem] = []

    for ws in wss:
        files = await _get_files_for_workspace(ws.id, datastore_dao)
        pending = await workspace_dao.get_pending_invitations(ws.id)
        payload.append(
            WorkspaceListItem(
                id=str(ws.id),
                name=ws.name,
                files=[WorkspaceFileInfo(**f) for f in files],
                owned=True,
                view_emails=(ws.user_view_emails or []) + (ws.token_view_emails or []),
                edit_emails=(ws.user_edit_emails or []) + (ws.token_edit_emails or []),
                pending_invitations=pending,
            )
        )

    for ws in wse:
        files = await _get_files_for_workspace(ws.id, datastore_dao)
        payload.append(
            WorkspaceListItem(
                id=str(ws.id),
                name=ws.name,
                files=[WorkspaceFileInfo(**f) for f in files],
                owned=False,
                edit_access=True,
                view_access=True,
            )
        )

    for ws in wsv:
        files = await _get_files_for_workspace(ws.id, datastore_dao)
        payload.append(
            WorkspaceListItem(
                id=str(ws.id),
                name=ws.name,
                files=[WorkspaceFileInfo(**f) for f in files],
                owned=False,
                edit_access=False,
                view_access=True,
            )
        )

    return payload


@router.get("/files/listdict")
async def get_files_dict(
    selected_workspace_id: str,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> FilesDictResponse:
    logger.info("Files dict accessed.")

    workspace_id = UUID(selected_workspace_id)
    await require_workspace_access(workspace_id, user, workspace_dao)

    all_attached_files = await datastore_dao.get_files_by_workspace_id(
        workspace_id=workspace_id,
    )

    _omex_types = {"enzymeml", "fresh_enzymeml", "EnzymeML Omex", "EnzymeML Definition"}
    files = list(reversed(all_attached_files))

    files_dict: dict[str, FileMetaEntry] = {}
    omex_files_dict: dict[str, FileMetaEntry] = {}
    raw_files_dict: dict[str, FileMetaEntry] = {}

    for x in files:
        entry = FileMetaEntry(
            file_name=x.file_name,
            uploaded_date=x.last_modified.split(".")[0],
        )
        key = str(x.id)
        files_dict[key] = entry
        if x.spec_type in _omex_types:
            omex_files_dict[key] = entry
        else:
            raw_files_dict[key] = entry

    logger.info(omex_files_dict)

    return FilesDictResponse(
        all_attached_files=files_dict,
        omex_attached_files=omex_files_dict,
        data_attached_files=raw_files_dict,
    )


class ArchiveValidationError(Exception):
    """Raised when the archive or its contents cannot be validated."""


OMEX_NS = {"omex": "http://identifiers.org/combine.specifications/omex-manifest"}


@router.post("/files/upload/omex")
async def upload_store_and_parse_omex(
    workspace_id: UUID,
    file: Annotated[
        UploadFile,
        File(
            description="An OMEX file (application/octet-stream)",
        ),
    ],
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> StatusResponse:
    """
    Handles a single 'application/octet-stream' (OMEX) file.

    It reads the file into memory, parses it, stores it in the database,
    and returns a success message.
    """
    await require_workspace_access(workspace_id, user, workspace_dao, require_edit=True)
    filename = file.filename

    await _validate_omex_archive(file, filename)

    await file.seek(0)
    file_content = await file.read()

    try:
        enzmldoc, respjson_string = await run_blocking(
            _parse_omex_with_pyenzyme, file_content, filename
        )
        xml_string = str(await run_blocking(enzmldoc.toXMLString))

        await _store_new_enzymeml_file(
            datastore_dao,
            name=filename or f"{uuid4()}.omex",
            file_type=str(file.content_type),
            file_content=file_content,
            json_string=respjson_string,
            xml_string=xml_string,
            user_id=user.id,
            workspace_id=workspace_id,
            spec_type="EnzymeMLV1 Omex",
        )
        return StatusResponse(detail="File uploaded successfully!")
    finally:
        await file.close()


@router.post("/files/upload/omex2")
async def upload_store_and_parse_omex_v2(
    workspace_id: UUID,
    file: Annotated[
        UploadFile,
        File(
            description="An EnzymeML v2 OMEX archive (application/octet-stream)",
        ),
    ],
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> StatusResponse:
    """
    Handles a single 'application/octet-stream' (OMEX) file as EnzymeML v2.

    Supports both a v2-native archive (the EnzymeML v2 JSON document packaged
    directly as the manifest's master entry) and an SBML-master archive (the
    v1-style OMEX convention), which PyEnzyme converts to v2.
    """
    await require_workspace_access(workspace_id, user, workspace_dao, require_edit=True)
    filename = file.filename

    master_location, master_format = await _validate_omex_archive(file, filename)

    await file.seek(0)
    file_content = await file.read()

    try:
        _, respjson_string = await run_blocking(
            _parse_omex_v2_with_pyenzyme,
            file_content,
            filename,
            master_location,
            master_format,
        )

        await _store_new_enzymeml_file(
            datastore_dao,
            name=filename or f"{uuid4()}.omex",
            file_type=str(file.content_type),
            file_content=file_content,
            json_string=respjson_string,
            xml_string="",
            user_id=user.id,
            workspace_id=workspace_id,
            spec_type="EnzymeMLV2 Omex",
        )
        return StatusResponse(detail="File uploaded successfully!")
    finally:
        await file.close()


@router.post("/files/upload/enzymeml-json2")
async def upload_store_and_parse_enzymeml_json2(
    workspace_id: UUID,
    enzmldoc: pe.EnzymeMLDocument,
    filename: str = "enzymeml.json",
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> StoredFileResponse:
    """
    Handles an EnzymeML document in JSON format.

    Accepts an EnzymeML v2 document as a JSON body, stores it in the database,
    and returns the id it was stored under.
    """
    await require_workspace_access(workspace_id, user, workspace_dao, require_edit=True)
    if not filename.endswith(".json") and not filename.endswith(".jsonld"):
        filename = f"{filename}.json"

    json_string = await run_blocking(enzmldoc.model_dump_json)
    file_content = json_string.encode("utf-8")

    new_id = await _store_new_enzymeml_file(
        datastore_dao,
        name=filename,
        file_type="application/json",
        file_content=file_content,
        json_string=json_string,
        xml_string="",
        user_id=user.id,
        workspace_id=workspace_id,
        spec_type="EnzymeMLV2 JSON",
    )

    return StoredFileResponse(
        detail="File uploaded successfully!", new_id=str(new_id)
    )


@router.post("/files/convert/v1-to-v2")
async def convert_v1_to_v2(
    workspace_id: UUID,
    source_file_id: UUID,
    enzmldoc: pe.EnzymeMLDocument,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> ConvertedFileResponse:
    """
    Persist a client-side v1-to-v2 conversion as a new document.

    The conversion itself (dict-keyed v1 shape -> array-keyed v2 shape,
    including expanding multi-replicate measurement species into separate
    measurements) runs entirely in the browser. This endpoint re-validates the
    result — the `pe.EnzymeMLDocument` body parameter is parsed/validated by
    FastAPI/Pydantic before this function ever runs, same as
    /files/upload/enzymeml-json2 — and stores it as a new file alongside the
    source, named after it with a "_to_v2_{date}" suffix. The source file
    itself is left untouched.
    """
    source_row, _ = await require_file_access(
        source_file_id, user, datastore_dao, workspace_dao, require_edit=True
    )
    if source_row.workspace_id != workspace_id:
        raise HTTPException(
            status_code=400,
            detail="Source file does not belong to the given workspace.",
        )

    date_str = datetime.now().strftime("%Y-%m-%d")
    stem = Path(source_row.file_name or "document").stem
    new_name = f"{stem}_to_v2_{date_str}.json"

    json_string = await run_blocking(enzmldoc.model_dump_json)
    file_content = json_string.encode("utf-8")

    new_id = await _store_new_enzymeml_file(
        datastore_dao,
        name=new_name,
        file_type="application/json",
        file_content=file_content,
        json_string=json_string,
        xml_string="",
        user_id=user.id,
        workspace_id=workspace_id,
        spec_type="EnzymeMLV2 JSON",
    )

    jsonld = await run_blocking(pe.write_enzymeml, enzmldoc)

    return ConvertedFileResponse(
        status="ok",
        new_id=str(new_id),
        file_name=new_name,
        jsonld=jsonld,
    )


@router.post("/files/upload/enzymeml-json")
async def upload_store_and_parse_enzymeml_json(
    workspace_id: UUID,
    file: Annotated[
        UploadFile,
        File(description="An EnzymeML JSON document"),
    ],
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> StatusResponse:
    """
    Handles an EnzymeML v1 document in JSON format.

    Reads the JSON file, parses it with PyEnzyme, stores it in the database,
    and returns a success message.
    """
    await require_workspace_access(workspace_id, user, workspace_dao, require_edit=True)
    filename = file.filename

    if filename and not filename.endswith(".json"):
        raise HTTPException(status_code=400, detail="Only .json files are accepted.")

    try:
        try:
            file_content = await file.read()
            json_string = file_content.decode("utf-8")
        except Exception as e:
            logger.error(f"Failed to read uploaded JSON file: {e}")
            raise HTTPException(
                status_code=400,
                detail="Could not read the uploaded file as UTF-8 text.",
            )

        respjson_string, xml_string = await run_blocking(
            _parse_v1_json_with_pyenzyme, json_string, filename
        )

        await _store_new_enzymeml_file(
            datastore_dao,
            name=filename or f"{uuid4()}.json",
            file_type="application/json",
            file_content=file_content,
            json_string=respjson_string,
            xml_string=xml_string,
            user_id=user.id,
            workspace_id=workspace_id,
            spec_type="EnzymeMLV1 JSON",
        )
    finally:
        await file.close()

    return StatusResponse(detail="File uploaded successfully!")


def _parse_v1_json_with_pyenzyme(
    json_string: str, filename: str | None
) -> tuple[str, str]:
    """Parse a v1 JSON document with PyEnzyme 1 (blocking; run in a thread).

    Returns (respjson_string, xml_string). Raises HTTPException on failure.
    """
    try:
        enzmldoc = pe1.EnzymeMLDocument.fromJSON(json_string)
        logger.info(f"Parsed EnzymeML JSON document: {filename}")
    except Exception as e:
        logger.error(f"Failed to parse EnzymeML JSON: {e}")
        raise HTTPException(
            status_code=400,
            detail="Failed to parse as EnzymeML document. Please check the JSON format and try again.",
        )

    try:
        if hasattr(enzmldoc, "model_dump_json"):
            respjson_string = enzmldoc.model_dump_json(indent=2)
        else:
            respjson_string = enzmldoc.json(indent=2)
    except Exception as e:
        logger.error(f"PyEnzyme parsing failed for {filename}: {e}")
        raise HTTPException(
            status_code=500,
            detail="PyEnzyme or your file encountered an error! Please check the file format and try again.",
        )

    try:
        xml_string = str(enzmldoc.toXMLString())
    except Exception:
        xml_string = ""
        logger.warning(
            f"Could not generate XML from EnzymeML JSON document: {filename}"
        )
    return respjson_string, xml_string


async def _validate_omex_archive(
    file: UploadFile,
    filename: str | None,
) -> tuple[str, str]:
    """Validate that the uploaded file is a well-formed OMEX archive.

    Raises HTTPException on failure. Returns the (location, format) of the
    manifest's master content entry.
    """
    try:
        if filename and filename not in [""] and not filename.endswith(".omex"):
            raise HTTPException(status_code=400, detail="File must be a .omex archive.")
        if file.content_type != "application/octet-stream":
            raise HTTPException(
                status_code=400,
                detail="File must be an OMEX archive. MIME type must be 'application/octet-stream'.",
            )

        file_content = await file.read()
        file_like = io.BytesIO(file_content)

        if not zipfile.is_zipfile(file_like):
            raise HTTPException(
                status_code=400, detail="Uploaded file is not a valid ZIP archive."
            )

        return await run_blocking(_validate_manifest, file_like, filename)

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Unexpected error validating OMEX: {e!s}")
        raise HTTPException(status_code=400, detail="Server error processing OMEX")


def _validate_manifest(
    file_like: io.BytesIO,
    filename: str | None,
) -> tuple[str, str]:
    """Parse and validate manifest.xml inside the OMEX archive.

    Raises HTTPException on failure. Returns the (location, format) of the
    manifest's master content entry.
    """
    file_like.seek(0)
    master_location: str | None = None
    master_format = ""

    with zipfile.ZipFile(file_like, "r") as zf:
        all_files = zf.namelist()
        logger.info(f"All files in the archive: {all_files}")
        if "manifest.xml" not in all_files:
            raise HTTPException(
                status_code=400, detail="Archive is missing manifest.xml"
            )

        with zf.open("manifest.xml") as manifest_file:
            try:
                import defusedxml.ElementTree as SafeET

                tree = SafeET.parse(manifest_file)
            except ImportError:
                tree = ET.parse(manifest_file)  # noqa: S314

            root = tree.getroot()
            expected_tag = (
                "{http://identifiers.org/combine.specifications/"
                "omex-manifest}omexManifest"
            )
            if root.tag != expected_tag:
                logger.error(f"Invalid manifest.xml: root tag is {root.tag}")
                raise HTTPException(status_code=400, detail="Invalid manifest.xml")

            for content in root.findall("omex:content", OMEX_NS):
                location = content.get("location", "")
                fmt = content.get("format", "")
                master_str = content.get("master", "false").lower()
                is_master = master_str == "true"
                temp_loc = location
                if temp_loc.startswith("./"):
                    temp_loc = temp_loc[2:]
                if is_master:
                    master_location = temp_loc
                    master_format = fmt
                if (temp_loc not in all_files) and (temp_loc != "."):
                    logger.info(f"Missing file in manifest: {temp_loc}")
                    raise HTTPException(
                        status_code=400, detail="manifest.xml is malformed"
                    )
                logger.info(f"Content: {temp_loc}, format: {fmt}, master: {is_master}")

    if master_location is None:
        raise HTTPException(
            status_code=400,
            detail="Server error processing OMEX! Check that the file is valid and not empty or corrupted.",
        )

    logger.info(f"Files in manifest are valid/exist for {filename}")
    return master_location, master_format


def _parse_omex_with_pyenzyme(
    file_content: bytes,
    filename: str | None,
) -> tuple[Any, str]:
    """Parse with PyEnzyme 1.

    PyEnzyme 1's OMEX reader is a libcombine/libsbml binding with no
    in-memory/bytes entry point — it requires a real file path and creates
    its own temp files internally regardless of what we pass in. A single
    NamedTemporaryFile is the minimal footprint that API allows.

    Returns a tuple of (enzmldoc, respjson_string). Raises HTTPException on failure.
    """
    try:
        with tempfile.NamedTemporaryFile(suffix=".omex") as tmp_file:
            tmp_file.write(file_content)
            tmp_file.flush()
            logger.info(f"Wrote OMEX to temp path: {tmp_file.name}")

            enzmldoc = pe1.EnzymeMLDocument.fromFile(tmp_file.name)
            logger.info(f"Validated with Pyenzyme 1: {tmp_file.name}")
    except Exception as e:
        logger.error(f"Error validating with Pyenzyme 1: {e}")
        raise HTTPException(
            status_code=500, detail="Failed to validate with Pyenzyme 1"
        )

    try:
        logger.info("File parsed successfully.")

        if hasattr(enzmldoc, "model_dump_json"):
            respjson_string = enzmldoc.model_dump_json(indent=2)
        else:
            respjson_string = enzmldoc.json(indent=2)

        return enzmldoc, respjson_string

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"PyEnzyme parsing failed for {filename}: {e}")
        raise HTTPException(
            status_code=500,
            detail="PyEnzyme or your file encountered an error! Please check the file format and try again.",
        )


def _parse_omex_v2_with_pyenzyme(
    file_content: bytes,
    filename: str | None,
    master_location: str,
    master_format: str,
) -> tuple[Any, str]:
    """
    Parse an OMEX archive as an EnzymeML v2 document.

    A v2-native archive packages the document directly as the JSON master
    entry, which is read straight out of the zip as bytes — no temp file. An
    SBML-master archive (the existing v1-style OMEX convention) is converted
    to v2 via PyEnzyme's SBML reader, which — like the v1 path above — is a
    pymetadata/libsbml binding requiring a real file path and creates its own
    temp directory internally regardless of what we pass in; a single
    NamedTemporaryFile is the minimal footprint that API allows.

    Returns (enzmldoc, respjson_string). Raises HTTPException on failure.
    """
    try:
        if "json" in master_format.lower():
            with zipfile.ZipFile(io.BytesIO(file_content)) as zf:
                master_bytes = zf.read(master_location)
            enzmldoc = pe.EnzymeMLDocument.model_validate_json(master_bytes)
        else:
            with tempfile.NamedTemporaryFile(suffix=".omex") as tmp_file:
                tmp_file.write(file_content)
                tmp_file.flush()
                enzmldoc = pe.read_enzymeml(tmp_file.name)

        respjson_string = enzmldoc.model_dump_json(indent=2)
        return enzmldoc, respjson_string
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to parse OMEX archive as EnzymeML v2 ({filename}): {e}")
        raise HTTPException(
            status_code=400,
            detail="Failed to parse OMEX archive as EnzymeML v2. Please check the file format and try again.",
        )


async def _store_new_enzymeml_file(
    datastore_dao: DataStoreDAO,
    *,
    name: str,
    file_type: str,
    file_content: bytes,
    json_string: str,
    xml_string: str,
    user_id: UUID,
    workspace_id: UUID,
    spec_type: str,
) -> UUID:
    """Store a newly-uploaded/parsed EnzymeML file. Raises HTTPException on failure."""
    try:
        logger.info(f"Storing file {name} in database...")
        return await datastore_dao.add_file(
            name=name,
            file_type=file_type,
            file_size=len(file_content),
            file_content=file_content,
            original_state=json_string,
            updated_state=json_string,
            xml_string=xml_string,
            json_string=json_string,
            user_id=user_id,
            workspace_id=workspace_id,
            spec_type=spec_type,
        )
    except Exception as e:
        logger.error(f"Database storage failed for {name}: {e}", exc_info=True)
        raise HTTPException(
            status_code=500,
            detail="File was parsed but could not be saved to the database.",
        )


# @router.post(
#     "/files/spectrometer/upload", response_class=JSONResponse
# )
# async def update_db_spec_data_raw_rest(
#     workspace_id: UUID,
#     model: Annotated[SpectrometerModel, Form()],
#     file: Annotated[
#         UploadFile,
#         File(description="A spreadsheet file read as UploadFile"),
#     ],
#     prober: bool | None = None,
#     user: User = Depends(current_active_user),
#     datastore_dao: DataStoreDAO = Depends(),
#     workspace_dao: WorkSpaceDAO = Depends(),
# ):
#     logger.info(f"Model: {model}")
#     logger.info(f"File: {file.filename}")
#     contents = await file.read()
#     if workspace_id is None:
#         raise HTTPException(status_code=400, detail="workspace_id is required")
#     loaded_workspace_id = workspace_id
#     await require_workspace_access(
#         loaded_workspace_id,
#         user,
#         workspace_dao,
#         require_edit=True,
#     )
#     # # application/octet-stream indicates the file is omex multipart
#     if str(file.filename).split(".")[-1] in ["xlsx", "xls"] and (
#         file.content_type
#         == "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
#         or prober
#     ):
#         if model is SpectrometerModel.multisky:
#             try:
#                 df = pd.read_excel(io=contents, engine="openpyxl", sheet_name=1)
#                 date = df[df.columns[0]].iloc[0]

#                 df_data = df.iloc[4:]

#                 df_data.columns = [
#                     "Well",
#                     "WaveLength",
#                     "Raw Absorbance",
#                     "Measurement Time",
#                 ]
#                 well = df_data["Well"].unique()
#                 list_of_dataframes = []
#                 for current_well in well:
#                     dfa2 = df_data[df_data["Well"] == current_well]
#                     dfa2 = dfa2.drop(columns="Well").drop(columns="WaveLength")
#                     dfa2.columns = [
#                         f"{current_well} Absorbance",
#                         f"{current_well} Time(s)",
#                     ]
#                     dfa2 = dfa2.reset_index()
#                     list_of_dataframes.append(dfa2)

#                 df_data = pd.concat(list_of_dataframes, axis=1, join="inner").drop(
#                     columns="index",
#                 )
#                 await datastore_dao.add_file(
#                     name=file.filename,
#                     file_type=str(file.filename).split(".")[-1],
#                     file_size=len(contents),
#                     file_content=bytes(contents),
#                     user_id=user.id,
#                     workspace_id=loaded_workspace_id,
#                     original_state=json.dumps(df_data.to_dict(orient="records")),
#                     spec_type=model,
#                 )
#                 new_file_id = await datastore_dao.get_newest_file_id(user.id)
#             except Exception as e:
#                 logger.error(
#                     f"Multisky file upload failed for {file.filename}: {e}",
#                     exc_info=True,
#                 )
#                 return JSONResponse(
#                     {"error": "Failed to process uploaded file."}, status_code=500
#                 )

#         if model is SpectrometerModel.tec:
#             try:
#                 logger.info(f"Attempting to load {file.filename} - expecting xlsx...")
#                 indataframe = pd.read_excel(io=contents, engine="openpyxl")
#                 df = indataframe
#                 df = df.fillna("None")
#                 logger.debug(df)
#                 logger.debug(f"Sheet length: {(len(df))}")
#                 headers = [f"{x}" for x in df.columns]
#                 data_rows = []

#                 for x in range(len(df)):
#                     row_array = df.iloc[x].to_numpy().tolist()
#                     row_array = [str(i) for i in row_array]
#                     data_rows.append(row_array)
#                 state_dict = {"measurements": {}, "vessels": {}}
#                 for x in headers:
#                     if x not in "Time_min":
#                         state_dict["vessels"][x] = {}

#                 state_dict = json.dumps(state_dict)

#                 logger.debug(state_dict)
#                 await datastore_dao.add_file(
#                     name=file.filename,
#                     file_type=str(file.filename).split(".")[-1],
#                     file_size=len(contents),
#                     file_content=bytes(contents),
#                     user_id=user.id,
#                     workspace_id=loaded_workspace_id,
#                     state_dict=state_dict,
#                     spec_type=model,
#                 )
#                 new_file_id = await datastore_dao.get_newest_file_id(user.id)

#                 return JSONResponse(new_file_id)

#             except Exception as e:
#                 logger.error(
#                     f"TEC file upload failed for {file.filename}: {e}", exc_info=True
#                 )
#                 return JSONResponse(
#                     {
#                         "error": "Failed to process uploaded file. Please check the file format and try again."
#                     },
#                     status_code=500,
#                 )

#     elif str(file.filename).split(".")[-1] not in ["xlsx", "xls"]:
#         user_feedback = "Provided file format not currently supported. Check your file type/extention."

#         logger.warning(
#             f"Wrong file format uploaded, expected .omex, got {str(file.filename).split('.')[-1]}!"
#         )
#         return JSONResponse(
#             f"Wrong file format uploaded, expected .omex, got {str(file.filename).split('.')[-1]}!",
#             status_code=500,
#         )
#     return None


@router.post("/files/state", response_model=None)
async def get_file_annotation_state(
    fileget: FileGetter,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> dict[str, Any]:
    file_row, _ = await require_file_access(
        fileget.file_id,
        user,
        datastore_dao,
        workspace_dao,
    )
    if file_row.updated_annotation_state is not None:
        logger.info("Found newest file state. Serving...")
        state = file_row.updated_annotation_state
    else:
        logger.info("Serving fresh annotation state...")
        state = file_row.annotation_state
    return json.loads(state)


@router.post("/files/getplatedata")
async def get_file_data_processed(
    fileget: FileGetter,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> PlateDataResponse:
    try:
        file_row, _ = await require_file_access(
            fileget.file_id,
            user,
            datastore_dao,
            workspace_dao,
        )
    except HTTPException:
        raise
    except Exception as e:
        logger.error(e)
        raise HTTPException(status_code=404, detail="Error getting file from DB") from e

    try:
        data = await run_blocking(
            _plate_data_from_excel, file_row.file_content, file_row.spec_type
        )
    except Exception as e:
        logger.error(e)
        raise HTTPException(status_code=500, detail="Error processing the file!")

    return PlateDataResponse(data=data, spec=str(file_row.spec_type))


def _plate_data_from_excel(content: bytes, spec_type: Any) -> dict[str, Any]:
    """Read a stored legacy plate workbook into per-well series (blocking)."""
    if spec_type == SpectrometerModel.multisky:
        df = pd.read_excel(io=content, engine="openpyxl", sheet_name=1)
        df_data = df.iloc[4:]
        df_data.columns = [
            "Well",
            "WaveLength",
            "Raw Absorbance",
            "Measurement Time",
        ]
        data: dict[str, Any] = {}
        for current_well in df_data["Well"].unique():
            logger.debug(current_well)
            dfa2 = df_data[df_data["Well"] == current_well]
            dfa2.columns = [
                f"{current_well} Well",
                f"{current_well} WaveLength",
                f"{current_well} Abs",
                f"{current_well} Time(s)",
            ]
            dfa2 = dfa2.reset_index()
            data[f"{current_well.replace(' ', '')}"] = {
                "Absorbance": dfa2[f"{current_well} Abs"].tolist(),
                "Time": dfa2[f"{current_well} Time(s)"].tolist(),
            }
    else:
        df = pd.read_excel(io=content, engine="openpyxl")
        if "Unnamed: 0" in df.columns:
            df = df.drop(columns=["Unnamed: 0"])
        df = df.fillna("None")
        time = df["Time_min"].tolist()
        data = {
            col: {"Absorbance": df[col].tolist(), "Time": time} for col in df.columns
        }
    return data


@router.get("/files/getrawjson")
async def get_file_data(
    file_id: UUID,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> RawJsonDataResponse:
    try:
        file_row, _ = await require_file_access(
            file_id,
            user,
            datastore_dao,
            workspace_dao,
        )
    except HTTPException:
        raise
    except Exception as e:
        logger.error(e)
        raise HTTPException(status_code=404, detail="Error getting file from DB")

    try:
        return await run_blocking(
            _raw_json_from_excel,
            file_row.file_content,
            file_row.spec_type,
            file_row.file_name,
        )
    except Exception as e:
        logger.error(e)
        raise HTTPException(status_code=500, detail="Error processing the file!")


def _raw_json_from_excel(
    content: bytes, spec_type: Any, file_name: str
) -> RawJsonDataResponse:
    """Read a stored legacy plate workbook as a JSON table (blocking)."""
    if spec_type == SpectrometerModel.multisky:
        df = pd.read_excel(io=content, engine="openpyxl", sheet_name=1)
        df_data = df.iloc[4:]
        df_data.columns = [
            "Well",
            "WaveLength",
            "Raw Absorbance",
            "Measurement Time",
        ]
        list_of_dataframes = []
        for current_well in df_data["Well"].unique():
            dfa2 = df_data[df_data["Well"] == current_well]
            dfa2 = dfa2.drop(columns="Well").drop(columns="WaveLength")
            dfa2.columns = [f"{current_well} Absorbance", f"{current_well} Time(s)"]
            dfa2 = dfa2.reset_index()
            list_of_dataframes.append(dfa2)
        df_data = pd.concat(list_of_dataframes, axis=1, join="inner").drop(
            columns="index"
        )
        return RawJsonDataResponse(
            headers=df_data.columns.to_list(),
            data=df_data.to_json(orient="records"),
            file_name=file_name,
        )
    df = pd.read_excel(io=content, engine="openpyxl")
    if "Unnamed: 0" in df.columns:
        df = df.drop(columns=["Unnamed: 0"])
    df = df.fillna("None")
    return RawJsonDataResponse(
        headers=df.columns.to_list(),
        data=df.to_json(orient="records"),
        file_name=file_name,
    )


@router.post("/files/export/omex")
async def create_entire_omex_file_from_state(
    fileid: FileExporter,
    background_tasks: BackgroundTasks,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> Response:
    logger.info("Creating or regenerating Omex archive from file state via Pyenzyme...")
    try:
        row, _ = await require_file_access(
            fileid.file_id,
            user,
            datastore_dao,
            workspace_dao,
        )
        file_name = row.file_name
        # STRENDA provenance that EnzymeML cannot represent stays in LabNexus:
        # the extension key is dropped so every format is plain, valid EnzymeML.
        # Hard-validate before building the archive: refuse to serialise a
        # structurally broken document (raises 422 on error-level issues). The
        # validator handles both dict-shaped (v1-adapted) and array-shaped (native
        # v2) collections.
        state_dict = await run_blocking(
            _load_export_state,
            row.updated_annotation_state,
            f"export omex file {fileid.file_id}",
        )

        base_name = f"{file_name.removesuffix('.omex')}_labnexus"

        # A COMBINE archive should carry the document's constituent data
        # files: every plate-reader file linked to it, plus any ./files/*
        # members the originally uploaded archive brought with it.
        data_files: list[DataFile] = []
        if fileid.file_format == "omex":
            data_files = await run_blocking(
                files_from_uploaded_archive, row.file_content
            )
            data_files += await collect_linked_data_files(datastore_dao, fileid.file_id)

        # Building and serialising the document (PyEnzyme object graph,
        # libsbml/libcombine for XML and OMEX) is CPU- and disk-bound: run it
        # off the event loop so other requests on this worker keep flowing.
        return await run_blocking(
            _build_export_response,
            state_dict,
            file_name,
            base_name,
            fileid.file_format,
            data_files,
        )

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"create_entire_omex_file_from_state failed: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to create export file.")


def _load_export_state(state_json: str, context: str) -> dict[str, Any]:
    """Parse, strip and hard-validate a stored state for export (blocking)."""
    state_dict = strip_strenda_extension(json.loads(state_json))
    hard_validate(state_dict, context=context)
    return state_dict


def _build_export_response(
    state_dict: dict[str, Any],
    file_name: str,
    base_name: str,
    fmt: str,
    data_files: list[DataFile],
) -> Response:
    """Serialise a validated document state to ``fmt`` (blocking; run in a thread)."""
    # Native v2 documents store array-shaped collections that the v1
    # reconstruction below cannot consume; route them through PyEnzyme 2.x.
    if _detect_state_version(state_dict) == "v2":
        return _serialize_v2_export(state_dict, base_name, fmt, data_files)

    try:
        # Accept both the canvas-normalised shape (`author`, `vessels`, …)
        # and a raw PyEnzyme 1.x dump that was uploaded but never opened
        # (`creators`, `vessel_dict`, …), so an export never depends on
        # the document having been edited first.
        def _coll(*keys: str) -> dict[str, Any]:
            for key in keys:
                value = state_dict.get(key)
                if isinstance(value, dict):
                    return value
            return {}

        author = _coll("author", "creators", "creator_dict")
        first_author = (
            author[list(author.keys())[0]] if len(list(author.keys())) > 0 else None
        )
        measurements = _coll("measurements", "measurement_dict")
        vessels = _coll("vessels", "vessel_dict")
        proteins = _coll("proteins", "protein_dict")
        reactants = _coll("reactants", "reactant_dict")
        reactions = _coll("reactions", "reaction_dict")
        complexes = _coll("complexes", "complex_dict")
        # logger.debug(first_author)
        # Root metadata travels with the export: the document's own name
        # (falling back to the file name) and the v1 citation/timestamp
        # fields, which PyEnzyme 1.x keeps at the root.
        enzmldoc = pe1.EnzymeMLDocument(name=str(state_dict.get("name") or file_name))
        for root_field in ("pubmedid", "doi", "url", "created", "modified"):
            root_value = state_dict.get(root_field)
            if root_value not in (None, ""):
                setattr(enzmldoc, root_field, str(root_value))
        if first_author is not None:
            peauthor = pe1.Creator(
                given_name=first_author.get("given_name"),
                family_name=first_author.get("family_name"),
                mail=first_author.get("mail"),
            )
            author_id = enzmldoc.addCreator(peauthor)

        ves_map = {}
        for ves in vessels:
            v = vessels.get(ves)
            # logger.debug(v)
            vessel = pe1.Vessel(
                name=v.get("name"),
                volume=float(v.get("volume")),
                unit=v.get("unit"),
                constant=v.get("constant"),
                uri=v.get("uri"),
                # creator_id=author_id,
                id=v.get("id"),
                meta_id=v.get("meta_id"),
            )
            vessel_id = enzmldoc.addVessel(vessel)
            ves_map[ves] = vessel_id

        prot_map = {}
        for prot in proteins:
            p = proteins.get(prot)
            # logger.debug(p)

            protein = pe1.Protein(
                name=p.get("name"),
                id=prot,
                sequence=p.get("sequence"),
                uri=p.get("uri"),
                # creator_id=author_id,
                vessel_id=ves_map.get(p.get("vessel_id")),
                constant=p.get("constant"),
                # boundary=p.get("boundary"),
                # ontology=p.get("ontology"),
                ecnumber=p.get("ecnumber"),
                organism=p.get("organism"),
                uniprotid=p.get("uniprotid"),
                # unit=p.get("unit"),
                # init_conc=p.get("init_conc"),
                # meta_id=p.get("meta_id"),
            )
            protein_id = enzmldoc.addProtein(protein)
            prot_map[prot] = protein_id

        reac_map = {}
        for react in reactants:
            r = reactants.get(react)
            reactant = pe1.Reactant(
                name=r.get("name"),
                id=react,
                uri=r.get("uri"),
                # creator_id=author_id,
                vessel_id=ves_map.get(r.get("vessel_id")),
                constant=r.get("constant"),
                # boundary=r.get("boundary"),
                # ontology=r.get("ontology"),
                # unit=r.get("unit"),
                # init_conc=r.get("init_conc"),
                smiles=r.get("smiles"),
                inchi=r.get("inchi"),
                chebi_id=r.get("chebi_id"),
                # meta_id=r.get("meta_id"),
            )
            reactant_id = enzmldoc.addReactant(reactant)
            reac_map[react] = reactant_id
        comp_map = {}
        for comp in complexes:
            c = complexes.get(comp)
            # complexx = pe1.Complex(
            #     name=c.get("name"),
            #     uri=c.get("uri"),
            #     creator_id=author_id,
            #     id=c.get("id"),
            #     vessel_id=c.get("vessel_id"),
            #     constant=c.get("constant"),
            #     boundary=c.get("boundary"),
            #     ontology=c.get("ontology"),
            #     unit=c.get("unit"),
            #     init_conc=c.get("init_conc"),
            #     participants=c.get("participants"),
            #     meta_id=c.get("meta_id"),
            # )
            new_participants = []
            for p in c.get("participants"):
                if p in prot_map:
                    new_participants.append(prot_map.get(p))
                if p in reac_map:
                    new_participants.append(reac_map.get(p))
            # if len(new_participants) == len(c.get("participants")):
            complex_id = enzmldoc.addComplex(
                name=c.get("name"),
                vessel_id=c.get("vessel_id"),
                participants=new_participants,
                init_conc=(c.get("init_conc")),
                unit=c.get("unit"),
            )
            # else:
            #     complex_id = enzmldoc.addComplex(
            #         name=c.get("name"), vessel_id=c.get("vessel_id"), participants=c.get("participants"), init_conc=c.get("init_conc"), unit=c.get("unit")
            #     )
            comp_map[comp] = complex_id
            logger.debug(complex_id)

        reactions_li = []
        for rxn in reactions:
            rex = reactions.get(rxn)
            reaction = pe1.EnzymeReaction(
                name=rex.get("name"),
                reversible=rex.get("reversible"),
                temperature=rex.get("temperature"),
                temperature_unit=rex.get("temperature_unit"),
                ph=rex.get("ph"),
                # ontology=rex.get("ontology"),
                uri=rex.get("uri"),
                # model=rex.get("model"),
                # meta_id=rex.get("meta_id"),
                # creator_id=author_id,
            )
            if rex.get("model"):
                mod = rex.get("model")
                new_model = KineticModel(
                    name=mod.get("name"),
                    equation=mod.get("equation"),
                )
                for p in mod.get("parameters"):
                    new_model.addParameter(
                        name=str(p.get("name")),
                        value=p.get("value"),
                        unit=p.get("unit"),
                        initial_value=p.get("initial_value"),
                        is_global=p.get("is_global"),
                        constant=p.get("constant"),
                        upper=p.get("upper"),
                        lower=p.get("lower"),
                        stdev=p.get("stdev"),
                    )

                reaction.model = new_model

            def _resolve_species(sid: str | None) -> str | None:
                # dict.get never raises; a missing id simply resolves to None.
                return comp_map.get(sid) or prot_map.get(sid) or reac_map.get(sid)

            for ed in rex.get("educts"):
                reaction.addEduct(
                    species_id=_resolve_species(ed.get("species_id")),
                    stoichiometry=float(ed.get("stoichiometry")),
                    constant=ed.get("constant"),
                    enzmldoc=enzmldoc,
                )
            for pr in rex.get("products"):
                reaction.addProduct(
                    species_id=_resolve_species(pr.get("species_id")),
                    stoichiometry=float(pr.get("stoichiometry")),
                    constant=pr.get("constant"),
                    enzmldoc=enzmldoc,
                )
            for mo in rex.get("modifiers"):
                reaction.addModifier(
                    species_id=_resolve_species(mo.get("species_id")),
                    stoichiometry=float(mo.get("stoichiometry")),
                    constant=mo.get("constant"),
                    enzmldoc=enzmldoc,
                )
            reactions_li.append(reaction)
        if len(reactions_li) > 0:
            reaction_ids = enzmldoc.addReactions(reactions_li)
            logger.debug(reaction_ids)

        for meas in measurements:
            logger.debug(meas)
            m = measurements.get(meas)
            # logger.debug(m)
            measurement = pe1.Measurement(
                name=m.get("name"),
                id=m.get("id"),
                ph=m.get("ph"),
                global_time_unit=m.get("global_time_unit"),
                uri=m.get("uri"),
                temperature=(m.get("temperature")),
                temperature_unit=m.get("temperature_unit"),
                # creator_id=author_id,
            )
            species_dict_reacs = m.get("species_dict").get("reactants")
            species_dict_prots = m.get("species_dict").get("proteins")

            replicates_for_meas = []
            if len(species_dict_reacs) > 0:
                for reac in species_dict_reacs:
                    new_reac = reac_map.get(reac)
                    r = species_dict_reacs.get(reac)
                    measurement.addData(
                        reactant_id=new_reac,
                        init_conc=r.get("init_conc"),
                        unit=r.get("unit"),
                    )
                    for rec in r.get("replicates"):
                        new_id = reac_map.get(rec.get("species_id"))
                        replicate = pe1.Replicate(
                            id=rec.get("id"),
                            species_id=new_reac,
                            data_unit=rec.get("data_unit"),
                            time_unit=rec.get("time_unit"),
                            time=rec.get("time"),
                            data=rec.get("data"),
                            is_calculated=rec.get("is_calculated"),
                            uri=rec.get("uri"),
                            # creator_id=author_id,
                        )
                        replicates_for_meas.append(replicate)
            if len(species_dict_prots) > 0:
                for prot in species_dict_prots:
                    new_prot = prot_map.get(prot)
                    p = species_dict_prots.get(prot)
                    measurement.addData(
                        protein_id=new_prot,
                        init_conc=p.get("init_conc"),
                        unit=p.get("unit"),
                    )
                    for rep in p.get("replicates"):
                        replicate = pe1.Replicate(
                            id=rep.get("id"),
                            species_id=new_prot,
                            data_unit=rep.get("data_unit"),
                            time_unit=rep.get("time_unit"),
                            time=rep.get("time"),
                            data=rep.get("data"),
                            is_calculated=rep.get("is_calculated"),
                            uri=rep.get("uri"),
                            # creator_id=author_id,
                        )
                        replicates_for_meas.append(replicate)
            if len(replicates_for_meas) > 0:
                measurement_id = enzmldoc.addMeasurement(measurement)
                measurement = enzmldoc.getMeasurement(measurement_id)
                measurement.addReplicates(replicates_for_meas, enzmldoc)
    except Exception as e:
        logger.error(f"v1 export: failed to reconstruct document: {e}")
        raise HTTPException(status_code=500, detail="Error creating Omex file!")

    # All text formats are serialised entirely in memory. Only the OMEX
    # archive touches disk (PyEnzyme 1.x writes via libcombine to a real
    # path); its bytes are read straight back and the temp dir removed
    # immediately, so nothing lingers on storage.
    if fmt == "xml":
        return _download_response(
            enzmldoc.toXMLString(), f"{base_name}.xml", "text/xml"
        )

    if fmt in ("json", "jsonld"):
        # PyEnzyme 1.x has no JSON-LD form; a jsonld request (which the
        # v2-gated UI never sends for a v1 doc) falls back to plain JSON.
        return _download_response(
            _v1_document_json(enzmldoc, indent=2),
            f"{base_name}.json",
            "application/json",
        )

    if fmt in ("yaml", "yamlmin"):
        doc = json.loads(_v1_document_json(enzmldoc))
        if fmt == "yamlmin":
            _strip_v1_timeseries(doc)
        return _download_response(
            dump(doc).strip(), f"{base_name}.yaml", "application/x-yaml"
        )

    if fmt == "omex":
        # v1: files live in the document itself (`file_dict`), which the
        # PyEnzyme writer stores under ./files/ with manifest entries.
        attach_files_to_v1_document(enzmldoc, data_files)
        temp_dir = tempfile.mkdtemp()
        try:
            enzmldoc.toFile(temp_dir, name=base_name)
            archive_bytes = (Path(temp_dir) / f"{base_name}.omex").read_bytes()
        finally:
            shutil.rmtree(temp_dir, ignore_errors=True)
        return _download_response(
            archive_bytes, f"{base_name}.omex", "application/octet-stream"
        )

    raise HTTPException(status_code=400, detail=f"Unsupported export format: {fmt}")


# Legacy endpoint: only called by the deprecated static/old_js/annotate.js UI
# (not the current ui/ frontend, which uses /files/export/omex below — that
# path already reads temperature/temperature_unit/ph/time_unit from the real
# document state). The `FileState`/`Measurement` schema this endpoint validates
# against has no temp/time_unit/ph fields at all, hence the hardcoded values
# below; not worth extending a legacy-only schema to fix a bug no current UI
# can trigger. Prefer /files/export/omex for any new integration.
@router.post("/files/state/toomex")
async def create_omex_file_from_state(
    background_tasks: BackgroundTasks,
    fileid: FileGetter,
    author: Author | None = None,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> FileResponse:
    logger.info("Creating Omex archive via Pyenzyme...")

    row, _ = await require_file_access(
        fileid.file_id,
        user,
        datastore_dao,
        workspace_dao,
        require_edit=True,
    )
    content = io.BytesIO(row.file_content)

    df = await run_blocking(pd.read_excel, content, engine="openpyxl")
    file_name = row.file_name
    if "Unnamed: 0" in df.columns:
        df = df.drop(columns=["Unnamed: 0"])

    df = df.fillna("None")
    content.close()
    time_data = df["Time_min"].tolist()
    logger.debug(time_data)
    logger.debug(df)
    if row.updated_annotation_state:
        state = row.updated_annotation_state
    elif row.annotation_state:
        state = row.annotation_state

    state_dict = json.loads(state)
    # Hard-validate before building the archive: refuse to serialise a
    # structurally broken document (raises 422 on error-level issues).
    await run_blocking(
        hard_validate, state_dict, context=f"toomex file {fileid.file_id}"
    )

    file_name = row.file_name

    if not author.anonymity:
        given_name = author.given_name
        family_name = author.family_name
        if author.mail:
            mail = author.mail
        else:
            mail = user.email
    elif author.anonymity:
        given_name = "Anonymous"
        family_name = "Researcher"
        mail = "somewhere@nowhere.com"

    my_model = FileState.model_validate(state_dict)

    # Initialize the EnzymeML document
    enzmldoc = pe1.EnzymeMLDocument(name=file_name)

    # Add authors to the document
    peauthor = pe1.Creator(given_name=given_name, family_name=family_name, mail=mail)
    # author_id = enzmldoc.addCreator(peauthor)
    try:
        for measurement in my_model.measurements:
            # Hardcoded: see the legacy-endpoint note on create_omex_file_from_state
            # above — FileState/Measurement carries no temp/time_unit/ph fields.
            measurement_1 = pe1.Measurement(
                name=measurement,
                temperature=37.0,
                temperature_unit="C",
                ph=7.4,
                global_time_unit="mins",
            )
            # vessels = []
            for vessel in my_model.measurements[measurement].vessels:
                nickname = my_model.measurements[measurement].vessels[vessel].nickname
                vol = my_model.measurements[measurement].vessels[vessel].vol
                volunit = my_model.measurements[measurement].vessels[vessel].vunit
                if nickname != "" and nickname != None:
                    vesselo = pe1.Vessel(
                        name=f"{vessel}:{nickname}",
                        volume=vol,
                        unit=volunit,
                    )
                    vessel_id = enzmldoc.addVessel(vesselo)
                else:
                    vesselo = pe1.Vessel(name=vessel, volume=vol, unit=volunit)
                    vessel_id = enzmldoc.addVessel(vesselo)

                se_participants = []
                pe_participants = []
                protein_ids = []
                proteins = []
                measured_analytes_ids = []
                for protein in my_model.measurements[measurement].proteins:
                    cons_change = (
                        my_model.measurements[measurement]
                        .proteins[protein]
                        .concentrationFluctuation
                    )
                    t0 = (
                        my_model.measurements[measurement]
                        .proteins[protein]
                        .t0Concentration
                    )
                    if t0 != "" and t0 != None and t0 != "Null":
                        init_conc = t0.split(" ")[0]
                        init_unit = t0.split(" ")[1]
                    else:
                        init_conc = 0

                    if cons_change == "Constant":
                        constant = True
                    else:
                        constant = False

                    enzyme = pe1.Protein(
                        name=protein,
                        vessel_id=vessel_id,
                        sequence="MAVKLT",
                        constant=constant,
                    )
                    enzyme_id = enzmldoc.addProtein(enzyme)
                    se_participants.append(enzyme_id)
                    pe_participants.append(enzyme_id)
                    protein_ids.append(enzyme_id)
                    proteins.append(protein)
                    if cons_change == "Measured":
                        # logger.debug(init_conc)
                        measured_analytes_ids.append(enzyme_id)
                        measurement_1.addData(
                            protein_id=enzyme_id,
                            init_conc=float(init_conc),
                            unit=init_unit,
                        )

                substrates = []
                products = []
                substrate_ids = []
                products_ids = []
                for compound in my_model.measurements[measurement].compounds:
                    if (
                        my_model.measurements[measurement].compounds[compound].type
                        == "Substrate"
                    ):
                        cons_change = (
                            my_model.measurements[measurement]
                            .compounds[compound]
                            .concentrationFluctuation
                        )
                        if cons_change == "Constant":
                            constant = True
                        else:
                            constant = False
                        substrate = pe1.Reactant(
                            name=compound,
                            vessel_id=vessel_id,
                            constant=constant,
                        )
                        substrate_id = enzmldoc.addReactant(substrate)
                        se_participants.append(substrate_id)
                        substrates.append(compound)
                        substrate_ids.append(substrate_id)
                        t0 = (
                            my_model.measurements[measurement]
                            .compounds[compound]
                            .t0Concentration
                        )
                        if t0 != "" and t0 != None and t0 != "Null":
                            init_conc = t0.split(" ")[0]
                            init_unit = t0.split(" ")[1]
                        else:
                            init_conc = 0
                        if cons_change == "Measured":
                            # logger.debug(init_conc)

                            measured_analytes_ids.append(substrate_id)
                            measurement_1.addData(
                                reactant_id=substrate_id,
                                init_conc=float(init_conc),
                                unit=init_unit,
                            )

                    if (
                        my_model.measurements[measurement].compounds[compound].type
                        == "Product"
                    ):
                        cons_change = (
                            my_model.measurements[measurement]
                            .compounds[compound]
                            .concentrationFluctuation
                        )
                        if cons_change == "Constant":
                            constant = True
                        else:
                            constant = False
                        product = pe1.Reactant(
                            name=compound,
                            vessel_id=vessel_id,
                            constant=constant,
                        )
                        product_id = enzmldoc.addReactant(product)
                        pe_participants.append(product_id)
                        products.append(compound)
                        products_ids.append(product_id)
                        t0 = (
                            my_model.measurements[measurement]
                            .compounds[compound]
                            .t0Concentration
                        )

                        if t0 != "" and t0 != None and t0 != "Null":
                            init_conc = t0.split(" ")[0]
                            init_unit = t0.split(" ")[1]
                        else:
                            init_conc = 0
                        if cons_change == "Measured":
                            logger.debug(f"init_conc: {init_conc}")

                            measured_analytes_ids.append(product_id)
                            measurement_1.addData(
                                reactant_id=product_id,
                                init_conc=float(init_conc),
                                unit=init_unit,
                            )

                es_complex_id = enzmldoc.addComplex(
                    name="ES",
                    vessel_id=vessel_id,
                    participants=se_participants,
                )

                ep_complex_id = enzmldoc.addComplex(
                    name="EP",
                    vessel_id=vessel_id,
                    participants=pe_participants,
                )

                # reaction_1 = pe1.EnzymeReaction.fromEquation(f"{substrates} + {proteins} = ES", "reaction-1", enzmldoc)
                # reaction_2 = pe1.EnzymeReaction.fromEquation("ES = EP", "reaction-2", enzmldoc)
                # reaction_3 = pe1.EnzymeReaction.fromEquation(f"EP = {products}", "reaction-3", enzmldoc)

                reaction_1 = pe1.EnzymeReaction(
                    name=f"{vessel}: {substrates} + {proteins} = {proteins}{substrates}",
                    reversible=True,
                )
                for s in substrate_ids:
                    reaction_1.addEduct(
                        species_id=s,
                        stoichiometry=1.0,
                        enzmldoc=enzmldoc,
                    )
                for e in protein_ids:
                    reaction_1.addEduct(
                        species_id=e,
                        stoichiometry=1.0,
                        enzmldoc=enzmldoc,
                    )
                reaction_1.addProduct(
                    species_id=es_complex_id,
                    stoichiometry=1.0,
                    enzmldoc=enzmldoc,
                )

                reaction_2 = pe1.EnzymeReaction(
                    name=f"{vessel}: {proteins}{substrates} = {proteins}{products}",
                    reversible=True,
                )
                # Is this an educt??
                reaction_2.addEduct(
                    species_id=es_complex_id,
                    stoichiometry=1.0,
                    enzmldoc=enzmldoc,
                )
                reaction_2.addProduct(
                    species_id=ep_complex_id,
                    stoichiometry=1.0,
                    enzmldoc=enzmldoc,
                )

                reaction_3 = pe1.EnzymeReaction(
                    name=f"{vessel}: {proteins}{products} = {proteins} + {products}",
                    reversible=True,
                )
                # Educt??
                reaction_3.addEduct(
                    species_id=ep_complex_id,
                    stoichiometry=1.0,
                    enzmldoc=enzmldoc,
                )

                # Products??
                for p in products_ids:
                    reaction_3.addProduct(
                        species_id=p,
                        stoichiometry=1.0,
                        enzmldoc=enzmldoc,
                    )
                for e in protein_ids:
                    reaction_3.addProduct(
                        species_id=e,
                        stoichiometry=1.0,
                        enzmldoc=enzmldoc,
                    )

                reaction_ids = enzmldoc.addReactions(
                    [reaction_1, reaction_2, reaction_3],
                )

                if vessel in df.columns:
                    rep_data_nones = df[vessel].to_numpy()

                rep_data = [np.nan if i == "None" else i for i in rep_data_nones]
                # logger.debug(rep_data)
                this_time_data = time_data[0 : len(rep_data)]
                # Add M to the EnzymeML document
                meas_1_id = enzmldoc.addMeasurement(measurement_1)

                repl_substrate_1 = pe1.Replicate(
                    id=f"{measurement}:{vessel}",
                    species_id=substrate_id,
                    data_unit="mmole / l",
                    time_unit="min",
                    time=this_time_data,
                    data=rep_data,
                )
                measurementget = enzmldoc.getMeasurement(meas_1_id)
                measurementget.addReplicates([repl_substrate_1], enzmldoc=enzmldoc)

        # Create a temporary directory
        temp_dir = tempfile.mkdtemp()
        logger.info(f"Temporary directory created at: {temp_dir}")
        await run_blocking(enzmldoc.toFile, temp_dir, name=file_name)
        filename = f"{file_name}.omex"
        temp_file_path = os.path.join(temp_dir, filename)
        # Add the cleanup task
        background_tasks.add_task(cleanup_file, temp_file_path)
        # Schedule the cleanup of the temporary directory itself
        background_tasks.add_task(shutil.rmtree, temp_dir)
        files = [
            f for f in os.listdir(temp_dir) if os.path.isfile(os.path.join(temp_dir, f))
        ]
        logger.info("Sending: ", files)
        return FileResponse(
            path=temp_file_path,
            filename=filename,
            media_type="application/octet-stream",
        )
    except Exception as e:
        logger.error(f"create_omex_file_from_state failed: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail="Failed to create OMEX file.")


@router.post("/files/spectrometer/activewells")
async def get_timeseries_rows(
    fileget: FileGetter,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> list[str]:
    file_row, _ = await require_file_access(
        fileget.file_id,
        user,
        datastore_dao,
        workspace_dao,
    )
    return await run_blocking(
        _active_well_headers, file_row.file_content, file_row.spec_type
    )


def _active_well_headers(content: bytes, spec_type: Any) -> list[str]:
    """List the well columns of a stored legacy plate workbook (blocking)."""
    headers: list[str] = []

    if spec_type == SpectrometerModel.multisky:
        df = pd.read_excel(io=content, engine="openpyxl", sheet_name=1)
        if "Unnamed: 0" in df.columns:
            df = df.drop(columns=["Unnamed: 0"])
        df = df.iloc[4:]
        df.columns = ["Well", "WaveLength", "Raw Absorbance", "Measurement Time"]
        headers = [f"{x.replace(' ', '')}" for x in df["Well"].unique()]
        logger.debug(headers)

    if spec_type == SpectrometerModel.tec:
        df = pd.read_excel(io=content, engine="openpyxl")
        if "Unnamed: 0" in df.columns:
            df = df.drop(columns=["Unnamed: 0"])
        df = df.drop(columns=["Time_min"])
        df = df.fillna("None")
        logger.debug(df)
        headers = [f"{x}" for x in df.columns]

    return headers


@router.post("/files/spectrometer/dict")
async def get_annotation_state(
    fileget: FileGetter,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> AnnotationStateResponse:
    file_row, _ = await require_file_access(
        fileget.file_id,
        user,
        datastore_dao,
        workspace_dao,
    )
    headers = await run_blocking(_plate_column_headers, file_row.file_content)
    return AnnotationStateResponse(headers=headers, measurements={})


def _plate_column_headers(content: bytes) -> list[str]:
    """Column headers of a stored legacy plate workbook, minus time (blocking)."""
    df = pd.read_excel(io=content, engine="openpyxl")
    if "Unnamed: 0" in df.columns:
        df = df.drop(columns=["Unnamed: 0"])
    df = df.drop(columns=["Time_min"])
    df = df.fillna("None")
    logger.debug(df)
    return df.columns.tolist()


@router.post("/files/download")
async def get_file(
    fileget: FileGetter,
    background_tasks: BackgroundTasks,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> FileResponse:
    file_row, _ = await require_file_access(
        fileget.file_id,
        user,
        datastore_dao,
        workspace_dao,
    )
    # logger.debug(file_row.file_content)
    file_name = file_row.file_name
    temp_dir = tempfile.mkdtemp()
    logger.info(f"Temporary directory created at: {temp_dir}")

    temp_file_path = os.path.join(temp_dir, file_name)
    with open(temp_file_path, "wb") as tmpfile:
        tmpfile.write(file_row.file_content)
    # Add the cleanup task
    background_tasks.add_task(cleanup_file, temp_file_path)
    # Schedule the cleanup of the temporary directory itself
    background_tasks.add_task(shutil.rmtree, temp_dir)
    # files = [
    #     f for f in os.listdir(temp_dir) if os.path.isfile(os.path.join(temp_dir, f))
    # ]
    return FileResponse(
        (temp_file_path),
        filename=file_name,
        media_type="application/octet-stream",
    )


# Scratch upload target for the external labnexus_pyprobe companion app
# (see ui/src/components/display/PyProbe.tsx / the `/prober` page, which only
# links to that app's releases and repo and does not itself call this endpoint). Files land
# in a local-disk directory, unassociated with any workspace/file record in the
# DB, and are invisible to the rest of the app (ManageFiles, ACL, etc.) — this
# is a placeholder pending a real design for how pyprobe uploads should attach
# to a workspace. Tracked as a real open item under Infrastructure and DevOps
# in README.md, not just this comment.
@router.post("/files/upload/pyprobe")
async def upload_file(
    file: Annotated[UploadFile, File(description="A file read as UploadFile")],
    user: User = Depends(current_active_user),
) -> None:
    contents = await file.read()
    try:
        upload_dir = "labnexus_server/web/api/userfiles/pyprobe"
        os.makedirs(upload_dir, exist_ok=True)
        # Strip any directory components the client sent (e.g. "../../etc/passwd")
        # so the upload can't escape upload_dir.
        safe_filename = os.path.basename(file.filename or "upload")
        logger.info(f"Trying to save {safe_filename} to disk")
        with open(
            os.path.join(upload_dir, safe_filename),
            "wb",
        ) as f:
            f.write(contents)
            logger.info("Successfully created local file...")
    except Exception as e:
        logger.error(e)


# Generate token and send email to recipient user.
@router.get("/workspaces/claim/{token}")
async def claim_token(
    token: str,
    user: User = Depends(current_active_user),
    workspaces_dao: WorkSpaceDAO = Depends(),
) -> StatusResponse:
    try:
        await workspaces_dao.retrieve_workspace_using_token(user, token)
        return StatusResponse(detail="User now has indefinite access.")
    except ValueError as e:
        logger.error(f"Invalid or expired token from {user.email}: {e}")
        raise HTTPException(
            status_code=400, detail="Invalid, expired, or malformed token."
        )
    except RuntimeError as e:
        logger.error(
            f"Failed to grant workspace access for {user.email}: {e}", exc_info=True
        )
        raise HTTPException(
            status_code=500,
            detail="Failed to grant workspace access. Please try again later.",
        )
    except Exception as e:
        logger.error(f"Unexpected error claiming token for {user.email}: {e}")
        raise HTTPException(status_code=500, detail="Failed to add permissions.")


# Generate token and send email to recipient user.
@router.post("/workspaces/revoke")
async def revoke_workspace_permissions(
    payload: WorkspaceRevokeDTO,
    workspace_dao: WorkSpaceDAO = Depends(),
    user_manager: fastapi_users.BaseUserManager = Depends(get_user_manager),
    user: User = Depends(current_active_user),
) -> StatusResponse:
    try:
        try:
            target_user = await user_manager.get_by_email(payload.recipient_email)
            logger.debug(target_user)
        except Exception as e:
            logger.error(e)
            target_user = None
        success = await workspace_dao.remove_permissions(
            payload, target_user, owner=user
        )
        if success:
            return StatusResponse(detail="Removed permissions successfully.")
        raise HTTPException(
            status_code=404,
            detail="Workspace does not exist or not owned by this user.",
        )
    except HTTPException:
        raise
    except Exception as e:
        logger.error(e)
        raise HTTPException(status_code=400, detail="Failed to revoke permissions.")


# Generate token and send email to recipient user.
@router.post("/workspaces/share")
async def share_workspace_token_via_email(
    payload: WorkspaceShareDTO,
    workspace_dao: WorkSpaceDAO = Depends(),
    user: User = Depends(current_active_user),
    email_sender=Depends(get_email_sender),
) -> StatusResponse:
    # Ownership first: everything below either mints a grant or reports on one,
    # so a caller with no rights to the workspace must not get that far. Without
    # this any authenticated user could mint an edit grant for an arbitrary
    # workspace and have the raw token emailed to an address of their choosing.
    await require_workspace_owner(payload.workspace_id, user, workspace_dao)

    if payload.recipient_email.lower() == user.email.lower():
        raise HTTPException(
            status_code=400, detail="You cannot share a workspace with yourself."
        )

    already_shared = await workspace_dao.is_already_shared(
        payload.workspace_id,
        payload.recipient_email,
    )
    if already_shared:
        raise HTTPException(status_code=409, detail=already_shared)

    if not email_sender:
        raise HTTPException(status_code=503, detail="Email service is not configured.")

    try:
        token = await workspace_dao.generate_share_token(
            workspace_id=payload.workspace_id,
            recipient_email=payload.recipient_email,
            owner_id=user.id,
            permission_level="edit" if payload.edit_access else "view",
        )
    except WorkspaceOwnershipError as e:
        logger.warning(e)
        raise HTTPException(
            status_code=403,
            detail="Only the owner of this workspace can share it.",
        )
    except Exception as e:
        logger.error(e)
        raise HTTPException(status_code=400, detail="Failed to generate token.")

    link = f"{settings.frontend_url}/workspaces/claim/{token}"

    try:
        success = await email_sender.send_email(
            sender=settings.email,
            recipients=[str(payload.recipient_email)],
            subject=f"{user.display_name or 'Someone'} shared their WorkSpace with you. Claim it here.",
            body=f"Click on this link to add the shared workspace to your account:\n{link}\nDont have an account yet? Visit {settings.frontend_url}/register to create one!",
            html_body=f"""
            <p>Click on this link to add the shared workspace to your account:</p>
            <a href="{link}">{link}</a>

            <p>Don't have an account yet? Click <a href="{settings.frontend_url}/register">here</a> to create one!</p>
            """,
        )
        logger.debug(success)
        if not success:
            logger.error("Failed to share workspace.")
            raise HTTPException(
                status_code=503,
                detail="Unable to send email. Please try again later.",
            )
        logger.info("Successfully shared workspace.")
        return StatusResponse(detail="Successfully shared workspace.")

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"An error occurred: {e}")
        raise HTTPException(
            status_code=503,
            detail="Unable to send email. Please try again later.",
        )


@router.post("/workspace/createblank")
async def create_blank_workspace_model(
    new_workspace_input: WorkSpaceBlankDTO,
    workspace_dao: WorkSpaceDAO = Depends(),
    user: User = Depends(current_active_user),
) -> WorkspaceIdResponse:
    ws_id = await workspace_dao.create_new_workspace(
        user=user,
        name=new_workspace_input.name,
    )
    if ws_id:
        return WorkspaceIdResponse(id=str(ws_id))
    raise HTTPException(status_code=500, detail="Failed to create workspace")


@router.post("/workspace/create")
async def create_blank_workspace_model_with_time(
    new_workspace_input: WorkSpaceSchemaDTO,
    workspace_dao: WorkSpaceDAO = Depends(),
    user: User = Depends(current_active_user),
) -> WorkspaceIdResponse:
    ws_id = await workspace_dao.create_new_workspace(
        user=user,
        name=new_workspace_input.name,
    )
    return WorkspaceIdResponse(id=str(ws_id))


@router.post("/workspace/delete", status_code=204)
async def delete_workspace_model(
    del_workspace_id: WorkSpaceDeleteDTO,
    workspace_dao: WorkSpaceDAO = Depends(),
    user: User = Depends(current_active_user),
) -> None:
    target = await workspace_dao.get_by_id_userid(
        user_id=user.id,
        workspace_id=del_workspace_id.id,
    )
    logger.debug(target)
    if len(target) == 0:
        raise HTTPException(status_code=403, detail="Unauthorized")
    await workspace_dao.delete_workspace(workspace_id=del_workspace_id.id)


@router.post("/files/delete", status_code=204)
async def delete_file(
    del_file_id: FileDeleteDTO,
    datastor_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    user: User = Depends(current_active_user),
) -> None:
    await require_file_access(
        del_file_id.id,
        user,
        datastor_dao,
        workspace_dao,
        require_edit=True,
    )
    await datastor_dao.delete_file_by_id(file_id=del_file_id.id)


@router.get("/workspace/byuserid", response_model=None)
async def get_workspace_models(
    workspace_dao: WorkSpaceDAO = Depends(),
    user: User = Depends(current_active_user),
) -> list[Any]:
    return await workspace_dao.get_all_user_workspaces(user_id=user.id)


@router.get("/workspace/wsname_userid")
async def get_a_workspace_model(
    workspace_name: str,
    workspace_dao: WorkSpaceDAO = Depends(),
    user: User = Depends(current_active_user),
) -> WorkSpaceSchemaDTO | None:
    return await workspace_dao.get_by_wsname_user(user_id=user.id, name=workspace_name)


@router.get("/workspace/check")
async def check_workspace_exists(
    workspace_id: str,
    workspace_dao: WorkSpaceDAO = Depends(),
    user: User = Depends(current_active_user),
) -> bool:
    try:
        target = await workspace_dao.get_by_id_userid(
            user_id=user.id,
            workspace_id=workspace_id,
        )

        if len(target) > 0:
            return True
        return False
    except Exception as e:
        logger.error(e)
        return False
