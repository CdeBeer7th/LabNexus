"""Structural validation for stored EnzymeML documents.

LabNexus decomposes an EnzymeML document into the relational ``eml_*`` tables,
which are the source of truth; ``FileDataStoreModel.updated_annotation_state``
holds a derived JSON cache of the whole document, rewritten from those rows by
``EnzymeMLDAO.replace_state``. The relational schema is deliberately permissive
— it stores what a document says rather than enforcing EnzymeML's cross-entity
rules — so it provides no referential integrity between, say, a reaction and the
species it names. This module supplies the light, comprehensive structural
validation that closes that gap, working on the whole-document JSON so the
server can:

* **soft-validate** on write (POST update / WebSocket edit) — collect issues and
  log warnings, but never block the save; and
* **hard-validate** on download/export — refuse to build an OMEX/EnzymeML file
  from a structurally broken document with a clear ``422`` instead of a ``500``.

Two collection shapes exist and are distinguished by *shape*, never by the
``version`` string (both the native-v2 export and the v1-adapted internal format
carry ``version: "2.0"``):

* **dict shape** — collections are ``{id: obj}`` mappings (PyEnzyme 1.x uploads
  and the internal editing format for v1-sourced documents).
* **array shape** — collections are ``list[obj]`` (native PyEnzyme 2.x).

Both are normalised to ``(id, obj)`` entries and validated with one shared set of
checks that covers every upper-level collection (vessels, proteins, reactants,
small_molecules, complexes, reactions, measurements, equations, parameters,
creators) and the cross-references between them.

Only problems that would corrupt reconstruction are ``ERROR`` severity (these
block a download); dangling references and other semantic concerns are
``WARNING`` so pre-existing documents are never rendered undownloadable.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass
from enum import Enum
from typing import Any

from fastapi import HTTPException
from loguru import logger


class Severity(str, Enum):
    """Severity of a validation issue."""

    ERROR = "error"
    WARNING = "warning"


@dataclass(frozen=True)
class ValidationIssue:
    """A single structural problem found in a stored document."""

    code: str
    message: str
    severity: Severity = Severity.ERROR
    path: str = "/"

    def as_dict(self) -> dict[str, str]:
        """Serialise to a plain dict for JSON error payloads."""
        return {
            "code": self.code,
            "message": self.message,
            "severity": self.severity.value,
            "path": self.path,
        }


# Every upper-level entity collection. Order matters only for stable messages.
_COLLECTIONS = (
    "vessels",
    "proteins",
    "reactants",
    "small_molecules",
    "complexes",
    "reactions",
    "measurements",
    "equations",
    "parameters",
    "creators",
)

# Collections that identify a "species" (referenceable by reactions/complexes/
# measurements/equations).
_SPECIES_COLLECTIONS = ("proteins", "reactants", "small_molecules", "complexes")


# ── Version / shape detection ────────────────────────────────────────────────


def detect_version(state: dict[str, Any]) -> str:
    """Return ``"v2"`` (array shape) or ``"v1"`` (dict shape) for a state blob.

    Detection is by collection *shape*, not the ``version`` string: array-shaped
    collections mark v2, dict-shaped collections mark v1. Defaults to ``"v2"``
    (the native format) when nothing is conclusive.
    """
    if any(isinstance(state.get(key), list) for key in _COLLECTIONS):
        return "v2"
    if any(isinstance(state.get(key), dict) for key in _COLLECTIONS):
        return "v1"
    return "v2"


# ── Normalisation ────────────────────────────────────────────────────────────


def _entries(collection: Any) -> list[tuple[str | None, Any]]:
    """Normalise a dict ``{id: obj}`` or an array ``[obj]`` to ``(id, obj)`` pairs.

    For a dict the key is the id; for an array the id is the object's ``id`` field
    (``None`` when absent). Non-object members yield ``(None, member)``.
    """
    if isinstance(collection, dict):
        return list(collection.items())
    if isinstance(collection, list):
        return [
            (item.get("id") if isinstance(item, dict) else None, item)
            for item in collection
        ]
    return []


def _ids(collection: Any) -> set[str]:
    return {key for key, _ in _entries(collection) if isinstance(key, str) and key}


def _as_list(value: Any) -> list[Any]:
    return value if isinstance(value, list) else []


# ── Per-concern checks ───────────────────────────────────────────────────────


def _check_container_types(
    state: dict[str, Any], version: str, issues: list[ValidationIssue]
) -> None:
    """Each present collection must match the document's shape (dict vs array)."""
    want_list = version == "v2"
    for key in (*_COLLECTIONS, "references"):
        if key not in state:
            continue
        value = state[key]
        if key == "references":
            # references is always a plain array in both shapes.
            if not isinstance(value, list):
                issues.append(
                    ValidationIssue(
                        code="WRONG_COLLECTION_TYPE",
                        message=f"'{key}' must be an array.",
                        path=f"/{key}",
                    )
                )
            continue
        ok = isinstance(value, list) if want_list else isinstance(value, dict)
        if not ok:
            expected = "an array" if want_list else "a dict"
            issues.append(
                ValidationIssue(
                    code="WRONG_COLLECTION_TYPE",
                    message=(
                        f"'{key}' must be {expected} in a "
                        f"{version} document, not {type(value).__name__}."
                    ),
                    path=f"/{key}",
                )
            )


