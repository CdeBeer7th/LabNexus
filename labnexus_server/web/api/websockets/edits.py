"""Granular edits arriving over the collaborative-editing WebSocket.

The editor diffs each gesture into entity operations and sends them as one
frame; they go through the same data-access path as ``POST …/batch`` (payload
validation, reference checks, one revision per frame, per-entity history), so
there is a single write path whether the edit travels over the socket or REST.

Client → server frames::

    {"type": "ops", "client_seq": 7, "base_revision": 41,
     "operations": [{"op": "update", "entity_type": "vessel",
                     "entity_id": "v0", "payload": {...}}, ...]}

    {"type": "replace", "client_seq": 8, "base_revision": 42,
     "document": {...}}

``base_revision`` is the server revision the client's copy reflects. For
``ops`` it is checked per entity: only a later revision that touched one of
the same entities (or the same root-metadata field, or replaced the whole
document) refuses the frame, so collaborators editing different parts of a
document both land. ``replace`` — the fallback for changes a batch cannot
express — touches everything, so any later revision refuses it.

Server → sender replies::

    {"status": "ack", "client_seq": 7, "revision": 42, "modified": "...",
     "data": "<document JSON>" | absent}

    {"status": "rejected", "client_seq": 7, "reason": "conflict" | "invalid"
     | "not_found", "detail": ..., "conflicts": [...], "revision": 43,
     "data": "<document JSON>" | null}

An ack carries ``data`` only when the write did not land directly on
``base_revision`` (someone else's revision came in between), so the client
can merge the authoritative state instead of trusting its own copy. A
rejection always carries the current state for the same reason. Everyone else
on the document gets the usual ``update`` broadcast.
"""

from __future__ import annotations

import json
from dataclasses import dataclass
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from pydantic import ValidationError

from labnexus_server.db.dao.enzymeml_dao import (
    DanglingReferenceError,
    DocumentConflictError,
    EntityConflictError,
    EntityNotFoundError,
    EnzymeMLDAO,
)
from labnexus_server.web.api.rest.enzymeml_schema import BatchRequest
from labnexus_server.web.api.rest.enzymeml_validation import soft_validate
from labnexus_server.web.api.rest.enzymeml_views import normalise_operations


@dataclass
class EditResult:
    """What to send back to the editor, and whether to tell everyone else."""

    reply: dict[str, Any]
    #: New revision when the frame changed the document, else ``None``.
    changed_revision: int | None = None
    #: A rejection whose ``revision``/``data`` still need filling in from a
    #: *fresh* session (see :func:`fill_resync_state`).
    needs_resync_state: bool = False


def _int_or_none(value: Any) -> int | None:
    # bool is an int subclass; a stray `true` must not read as revision 1.
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _rejected(
    client_seq: int | None,
    reason: str,
    detail: Any,
    conflicts: list[str] | None = None,
) -> EditResult:
    # No reads here: the DAO may have raised holding the document row lock or
    # with half-applied changes in the session. The caller discards that
    # session and fills in the current state from a new one.
    return EditResult(
        reply={
            "status": "rejected",
            "client_seq": client_seq,
            "reason": reason,
            "detail": detail,
            "conflicts": conflicts or [],
            "revision": None,
            "data": None,
        },
        needs_resync_state=True,
    )


async def fill_resync_state(
    dao: EnzymeMLDAO, file_id: UUID, result: EditResult
) -> None:
    """Attach the current revision and document to a rejection."""
    result.reply["revision"] = await dao.get_revision(file_id)
    result.reply["data"] = await dao.get_cached_state_json(file_id)


async def apply_edit_frame(  # noqa: C901, PLR0911, PLR0912
    dao: EnzymeMLDAO,
    raw: str,
    *,
    file_id: UUID,
    user_id: UUID,
    user_label: str,
    workspace_id: UUID | None,
) -> EditResult:
    """Apply one client frame and build the reply for its sender."""
    try:
        frame = json.loads(raw)
    except json.JSONDecodeError:
        return EditResult({"status": "error", "message": "Frame is not valid JSON."})
    if not isinstance(frame, dict) or frame.get("type") not in ("ops", "replace"):
        return EditResult(
            {
                "status": "error",
                "message": "Unsupported frame; reload the page to update the editor.",
            }
        )

    client_seq = _int_or_none(frame.get("client_seq"))
    base_revision = _int_or_none(frame.get("base_revision"))
    revision_before = await dao.get_revision(file_id)

    try:
        if frame["type"] == "ops":
            operations = normalise_operations(
                BatchRequest.model_validate({"operations": frame.get("operations")})
            )
            if revision_before is None:
                # A file stored before the relational schema: decompose its
                # blob first, exactly as the REST endpoints do.
                await dao.backfill_from_blob(file_id, workspace_id=workspace_id)
                revision_before = await dao.get_revision(file_id)
            _, revision, modified = await dao.apply_operations(
                file_id,
                operations,
                user_id=user_id,
                user_label=user_label,
                base_revision=base_revision,
            )
        else:
            document = frame.get("document")
            if not isinstance(document, dict):
                return _rejected(client_seq, "invalid", "'document' must be an object.")
            # Structural problems are logged, never blocking (as on every
            # whole-document save); the editor surfaces them as warnings.
            soft_validate(document, context=f"WS replace file {file_id}")
            doc = await dao.replace_state(
                file_id,
                document,
                user_id=user_id,
                user_label=user_label,
                workspace_id=workspace_id,
                expected_revision=base_revision,
                summary=f"{user_label} edited (live)",
            )
            revision, modified = doc.revision, doc.modified
    except EntityConflictError as exc:
        return _rejected(client_seq, "conflict", str(exc), exc.conflicts)
    except DocumentConflictError as exc:
        return _rejected(client_seq, "conflict", str(exc))
    except DanglingReferenceError as exc:
        return _rejected(client_seq, "invalid", exc.problems)
    except EntityNotFoundError as exc:
        return _rejected(client_seq, "not_found", str(exc))
    except HTTPException as exc:
        return _rejected(client_seq, "invalid", exc.detail)
    except ValidationError as exc:
        return _rejected(
            client_seq,
            "invalid",
            exc.errors(include_url=False, include_context=False),
        )
    except ValueError as exc:
        return _rejected(client_seq, "invalid", str(exc))

    changed = revision != revision_before
    reply: dict[str, Any] = {
        "status": "ack",
        "client_seq": client_seq,
        "revision": revision,
        "modified": modified,
    }
    if base_revision is None or revision != base_revision + (1 if changed else 0):
        # Another revision landed between the client's copy and this write:
        # its copy is missing that change, so send the authoritative state.
        reply["data"] = await dao.get_cached_state_json(file_id)
    return EditResult(reply, revision if changed else None)
