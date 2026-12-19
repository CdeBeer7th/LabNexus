import json
from typing import Annotated
from uuid import UUID

from fastapi import (
    APIRouter,
    File,
    Form,
    HTTPException,
    UploadFile,
)
from fastapi.param_functions import Depends
from fastapi.responses import JSONResponse
from labnexus_plate_parsers import (
    SpectrometerModel,
    UnifiedPlateReaderOutput,
    UnsupportedFileType,
    extensions_for,
)
from labnexus_plate_parsers import __version__ as parsers_version
from labnexus_plate_parsers import parse as parse_plate_reader
from loguru import logger
from pydantic import BaseModel, Field, ValidationError

from labnexus_server.db.dao.enzymeml_dao import EnzymeMLDAO
from labnexus_server.db.dao.experiments_dao import (
    DataStoreDAO,
)
from labnexus_server.db.dao.workspace_dao import WorkSpaceDAO
from labnexus_server.db.models.users import (
    User,
    current_active_user,
)
from labnexus_server.plate_bridge.sniffing import sniff_model
from labnexus_server.settings import settings
from labnexus_server.web.api.rest.access import (
    require_file_access,
    require_workspace_access,
)
from labnexus_server.web.blocking import run_blocking

router = APIRouter()


@router.post("/files/spectrometer/upload", response_class=JSONResponse)
async def upload_spectrometer_file(
    model: Annotated[SpectrometerModel, Form()],
    file: Annotated[
        UploadFile,
        File(description="A spreadsheet file read as UploadFile"),
    ],
    workspace_id: UUID | None = None,
    structured: Annotated[
        str | None,
        Form(
            description=(
                "Pre-parsed UnifiedPlateReaderOutput JSON. Sent by pyProbe, which "
                "parses at the bench with the same labnexus-plate-parsers release. "
                "Always re-validated here; omit it and the server parses instead."
            )
        ),
    ] = None,
    reject_mismatch: Annotated[
        bool,
        Form(
            description=(
                "Answer 409 with the sniff result, storing nothing, when the "
                "content clearly comes from another instrument than `model`."
            )
        ),
    ] = False,
    prober: bool | None = None,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> object | None:
    """Upload a spectrometer file and store its structured representation.

    ``workspace_id`` is optional: pyProbe syncs from a bench where nobody is
    around to choose a destination, so an upload that names no workspace lands
    in the caller's own "Pyprobe" workspace, created on first use.
    """
    logger.info(f"Model: {model}")
    logger.info(f"File: {file.filename}")

    contents = await file.read()
    if workspace_id is None:
        workspace = await workspace_dao.get_or_create_pyprobe_workspace(user)
        workspace_id = workspace.id
        logger.info(
            "No workspace given for {} — defaulting to Pyprobe workspace {}",
            file.filename,
            workspace_id,
        )
    else:
        await require_workspace_access(
            workspace_id,
            user,
            workspace_dao,
            require_edit=True,
        )

    file_name = str(file.filename)
    ext = file_name.rsplit(".", 1)[-1].lower() if "." in file_name else ""

    # The registry cannot check `model`: all six xlsx-capable instruments
    # advertise the same ('*.xlsx', '*.xls') patterns, so whatever the caller
    # picked is accepted on trust. Sniff the content and log a disagreement.
    # Not enforced unless the caller asks (`reject_mismatch`, which the UI uses to
    # put the question to the user) -- a marker set built from the exports we have
    # seen must not start rejecting a valid file from one we have not.
    # Sniffing and parsing open the workbook (openpyxl) — CPU-bound, so both
    # run in the threadpool rather than stalling every request on this worker.
    sniffed = await run_blocking(sniff_model, contents, file_name)
    if not sniffed.agrees_with(model):
        if reject_mismatch:
            return JSONResponse(
                {
                    "error": "The file looks like an export from another instrument.",
                    "sniff": sniffed.as_dict(),
                },
                status_code=409,
            )
        logger.warning(
            "{} was uploaded as {} but its content looks like {} ({}); parsing as "
            "requested, but the result is worth checking",
            file_name,
            model.name,
            sniffed.model.name if sniffed.model else "unknown",
            sniffed.evidence,
        )

    if structured is not None:
        # pyProbe already parsed this at the bench. Validate rather than trust:
        # a client can send anything, and a malformed document would otherwise
        # be stored and only fail when something later tries to read it.
        try:
            structured_object = await run_blocking(
                UnifiedPlateReaderOutput.model_validate_json, structured
            )
        except ValidationError as e:
            logger.warning(f"Rejected client-parsed payload for {file_name}: {e}")
            return JSONResponse(
                {"error": "Pre-parsed data did not match the expected schema."},
                status_code=422,
            )
        logger.info(f"Using client-parsed structured data for {file_name}")
    else:
        try:
            structured_object = await run_blocking(
                parse_plate_reader, model, contents, file_name
            )
        except UnsupportedFileType as e:
            logger.warning(str(e))
            return JSONResponse(str(e), status_code=400)
        except Exception as e:
            logger.error(f"Parse failed for {file_name}: {e}", exc_info=True)
            return JSONResponse(
                {"error": "Failed to process uploaded file."}, status_code=500
            )

    structured_json = await run_blocking(structured_object.model_dump_json)

    try:
        new_file_id = await datastore_dao.add_file(
            name=file.filename,
            file_type=ext,
            file_size=len(contents),
            file_content=bytes(contents),
            user_id=user.id,
            workspace_id=workspace_id,
            original_state=structured_json,
            spec_type=model,
        )
        # Use the id add_file assigned rather than re-querying "the newest file
        # for this user": concurrent pyProbe syncs (or any upload whose
        # uploaded_date sorts later) would otherwise hand back another file's id.
        # Flush so a failed insert surfaces here, inside the try, as before.
        await datastore_dao.session.flush()
        logger.info(f"Spectrometer file upload successful for {file_name}")
        return JSONResponse(
            {
                "file_id": str(new_file_id),
                "data": json.loads(structured_json),
            }
        )
    except Exception as e:
        logger.error(f"DB write failed for {file_name}: {e}", exc_info=True)
        return JSONResponse({"error": "Failed to save uploaded file."}, status_code=500)


class UploadCandidate(BaseModel):
    """A file the client is about to upload, described by its digest."""

    size: int = Field(ge=0)
    sha256: str = Field(pattern=r"^[0-9a-f]{64}$")


class DuplicateCheckRequest(BaseModel):
    """Files to look up in a workspace before uploading them."""

    workspace_id: UUID
    files: list[UploadCandidate] = Field(default_factory=list, max_length=2000)


@router.post("/files/spectrometer/duplicates", response_class=JSONResponse)
async def check_spectrometer_duplicates(
    body: DuplicateCheckRequest,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> JSONResponse:
    """Report which files a workspace already holds, before a batch upload.

    The client sends digests, not contents, so checking a whole batch is one
    small request. ``matches`` are stored files with identical bytes under
    whatever name; ``file_names`` is every name in use, for the client to spot
    clashes and pick free names.
    """
    await require_workspace_access(
        body.workspace_id, user, workspace_dao, require_edit=True
    )
    matches = await datastore_dao.find_files_by_content(
        body.workspace_id, {f.sha256: f.size for f in body.files}
    )
    return JSONResponse(
        {
            "matches": [
                {
                    "file_id": str(file_id),
                    "file_name": name,
                    "uploaded_date": uploaded,
                    "sha256": digest,
                }
                for file_id, name, uploaded, digest in matches
            ],
            "file_names": await datastore_dao.get_file_names_in_workspace(
                body.workspace_id
            ),
        }
    )


@router.get("/files/spectrometer/models", response_class=JSONResponse)
async def list_spectrometer_models() -> JSONResponse:
    """The instruments this server can parse, and what each one exports.

    pyProbe calls this at start-up to check that the bench client and the server
    are running compatible labnexus-plate-parsers releases before it uploads
    anything parsed locally.
    """
    return JSONResponse(
        {
            "parser_version": parsers_version,
            "models": [
                {
                    "name": m.name,
                    "value": m.value,
                    "extensions": list(extensions_for(m)),
                }
                for m in SpectrometerModel
            ],
        }
    )


@router.get("/files/spectrometer/{file_id}", response_class=JSONResponse)
async def get_spectrometer_structured_data(
    file_id: UUID,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> JSONResponse:
    """Return the stored structured data for a spectrometer file."""
    await require_file_access(
        file_id, user, datastore_dao, workspace_dao, require_edit=False
    )
    data = await datastore_dao.get_file_original_state(file_id)
    if data is None:
        raise HTTPException(
            status_code=404, detail="Structured data not found for this file"
        )
    return JSONResponse(json.loads(data))


@router.put("/files/spectrometer/{file_id}", response_class=JSONResponse)
async def update_spectrometer_structured_data(
    file_id: UUID,
    body: UnifiedPlateReaderOutput,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> JSONResponse:
    """Update the stored structured data for a spectrometer file."""
    await require_file_access(
        file_id, user, datastore_dao, workspace_dao, require_edit=True
    )
    await datastore_dao.update_spectrometer_data(file_id, body.model_dump_json())
    logger.info(f"Spectrometer data updated for file {file_id}")
    return JSONResponse({"success": True})


@router.delete("/files/spectrometer/{file_id}", status_code=204)
async def delete_spectrometer_file(
    file_id: UUID,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> None:
    """Delete a spectrometer file."""
    await require_file_access(
        file_id, user, datastore_dao, workspace_dao, require_edit=True
    )
    await datastore_dao.delete_file_by_id(file_id=file_id)
    logger.info(f"Spectrometer file {file_id} deleted")


# ── Spectrometer ↔ EnzymeML linkage ──────────────────────────────────────────


class LinkCreateRequest(BaseModel):
    """Request body for creating a spectrometer-EnzymeML link."""

    omex_file_id: UUID
    well_mapping: str | None = None
    group_index: int | None = None
    label: str | None = None


def data_file_reference(spec_id: UUID) -> str:
    """The reference string a v2 document carries for a linked data file.

    A stable, resolvable link into this deployment: the file's structured
    endpoint under the public origin (``settings.frontend_url``).
    """
    return f"{str(settings.frontend_url).rstrip('/')}/api/files/spectrometer/{spec_id}"


def protocol_file_reference(file_id: UUID) -> str:
    """Like :func:`data_file_reference`, for a linked Opentrons protocol."""
    return f"{str(settings.frontend_url).rstrip('/')}/api/files/opentrons/{file_id}"


async def _sync_data_file_references(
    spec_ids: list[UUID],
    omex_file_id: UUID,
    enzymeml_dao: EnzymeMLDAO,
    user: User,
    *,
    present: bool,
) -> None:
    """Add or remove the data-file references on a linked EnzymeML document.

    Best effort: a document that has no relational rows yet, or a v1
    document (whose root has no ``references`` list), is left alone. A
    failure here must never undo the link itself, so errors are logged.
    """
    try:
        if await enzymeml_dao.get_revision(omex_file_id) is None:
            await enzymeml_dao.backfill_from_blob(omex_file_id)
        doc = await enzymeml_dao.get_document(omex_file_id)
        if doc is None or doc.source_version != "v2":
            return
        refs = [data_file_reference(spec_id) for spec_id in spec_ids]
        if present:
            await enzymeml_dao.add_document_references(
                omex_file_id,
                refs,
                user_id=user.id,
                user_label=user.display_name,
                summary="Linked plate-reader data file",
            )
        else:
            await enzymeml_dao.remove_document_references(
                omex_file_id,
                [*refs, *(protocol_file_reference(spec_id) for spec_id in spec_ids)],
                user_id=user.id,
                user_label=user.display_name,
                summary="Unlinked data file",
            )
    except Exception as exc:
        # A failed flush leaves the shared session pending rollback; clear it
        # so the request can still finish cleanly.
        await enzymeml_dao.session.rollback()
        logger.warning(
            "Could not update data-file reference on {}: {}", omex_file_id, exc
        )


@router.post("/files/spectrometer/{spec_id}/links", response_class=JSONResponse)
async def create_spectrometer_link(
    spec_id: UUID,
    body: LinkCreateRequest,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    enzymeml_dao: EnzymeMLDAO = Depends(),
) -> JSONResponse:
    """Link a spectrometer file to an EnzymeML document."""
    await require_file_access(
        spec_id, user, datastore_dao, workspace_dao, require_edit=True
    )
    await require_file_access(
        body.omex_file_id, user, datastore_dao, workspace_dao, require_edit=True
    )
    link = await datastore_dao.create_spectrometer_link(
        spectrometer_file_id=spec_id,
        omex_file_id=body.omex_file_id,
        well_mapping=body.well_mapping,
        group_index=body.group_index,
        label=body.label,
    )
    # Commit the link before the best-effort reference sync below: the two
    # DAOs share the request session, so a failure there must not be able to
    # roll the link back with it.
    await datastore_dao.session.commit()
    # A v2 document lists the raw data files it was built from among its
    # root-level `references`, alongside publications and database links, so
    # the provenance travels with the exported document.
    await _sync_data_file_references(
        [spec_id], body.omex_file_id, enzymeml_dao, user, present=True
    )
    return JSONResponse(
        {
            "id": str(link.id),
            "spectrometer_file_id": str(link.spectrometer_file_id),
            "omex_file_id": str(link.omex_file_id),
            "well_mapping": link.well_mapping,
            "group_index": link.group_index,
            "label": link.label,
            "created_at": link.created_at,
        }
    )


@router.get("/files/spectrometer/{spec_id}/links", response_class=JSONResponse)
async def get_spectrometer_links(
    spec_id: UUID,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> JSONResponse:
    """Return all EnzymeML links for a spectrometer file."""
    await require_file_access(
        spec_id, user, datastore_dao, workspace_dao, require_edit=False
    )
    links = await datastore_dao.get_spectrometer_links_for_spec(spec_id)
    return JSONResponse(
        [
            {
                "id": str(lnk.id),
                "spectrometer_file_id": str(lnk.spectrometer_file_id),
                "omex_file_id": str(lnk.omex_file_id),
                "well_mapping": lnk.well_mapping,
                "group_index": lnk.group_index,
                "label": lnk.label,
                "created_at": lnk.created_at,
            }
            for lnk in links
        ]
    )


@router.get("/files/enzymeml/{omex_id}/spectrometer-links", response_class=JSONResponse)
async def get_spectrometer_links_for_omex(
    omex_id: UUID,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> JSONResponse:
    """Return all spectrometer links for an EnzymeML file."""
    await require_file_access(
        omex_id, user, datastore_dao, workspace_dao, require_edit=False
    )
    links = await datastore_dao.get_spectrometer_links_for_omex(omex_id)
    return JSONResponse(
        [
            {
                "id": str(lnk.id),
                "spectrometer_file_id": str(lnk.spectrometer_file_id),
                "omex_file_id": str(lnk.omex_file_id),
                "well_mapping": lnk.well_mapping,
                "group_index": lnk.group_index,
                "label": lnk.label,
                "created_at": lnk.created_at,
            }
            for lnk in links
        ]
    )


class BatchLinkItem(BaseModel):
    """One spectrometer file to link, and which of its wells were used."""

    spectrometer_file_id: UUID
    well_mapping: str | None = None
    group_index: int | None = None
    label: str | None = None


class BatchLinkRequest(BaseModel):
    """Links to add to one document in a single request."""

    links: list[BatchLinkItem] = Field(min_length=1, max_length=1000)
    write_references: bool = True
    """Set ``false`` when the caller writes the returned references into the
    document itself, in the same revision as the measurements. Writing them
    here as well would be a second revision: undo would no longer revert the
    import in one step, and a save already on its way would be refused as
    based on an old revision."""


@router.post(
    "/files/enzymeml/{omex_id}/spectrometer-links", response_class=JSONResponse
)
async def create_spectrometer_links_for_omex(
    omex_id: UUID,
    body: BatchLinkRequest,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    enzymeml_dao: EnzymeMLDAO = Depends(),
) -> JSONResponse:
    """Link several spectrometer files to one document: all of them or none.

    Replies with the reference each file has in a v2 document.
    """
    await require_file_access(
        omex_id, user, datastore_dao, workspace_dao, require_edit=True
    )
    spec_ids = list(dict.fromkeys(item.spectrometer_file_id for item in body.links))
    for spec_id in spec_ids:
        await require_file_access(
            spec_id, user, datastore_dao, workspace_dao, require_edit=True
        )
    links = await datastore_dao.create_spectrometer_links(
        omex_id, [item.model_dump() for item in body.links]
    )
    if body.write_references:
        await _sync_data_file_references(
            spec_ids, omex_id, enzymeml_dao, user, present=True
        )
    return JSONResponse(
        {
            "created": len(links),
            "references": {str(i): data_file_reference(i) for i in spec_ids},
        }
    )


@router.delete("/files/spectrometer-link/{link_id}", status_code=204)
async def delete_spectrometer_link(
    link_id: UUID,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    enzymeml_dao: EnzymeMLDAO = Depends(),
) -> None:
    """Delete a spectrometer ↔ EnzymeML link."""
    link = await datastore_dao.get_spectrometer_link_by_id(link_id)
    if link is None:
        raise HTTPException(status_code=404, detail="Link not found")
    await require_file_access(
        link.spectrometer_file_id, user, datastore_dao, workspace_dao, require_edit=True
    )
    spec_id, omex_id = link.spectrometer_file_id, link.omex_file_id
    await datastore_dao.delete_spectrometer_link(link_id)
    await datastore_dao.session.commit()
    # Drop the data-file reference only when no other link to this file remains.
    remaining = await datastore_dao.get_spectrometer_links_for_spec(spec_id)
    if not any(other.omex_file_id == omex_id for other in remaining):
        await _sync_data_file_references(
            [spec_id], omex_id, enzymeml_dao, user, present=False
        )
    logger.info(f"Spectrometer link {link_id} deleted")
