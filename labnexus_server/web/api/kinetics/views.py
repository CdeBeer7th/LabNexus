"""Endpoints that turn instrument data into kinetics.

Four routes:

``POST /files/spectrometer/sniff``
    Identify the instrument from a file's content. The upload route takes the
    caller's ``model`` on trust because every xlsx-capable model advertises the
    same extension patterns; this lets a client check first.

``POST /files/spectrometer/{spec_id}/enzymeml``
    Convert a stored plate-reader file into EnzymeML v2 measurements. This is
    the conversion the platform was missing: uploads were parsed, stored and
    linked to a document, but the well series never entered it.

``POST /files/spectrometer/enzymeml``
    The same conversion for several stored files in one request, with a result
    or an error per file.

``POST /files/enzymeml/{omex_id}/fit``
    Fit the document's parameters to all of its measurements at once and,
    optionally, write the estimates back into ``parameters[]``.

Both mapping and fitting are CPU-bound and run in a worker thread. A global fit
over a full plate takes seconds, which is long enough to stall every other
request on the same uvicorn worker if it ran on the event loop.
"""

from __future__ import annotations

import json
import math
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.param_functions import Depends
from fastapi.responses import JSONResponse
from labnexus_plate_parsers import SpectrometerModel, UnifiedPlateReaderOutput
from loguru import logger
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from labnexus_server.db.dao.enzymeml_dao import (
    DocumentConflictError,
    EntityNotFoundError,
    EnzymeMLDAO,
)
from labnexus_server.db.dao.experiments_dao import DataStoreDAO
from labnexus_server.db.dao.kinetic_analysis_dao import KineticAnalysisDAO
from labnexus_server.db.dao.workspace_dao import WorkSpaceDAO
from labnexus_server.db.models.users import User, current_active_user
from labnexus_server.kinetics import FitOptions, fit_document, format_report
from labnexus_server.kinetics.system import SystemError_
from labnexus_server.plate_bridge import Calibration, MappingError, to_enzymeml_v2
from labnexus_server.plate_bridge.layout import LayoutError, apply_layout
from labnexus_server.plate_bridge.sniffing import sniff_model
from labnexus_server.web.api.kinetics.design import PlateDesign, build_layout
from labnexus_server.web.api.rest.access import require_file_access
from labnexus_server.web.api.rest.enzymeml_views import _broadcast
from labnexus_server.web.blocking import run_blocking

router = APIRouter()

#: Concentration units a calibration may target, as decimal scale on mole/litre.
_CONCENTRATION_SCALES: dict[str, float] = {
    "mol / l": 0.0,
    "mmol / l": -3.0,
    "umol / l": -6.0,
    "nmol / l": -9.0,
}

#: Well-volume units, as decimal scale on the litre.
_VOLUME_SCALES: dict[str, float] = {
    "l": 0.0,
    "ml": -3.0,
    "ul": -6.0,
    "nl": -9.0,
}


def _json_safe(node: Any) -> Any:
    """Replace non-finite floats with ``None`` so the payload is valid JSON.

    The engine reports ``NaN`` for an undefined R² and a correlation matrix it
    could not invert, and ``-inf`` AIC/BIC for a zero-residual fit. Starlette's
    ``JSONResponse`` refuses all three (``allow_nan=False``), which turned an
    informative result into a 500.
    """
    if isinstance(node, float):
        return node if math.isfinite(node) else None
    if isinstance(node, dict):
        return {k: _json_safe(v) for k, v in node.items()}
    if isinstance(node, list | tuple):
        return [_json_safe(v) for v in node]
    return node


def _concentration_unit(name: str) -> dict[str, Any]:
    """Build an EnzymeML ``UnitDefinition`` for a supported concentration unit.

    Clients pass a unit *name* rather than hand-crafting the SBML-style
    ``base_units`` list, which is easy to get subtly wrong (a missing
    ``exponent: -1`` on the litre term silently changes the dimension).
    """
    if name not in _CONCENTRATION_SCALES:
        raise HTTPException(
            status_code=422,
            detail=(
                f"Unsupported concentration unit {name!r}. "
                f"Supported: {sorted(_CONCENTRATION_SCALES)}"
            ),
        )
    return {
        "id": name,
        "name": name,
        "base_units": [
            {
                "kind": "mole",
                "exponent": 1,
                "multiplier": 1.0,
                "scale": _CONCENTRATION_SCALES[name],
            },
            {"kind": "litre", "exponent": -1, "multiplier": 1.0, "scale": 0.0},
        ],
    }


