"""Granular CRUD endpoints over relationally-stored EnzymeML documents.

These sit alongside the whole-document endpoints in ``views.py`` rather than
replacing them: import, conversion and export still deal in complete documents.
What changes is the *edit* path — a canvas edit now writes the one entity it
touched instead of re-uploading the entire document.

Every mutating endpoint accepts an optional ``If-Match``-style
``expected_revision``. When supplied it is enforced, turning concurrent edits
into a 409 the client can reconcile instead of a silent last-write-wins.
The batch endpoint also takes ``base_revision``, the per-entity form the
editor uses: only an intervening change to one of the *same* entities is a
409, so collaborators editing different parts of a document both land.

The live editor normally sends the same batches over its document WebSocket
(``websockets/edits.py``); these endpoints are its fallback while the socket
is down, and the interface for everything else.
"""

from typing import Any
from uuid import UUID

from fastapi import APIRouter, Body, Depends, HTTPException, Query
from pydantic import ValidationError

from labnexus_server.communication.websockets import get_connection_manager
from labnexus_server.db.dao.enzymeml_dao import (
    DanglingReferenceError,
    DocumentConflictError,
    EntityNotFoundError,
    EnzymeMLDAO,
)
from labnexus_server.db.dao.experiments_dao import DataStoreDAO
from labnexus_server.db.dao.workspace_dao import WorkSpaceDAO
from labnexus_server.db.enzymeml_mapping import ENTITY_SPECS, project_document
from labnexus_server.db.models.users import User, current_active_user
from labnexus_server.web.api.rest.access import require_file_access
from labnexus_server.web.api.rest.enzymeml_schema import (
    ENTITY_DTOS,
    BatchRequest,
    BatchResponse,
    ChangeEntryResponse,
    ChangeLogResponse,
    DocumentMetadataPatch,
    DocumentMetadataResponse,
    DocumentResponse,
    EntityListResponse,
    EntityResponse,
    RestoreResponse,
    RevisionResponse,
)
from labnexus_server.web.api.rest.enzymeml_validation import soft_validate

router = APIRouter()
manager = get_connection_manager()


def _valid_entity_type(entity_type: str) -> str:
    if entity_type not in ENTITY_SPECS:
        raise HTTPException(
            status_code=404,
            detail=(
                f"Unknown entity type '{entity_type}'. Expected one of: "
                f"{', '.join(sorted(ENTITY_SPECS))}."
            ),
        )
    return entity_type


def _validate_payload(entity_type: str, payload: dict[str, Any]) -> dict[str, Any]:
    """Validate against the entity's DTO, returning the payload to persist.

    The *original* payload is returned rather than the DTO dump: DTOs allow
    extra fields precisely so v1/v2 divergences survive, and re-serialising
    through the model would inject defaults for fields the caller never sent.
    """
    dto = ENTITY_DTOS.get(entity_type)
    if dto is None:
        return payload
    try:
        dto.model_validate(payload)
    except ValidationError as exc:
        # `include_context=False` matters: for errors raised by a custom
        # validator, Pydantic puts the original exception object in `ctx`, and
        # FastAPI cannot serialise that — the 422 would become a 500.
        raise HTTPException(
            status_code=422,
            detail=exc.errors(include_url=False, include_context=False),
        ) from exc
    return payload


async def _load_document_or_backfill(
    file_id: UUID, dao: EnzymeMLDAO, workspace_id: UUID | None
) -> None:
    """Ensure relational rows exist, building them from the blob on first use.

    Documents written before this schema existed only have the JSON blob. Rather
    than requiring a migration pass to have touched every row, the first
    granular request for such a file decomposes it on the spot.
    """
    if await dao.get_revision(file_id) is None:
        await dao.backfill_from_blob(file_id, workspace_id=workspace_id)


async def _require_access(
    file_id: UUID,
    user: User,
    datastore_dao: DataStoreDAO,
    workspace_dao: WorkSpaceDAO,
    *,
    require_edit: bool,
) -> UUID | None:
    row, _ = await require_file_access(
        file_id, user, datastore_dao, workspace_dao, require_edit=require_edit
    )
    return row.workspace_id


