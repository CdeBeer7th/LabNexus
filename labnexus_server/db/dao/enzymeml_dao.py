"""Data access for relationally-stored EnzymeML documents.

The relational tables are the source of truth. ``FileDataStoreModel.
updated_annotation_state`` is kept in sync as a *derived* cache so that the
dominant read — "give me the whole document" — stays a single-row fetch, while
granular writes only touch the rows they actually change.

Every mutation bumps ``EnzymeMLDocumentModel.revision`` once and appends one
changelog row per affected entity, carrying that entity's ``before`` and
``after`` state. Undo and restore both replay those rows backwards through the
same granular primitives used to apply them in the first place.
"""

import json
from datetime import UTC, datetime
from typing import Any
from uuid import UUID, uuid4

from fastapi import Depends
from sqlalchemy import delete, func, select, update
from sqlalchemy import inspect as sa_inspect
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from labnexus_server.db.dependencies import get_db_session
from labnexus_server.db.enzymeml_mapping import (
    ENTITY_SPECS,
    SPECIES_TYPES,
    STRENDA_KEY,
    detect_version,
    document_strenda,
    entity_spec,
    ingest_document,
    key_field,
    natural_key,
    project_document,
    set_document_strenda,
)
from labnexus_server.db.models.enzymeml_models import (
    EnzymeMLChangeLog,
    EnzymeMLDocumentModel,
    EnzymeMLEquation,
    EnzymeMLMeasurement,
    EnzymeMLMeasurementData,
    EnzymeMLReaction,
    EnzymeMLSpecies,
)
from labnexus_server.db.models.file_meta_models import FileDataStoreModel

# Position is not part of an entity's public JSON, but undoing a delete has to
# put the row back where it was. It rides along inside the changelog payload
# under this key and is stripped before the payload is handed to a builder.
_POSITION_KEY = "__position"

# Root-level fields a caller may set through ``update_document_metadata``.
# ``modified`` is not among them: it is stamped by the server on every write.
DOCUMENT_METADATA_FIELDS: tuple[str, ...] = (
    "name",
    "version",
    "description",
    "created",
    "pubmedid",
    "doi",
    "url",
    "references",
    # LabNexus-only STRENDA provenance; see enzymeml_mapping.STRENDA_KEY.
    STRENDA_KEY,
)


def _now_iso() -> str:
    """ISO 8601 timestamp in UTC, second precision — the EnzymeML convention."""
    return datetime.now(UTC).isoformat(timespec="seconds")


def _clean_references(value: Any) -> list[str]:
    """Trimmed, non-empty, de-duplicated reference strings in their given order."""
    out: list[str] = []
    for ref in value or []:
        text = str(ref).strip()
        if text and text not in out:
            out.append(text)
    return out


def _apply_metadata_field(doc: "EnzymeMLDocumentModel", field: str, value: Any) -> bool:
    """Set one root field; return whether it actually changed."""
    if field == STRENDA_KEY:
        return set_document_strenda(doc, value)
    if field == "references":
        refs = _clean_references(value)
        if list(doc.doc_references or []) == refs:
            return False
        doc.doc_references = refs
        return True
    if isinstance(value, str):
        value = value.strip() or None
    if getattr(doc, field) == value:
        return False
    setattr(doc, field, value)
    return True


def _stamp_modified(doc: "EnzymeMLDocumentModel") -> None:
    """Record that the document changed: ``modified`` now, ``created`` if unset."""
    now = _now_iso()
    doc.modified = now
    if not doc.created:
        doc.created = now


def _overwrite_row(target: Any, source: Any) -> None:
    """Copy ``source``'s state onto ``target``, keeping ``target``'s identity.

    Updating in place rather than swapping the row out matters for two reasons:
    a delete+insert pair inside one transaction trips the ``(document_id,
    eml_id)`` unique constraints before the delete is flushed, and an UPDATE is
    cheaper than a round trip through both.

    Primary and foreign keys are left alone — they anchor the row to its parent.
    Owned child collections (identified by their delete-orphan cascade) are
    replaced wholesale; back-references to parents are not touched.

    Children are detached from ``source`` before being handed to ``target``.
    Moving them across directly leaves each child's back-reference pointing at
    ``source`` for as long as it sits in both collections, and ``source`` is a
    transient row that exists only to carry the new state. SQLAlchemy then
    follows that back-reference on flush and tries to INSERT the transient
    parent as a real row — which fails on ``document_id`` being null, since
    nothing ever attached it to a document. Clearing the source collection first
    breaks that link while both objects are still transient, so only the values
    move across.

    This only bites entities that own child collections — measurements
    (species_data), reactions (elements), equations (variables) and complexes
    (participants). Entities without children were unaffected, which is why the
    breakage stayed hidden.
    """
    mapper = sa_inspect(type(target))
    skip = {"id"} | {c.key for c in mapper.columns if c.foreign_keys}
    for attr in mapper.column_attrs:
        if attr.key not in skip:
            setattr(target, attr.key, getattr(source, attr.key))
    for rel in mapper.relationships:
        if rel.cascade.delete_orphan:
            children = list(getattr(source, rel.key))
            setattr(source, rel.key, [])
            setattr(target, rel.key, children)