def _check_members(
    state: dict[str, Any], version: str, issues: list[ValidationIssue]
) -> None:
    """Every collection member must be an object with a usable, unique id except for V2 Creators."""
    for key in _COLLECTIONS:
        collection = state.get(key)
        if not isinstance(collection, dict | list):
            continue
        seen: set[str] = set()
        for index, (ident, obj) in enumerate(_entries(collection)):
            loc = ident if ident is not None else index
            if not isinstance(obj, dict):
                issues.append(
                    ValidationIssue(
                        code="INVALID_ITEM",
                        message=f"{key}[{loc}] is not an object.",
                        path=f"/{key}/{loc}",
                    )
                )
                continue
            if not isinstance(ident, str) or not ident:
                # Arrays rely on the id to identify the entity; dicts have the
                # key, so a missing inner id is only a soft concern there. For
                # creators, the id is optional in v2 (the array shape) so we don't block
                # on it.
                issues.append(
                    ValidationIssue(
                        code="MISSING_ID",
                        message=f"{key}[{index}] is missing an 'id'.",
                        severity=(
                            Severity.ERROR
                            if version == "v2" and key != "creators"
                            else Severity.WARNING
                        ),
                        path=f"/{key}/{loc}",
                    )
                )
                continue
            if ident in seen:
                issues.append(
                    ValidationIssue(
                        code="DUPLICATE_ID",
                        message=f"Duplicate id '{ident}' in {key}.",
                        path=f"/{key}/{ident}",
                    )
                )
            seen.add(ident)


def _warn_missing_ref(
    issues: list[ValidationIssue],
    *,
    code: str,
    message: str,
    path: str,
) -> None:
    issues.append(
        ValidationIssue(
            code=code, message=message, severity=Severity.WARNING, path=path
        )
    )


def _check_vessel_refs(
    state: dict[str, Any], vessel_ids: set[str], issues: list[ValidationIssue]
) -> None:
    """`vessel_id` on species must reference a declared vessel."""
    if not vessel_ids:
        return
    for key in _SPECIES_COLLECTIONS:
        for ident, obj in _entries(state.get(key)):
            if not isinstance(obj, dict):
                continue
            ref = obj.get("vessel_id")
            if isinstance(ref, str) and ref and ref not in vessel_ids:
                _warn_missing_ref(
                    issues,
                    code="DANGLING_VESSEL_REF",
                    message=f"{key} '{ident}' references unknown vessel '{ref}'.",
                    path=f"/{key}/{ident}",
                )


def _check_species_refs(
    state: dict[str, Any], species_ids: set[str], issues: list[ValidationIssue]
) -> None:
    """Complex participants and reaction elements must reference known species."""
    for ident, obj in _entries(state.get("complexes")):
        if not isinstance(obj, dict):
            continue
        for ref in _as_list(obj.get("participants")):
            if isinstance(ref, str) and ref and ref not in species_ids:
                _warn_missing_ref(
                    issues,
                    code="DANGLING_SPECIES_REF",
                    message=f"complex '{ident}' references unknown species '{ref}'.",
                    path=f"/complexes/{ident}",
                )

    for ident, obj in _entries(state.get("reactions")):
        if not isinstance(obj, dict):
            continue
        for role in ("educts", "products", "modifiers"):
            for element in _as_list(obj.get(role)):
                if not isinstance(element, dict):
                    continue
                ref = element.get("species_id")
                if isinstance(ref, str) and ref and ref not in species_ids:
                    _warn_missing_ref(
                        issues,
                        code="DANGLING_SPECIES_REF",
                        message=(
                            f"reaction '{ident}' {role} references unknown "
                            f"species '{ref}'."
                        ),
                        path=f"/reactions/{ident}/{role}",
                    )


def _check_measurement_refs(
    state: dict[str, Any], species_ids: set[str], issues: list[ValidationIssue]
) -> None:
    """Measurement species entries must reference declared species.

    Handles both the v1 ``species_dict`` grouping and the v2 ``species_data``
    array, and checks each replicate's ``species_id`` for consistency.
    """
    for m_ident, meas in _entries(state.get("measurements")):
        if not isinstance(meas, dict):
            continue

        # v1: species_dict groups proteins/reactants under keyed sub-dicts.
        species_dict = meas.get("species_dict")
        if isinstance(species_dict, dict):
            for group in species_dict.values():
                if not isinstance(group, dict):
                    continue
                for s_ident, entry in group.items():
                    if isinstance(s_ident, str) and s_ident not in species_ids:
                        _warn_missing_ref(
                            issues,
                            code="DANGLING_SPECIES_REF",
                            message=(
                                f"measurement '{m_ident}' references unknown "
                                f"species '{s_ident}'."
                            ),
                            path=f"/measurements/{m_ident}",
                        )
                    _check_replicates(entry, m_ident, s_ident, species_ids, issues)

        # v2: species_data is a flat array of {species_id, replicates, ...}.
        for entry in _as_list(meas.get("species_data")):
            if not isinstance(entry, dict):
                continue
            ref = entry.get("species_id")
            if isinstance(ref, str) and ref and ref not in species_ids:
                _warn_missing_ref(
                    issues,
                    code="DANGLING_SPECIES_REF",
                    message=(
                        f"measurement '{m_ident}' references unknown species '{ref}'."
                    ),
                    path=f"/measurements/{m_ident}",
                )
            _check_replicates(entry, m_ident, ref, species_ids, issues)