async def _broadcast(file_id: UUID, dao: EnzymeMLDAO, user: User) -> None:
    """Push the new document state to every open editor of this file.

    Granular writes still broadcast the whole document: the existing client
    contract is whole-document, and the derived cache makes it a single-row
    read rather than a re-projection.

    ``data`` is the *serialised* document. Every other broadcaster (the socket
    edit path, ``/update_omex_state``) sends a JSON string and the client
    parses it; sending the dict here made ``JSON.parse`` throw on the peer,
    so no granular edit — undo included — ever reached a collaborator live.

    Sent whenever anyone at all is viewing, not only when two people are:
    presence counts people, so the author's own second tab would otherwise
    never hear about the change. The author's current tab ignores it, since
    its revision is not newer than the one the response already gave it.
    """
    if await manager.count_viewers(file_id) < 1:
        return
    data = await dao.get_cached_state_json(file_id)
    if data is None:
        return
    await manager.broadcast(
        {
            "status": "update",
            "data": data,
            "user": str(user.id),
            "revision": await dao.get_revision(file_id),
        },
        file_id,
    )


# ── reads ───────────────────────────────────────────────────────────────────


@router.get("/enzymeml/{file_id}/document")
async def get_document(
    file_id: UUID,
    user: User = Depends(current_active_user),
    dao: EnzymeMLDAO = Depends(),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> DocumentResponse:
    """Return the whole document, assembled from its relational rows."""
    workspace_id = await _require_access(
        file_id, user, datastore_dao, workspace_dao, require_edit=False
    )
    await _load_document_or_backfill(file_id, dao, workspace_id)

    doc = await dao.get_document(file_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="No EnzymeML document for file.")

    return DocumentResponse(
        file_id=str(file_id),
        revision=doc.revision,
        source_version=doc.source_version,
        document=project_document(doc),
    )


@router.patch("/enzymeml/{file_id}/document")
async def update_document_metadata(
    file_id: UUID,
    payload: DocumentMetadataPatch,
    expected_revision: int | None = Query(default=None),
    user: User = Depends(current_active_user),
    dao: EnzymeMLDAO = Depends(),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> DocumentMetadataResponse:
    """Rename the document or edit its root-level metadata.

    Only the fields present in the body change (``null`` clears one). The
    server stamps ``modified`` itself, so it is not accepted here. Recorded
    as one revision, so it shows in the history and is undoable.
    """
    workspace_id = await _require_access(
        file_id, user, datastore_dao, workspace_dao, require_edit=True
    )
    await _load_document_or_backfill(file_id, dao, workspace_id)
    patch = payload.model_dump(exclude_unset=True)
    if not patch:
        raise HTTPException(status_code=422, detail="No document fields to update.")

    try:
        metadata, revision = await dao.update_document_metadata(
            file_id,
            patch,
            user_id=user.id,
            user_label=user.display_name,
            expected_revision=expected_revision,
        )
    except DocumentConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except EntityNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    doc = await dao.get_document(file_id)
    await _broadcast(file_id, dao, user)
    return DocumentMetadataResponse(
        file_id=str(file_id),
        revision=revision,
        source_version=doc.source_version if doc else "v2",
        metadata=metadata,
    )


@router.get("/enzymeml/{file_id}/revision")
async def get_revision(
    file_id: UUID,
    user: User = Depends(current_active_user),
    dao: EnzymeMLDAO = Depends(),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> RevisionResponse:
    """Cheap revision probe, for clients polling whether their copy is stale.

    Uploads store only the JSON blob; the relational rows are built lazily on
    the first granular request (``_load_document_or_backfill``). Until then the
    document has never been written, which is revision 0 — the same value a
    freshly built row starts at, so the first write (revision 1) still reads
    as newer. Answering 404 here made every 5 s poll of a just-imported file
    fail until someone edited it. No backfill: this is a polled read path.
    """
    await _require_access(
        file_id, user, datastore_dao, workspace_dao, require_edit=False
    )
    revision = await dao.get_revision(file_id)
    return RevisionResponse(file_id=str(file_id), revision=revision or 0)


@router.get("/enzymeml/{file_id}/entities/{entity_type}")
async def list_entities(
    file_id: UUID,
    entity_type: str,
    parent_id: str | None = Query(default=None),
    user: User = Depends(current_active_user),
    dao: EnzymeMLDAO = Depends(),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> EntityListResponse:
    """List one collection without transferring the rest of the document."""
    entity_type = _valid_entity_type(entity_type)
    workspace_id = await _require_access(
        file_id, user, datastore_dao, workspace_dao, require_edit=False
    )
    await _load_document_or_backfill(file_id, dao, workspace_id)

    doc = await dao.get_document(file_id)
    if doc is None:
        raise HTTPException(status_code=404, detail="No EnzymeML document for file.")

    spec = ENTITY_SPECS[entity_type]
    try:
        rows = dao.list_entities(doc, entity_type, parent_id)
    except EntityNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return EntityListResponse(
        entity_type=entity_type,
        revision=doc.revision,
        entities=[spec.render(r) for r in rows],
    )


# ── writes ──────────────────────────────────────────────────────────────────


@router.post("/enzymeml/{file_id}/entities/{entity_type}", status_code=201)
async def create_entity(
    file_id: UUID,
    entity_type: str,
    payload: dict[str, Any] = Body(...),
    parent_id: str | None = Query(default=None),
    expected_revision: int | None = Query(default=None),
    user: User = Depends(current_active_user),
    dao: EnzymeMLDAO = Depends(),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> EntityResponse:
    entity_type = _valid_entity_type(entity_type)
    workspace_id = await _require_access(
        file_id, user, datastore_dao, workspace_dao, require_edit=True
    )
    await _load_document_or_backfill(file_id, dao, workspace_id)
    payload = _validate_payload(entity_type, payload)

    try:
        entity, revision = await dao.create_entity(
            file_id,
            entity_type,
            payload,
            parent_eml_id=parent_id,
            user_id=user.id,
            user_label=user.display_name,
            expected_revision=expected_revision,
        )
    except DocumentConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except DanglingReferenceError as exc:
        raise HTTPException(status_code=422, detail=exc.problems) from exc
    except EntityNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    await _broadcast(file_id, dao, user)
    return EntityResponse(
        entity_type=entity_type,
        entity_id=entity.get("id") or entity.get("species_id"),
        revision=revision,
        entity=entity,
    )


@router.patch("/enzymeml/{file_id}/entities/{entity_type}/{entity_id}")
async def update_entity(
    file_id: UUID,
    entity_type: str,
    entity_id: str,
    payload: dict[str, Any] = Body(...),
    parent_id: str | None = Query(default=None),
    expected_revision: int | None = Query(default=None),
    user: User = Depends(current_active_user),
    dao: EnzymeMLDAO = Depends(),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> EntityResponse:
    entity_type = _valid_entity_type(entity_type)
    workspace_id = await _require_access(
        file_id, user, datastore_dao, workspace_dao, require_edit=True
    )
    await _load_document_or_backfill(file_id, dao, workspace_id)
    payload = _validate_payload(entity_type, payload)

    try:
        entity, revision = await dao.update_entity(
            file_id,
            entity_type,
            entity_id,
            payload,
            parent_eml_id=parent_id,
            user_id=user.id,
            user_label=user.display_name,
            expected_revision=expected_revision,
        )
    except DocumentConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except DanglingReferenceError as exc:
        raise HTTPException(status_code=422, detail=exc.problems) from exc
    except EntityNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    await _broadcast(file_id, dao, user)
    return EntityResponse(
        entity_type=entity_type,
        entity_id=entity_id,
        revision=revision,
        entity=entity,
    )


@router.delete("/enzymeml/{file_id}/entities/{entity_type}/{entity_id}")
async def delete_entity(
    file_id: UUID,
    entity_type: str,
    entity_id: str,
    parent_id: str | None = Query(default=None),
    expected_revision: int | None = Query(default=None),
    user: User = Depends(current_active_user),
    dao: EnzymeMLDAO = Depends(),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> EntityResponse:
    entity_type = _valid_entity_type(entity_type)
    workspace_id = await _require_access(
        file_id, user, datastore_dao, workspace_dao, require_edit=True
    )
    await _load_document_or_backfill(file_id, dao, workspace_id)

    try:
        revision = await dao.delete_entity(
            file_id,
            entity_type,
            entity_id,
            parent_eml_id=parent_id,
            user_id=user.id,
            user_label=user.display_name,
            expected_revision=expected_revision,
        )
    except DocumentConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except EntityNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    await _broadcast(file_id, dao, user)
    return EntityResponse(
        entity_type=entity_type, entity_id=entity_id, revision=revision, entity=None
    )


def normalise_operations(body: BatchRequest) -> list[dict[str, Any]]:
    """Validate a batch's operations and return them in DAO form.

    Shared by the REST batch endpoint and the WebSocket edit path so both
    accept exactly the same operations. Raises ``HTTPException(422)``.
    """
    operations: list[dict[str, Any]] = []
    for op in body.operations:
        payload = op.payload or {}
        if op.entity_type == "document":
            if op.op != "update":
                raise HTTPException(
                    status_code=422, detail="Document metadata only supports 'update'."
                )
            try:
                payload = DocumentMetadataPatch.model_validate(payload).model_dump(
                    exclude_unset=True
                )
            except ValidationError as exc:
                raise HTTPException(
                    status_code=422,
                    detail=exc.errors(include_url=False, include_context=False),
                ) from exc
        else:
            _valid_entity_type(op.entity_type)
            if op.op != "delete":
                payload = _validate_payload(op.entity_type, payload)
        operations.append(
            {
                "op": op.op,
                "entity_type": op.entity_type,
                "entity_id": op.entity_id,
                "parent_id": op.parent_id,
                "payload": payload,
            }
        )
    return operations


@router.post("/enzymeml/{file_id}/batch")
async def apply_batch(
    file_id: UUID,
    body: BatchRequest,
    expected_revision: int | None = Query(default=None),
    base_revision: int | None = Query(default=None),
    user: User = Depends(current_active_user),
    dao: EnzymeMLDAO = Depends(),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> BatchResponse:
    """Apply several entity operations atomically as one revision.

    The diff of one canvas gesture arrives as a batch, lands under a single
    revision (so *undo* reverts the gesture as a whole) and produces one
    broadcast instead of one per entity. A rejected operation rolls the
    whole batch back. ``base_revision`` refuses the batch (409) only if an
    intervening revision changed one of the same entities.
    """
    workspace_id = await _require_access(
        file_id, user, datastore_dao, workspace_dao, require_edit=True
    )
    await _load_document_or_backfill(file_id, dao, workspace_id)
    operations = normalise_operations(body)

    try:
        _, revision, modified = await dao.apply_operations(
            file_id,
            operations,
            user_id=user.id,
            user_label=user.display_name,
            expected_revision=expected_revision,
            base_revision=base_revision,
        )
    except DocumentConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except DanglingReferenceError as exc:
        raise HTTPException(status_code=422, detail=exc.problems) from exc
    except EntityNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

    await _broadcast(file_id, dao, user)
    return BatchResponse(
        file_id=str(file_id),
        revision=revision,
        modified=modified,
        applied=len(operations),
    )


@router.put("/enzymeml/{file_id}/document")
async def replace_document(
    file_id: UUID,
    document: dict[str, Any] = Body(...),
    base_revision: int | None = Query(default=None),
    user: User = Depends(current_active_user),
    dao: EnzymeMLDAO = Depends(),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> BatchResponse:
    """Replace the whole document: the editor's fallback for unbatchable edits.

    Used for what a batch cannot express (v2 creators carry no id; very large
    changes).

    A whole-document write touches every entity, so ``base_revision`` is
    enforced strictly here: any intervening revision is a 409.
    """
    workspace_id = await _require_access(
        file_id, user, datastore_dao, workspace_dao, require_edit=True
    )
    soft_validate(document, context=f"PUT enzymeml document {file_id}")
    try:
        doc = await dao.replace_state(
            file_id,
            document,
            user_id=user.id,
            user_label=user.display_name,
            workspace_id=workspace_id,
            expected_revision=base_revision,
            summary="Saved document",
        )
    except DocumentConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    revision, modified = doc.revision, doc.modified
    await _broadcast(file_id, dao, user)
    return BatchResponse(
        file_id=str(file_id), revision=revision, modified=modified, applied=1
    )


# ── history ─────────────────────────────────────────────────────────────────


@router.get("/enzymeml/{file_id}/changes")
async def list_changes(
    file_id: UUID,
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    user: User = Depends(current_active_user),
    dao: EnzymeMLDAO = Depends(),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> ChangeLogResponse:
    """Paged edit history, newest first."""
    workspace_id = await _require_access(
        file_id, user, datastore_dao, workspace_dao, require_edit=False
    )
    # A file stored before the relational schema only has the JSON blob; the
    # canvas loads it through the whole-document endpoint, so this may be the
    # first granular request it ever sees.
    await _load_document_or_backfill(file_id, dao, workspace_id)
    doc = await dao.get_document(file_id, with_children=False)
    if doc is None:
        raise HTTPException(status_code=404, detail="No EnzymeML document for file.")

    entries = await dao.list_changes(file_id, limit=limit, offset=offset)
    total = await dao.count_changes(file_id)
    return ChangeLogResponse(
        file_id=str(file_id),
        revision=doc.revision,
        can_undo=await dao.can_undo(doc),
        total=total,
        entries=[
            ChangeEntryResponse(
                id=str(e.id),
                revision=e.revision,
                seq=e.seq,
                operation=e.operation,
                entity_type=e.entity_type,
                entity_id=e.entity_eml_id,
                parent_id=e.parent_eml_id,
                summary=e.summary,
                user_id=str(e.user_id) if e.user_id else None,
                user_label=e.user_label,
                reverts_revision=e.reverts_revision,
                created_at=e.created_at.isoformat(),
            )
            for e in entries
        ],
    )


@router.post("/enzymeml/{file_id}/undo")
async def undo(
    file_id: UUID,
    user: User = Depends(current_active_user),
    dao: EnzymeMLDAO = Depends(),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> RestoreResponse:
    """Revert the most recent revision.

    The revert is recorded as a new revision, so the document ends up at
    ``old + 1`` while its *content* is that of ``old - 1``.
    """
    workspace_id = await _require_access(
        file_id, user, datastore_dao, workspace_dao, require_edit=True
    )
    await _load_document_or_backfill(file_id, dao, workspace_id)
    try:
        document, revision = await dao.undo(
            file_id, user_id=user.id, user_label=user.display_name
        )
    except EntityNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc

    await _broadcast(file_id, dao, user)
    return RestoreResponse(
        file_id=str(file_id),
        revision=revision,
        restored_to=revision - 2,
        document=document,
    )


@router.post("/enzymeml/{file_id}/restore/{target_revision}")
async def restore(
    file_id: UUID,
    target_revision: int,
    user: User = Depends(current_active_user),
    dao: EnzymeMLDAO = Depends(),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> RestoreResponse:
    """Roll the document back to an earlier revision.

    Recorded as a new revision rather than a history rewrite, so the restore
    itself can be undone.
    """
    workspace_id = await _require_access(
        file_id, user, datastore_dao, workspace_dao, require_edit=True
    )
    await _load_document_or_backfill(file_id, dao, workspace_id)
    try:
        document, revision = await dao.restore(
            file_id, target_revision, user_id=user.id, user_label=user.display_name
        )
    except EntityNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    await _broadcast(file_id, dao, user)
    return RestoreResponse(
        file_id=str(file_id),
        revision=revision,
        restored_to=target_revision,
        document=document,
    )