class DocumentConflictError(RuntimeError):
    """Raised when a write targets a revision that is no longer current."""

    def __init__(self, expected: int, actual: int) -> None:
        super().__init__(
            f"Document was modified concurrently (expected revision {expected}, "
            f"found {actual})."
        )
        self.expected = expected
        self.actual = actual


class EntityConflictError(DocumentConflictError):
    """Raised when a write was built on a stale view of the entities it touches.

    Unlike :class:`DocumentConflictError`, which refuses a write whenever the
    document has moved on at all, this is raised only when a revision after
    the writer's ``base_revision`` changed one of the *same* entities (or the
    same root-metadata field, or replaced the whole document). Concurrent edits
    to different entities therefore both land; an edit made against an
    outdated copy of an entity is refused instead of overwriting the newer one.
    """

    def __init__(self, base: int, actual: int, conflicts: list[str]) -> None:
        super().__init__(base, actual)
        self.conflicts = conflicts
        self.args = (
            f"Changed by someone else since revision {base}: {', '.join(conflicts)}.",
        )


# Changelog operations that rewrite the whole document, so every entity in it
# counts as changed for the purpose of the stale-entity check. Not "import": it
# only decomposes the stored document, unchanged, the first time it is needed.
# A client that opened the file before that holds revision 0 of the same content.
WHOLE_DOCUMENT_OPERATIONS = frozenset({"replace", "restore"})


class EntityNotFoundError(LookupError):
    """Raised when a granular operation addresses a non-existent entity."""


class DanglingReferenceError(ValueError):
    """Raised when a payload points at ids that do not exist in the document."""

    def __init__(self, problems: list[str]) -> None:
        super().__init__("; ".join(problems))
        self.problems = problems


def _load_options() -> list[Any]:
    """Eager-load the whole document graph.

    One ``selectinload`` per collection: each becomes a single additional
    ``SELECT ... WHERE parent_id IN (...)``, so a full document load is a fixed
    number of queries regardless of document size — as opposed to the N+1 that
    lazy loading would produce (and which async SQLAlchemy raises on anyway).
    """
    reactions = selectinload(EnzymeMLDocumentModel.reactions)
    measurements = selectinload(EnzymeMLDocumentModel.measurements)
    return [
        selectinload(EnzymeMLDocumentModel.creators),
        selectinload(EnzymeMLDocumentModel.vessels),
        selectinload(EnzymeMLDocumentModel.species).selectinload(
            EnzymeMLSpecies.participants
        ),
        reactions.selectinload(EnzymeMLReaction.elements),
        reactions.selectinload(EnzymeMLReaction.kinetic_law).selectinload(
            EnzymeMLEquation.variables
        ),
        reactions.selectinload(EnzymeMLReaction.parameters),
        selectinload(EnzymeMLDocumentModel.equations).selectinload(
            EnzymeMLEquation.variables
        ),
        selectinload(EnzymeMLDocumentModel.parameters),
        measurements.selectinload(EnzymeMLMeasurement.species_data).selectinload(
            EnzymeMLMeasurementData.replicates
        ),
    ]