def _check_replicates(
    entry: Any,
    m_ident: str | None,
    species_id: str | None,
    species_ids: set[str],
    issues: list[ValidationIssue],
) -> None:
    """A replicate's ``species_id`` should match its parent species entry."""
    if not isinstance(entry, dict):
        return
    for rep in _as_list(entry.get("replicates")):
        if not isinstance(rep, dict):
            continue
        rep_species = rep.get("species_id")
        if (
            isinstance(rep_species, str)
            and species_id is not None
            and rep_species != species_id
        ):
            _warn_missing_ref(
                issues,
                code="REPLICATE_SPECIES_MISMATCH",
                message=(
                    f"measurement '{m_ident}' replicate '{rep.get('id')}' "
                    f"species_id '{rep_species}' does not match its species "
                    f"'{species_id}'."
                ),
                path=f"/measurements/{m_ident}",
            )


def _check_equation_refs(
    state: dict[str, Any], species_ids: set[str], issues: list[ValidationIssue]
) -> None:
    """A top-level equation's ``species_id`` should reference a known species."""
    for ident, eq in _entries(state.get("equations")):
        if not isinstance(eq, dict):
            continue
        ref = eq.get("species_id") or ident
        if isinstance(ref, str) and ref and ref not in species_ids:
            _warn_missing_ref(
                issues,
                code="DANGLING_EQUATION_REF",
                message=f"equation references unknown species '{ref}'.",
                path=f"/equations/{ident}",
            )


# ── Public API ───────────────────────────────────────────────────────────────


def validate_state(state: Any) -> list[ValidationIssue]:
    """Structurally validate a stored document state (shape auto-detected)."""
    if not isinstance(state, dict):
        return [
            ValidationIssue(
                code="NOT_AN_OBJECT",
                message="Document state must be a JSON object.",
            )
        ]

    issues: list[ValidationIssue] = []
    version = detect_version(state)

    _check_container_types(state, version, issues)
    _check_members(state, version, issues)

    vessel_ids = _ids(state.get("vessels"))
    species_ids: set[str] = set()
    for key in _SPECIES_COLLECTIONS:
        species_ids |= _ids(state.get(key))

    _check_vessel_refs(state, vessel_ids, issues)
    _check_species_refs(state, species_ids, issues)
    _check_measurement_refs(state, species_ids, issues)
    _check_equation_refs(state, species_ids, issues)

    return issues


def _summarise(issues: Iterable[ValidationIssue], limit: int = 10) -> str:
    return "; ".join(f"[{i.severity.value}] {i.message}" for i in list(issues)[:limit])


def soft_validate(state: Any, *, context: str) -> list[ValidationIssue]:
    """Validate without blocking; log any issues as warnings. Never raises."""
    try:
        issues = validate_state(state)
    except Exception as exc:  # defensive: validation must never break a save
        logger.warning("EnzymeML soft-validation crashed ({}): {}", context, exc)
        return []
    if issues:
        errors = sum(1 for i in issues if i.severity is Severity.ERROR)
        logger.warning(
            "EnzymeML soft-validation ({}): {} issue(s), {} error-level: {}",
            context,
            len(issues),
            errors,
            _summarise(issues),
        )
    return issues


def hard_validate(state: Any, *, context: str) -> None:
    """Validate and raise ``HTTPException(422)`` on any error-severity issue.

    Warnings are logged but do not block. Used on the download/export path so a
    structurally broken document cannot be serialised into an OMEX/EnzymeML file.
    """
    issues = validate_state(state)
    errors = [i for i in issues if i.severity is Severity.ERROR]
    warnings = [i for i in issues if i.severity is Severity.WARNING]
    if warnings:
        logger.debug(
            "EnzymeML hard-validation ({}): {} non-blocking warning(s).",
            context,
            len(warnings),
        )
        logger.warning("EnzymeML hard-validation warnings: {}", _summarise(warnings))
    if errors:
        logger.debug(
            "EnzymeML hard-validation ({}) blocked download: {} error(s).",
            context,
            len(errors),
        )
        logger.error("EnzymeML hard-validation errors: {}", _summarise(errors))
        raise HTTPException(
            status_code=422,
            detail={
                "message": (
                    "Document failed EnzymeML validation and cannot be exported."
                ),
                "issues": [i.as_dict() for i in errors],
            },
        )