@lru_cache(maxsize=1)
def _schema_validator() -> Any | None:
    """The cached v2 JSON-Schema validator, or ``None`` if the spec is absent.

    The same ``files/specs/enzymeml-v2.json`` the frontend compiles into AJV, so
    a document this endpoint calls valid is one the UI will also accept. Absent
    in a slimmed deployment image, in which case validation is skipped and the
    response says so rather than silently reporting success.
    """
    spec_path = (
        Path(__file__).resolve().parents[4] / "files" / "specs" / "enzymeml-v2.json"
    )
    if not spec_path.is_file():
        logger.warning("EnzymeML v2 schema not found at {}", spec_path)
        return None
    from jsonschema import Draft202012Validator

    return Draft202012Validator(json.loads(spec_path.read_text(encoding="utf-8")))


def _validate_document(document: dict[str, Any]) -> dict[str, Any]:
    """Validate a document against the cached v2 schema."""
    validator = _schema_validator()
    if validator is None:
        return {"checked": False, "valid": None, "errors": []}
    errors = sorted(validator.iter_errors(document), key=lambda e: list(e.path))
    return {
        "checked": True,
        "valid": not errors,
        "errors": [
            {"path": [str(p) for p in e.path], "message": e.message}
            for e in errors[:20]
        ],
    }


# ── Instrument identification ────────────────────────────────────────────────


@router.post("/files/spectrometer/sniff", response_class=JSONResponse)
async def sniff_spectrometer_file(
    file: Annotated[UploadFile, File(description="The export to identify")],
    model: Annotated[SpectrometerModel | None, Form()] = None,
    user: User = Depends(current_active_user),
) -> JSONResponse:
    """Identify which instrument produced a file, without storing anything.

    Pass ``model`` to have the submitted choice checked against the content.
    ``agrees`` is ``false`` only when a discriminating marker contradicts it --
    a file with no recognisable marker never contradicts the caller.
    """
    contents = await file.read()
    result = await run_blocking(sniff_model, contents, str(file.filename))
    payload = result.as_dict()
    if model is not None:
        payload["submitted"] = model.name
        payload["agrees"] = result.agrees_with(model)
        if not payload["agrees"]:
            logger.warning(
                "Sniffed {} for {} but caller submitted {}",
                result.model.name if result.model else None,
                file.filename,
                model.name,
            )
    return JSONResponse(payload)


# ── Plate reader → EnzymeML ──────────────────────────────────────────────────


class ObservableBinding(BaseModel):
    """Bind one observable to a species, optionally with a calibration.

    ``observable`` is the key reported by the mapping audit (a vendor label such
    as ``OD700``, or a synthesised ``absorbance_340nm``). Supplying ``slope``
    converts the optical signal to a concentration via
    ``signal = slope * concentration + intercept``; without it the series stays
    as recorded and the kinetics engine will refuse to fit it.
    """

    observable: str
    species_id: str
    slope: float | None = None
    intercept: float = 0.0
    concentration_unit: str = "umol / l"


class MapRequest(BaseModel):
    """Options for converting a stored plate-reader file to EnzymeML v2."""

    bindings: list[ObservableBinding] = Field(default_factory=list)
    document_name: str | None = None
    well_volume: float | None = None
    well_volume_unit: str = "l"
    include_document: bool = True
    """Set ``false`` to get only the audit; a full plate is a large payload."""
    design: PlateDesign | None = None
    """Plate design to apply to the mapped wells: per-well concentrations,
    replicate groups and blanks from a layout CSV/JSON, OT-2 transfers or the
    file name (``Run1_CTP_1mM.xlsx``). Without it every well needs its initial
    conditions entered by hand."""