class EnzymeMLDAO:
    """Granular CRUD over relationally-stored EnzymeML documents."""

    def __init__(self, session: AsyncSession = Depends(get_db_session)) -> None:
        self.session = session

    # ── loading ─────────────────────────────────────────────────────────────

    async def get_document(
        self,
        file_id: UUID,
        *,
        with_children: bool = True,
        for_update: bool = False,
    ) -> EnzymeMLDocumentModel | None:
        """Load a document; ``for_update`` locks its row for the transaction.

        Every write path loads with ``for_update``. The lock serialises writers
        to one document (two requests can otherwise both read revision *n* and
        both write *n + 1*), and is what makes the stale-entity check sound: no
        other write can land between reading the changelog and committing.
        ``populate_existing`` makes the locked read refresh any copy already in
        the session instead of trusting it.
        """
        query = select(EnzymeMLDocumentModel).where(
            EnzymeMLDocumentModel.file_id == file_id
        )
        if with_children:
            query = query.options(*_load_options())
        if for_update:
            query = query.with_for_update(of=EnzymeMLDocumentModel).execution_options(
                populate_existing=True
            )
        result = await self.session.execute(query)
        return result.scalars().unique().one_or_none()

    async def get_revision(self, file_id: UUID) -> int | None:
        """Cheap revision probe that avoids loading the document graph."""
        result = await self.session.execute(
            select(EnzymeMLDocumentModel.revision).where(
                EnzymeMLDocumentModel.file_id == file_id
            )
        )
        return result.scalar_one_or_none()

    async def get_cached_state_json(self, file_id: UUID) -> str | None:
        """The derived whole-document cache, as the JSON string it is stored as.

        A single-row, single-column fetch: broadcasts and resync replies send
        this verbatim (peers ``JSON.parse`` it) instead of re-projecting the
        document from its rows.
        """
        result = await self.session.execute(
            select(FileDataStoreModel.updated_annotation_state).where(
                FileDataStoreModel.id == file_id
            )
        )
        return result.scalar_one_or_none()

    async def get_state(self, file_id: UUID) -> dict[str, Any] | None:
        """Project the whole document from its rows."""
        doc = await self.get_document(file_id)
        return None if doc is None else project_document(doc)

    def list_entities(
        self,
        doc: EnzymeMLDocumentModel,
        entity_type: str,
        parent_eml_id: str | None = None,
    ) -> list[Any]:
        """Rows of one entity type, narrowed by species kind where relevant."""
        rows = self._collection(doc, entity_spec(entity_type), parent_eml_id)
        if entity_type in SPECIES_TYPES:
            return [r for r in rows if r.species_type == entity_type]
        return list(rows)

    # ── whole-document write ────────────────────────────────────────────────

    async def replace_state(
        self,
        file_id: UUID,
        state: dict[str, Any],
        *,
        user_id: UUID | None = None,
        user_label: str | None = None,
        workspace_id: UUID | None = None,
        expected_revision: int | None = None,
        summary: str | None = None,
        operation: str = "replace",
        record: bool = True,
    ) -> EnzymeMLDocumentModel:
        """Replace the entire document, creating it on first write.

        Kept for whole-document paths (import, conversion, the legacy
        ``/update_omex_state`` endpoint and WebSocket edits) that hand over a
        complete document rather than a single entity.
        """
        doc = await self.get_document(file_id, for_update=True)
        before = project_document(doc) if doc is not None else None

        if doc is None:
            # Assign the primary key up front: changelog rows reference it, and
            # the column default would otherwise only materialise on flush.
            doc = EnzymeMLDocumentModel(
                id=uuid4(),
                file_id=file_id,
                workspace_id=workspace_id,
                revision=0,
            )
            self.session.add(doc)
        elif expected_revision is not None and doc.revision != expected_revision:
            raise DocumentConflictError(expected_revision, doc.revision)

        if workspace_id is not None:
            doc.workspace_id = workspace_id

        # Ingest before the first flush: assigning a collection on an already-
        # persistent row would lazy-load the old contents to diff against, which
        # async SQLAlchemy cannot do outside a greenlet.
        ingest_document(doc, state, source_version=detect_version(state))
        if operation != "import":
            _stamp_modified(doc)
        doc.revision += 1

        # Changelog rows hold a bare FK to the document with no ORM
        # relationship, so the unit of work has no dependency edge to order the
        # two inserts. Flush the document first so the FK target exists.
        await self.session.flush()

        if record:
            self._record(
                doc,
                operation=operation,
                entity_type="document",
                entity_eml_id=None,
                before=before,
                after=state,
                user_id=user_id,
                user_label=user_label,
                summary=summary or "Replaced document",
                seq=0,
            )

        await self.session.flush()
        await self._sync_cache(doc)
        await self.session.commit()
        return doc

    # ── granular entity CRUD ────────────────────────────────────────────────

    async def create_entity(
        self,
        file_id: UUID,
        entity_type: str,
        payload: dict[str, Any],
        *,
        parent_eml_id: str | None = None,
        user_id: UUID | None = None,
        user_label: str | None = None,
        expected_revision: int | None = None,
    ) -> tuple[dict[str, Any], int]:
        """Append one entity. Returns its rendered form and the new revision."""
        doc = await self._require_document(file_id, expected_revision)
        async with self.session.begin_nested():
            doc.revision += 1
            rendered = self._create_in(
                doc,
                entity_type,
                payload,
                parent_eml_id=parent_eml_id,
                user_id=user_id,
                user_label=user_label,
                seq=0,
            )
        await self._finish(doc)
        return rendered, doc.revision

    async def update_entity(
        self,
        file_id: UUID,
        entity_type: str,
        eml_id: str,
        payload: dict[str, Any],
        *,
        parent_eml_id: str | None = None,
        user_id: UUID | None = None,
        user_label: str | None = None,
        expected_revision: int | None = None,
    ) -> tuple[dict[str, Any], int]:
        """Replace one entity in place, preserving its position."""
        doc = await self._require_document(file_id, expected_revision)
        async with self.session.begin_nested():
            doc.revision += 1
            rendered = self._update_in(
                doc,
                entity_type,
                eml_id,
                payload,
                parent_eml_id=parent_eml_id,
                user_id=user_id,
                user_label=user_label,
                seq=0,
            )
        await self._finish(doc)
        return rendered, doc.revision

    async def delete_entity(
        self,
        file_id: UUID,
        entity_type: str,
        eml_id: str,
        *,
        parent_eml_id: str | None = None,
        user_id: UUID | None = None,
        user_label: str | None = None,
        expected_revision: int | None = None,
    ) -> int:
        doc = await self._require_document(file_id, expected_revision)
        async with self.session.begin_nested():
            doc.revision += 1
            self._delete_in(
                doc,
                entity_type,
                eml_id,
                parent_eml_id=parent_eml_id,
                user_id=user_id,
                user_label=user_label,
                seq=0,
            )
        await self._finish(doc)
        return doc.revision

    async def apply_operations(
        self,
        file_id: UUID,
        operations: list[dict[str, Any]],
        *,
        user_id: UUID | None = None,
        user_label: str | None = None,
        expected_revision: int | None = None,
        base_revision: int | None = None,
    ) -> tuple[list[dict[str, Any] | None], int, str | None]:
        """Apply several entity operations as *one* revision.

        A single gesture on the canvas often touches more than one entity —
        saving an equation also creates the parameters it introduces. Landing
        those under one revision, ordered by ``seq``, means the history shows
        one change and ``undo`` reverts the whole gesture rather than its last
        fragment. It is also one flush, one cache refresh and one commit
        instead of one of each per entity.

        All-or-nothing: if any operation is rejected the session is rolled back
        and nothing is recorded.

        Each operation is a dict with ``op`` (``create``/``update``/``delete``),
        ``entity_type`` (an entity type, or ``"document"`` for root metadata)
        and optionally ``entity_id``, ``parent_id`` and ``payload``. Returns the
        rendered entity per operation (``None`` for deletes and no-ops), the new
        revision and the stamped ``modified`` value.

        ``expected_revision`` is whole-document optimistic concurrency: any
        intervening write refuses the batch. ``base_revision`` is the per-entity
        form the editor uses: the batch is refused only if a revision after it
        touched one of the same entities (see :class:`EntityConflictError`).
        """
        doc = await self._require_document(file_id, expected_revision)
        if base_revision is not None:
            if base_revision > doc.revision:
                raise DocumentConflictError(base_revision, doc.revision)
            conflicts = await self._stale_targets(doc, base_revision, operations)
            if conflicts:
                raise EntityConflictError(base_revision, doc.revision, conflicts)
        if not operations:
            return [], doc.revision, doc.modified

        results: list[dict[str, Any] | None] = []
        recorded = 0
        async with self.session.begin_nested():
            doc.revision += 1
            for op in operations:
                rendered, did_record = self._apply_one(
                    doc, op, user_id=user_id, user_label=user_label, seq=recorded
                )
                results.append(rendered)
                recorded += 1 if did_record else 0

        if recorded == 0:
            # Every operation was a no-op (e.g. a metadata patch that changed
            # nothing): no changelog rows, so no revision either.
            doc.revision -= 1
            return results, doc.revision, doc.modified

        await self._finish(doc)
        return results, doc.revision, doc.modified

    async def _stale_targets(
        self,
        doc: EnzymeMLDocumentModel,
        base_revision: int,
        operations: list[dict[str, Any]],
    ) -> list[str]:
        """Entities in ``operations`` that changed after ``base_revision``.

        Read from the changelog, which already records the type and natural key
        of every entity each revision touched, so the check costs one indexed
        query (plus one per root-metadata field being written) and needs no
        copy of the client's baseline. Called with the document row locked.
        """
        if base_revision >= doc.revision:
            return []
        log = EnzymeMLChangeLog
        rows = (
            await self.session.execute(
                select(
                    log.operation, log.entity_type, log.entity_eml_id, log.parent_eml_id
                ).where(log.document_id == doc.id, log.revision > base_revision)
            )
        ).all()
        if any(
            r.entity_type == "document" and r.operation in WHOLE_DOCUMENT_OPERATIONS
            for r in rows
        ):
            return [
                f"whole document (replaced or restored after revision {base_revision})"
            ]

        touched = {
            (r.entity_type, r.entity_eml_id)
            for r in rows
            if r.entity_type != "document"
        }
        # A measurement update rewrites its per-species data wholesale, so a
        # change to one of those children conflicts with it, and vice versa.
        measurements_with_changed_data = {
            r.parent_eml_id
            for r in rows
            if r.entity_type == "measurement_data" and r.parent_eml_id
        }
        metadata_written = any(
            r.entity_type == "document" and r.operation == "update" for r in rows
        )

        conflicts: list[str] = []
        for op in operations:
            entity_type = str(op.get("entity_type") or "")
            payload = op.get("payload") or {}
            if entity_type == "document":
                if metadata_written:
                    conflicts.extend(
                        f"document.{field}"
                        for field in await self._metadata_changed_since(
                            doc, base_revision, sorted(payload)
                        )
                    )
                continue
            entity_id = op.get("entity_id")
            if entity_id is None and entity_type in ENTITY_SPECS:
                entity_id = payload.get(key_field(entity_type))
            if entity_id is None:
                continue
            entity_id = str(entity_id)
            parent_id = op.get("parent_id")
            if (
                (entity_type, entity_id) in touched
                or (
                    entity_type == "measurement"
                    and entity_id in measurements_with_changed_data
                )
                or (
                    entity_type == "measurement_data"
                    and ("measurement", parent_id) in touched
                )
            ):
                conflicts.append(f"{entity_type} {entity_id}")
        return conflicts

    async def _metadata_changed_since(
        self, doc: EnzymeMLDocumentModel, base_revision: int, fields: list[str]
    ) -> list[str]:
        """Root-metadata fields some revision after ``base_revision`` changed.

        Metadata patches are recorded as whole-document before/after snapshots;
        comparing the one field inside PostgreSQL avoids pulling those
        snapshots over the wire.
        """
        log = EnzymeMLChangeLog
        changed: list[str] = []
        for field in fields:
            hit = await self.session.execute(
                select(log.id)
                .where(
                    log.document_id == doc.id,
                    log.revision > base_revision,
                    log.entity_type == "document",
                    log.operation == "update",
                    log.before[field].is_distinct_from(log.after[field]),
                )
                .limit(1)
            )
            if hit.first() is not None:
                changed.append(field)
        return changed

    def _apply_one(
        self,
        doc: EnzymeMLDocumentModel,
        op: dict[str, Any],
        *,
        user_id: UUID | None,
        user_label: str | None,
        seq: int,
    ) -> tuple[dict[str, Any] | None, bool]:
        """Dispatch one batch operation; returns (rendered, recorded?)."""
        kind = op.get("op")
        entity_type = str(op.get("entity_type") or "")
        payload = op.get("payload") or {}
        parent_eml_id = op.get("parent_id")
        common: dict[str, Any] = {
            "parent_eml_id": parent_eml_id,
            "user_id": user_id,
            "user_label": user_label,
            "seq": seq,
        }

        if entity_type == "document":
            if kind != "update":
                raise ValueError("Document metadata only supports 'update'.")
            changed = self._patch_metadata_in(
                doc,
                payload,
                user_id=user_id,
                user_label=user_label,
                summary=None,
                seq=seq,
            )
            return (self.document_metadata(doc) if changed else None), bool(changed)

        if kind == "create":
            return self._create_in(doc, entity_type, payload, **common), True

        if kind not in ("update", "delete"):
            raise ValueError(f"Unknown operation '{kind}'.")
        entity_id = op.get("entity_id")
        if not entity_id:
            raise ValueError(f"'{kind}' requires an entity_id.")
        if kind == "update":
            return self._update_in(
                doc, entity_type, str(entity_id), payload, **common
            ), True
        self._delete_in(doc, entity_type, str(entity_id), **common)
        return None, True

    # ── in-memory primitives ────────────────────────────────────────────────
    #
    # Each mutates the loaded graph and appends its changelog row under the
    # document's *current* revision (the caller has already bumped it) but does
    # not flush or commit, so one revision can hold several of them.
    #
    # Callers wrap them in ``session.begin_nested()``: a rejected operation
    # rolls the SAVEPOINT back, which also expires the half-applied in-memory
    # changes, without touching the enclosing transaction (the request's — or,
    # under test, the fixture's).

    async def _finish(self, doc: EnzymeMLDocumentModel) -> None:
        """Stamp, flush, refresh the cached blob and commit one revision."""
        _stamp_modified(doc)
        await self.session.flush()
        await self._sync_cache(doc)
        await self.session.commit()

    def _create_in(
        self,
        doc: EnzymeMLDocumentModel,
        entity_type: str,
        payload: dict[str, Any],
        *,
        parent_eml_id: str | None,
        user_id: UUID | None,
        user_label: str | None,
        seq: int,
    ) -> dict[str, Any]:
        spec = entity_spec(entity_type)
        collection = self._collection(doc, spec, parent_eml_id)
        self._reject_bad_references(doc, entity_type, payload)

        key = payload.get(key_field(entity_type))
        if (
            key is not None
            and self._find(collection, entity_type, str(key)) is not None
        ):
            raise ValueError(f"{entity_type} '{key}' already exists in this document.")

        row = spec.build(payload, len(collection))
        collection.append(row)
        # Species of every kind share one collection, so a newly built row needs
        # its discriminator set explicitly rather than inferred from the list.
        if entity_type in SPECIES_TYPES:
            row.species_type = entity_type

        rendered = spec.render(row)
        eml_id = natural_key(entity_type, row)
        self._record(
            doc,
            operation="create",
            entity_type=entity_type,
            entity_eml_id=eml_id,
            parent_eml_id=parent_eml_id,
            before=None,
            after={**rendered, _POSITION_KEY: row.position},
            user_id=user_id,
            user_label=user_label,
            summary=f"Added {entity_type} {eml_id or ''}".strip(),
            seq=seq,
        )
        return rendered

    def _update_in(
        self,
        doc: EnzymeMLDocumentModel,
        entity_type: str,
        eml_id: str,
        payload: dict[str, Any],
        *,
        parent_eml_id: str | None,
        user_id: UUID | None,
        user_label: str | None,
        seq: int,
    ) -> dict[str, Any]:
        spec = entity_spec(entity_type)
        collection = self._collection(doc, spec, parent_eml_id)

        self._reject_bad_references(doc, entity_type, payload)

        existing = self._find(collection, entity_type, eml_id)
        if existing is None:
            raise EntityNotFoundError(f"{entity_type} '{eml_id}' not found.")

        before = {**spec.render(existing), _POSITION_KEY: existing.position}
        position = existing.position

        # A whole-entity replace is simpler and safer than field-wise patching:
        # nested children (variables, replicates, participants) get rebuilt as a
        # unit instead of needing per-collection merge rules.
        key = key_field(entity_type)
        replacement = spec.build({**payload, key: payload.get(key, eml_id)}, position)
        if entity_type in SPECIES_TYPES:
            replacement.species_type = entity_type
        _overwrite_row(existing, replacement)

        rendered = spec.render(existing)
        self._record(
            doc,
            operation="update",
            entity_type=entity_type,
            entity_eml_id=natural_key(entity_type, existing) or eml_id,
            parent_eml_id=parent_eml_id,
            before=before,
            after={**rendered, _POSITION_KEY: position},
            user_id=user_id,
            user_label=user_label,
            summary=f"Updated {entity_type} {eml_id}",
            seq=seq,
        )
        return rendered

    def _delete_in(
        self,
        doc: EnzymeMLDocumentModel,
        entity_type: str,
        eml_id: str,
        *,
        parent_eml_id: str | None,
        user_id: UUID | None,
        user_label: str | None,
        seq: int,
    ) -> None:
        spec = entity_spec(entity_type)
        collection = self._collection(doc, spec, parent_eml_id)

        existing = self._find(collection, entity_type, eml_id)
        if existing is None:
            raise EntityNotFoundError(f"{entity_type} '{eml_id}' not found.")

        before = {**spec.render(existing), _POSITION_KEY: existing.position}
        collection.remove(existing)

        self._record(
            doc,
            operation="delete",
            entity_type=entity_type,
            entity_eml_id=eml_id,
            parent_eml_id=parent_eml_id,
            before=before,
            after=None,
            user_id=user_id,
            user_label=user_label,
            summary=f"Deleted {entity_type} {eml_id}",
            seq=seq,
        )

    def _patch_metadata_in(
        self,
        doc: EnzymeMLDocumentModel,
        patch: dict[str, Any],
        *,
        user_id: UUID | None,
        user_label: str | None,
        summary: str | None,
        seq: int,
    ) -> list[str]:
        """Apply a root-metadata patch; returns the fields that changed.

        Recorded as a whole-document changelog entry so undo/restore can
        re-ingest the prior state through the existing ``_invert`` path.
        Nothing is recorded when no field actually changes.
        """
        unknown = sorted(set(patch) - set(DOCUMENT_METADATA_FIELDS))
        if unknown:
            raise ValueError(f"Unknown document field(s): {', '.join(unknown)}.")
        before_state = project_document(doc)

        changed = [
            field
            for field in DOCUMENT_METADATA_FIELDS
            if field in patch and _apply_metadata_field(doc, field, patch[field])
        ]
        if not changed:
            return []

        self._record(
            doc,
            operation="update",
            entity_type="document",
            entity_eml_id=None,
            before=before_state,
            after=project_document(doc),
            user_id=user_id,
            user_label=user_label,
            summary=summary or f"Updated document {', '.join(changed)}",
            seq=seq,
        )
        return changed

    # ── changelog, undo, restore ────────────────────────────────────────────

    # ── document metadata ───────────────────────────────────────────────────

    @staticmethod
    def document_metadata(doc: EnzymeMLDocumentModel) -> dict[str, Any]:
        """The root-level fields, in the shape the document projects them."""
        return {
            "name": doc.name,
            "version": doc.version,
            "description": doc.description,
            "created": doc.created,
            "modified": doc.modified,
            "pubmedid": doc.pubmedid,
            "doi": doc.doi,
            "url": doc.url,
            "references": list(doc.doc_references or []),
            STRENDA_KEY: document_strenda(doc),
        }

    async def update_document_metadata(
        self,
        file_id: UUID,
        patch: dict[str, Any],
        *,
        user_id: UUID | None = None,
        user_label: str | None = None,
        expected_revision: int | None = None,
        summary: str | None = None,
    ) -> tuple[dict[str, Any], int]:
        """Set root-level fields (name, description, references, …) in place.

        Only keys present in ``patch`` change; a key set to ``None`` clears the
        field. ``modified`` is always stamped by the server. The change is
        recorded as a whole-document changelog entry so undo/restore can
        re-ingest the prior state through the existing ``_invert`` path.
        """
        doc = await self._require_document(file_id, expected_revision)
        async with self.session.begin_nested():
            doc.revision += 1
            changed = self._patch_metadata_in(
                doc,
                patch,
                user_id=user_id,
                user_label=user_label,
                summary=summary,
                seq=0,
            )

        if not changed:
            doc.revision -= 1
            return self.document_metadata(doc), doc.revision

        await self._finish(doc)
        return self.document_metadata(doc), doc.revision

    async def add_document_references(
        self,
        file_id: UUID,
        references: list[str],
        *,
        user_id: UUID | None = None,
        user_label: str | None = None,
        summary: str | None = None,
    ) -> tuple[dict[str, Any], int]:
        """Append references that are not already present (v2 documents)."""
        doc = await self._require_document(file_id, None)
        merged = list(doc.doc_references or [])
        for ref in references:
            if ref and ref not in merged:
                merged.append(ref)
        return await self.update_document_metadata(
            file_id,
            {"references": merged},
            user_id=user_id,
            user_label=user_label,
            summary=summary or "Added document reference",
        )

    async def remove_document_references(
        self,
        file_id: UUID,
        references: list[str],
        *,
        user_id: UUID | None = None,
        user_label: str | None = None,
        summary: str | None = None,
    ) -> tuple[dict[str, Any], int]:
        """Drop the given references, if present."""
        doc = await self._require_document(file_id, None)
        remaining = [r for r in (doc.doc_references or []) if r not in set(references)]
        return await self.update_document_metadata(
            file_id,
            {"references": remaining},
            user_id=user_id,
            user_label=user_label,
            summary=summary or "Removed document reference",
        )

    # ── history ─────────────────────────────────────────────────────────────

    async def list_changes(
        self, file_id: UUID, *, limit: int = 50, offset: int = 0
    ) -> list[EnzymeMLChangeLog]:
        doc = await self.get_document(file_id, with_children=False)
        if doc is None:
            return []
        result = await self.session.execute(
            select(EnzymeMLChangeLog)
            .where(EnzymeMLChangeLog.document_id == doc.id)
            .order_by(
                EnzymeMLChangeLog.revision.desc(),
                EnzymeMLChangeLog.seq.desc(),
            )
            .limit(limit)
            .offset(offset)
        )
        return list(result.scalars().all())

    async def can_undo(self, doc: EnzymeMLDocumentModel) -> bool:
        """Whether the newest revision holds anything that can be reverted.

        The row that created the document — an import, or the first save of a
        legacy blob — has no ``before`` state. "Undoing" it would bump the
        revision and change nothing, which reads as a broken undo button, so
        it does not count.
        """
        if doc.revision <= 0:
            return False
        result = await self.session.execute(
            select(EnzymeMLChangeLog).where(
                EnzymeMLChangeLog.document_id == doc.id,
                EnzymeMLChangeLog.revision == doc.revision,
            )
        )
        return any(
            not (entry.entity_type == "document" and entry.before is None)
            for entry in result.scalars().all()
        )

    async def count_changes(self, file_id: UUID) -> int:
        doc = await self.get_document(file_id, with_children=False)
        if doc is None:
            return 0
        result = await self.session.execute(
            select(func.count())
            .select_from(EnzymeMLChangeLog)
            .where(EnzymeMLChangeLog.document_id == doc.id)
        )
        return int(result.scalar_one())

    async def undo(
        self,
        file_id: UUID,
        *,
        user_id: UUID | None = None,
        user_label: str | None = None,
    ) -> tuple[dict[str, Any], int]:
        """Revert the most recent revision.

        A revision is one request's worth of changes, so this undoes a whole
        logical edit rather than half of one.
        """
        doc = await self._require_document(file_id, None)
        if not await self.can_undo(doc):
            raise EntityNotFoundError("Nothing to undo.")
        return await self.restore(
            file_id,
            doc.revision - 1,
            user_id=user_id,
            user_label=user_label,
            summary=f"Undid revision {doc.revision}",
        )

    async def restore(
        self,
        file_id: UUID,
        target_revision: int,
        *,
        user_id: UUID | None = None,
        user_label: str | None = None,
        summary: str | None = None,
    ) -> tuple[dict[str, Any], int]:
        """Roll the document back to the state it had at ``target_revision``.

        History is never rewritten: the rollback is applied and then recorded as
        a new revision, so restoring is itself undoable.
        """
        doc = await self._require_document(file_id, None)
        if target_revision < 0 or target_revision > doc.revision:
            raise ValueError(
                f"Revision {target_revision} is out of range (0..{doc.revision})."
            )
        if target_revision == doc.revision:
            return project_document(doc), doc.revision

        before_state = project_document(doc)

        result = await self.session.execute(
            select(EnzymeMLChangeLog)
            .where(
                EnzymeMLChangeLog.document_id == doc.id,
                EnzymeMLChangeLog.revision > target_revision,
            )
            .order_by(
                EnzymeMLChangeLog.revision.desc(),
                EnzymeMLChangeLog.seq.desc(),
            )
        )
        for entry in result.scalars().all():
            self._invert(doc, entry)

        _stamp_modified(doc)

        doc.revision += 1
        after_state = project_document(doc)
        self._record(
            doc,
            operation="restore",
            entity_type="document",
            entity_eml_id=None,
            before=before_state,
            after=after_state,
            user_id=user_id,
            user_label=user_label,
            summary=summary or f"Restored to revision {target_revision}",
            reverts_revision=target_revision,
            seq=0,
        )

        await self.session.flush()
        await self._sync_cache(doc)
        await self.session.commit()
        return after_state, doc.revision

    def _invert(self, doc: EnzymeMLDocumentModel, entry: EnzymeMLChangeLog) -> None:
        """Apply the inverse of one changelog entry to the in-memory graph."""
        if entry.entity_type == "document":
            # Whole-document replace/restore: re-ingest the prior state.
            if entry.before is not None:
                ingest_document(
                    doc, entry.before, source_version=detect_version(entry.before)
                )
            return

        spec = entity_spec(entry.entity_type)
        collection = self._collection(doc, spec, entry.parent_eml_id)

        if entry.operation == "create":
            existing = self._find(collection, entry.entity_type, entry.entity_eml_id)
            if existing is not None:
                collection.remove(existing)
            return

        payload = dict(entry.before or {})
        position = payload.pop(_POSITION_KEY, len(collection))
        row = spec.build(payload, position)
        if entry.entity_type in SPECIES_TYPES:
            row.species_type = entry.entity_type

        existing = self._find(collection, entry.entity_type, entry.entity_eml_id)
        if existing is None:
            # Inverting a delete: put the row back at its recorded position.
            collection.insert(min(position, len(collection)), row)
        else:
            _overwrite_row(existing, row)

    # ── validation ──────────────────────────────────────────────────────────

    @staticmethod
    def validate_references(
        doc: EnzymeMLDocumentModel, entity_type: str, payload: dict[str, Any]
    ) -> list[str]:
        """Check that every id this payload points at exists in the document.

        Runs against the already-loaded graph, so it costs a couple of set
        builds rather than a query. Returns human-readable problems; an empty
        list means the payload is referentially sound.
        """
        species_ids = {s.eml_id for s in doc.species}
        vessel_ids = {v.eml_id for v in doc.vessels}
        problems: list[str] = []

        def need_species(value: Any, where: str) -> None:
            if value and str(value) not in species_ids:
                problems.append(f"{where} references unknown species '{value}'")

        vessel_id = payload.get("vessel_id")
        if vessel_id and str(vessel_id) not in vessel_ids:
            problems.append(f"vessel_id references unknown vessel '{vessel_id}'")

        if entity_type in {"equation", "measurement_data"}:
            need_species(payload.get("species_id"), entity_type)

        if entity_type == "complex":
            for pid in payload.get("participants") or []:
                need_species(pid, "participants")

        if entity_type == "reaction":
            for bucket in ("reactants", "educts", "products", "modifiers"):
                for element in payload.get(bucket) or []:
                    if isinstance(element, dict):
                        need_species(element.get("species_id"), bucket)

        if entity_type == "measurement":
            for entry in payload.get("species_data") or []:
                if isinstance(entry, dict):
                    need_species(entry.get("species_id"), "species_data")

        return problems

    @classmethod
    def _reject_bad_references(
        cls, doc: EnzymeMLDocumentModel, entity_type: str, payload: dict[str, Any]
    ) -> None:
        problems = cls.validate_references(doc, entity_type, payload)
        if problems:
            raise DanglingReferenceError(problems)

    # ── internals ───────────────────────────────────────────────────────────

    async def _require_document(
        self, file_id: UUID, expected_revision: int | None
    ) -> EnzymeMLDocumentModel:
        doc = await self.get_document(file_id, for_update=True)
        if doc is None:
            raise EntityNotFoundError(f"No EnzymeML document for file {file_id}.")
        if expected_revision is not None and doc.revision != expected_revision:
            raise DocumentConflictError(expected_revision, doc.revision)
        return doc

    def _collection(
        self,
        doc: EnzymeMLDocumentModel,
        spec: Any,
        parent_eml_id: str | None,
    ) -> list[Any]:
        if spec.parent is None:
            return getattr(doc, spec.collection)
        if spec.parent == "measurement":
            if parent_eml_id is None:
                raise ValueError(f"{spec.name} requires the owning measurement's id.")
            for measurement in doc.measurements:
                if measurement.eml_id == parent_eml_id:
                    return measurement.species_data
            raise EntityNotFoundError(f"measurement '{parent_eml_id}' not found.")
        raise ValueError(f"Unsupported parent type '{spec.parent}'.")

    @staticmethod
    def _find(collection: list[Any], entity_type: str, eml_id: str | None) -> Any:
        if eml_id is None:
            return None
        for row in collection:
            if natural_key(entity_type, row) != eml_id:
                continue
            # Species share a collection; match the discriminator too so a
            # protein and a small molecule with the same id stay distinct.
            if entity_type in SPECIES_TYPES and row.species_type != entity_type:
                continue
            return row
        return None

    def _record(
        self,
        doc: EnzymeMLDocumentModel,
        *,
        operation: str,
        entity_type: str,
        entity_eml_id: str | None,
        before: dict[str, Any] | None,
        after: dict[str, Any] | None,
        user_id: UUID | None,
        user_label: str | None,
        summary: str,
        seq: int = 0,
        parent_eml_id: str | None = None,
        reverts_revision: int | None = None,
    ) -> None:
        self.session.add(
            EnzymeMLChangeLog(
                document_id=doc.id,
                revision=doc.revision,
                seq=seq,
                operation=operation,
                entity_type=entity_type,
                entity_eml_id=entity_eml_id,
                parent_eml_id=parent_eml_id,
                before=before,
                after=after,
                summary=summary,
                user_id=user_id,
                user_label=user_label,
                reverts_revision=reverts_revision,
            )
        )

    async def _sync_cache(self, doc: EnzymeMLDocumentModel) -> None:
        """Refresh the derived whole-document blob on the file row.

        Readers that want the entire document (export, download, WebSocket
        broadcast) hit this instead of re-projecting ~13 queries' worth of rows.
        """
        state = project_document(doc)
        await self.session.execute(
            update(FileDataStoreModel)
            .where(FileDataStoreModel.id == doc.file_id)
            .values(
                updated_annotation_state=json.dumps(state),
                last_modified=str(datetime.now()),
            )
        )

    # ── backfill ────────────────────────────────────────────────────────────

    async def backfill_from_blob(
        self, file_id: UUID, *, workspace_id: UUID | None = None
    ) -> EnzymeMLDocumentModel | None:
        """Build relational rows from a file's existing JSON blob.

        Used by the migration and as a lazy fallback for any file that predates
        the relational schema, so a document that was never re-saved still gets
        granular endpoints on first access.

        Opening a document fires several requests at once, each finding no rows.
        The lock on the file row lets one of them build; the others wait, then
        use what it built.
        """
        result = await self.session.execute(
            select(
                FileDataStoreModel.updated_annotation_state,
                FileDataStoreModel.workspace_id,
            )
            .where(FileDataStoreModel.id == file_id)
            .with_for_update(of=FileDataStoreModel)
        )
        row = result.one_or_none()
        if row is None or not row[0]:
            return None
        existing = await self.get_document(file_id)
        if existing is not None:
            return existing

        raw = row[0]
        try:
            state = json.loads(raw) if isinstance(raw, str) else raw
        except (TypeError, ValueError):
            return None
        if not isinstance(state, dict):
            return None

        return await self.replace_state(
            file_id,
            state,
            workspace_id=workspace_id or row[1],
            summary="Imported from stored document",
            operation="import",
        )

    async def delete_document(self, file_id: UUID) -> None:
        await self.session.execute(
            delete(EnzymeMLDocumentModel).where(
                EnzymeMLDocumentModel.file_id == file_id
            )
        )
        await self.session.commit()