@router.post("/files/spectrometer/{spec_id}/enzymeml", response_class=JSONResponse)
async def spectrometer_to_enzymeml(
    spec_id: UUID,
    body: MapRequest | None = None,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> JSONResponse:
    """Convert a stored spectrometer file into EnzymeML v2 measurements.

    Read-only with respect to both files: the mapped document is returned, not
    written into the linked EnzymeML document, because the mapping needs
    curation a plate reader cannot supply. Always read ``requires_curation``.
    """
    payload = await _map_stored_file(
        spec_id, body or MapRequest(), user, datastore_dao, workspace_dao
    )
    return JSONResponse(payload)


class BatchMapItem(BaseModel):
    """One stored file of a batch, with its own mapping options."""

    spec_id: UUID
    request: MapRequest = Field(default_factory=MapRequest)


class BatchMapRequest(BaseModel):
    """Several stored files to map in one request.

    The cap keeps a reply of full plates to a few megabytes; clients split a
    longer selection over several requests.
    """

    files: list[BatchMapItem] = Field(min_length=1, max_length=10)


@router.post("/files/spectrometer/enzymeml", response_class=JSONResponse)
async def spectrometers_to_enzymeml(
    body: BatchMapRequest,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> JSONResponse:
    """Map several stored files, each exactly as the single-file route does.

    A file that cannot be mapped is reported in its own entry (``error`` with
    the single route's status and detail) and does not fail the others.
    """
    results: list[dict[str, Any]] = []
    for item in body.files:
        entry: dict[str, Any] = {"spec_id": str(item.spec_id)}
        try:
            entry["result"] = await _map_stored_file(
                item.spec_id, item.request, user, datastore_dao, workspace_dao
            )
        except HTTPException as exc:
            entry["error"] = {"status": exc.status_code, "detail": str(exc.detail)}
        results.append(entry)
    return JSONResponse({"results": results})


async def _map_stored_file(
    spec_id: UUID,
    options: MapRequest,
    user: User,
    datastore_dao: DataStoreDAO,
    workspace_dao: WorkSpaceDAO,
) -> dict[str, Any]:
    """Map one stored file the user may read; refusals are HTTP errors."""
    await require_file_access(
        spec_id, user, datastore_dao, workspace_dao, require_edit=False
    )
    stored = await datastore_dao.get_file_original_state(spec_id)
    if stored is None:
        raise HTTPException(
            status_code=404, detail="Structured data not found for this file"
        )
    try:
        parsed = await run_blocking(
            UnifiedPlateReaderOutput.model_validate_json, stored
        )
    except Exception as exc:
        logger.error("Stored structured data for {} is unreadable: {}", spec_id, exc)
        raise HTTPException(
            status_code=422,
            detail="Stored structured data could not be read as a parser output.",
        ) from exc

    species_map: dict[str, str] = {}
    calibrations: dict[str, Calibration] = {}
    for binding in options.bindings:
        if binding.slope is None:
            species_map[binding.observable] = binding.species_id
            continue
        if binding.slope == 0:
            raise HTTPException(
                status_code=422,
                detail=(
                    f"Calibration slope for {binding.observable!r} must be non-zero."
                ),
            )
        calibrations[binding.observable] = Calibration(
            species_id=binding.species_id,
            slope=binding.slope,
            intercept=binding.intercept,
            unit=_concentration_unit(binding.concentration_unit),
        )

    well_volume = None
    if options.well_volume is not None:
        # The unit name alone used to be stamped onto a plain-litre definition,
        # so a "ul" volume was stored as litres.
        scale = _VOLUME_SCALES.get(options.well_volume_unit)
        if scale is None:
            raise HTTPException(
                status_code=422,
                detail=(
                    f"Unsupported well volume unit {options.well_volume_unit!r}. "
                    f"Supported: {sorted(_VOLUME_SCALES)}"
                ),
            )
        well_volume = (
            options.well_volume,
            {
                "id": options.well_volume_unit,
                "name": options.well_volume_unit,
                "base_units": [
                    {"kind": "litre", "exponent": 1, "multiplier": 1.0, "scale": scale},
                ],
            },
        )

    try:
        result = await run_in_threadpool(
            to_enzymeml_v2,
            parsed,
            species_map=species_map,
            calibrations=calibrations,
            document_name=options.document_name,
            well_volume=well_volume,
        )
    except MappingError as exc:
        # A deliberate refusal, not a server fault: the commonest cause is an
        # export whose domain is an iteration index rather than elapsed time.
        logger.info("Mapping refused for {}: {}", spec_id, exc)
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    layout_audit = None
    if options.design is not None:
        wells = [str(m["name"]) for m in result.document["measurements"]]
        try:
            layout, design_provenance = await run_blocking(
                build_layout,
                options.design,
                wells,
                parsed.metadata.file.file_name,
            )
            applied = await run_blocking(apply_layout, result.document, layout)
        except LayoutError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        result.document = applied.document
        result.requires_curation = sorted(
            c for c in result.requires_curation if not c.startswith("no replicate structure")
        )
        layout_audit = {
            **applied.as_dict(),
            "layout": layout.as_dict(),
            "provenance": design_provenance,
        }

    schema_report = await run_blocking(_validate_document, result.document)
    payload: dict[str, Any] = {
        "layout": layout_audit,
        "audit": result.as_dict(),
        "schema": schema_report,
        "measurement_count": len(result.document["measurements"]),
        "species": [s["id"] for s in result.document["small_molecules"]],
    }
    if options.include_document:
        payload["document"] = result.document
    return _json_safe(payload)


# ── Kinetic fitting ──────────────────────────────────────────────────────────


class FitRequest(BaseModel):
    """Options for a global fit over a stored document's measurements."""

    n_starts: int = Field(default=6, ge=1, le=64)
    """Optimiser start points. Progress-curve fitting is multi-modal and a
    single start can report convergence far from the optimum, so more than one
    is the default."""
    seed: int = 0
    persist: bool = False
    """Write the estimates into ``parameters[]`` as a tracked revision."""
    expected_revision: int | None = None
    """Optimistic-concurrency guard for ``persist``."""
    include_report: bool = True
    weighting: Literal["none", "series_range", "replicate"] = "none"
    """``replicate`` weights each series by the scatter of its replicate group
    (``Measurement.group_id``)."""
    measurement_ids: list[str] | None = None
    """Fit only these measurements (a fold, one operator's series...)."""
    group_ids: list[str] | None = None
    """Fit only these replicate groups."""
    store: bool = False
    """Keep the result as a stored ``progress_fit`` analysis."""
    label: str | None = None


@router.post("/files/enzymeml/{omex_id}/fit", response_class=JSONResponse)
async def fit_enzymeml_document(
    omex_id: UUID,
    body: FitRequest | None = None,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    enzymeml_dao: EnzymeMLDAO = Depends(),
    analysis_dao: KineticAnalysisDAO = Depends(),
) -> JSONResponse:
    """Fit a stored EnzymeML v2 document's parameters to all its measurements.

    Every measurement is fitted simultaneously against one shared parameter
    vector, each contributing its own initial conditions -- a plate of wells at
    different substrate loadings carries one ``k_cat`` between them, and fitting
    wells independently would discard the information that identifies it.
    """
    options = body or FitRequest()
    await require_file_access(
        omex_id,
        user,
        datastore_dao,
        workspace_dao,
        require_edit=options.persist,
    )

    document = await enzymeml_dao.get_document(omex_id, with_children=False)
    if document is None:
        raise HTTPException(
            status_code=404, detail="No EnzymeML document for this file"
        )
    if document.source_version != "v2":
        raise HTTPException(
            status_code=422,
            detail=(
                "Kinetic fitting requires an EnzymeML v2 document; convert the "
                "v1 document first."
            ),
        )

    state = await enzymeml_dao.get_state(omex_id)
    if state is None:
        raise HTTPException(status_code=404, detail="Document has no stored state")

    try:
        result, _ = await run_in_threadpool(
            fit_document,
            state,
            FitOptions(
                n_starts=options.n_starts,
                seed=options.seed,
                weighting=options.weighting,
                measurement_ids=options.measurement_ids,
                group_ids=options.group_ids,
            ),
        )
    except SystemError_ as exc:
        # The engine refuses rather than guesses: no rate law to integrate, no
        # fittable series, or an optical data_type with no calibration.
        logger.info("Fit refused for {}: {}", omex_id, exc)
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except Exception as exc:
        logger.error("Fit failed for {}: {}", omex_id, exc)
        raise HTTPException(status_code=500, detail="Kinetic fit failed.") from exc

    payload: dict[str, Any] = {"fit": result.as_dict(), "persisted": False}
    if options.store:
        stored = await analysis_dao.create(
            omex_id,
            "progress_fit",
            _json_safe(options.model_dump(mode="json")),
            _json_safe(result.as_dict()),
            label=options.label,
            document_revision=document.revision,
            created_by=user.id,
        )
        payload["analysis_id"] = str(stored.id)
    if options.include_report:
        payload["report_markdown"] = format_report(result)

    if options.persist:
        try:
            revision = await _persist_estimates(
                omex_id,
                state,
                result,
                enzymeml_dao,
                user,
                expected_revision=options.expected_revision,
            )
        except DocumentConflictError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc
        except EntityNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        payload["persisted"] = True
        payload["revision"] = revision
        # Same contract as the granular endpoints: collaborators with the
        # document open receive the new state instead of waiting for the poll.
        await _broadcast(omex_id, enzymeml_dao, user)

    return JSONResponse(_json_safe(payload))


async def _persist_estimates(
    omex_id: UUID,
    state: dict[str, Any],
    result: Any,
    enzymeml_dao: EnzymeMLDAO,
    user: User,
    *,
    expected_revision: int | None,
) -> int | None:
    """Write fitted values and standard errors into the document's parameters.

    Only ``value`` and ``stderr`` are touched. ``initial_value`` and the bounds
    are left as curated so that a refit starts from the same place, and each
    parameter is written as its own tracked change so the history shows what the
    fit altered.
    """
    by_symbol = {estimate.symbol: estimate for estimate in result.estimates}
    revision = expected_revision
    written = 0

    for entry in state.get("parameters") or []:
        symbol = str(entry.get("symbol") or entry.get("id") or "")
        estimate = by_symbol.get(symbol)
        eml_id = entry.get("id")
        if estimate is None or not eml_id:
            continue
        payload = {**entry, "value": estimate.value, "stderr": estimate.stderr}
        _, revision = await enzymeml_dao.update_entity(
            omex_id,
            "parameter",
            str(eml_id),
            payload,
            user_id=user.id,
            user_label=user.display_name,
            expected_revision=revision,
        )
        written += 1

    await enzymeml_dao.session.commit()
    logger.info(
        "Wrote {} fitted parameter(s) to {} (revision {})",
        written,
        omex_id,
        revision,
    )
    return revision


__all__ = ["router"]
