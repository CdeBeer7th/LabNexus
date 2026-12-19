"""Case-study analysis endpoints: design import, rates, rate-law fits, profiles.

Every route works on a stored EnzymeML **v2** document and follows the same
contract:

* the options are echoed into a stored :class:`KineticAnalysisModel` (unless
  ``store: false``), together with the document revision they read, so a number
  in a thesis can be traced to the exact rule and data that produced it;
* anything with an EnzymeML home (per-well initial concentrations,
  ``group_id``, transformed series, simulated measurements, imported tables)
  is written into the document only when ``persist: true``, as **one** revision
  through :meth:`EnzymeMLDAO.apply_operations`, and broadcast to open editors;
* CPU-bound work runs off the event loop -- parsing on the blocking limiter,
  fits and profiles in the thread pool (they are long and may run in
  parallel).

Routes (all under ``/files/enzymeml/{omex_id}``):

=========================  ====================================================
``POST /layout``            plate design -> initial concentrations, groups (G2)
``POST /initial-rates``     batch initial-rate table with one window rule (G3)
``POST /rate-fits``         algebraic rate-law fit / model comparison (G4, G5)
``POST /rate-fits/profile`` profile likelihood of a rate-law fit (G6)
``POST /fit/profile``       profile likelihood of the ODE progress-curve fit (G6)
``POST /simulate``          forward simulation as is_simulated series (G7)
``POST /transforms``        time/value transforms with provenance (G8)
``POST /import-table``      generic CSV/XLSX time-course import (G1)
``GET  /analyses``          stored analyses (``?kind=``)
``GET  /analyses/{id}``     one analysis in full
``DELETE /analyses/{id}``   remove one analysis
=========================  ====================================================
"""

from __future__ import annotations

import json
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.param_functions import Depends
from fastapi.responses import JSONResponse
from loguru import logger
from pydantic import BaseModel, Field
from starlette.concurrency import run_in_threadpool

from labnexus_server.db.dao.enzymeml_dao import (
    DanglingReferenceError,
    DocumentConflictError,
    EntityNotFoundError,
    EnzymeMLDAO,
)
from labnexus_server.db.dao.experiments_dao import DataStoreDAO
from labnexus_server.db.dao.kinetic_analysis_dao import (
    KineticAnalysisDAO,
    analysis_full,
    analysis_summary,
)
from labnexus_server.db.dao.workspace_dao import WorkSpaceDAO
from labnexus_server.db.models.users import User, current_active_user
from labnexus_server.kinetics.fitting import FitOptions, fit_document
from labnexus_server.kinetics.profile import (
    ProfileOptions,
    profile_document_fit,
    profile_rate_fit,
)
from labnexus_server.kinetics.rate_fit import (
    RATE_LAW_TEMPLATES,
    RateFitError,
    RateFitOptions,
    compare_models,
    rate_model_from_dict,
)
from labnexus_server.kinetics.rates import (
    RateError,
    RateOptions,
    WindowRule,
    extract_initial_rates,
)
from labnexus_server.kinetics.simulate import (
    Condition,
    SimulationOptions,
    conditions_from_measurements,
    simulate_document,
)
from labnexus_server.kinetics.system import SystemError_
from labnexus_server.kinetics.tabular import (
    SpeciesColumn,
    TableImportError,
    TableMapping,
    import_table,
    read_table,
)
from labnexus_server.kinetics.transforms import TransformError, apply_transforms
from labnexus_server.kinetics.units import UnitError
from labnexus_server.plate_bridge.layout import LayoutError, apply_layout
from labnexus_server.web.api.kinetics.design import PlateDesign, build_layout
from labnexus_server.web.api.kinetics.views import _json_safe
from labnexus_server.web.api.rest.access import require_file_access
from labnexus_server.web.api.rest.enzymeml_views import _broadcast
from labnexus_server.web.blocking import run_blocking

router = APIRouter()

_SPECIES_COLLECTIONS = {
    "small_molecules": "small_molecule",
    "proteins": "protein",
    "complexes": "complex",
}


# ── shared plumbing ─────────────────────────────────────────────────────────


async def load_v2_document(
    omex_id: UUID,
    user: User,
    datastore_dao: DataStoreDAO,
    workspace_dao: WorkSpaceDAO,
    enzymeml_dao: EnzymeMLDAO,
    *,
    require_edit: bool,
) -> tuple[dict[str, Any], int | None]:
    """Access check, then the document state and its revision."""
    await require_file_access(
        omex_id, user, datastore_dao, workspace_dao, require_edit=require_edit
    )
    if await enzymeml_dao.get_revision(omex_id) is None:
        # Uploaded but never edited: its rows are built on first use.
        await enzymeml_dao.backfill_from_blob(omex_id)
    document = await enzymeml_dao.get_document(omex_id, with_children=False)
    if document is None:
        raise HTTPException(
            status_code=404, detail="No EnzymeML document for this file"
        )
    if document.source_version != "v2":
        raise HTTPException(
            status_code=422,
            detail="This analysis needs an EnzymeML v2 document; convert the v1 document first.",
        )
    state = await enzymeml_dao.get_state(omex_id)
    if state is None:
        raise HTTPException(status_code=404, detail="Document has no stored state")
    return state, document.revision


def document_operations(
    before: dict[str, Any], after: dict[str, Any]
) -> list[dict[str, Any]]:
    """Batch operations turning ``before`` into ``after`` (species + measurements).

    Only creations and whole-entity updates are emitted: these analyses add
    species and measurements and rewrite measurements, never delete. Species
    come first so a new measurement's ``species_id`` resolves.
    """
    operations: list[dict[str, Any]] = []
    for collection, entity_type in _SPECIES_COLLECTIONS.items():
        existing = {str(s.get("id")) for s in before.get(collection) or []}
        for entry in after.get(collection) or []:
            if str(entry.get("id")) not in existing:
                operations.append(
                    {"op": "create", "entity_type": entity_type, "payload": entry}
                )
    old = {str(m.get("id")): m for m in before.get("measurements") or []}
    for measurement in after.get("measurements") or []:
        mid = str(measurement.get("id"))
        if mid not in old:
            operations.append(
                {"op": "create", "entity_type": "measurement", "payload": measurement}
            )
        elif old[mid] != measurement:
            operations.append(
                {
                    "op": "update",
                    "entity_type": "measurement",
                    "entity_id": mid,
                    "payload": measurement,
                }
            )
    return operations


async def _persist(
    omex_id: UUID,
    before: dict[str, Any],
    after: dict[str, Any],
    enzymeml_dao: EnzymeMLDAO,
    user: User,
    expected_revision: int | None,
) -> tuple[int | None, int]:
    """Write ``after`` as one revision and broadcast; returns (revision, ops)."""
    operations = document_operations(before, after)
    if not operations:
        return None, 0
    revision = await apply_and_broadcast(
        omex_id, operations, enzymeml_dao, user, expected_revision
    )
    return revision, len(operations)


async def apply_and_broadcast(
    omex_id: UUID,
    operations: list[dict[str, Any]],
    enzymeml_dao: EnzymeMLDAO,
    user: User,
    expected_revision: int | None = None,
) -> int:
    """Apply operations as one revision, tell open editors, return the revision."""
    try:
        _, revision, _ = await enzymeml_dao.apply_operations(
            omex_id,
            operations,
            user_id=user.id,
            user_label=user.display_name,
            expected_revision=expected_revision,
        )
    except DocumentConflictError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    except EntityNotFoundError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except DanglingReferenceError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    await _broadcast(omex_id, enzymeml_dao, user)
    return revision


async def _store(
    analysis_dao: KineticAnalysisDAO,
    omex_id: UUID,
    kind: str,
    parameters: dict[str, Any],
    result: dict[str, Any],
    user: User,
    *,
    label: str | None,
    revision: int | None,
    source: UUID | None = None,
) -> str:
    row = await analysis_dao.create(
        omex_id,
        kind,
        _json_safe(parameters),
        _json_safe(result),
        label=label,
        document_revision=revision,
        source_analysis_id=source,
        created_by=user.id,
    )
    return str(row.id)


async def _rows_from(
    analysis_dao: KineticAnalysisDAO,
    omex_id: UUID,
    analysis_id: UUID | None,
    rows: list[dict[str, Any]] | None,
) -> list[dict[str, Any]]:
    """Rate-table rows from a stored ``initial_rates`` analysis, or inline."""
    if rows is not None:
        return rows
    if analysis_id is None:
        raise HTTPException(
            status_code=422, detail="Pass rates_analysis_id or inline rows."
        )
    stored = await analysis_dao.get(omex_id, analysis_id)
    if stored is None or stored.kind != "initial_rates":
        raise HTTPException(
            status_code=404,
            detail="No initial-rate analysis with that id for this file",
        )
    return list((stored.result or {}).get("rows") or [])


# ── G2: plate design ────────────────────────────────────────────────────────


class LayoutRequest(PlateDesign):
    """A plate design plus what to do with the result."""

    persist: bool = False
    expected_revision: int | None = None
    store: bool = True
    label: str | None = None


@router.post("/files/enzymeml/{omex_id}/layout", response_class=JSONResponse)
async def apply_plate_layout(
    omex_id: UUID,
    body: LayoutRequest,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    enzymeml_dao: EnzymeMLDAO = Depends(),
    analysis_dao: KineticAnalysisDAO = Depends(),
) -> JSONResponse:
    """Apply a plate design: per-well concentrations, replicate groups, blanks."""
    state, revision = await load_v2_document(
        omex_id,
        user,
        datastore_dao,
        workspace_dao,
        enzymeml_dao,
        require_edit=body.persist,
    )
    wells = [str(m.get("name") or m.get("id")) for m in state.get("measurements") or []]
    try:
        layout, provenance = await run_blocking(
            build_layout, body, wells, state.get("name")
        )
        result = await run_blocking(apply_layout, state, layout)
    except (LayoutError, UnitError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    payload: dict[str, Any] = {
        "layout": layout.as_dict(),
        "audit": result.as_dict(),
        "provenance": provenance,
        "persisted": False,
    }
    if body.persist:
        new_revision, count = await _persist(
            omex_id, state, result.document, enzymeml_dao, user, body.expected_revision
        )
        payload.update(persisted=True, revision=new_revision, operations=count)
        revision = new_revision or revision
    if body.store:
        payload["analysis_id"] = await _store(
            analysis_dao,
            omex_id,
            "layout",
            body.model_dump(exclude={"ot2_protocol"})
            | {
                "ot2_protocol_chars": len(body.ot2_protocol or ""),
            },
            payload,
            user,
            label=body.label,
            revision=revision,
        )
    return JSONResponse(_json_safe(payload))


# ── G3: initial rates ───────────────────────────────────────────────────────


class WindowRequest(BaseModel):
    """Window rule, see :class:`~labnexus_server.kinetics.rates.WindowRule`."""

    mode: Literal["fixed", "auto"] = "auto"
    t_start: float | None = None
    t_end: float | None = None
    min_points: int = Field(default=5, ge=3)
    r2_threshold: float = Field(default=0.98, ge=0, le=1)
    max_start_skip: int = Field(default=3, ge=0)


class InitialRatesRequest(BaseModel):
    """Options, see :class:`~labnexus_server.kinetics.rates.RateOptions`."""

    window: WindowRequest = Field(default_factory=WindowRequest)
    signal_species: str | None = None
    measurement_ids: list[str] | None = None
    time_unit: str = "min"
    blanks: Literal["auto", "none"] | list[str] = "auto"
    signal_direction: Literal["increase", "decrease"] = "increase"
    extinction_coefficient: float | None = Field(default=None, gt=0)
    extinction_unit: str = "1 / mM / cm"
    path_length_cm: float | None = Field(default=None, gt=0)
    coupling_factor: float = Field(default=1.0, gt=0)
    concentration_unit: str = "mM"
    protein_id: str | None = None
    protein_concentration: float | None = Field(default=None, gt=0)
    protein_unit: str = "mg / ml"
    specific_rate_unit: str = "umol / min / mg"
    store: bool = True
    label: str | None = None


@router.post("/files/enzymeml/{omex_id}/initial-rates", response_class=JSONResponse)
async def initial_rates(
    omex_id: UUID,
    body: InitialRatesRequest,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    enzymeml_dao: EnzymeMLDAO = Depends(),
    analysis_dao: KineticAnalysisDAO = Depends(),
) -> JSONResponse:
    """One initial rate per measurement under a single, recorded window rule."""
    state, revision = await load_v2_document(
        omex_id, user, datastore_dao, workspace_dao, enzymeml_dao, require_edit=False
    )
    options = RateOptions(
        window=WindowRule(**body.window.model_dump()),
        **body.model_dump(exclude={"window", "store", "label"}),
    )
    try:
        table = await run_blocking(extract_initial_rates, state, options)
    except (RateError, UnitError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    payload = table.as_dict()
    if body.store:
        payload["analysis_id"] = await _store(
            analysis_dao,
            omex_id,
            "initial_rates",
            body.model_dump(),
            table.as_dict(),
            user,
            label=body.label,
            revision=revision,
        )
    return JSONResponse(_json_safe(payload))


# ── G4 / G5: rate-law fits and model comparison ─────────────────────────────


class RateFitRequest(BaseModel):
    """Fit one or more rate laws to a rate table."""

    rates_analysis_id: UUID | None = None
    rows: list[dict[str, Any]] | None = None
    models: list[dict[str, Any]] = Field(min_length=1, max_length=20)
    """Each: ``name``, ``expression`` or ``template``, ``variables``
    (symbol -> species id), optional ``parameters`` guesses."""
    rate_field: Literal["rate", "specific_rate"] = "specific_rate"
    concentration_unit: str = "mM"
    weighting: Literal["none", "stderr", "replicate"] = "none"
    group_ids: list[str] | None = None
    measurement_ids: list[str] | None = None
    include_blanks: bool = False
    n_starts: int = Field(default=8, ge=1, le=64)
    seed: int = 0
    criterion: Literal["aicc", "aic", "bic"] = "aicc"
    store: bool = True
    label: str | None = None


def _rate_options(body: Any) -> RateFitOptions:
    return RateFitOptions(
        rate_field=body.rate_field,
        concentration_unit=body.concentration_unit,
        weighting=body.weighting,
        group_ids=body.group_ids,
        measurement_ids=body.measurement_ids,
        include_blanks=body.include_blanks,
        n_starts=body.n_starts,
        seed=body.seed,
    )


@router.get("/kinetics/rate-law-templates", response_class=JSONResponse)
async def rate_law_templates(user: User = Depends(current_active_user)) -> JSONResponse:
    """Generic rate-law templates (placeholders ``A``, ``B``, ``C``)."""
    return JSONResponse(RATE_LAW_TEMPLATES)


@router.post("/files/enzymeml/{omex_id}/rate-fits", response_class=JSONResponse)
async def rate_fits(
    omex_id: UUID,
    body: RateFitRequest,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    analysis_dao: KineticAnalysisDAO = Depends(),
) -> JSONResponse:
    """Fit candidate rate laws to the same rows and rank them; every fit is kept."""
    await require_file_access(
        omex_id, user, datastore_dao, workspace_dao, require_edit=False
    )
    rows = await _rows_from(analysis_dao, omex_id, body.rates_analysis_id, body.rows)
    try:
        models = [rate_model_from_dict(m) for m in body.models]
    except (RateFitError, KeyError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    comparison = await run_in_threadpool(
        compare_models, rows, models, _rate_options(body), criterion=body.criterion
    )
    if not comparison.fits:
        raise HTTPException(
            status_code=422,
            detail={
                "message": "no model could be fitted",
                "failures": comparison.failures,
            },
        )
    payload = comparison.as_dict()
    if body.store:
        payload["analysis_id"] = await _store(
            analysis_dao,
            omex_id,
            "model_comparison",
            body.model_dump(mode="json", exclude={"rows"}),
            comparison.as_dict(),
            user,
            label=body.label,
            revision=None,
            source=body.rates_analysis_id,
        )
    return JSONResponse(_json_safe(payload))


# ── G6: profile likelihood ──────────────────────────────────────────────────


class ProfileRequest(BaseModel):
    """Scan options, see :class:`~labnexus_server.kinetics.profile.ProfileOptions`."""

    symbols: list[str] | None = None
    n_points: int = Field(default=31, ge=5, le=201)
    span_decades: float = Field(default=1.5, gt=0, le=6)
    span_stderr: float = Field(default=10.0, gt=0)
    level: float = Field(default=0.95, gt=0, lt=1)
    threshold_mode: Literal["likelihood_ratio", "absolute"] = "likelihood_ratio"
    refine_steps: int = Field(default=12, ge=0, le=40)

    def options(self) -> ProfileOptions:
        return ProfileOptions(
            n_points=self.n_points,
            span_decades=self.span_decades,
            span_stderr=self.span_stderr,
            level=self.level,
            threshold_mode=self.threshold_mode,
            refine_steps=self.refine_steps,
        )


class RateProfileRequest(ProfileRequest):
    """Profile one rate law fitted to a rate table."""

    rates_analysis_id: UUID | None = None
    rows: list[dict[str, Any]] | None = None
    model: dict[str, Any]
    rate_field: Literal["rate", "specific_rate"] = "specific_rate"
    concentration_unit: str = "mM"
    weighting: Literal["none", "stderr", "replicate"] = "none"
    group_ids: list[str] | None = None
    measurement_ids: list[str] | None = None
    include_blanks: bool = False
    n_starts: int = Field(default=8, ge=1, le=64)
    seed: int = 0
    store: bool = True
    label: str | None = None


def _profile_rates(
    rows: list[dict[str, Any]], body: RateProfileRequest
) -> dict[str, Any]:
    from labnexus_server.kinetics.rate_fit import fit_rate_law

    model = rate_model_from_dict(body.model)
    options = _rate_options(body)
    fit = fit_rate_law(rows, model, options)
    profiles = profile_rate_fit(
        rows, model, fit, options, symbols=body.symbols, profile_options=body.options()
    )
    return {"fit": fit.as_dict(), "profiles": [p.as_dict() for p in profiles]}


@router.post("/files/enzymeml/{omex_id}/rate-fits/profile", response_class=JSONResponse)
async def rate_fit_profile(
    omex_id: UUID,
    body: RateProfileRequest,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    analysis_dao: KineticAnalysisDAO = Depends(),
) -> JSONResponse:
    """Profile-likelihood CIs and identifiability verdicts for a rate-law fit."""
    await require_file_access(
        omex_id, user, datastore_dao, workspace_dao, require_edit=False
    )
    rows = await _rows_from(analysis_dao, omex_id, body.rates_analysis_id, body.rows)
    try:
        payload = await run_in_threadpool(_profile_rates, rows, body)
    except (RateFitError, ValueError, KeyError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if body.store:
        payload["analysis_id"] = await _store(
            analysis_dao,
            omex_id,
            "profile",
            body.model_dump(mode="json", exclude={"rows"}) | {"target": "rate_fit"},
            payload,
            user,
            label=body.label,
            revision=None,
            source=body.rates_analysis_id,
        )
    return JSONResponse(_json_safe(payload))


class DocumentProfileRequest(ProfileRequest):
    """Profile the ODE progress-curve fit of the document."""

    n_starts: int = Field(default=6, ge=1, le=64)
    seed: int = 0
    weighting: Literal["none", "series_range", "replicate"] = "none"
    measurement_ids: list[str] | None = None
    group_ids: list[str] | None = None
    store: bool = True
    label: str | None = None


def _profile_document(
    state: dict[str, Any], body: DocumentProfileRequest
) -> dict[str, Any]:
    options = FitOptions(
        n_starts=body.n_starts,
        seed=body.seed,
        weighting=body.weighting,
        measurement_ids=body.measurement_ids,
        group_ids=body.group_ids,
    )
    result, _ = fit_document(state, options)
    from labnexus_server.kinetics.fitting import select_measurements

    subset, _ = select_measurements(state, body.measurement_ids, body.group_ids)
    profiles = profile_document_fit(
        subset,
        result,
        FitOptions(seed=body.seed, weighting=body.weighting),
        symbols=body.symbols,
        profile_options=body.options(),
    )
    return {"fit": result.as_dict(), "profiles": [p.as_dict() for p in profiles]}


@router.post("/files/enzymeml/{omex_id}/fit/profile", response_class=JSONResponse)
async def document_fit_profile(
    omex_id: UUID,
    body: DocumentProfileRequest,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    enzymeml_dao: EnzymeMLDAO = Depends(),
    analysis_dao: KineticAnalysisDAO = Depends(),
) -> JSONResponse:
    """Profile likelihood of the progress-curve (ODE) fit; expensive."""
    state, revision = await load_v2_document(
        omex_id, user, datastore_dao, workspace_dao, enzymeml_dao, require_edit=False
    )
    try:
        payload = await run_in_threadpool(_profile_document, state, body)
    except (SystemError_, ValueError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    if body.store:
        payload["analysis_id"] = await _store(
            analysis_dao,
            omex_id,
            "profile",
            body.model_dump(mode="json") | {"target": "progress_fit"},
            payload,
            user,
            label=body.label,
            revision=revision,
        )
    return JSONResponse(_json_safe(payload))


# ── G7: simulation ──────────────────────────────────────────────────────────


class ConditionRequest(BaseModel):
    """One simulated condition."""

    initial: dict[str, float]
    times: list[float] = Field(min_length=2, max_length=100_000)
    name: str | None = None
    unit: str | None = None
    time_unit: str | None = None
    group_id: str | None = None


class SimulateRequest(BaseModel):
    """Conditions to simulate, or ``from_measurements`` for overlays."""

    conditions: list[ConditionRequest] = Field(default_factory=list, max_length=500)
    from_measurements: bool = False
    measurement_ids: list[str] | None = None
    parameters: dict[str, float] = Field(default_factory=dict)
    noise: Literal["none", "multiplicative", "additive"] = "none"
    noise_level: float = Field(default=0.0, ge=0)
    seed: int = 0
    species: list[str] | None = None
    id_prefix: str = "sim"
    persist: bool = False
    expected_revision: int | None = None
    store: bool = True
    label: str | None = None


def _simulate(state: dict[str, Any], body: SimulateRequest) -> dict[str, Any]:
    conditions = [Condition(**c.model_dump()) for c in body.conditions]
    if body.from_measurements:
        conditions.extend(conditions_from_measurements(state, body.measurement_ids))
    if not conditions:
        msg = "nothing to simulate: pass conditions or from_measurements"
        raise SystemError_(msg)
    taken = {str(m.get("id")) for m in state.get("measurements") or []}
    prefix = body.id_prefix
    suffix = 1
    while any(f"{prefix}_{i}" in taken for i in range(1, len(conditions) + 1)):
        suffix += 1
        prefix = f"{body.id_prefix}{suffix}"
    result = simulate_document(
        state,
        conditions,
        SimulationOptions(
            parameters=body.parameters,
            noise=body.noise,
            noise_level=body.noise_level,
            seed=body.seed,
            species=body.species,
            id_prefix=prefix,
        ),
    )
    return result.as_dict()


@router.post("/files/enzymeml/{omex_id}/simulate", response_class=JSONResponse)
async def simulate(
    omex_id: UUID,
    body: SimulateRequest,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    enzymeml_dao: EnzymeMLDAO = Depends(),
    analysis_dao: KineticAnalysisDAO = Depends(),
) -> JSONResponse:
    """Simulate the document's model; optionally add the series as measurements."""
    state, revision = await load_v2_document(
        omex_id,
        user,
        datastore_dao,
        workspace_dao,
        enzymeml_dao,
        require_edit=body.persist,
    )
    try:
        result = await run_in_threadpool(_simulate, state, body)
    except (SystemError_, UnitError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    payload: dict[str, Any] = {**result, "persisted": False}
    if body.persist:
        after = {
            **state,
            "measurements": [
                *(state.get("measurements") or []),
                *result["measurements"],
            ],
        }
        new_revision, count = await _persist(
            omex_id, state, after, enzymeml_dao, user, body.expected_revision
        )
        payload.update(persisted=True, revision=new_revision, operations=count)
        revision = new_revision or revision
    if body.store:
        summary = {k: v for k, v in result.items() if k != "measurements"}
        summary["measurement_ids"] = [m["id"] for m in result["measurements"]]
        payload["analysis_id"] = await _store(
            analysis_dao,
            omex_id,
            "simulation",
            body.model_dump(mode="json"),
            summary,
            user,
            label=body.label,
            revision=revision,
        )
    return JSONResponse(_json_safe(payload))


# ── G8: transforms ──────────────────────────────────────────────────────────


class TransformRequest(BaseModel):
    """Ordered operations, see :mod:`labnexus_server.kinetics.transforms`."""

    operations: list[dict[str, Any]] = Field(min_length=1, max_length=50)
    persist: bool = False
    expected_revision: int | None = None
    store: bool = True
    label: str | None = None


@router.post("/files/enzymeml/{omex_id}/transforms", response_class=JSONResponse)
async def transforms(
    omex_id: UUID,
    body: TransformRequest,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    enzymeml_dao: EnzymeMLDAO = Depends(),
    analysis_dao: KineticAnalysisDAO = Depends(),
) -> JSONResponse:
    """Apply time/value transforms; the provenance record is stored either way."""
    state, revision = await load_v2_document(
        omex_id,
        user,
        datastore_dao,
        workspace_dao,
        enzymeml_dao,
        require_edit=body.persist,
    )
    try:
        result = await run_blocking(apply_transforms, state, body.operations)
    except TransformError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    payload: dict[str, Any] = {**result.as_dict(), "persisted": False}
    if body.persist:
        new_revision, count = await _persist(
            omex_id, state, result.document, enzymeml_dao, user, body.expected_revision
        )
        payload.update(persisted=True, revision=new_revision, operations=count)
        payload["base_revision"] = revision
        revision = new_revision or revision
    else:
        payload["document"] = result.document
    if body.store:
        payload["analysis_id"] = await _store(
            analysis_dao,
            omex_id,
            "transform",
            body.model_dump(mode="json"),
            result.as_dict() | {"persisted": body.persist},
            user,
            label=body.label,
            revision=revision,
        )
    return JSONResponse(_json_safe(payload))


# ── G1: tabular import ──────────────────────────────────────────────────────


def _import(content: bytes, file_name: str, mapping: TableMapping) -> Any:
    rows = read_table(content, file_name, mapping.sheet)
    return import_table(rows, mapping)


@router.post("/files/enzymeml/{omex_id}/import-table", response_class=JSONResponse)
async def import_time_course_table(
    omex_id: UUID,
    file: Annotated[UploadFile, File(description="CSV, TSV or XLSX table")],
    mapping: Annotated[str, Form(description="TableMapping as JSON")],
    persist: Annotated[bool, Form()] = False,
    expected_revision: Annotated[int | None, Form()] = None,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    enzymeml_dao: EnzymeMLDAO = Depends(),
    analysis_dao: KineticAnalysisDAO = Depends(),
) -> JSONResponse:
    """Import time courses from a table, flagged as having no instrument provenance."""
    state, revision = await load_v2_document(
        omex_id, user, datastore_dao, workspace_dao, enzymeml_dao, require_edit=persist
    )
    try:
        raw = json.loads(mapping)
        raw["species_columns"] = [
            SpeciesColumn(**c) for c in raw.get("species_columns") or []
        ]
        table_mapping = TableMapping(**raw)
    except (json.JSONDecodeError, TypeError) as exc:
        raise HTTPException(status_code=422, detail=f"invalid mapping: {exc}") from exc
    content = await file.read()
    try:
        result = await run_blocking(
            _import, content, str(file.filename or "table.csv"), table_mapping
        )
    except TableImportError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc

    taken = {str(m.get("id")) for m in state.get("measurements") or []}
    for measurement in result.measurements:
        base, n = measurement["id"], 1
        while measurement["id"] in taken:
            n += 1
            measurement["id"] = f"{base}_{n}"
        taken.add(measurement["id"])
    after = {
        **state,
        "measurements": [*(state.get("measurements") or []), *result.measurements],
    }
    declared = {
        str(s.get("id")) for k in _SPECIES_COLLECTIONS for s in state.get(k) or []
    }
    new_species = [s for s in dict.fromkeys(result.species) if s not in declared]
    if new_species:
        vessel = ((state.get("vessels") or [{}])[0]).get("id")
        after["small_molecules"] = [
            *(state.get("small_molecules") or []),
            *(
                {"id": s, "name": s, "constant": False, "vessel_id": vessel}
                for s in new_species
            ),
        ]
        result.requires_curation.append(
            f"species {new_species} were created from column mappings with their id "
            "as name; curate their identity",
        )
    payload: dict[str, Any] = {**result.as_dict(), "persisted": False}
    if persist:
        new_revision, count = await _persist(
            omex_id, state, after, enzymeml_dao, user, expected_revision
        )
        payload.update(persisted=True, revision=new_revision, operations=count)
        revision = new_revision or revision
    else:
        payload["measurements"] = result.measurements
    payload["analysis_id"] = await _store(
        analysis_dao,
        omex_id,
        "table_import",
        {
            "file_name": file.filename,
            "mapping": json.loads(mapping),
            "persist": persist,
        },
        result.as_dict(),
        user,
        label=file.filename,
        revision=revision,
    )
    logger.info(
        "Imported {} measurement(s) from table into {}",
        len(result.measurements),
        omex_id,
    )
    return JSONResponse(_json_safe(payload))


# ── stored analyses ─────────────────────────────────────────────────────────


@router.get("/files/enzymeml/{omex_id}/analyses", response_class=JSONResponse)
async def list_analyses(
    omex_id: UUID,
    kind: str | None = None,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    analysis_dao: KineticAnalysisDAO = Depends(),
) -> JSONResponse:
    """Stored analyses of a document, newest first (without results)."""
    await require_file_access(omex_id, user, datastore_dao, workspace_dao)
    rows = await analysis_dao.list_for_file(omex_id, kind)
    return JSONResponse([analysis_summary(r) for r in rows])


@router.get(
    "/files/enzymeml/{omex_id}/analyses/{analysis_id}", response_class=JSONResponse
)
async def get_analysis(
    omex_id: UUID,
    analysis_id: UUID,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    analysis_dao: KineticAnalysisDAO = Depends(),
) -> JSONResponse:
    """One stored analysis, with its options and result."""
    await require_file_access(omex_id, user, datastore_dao, workspace_dao)
    row = await analysis_dao.get(omex_id, analysis_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Analysis not found")
    return JSONResponse(_json_safe(analysis_full(row)))


@router.delete("/files/enzymeml/{omex_id}/analyses/{analysis_id}", status_code=204)
async def delete_analysis(
    omex_id: UUID,
    analysis_id: UUID,
    user: User = Depends(current_active_user),
    datastore_dao: DataStoreDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
    analysis_dao: KineticAnalysisDAO = Depends(),
) -> None:
    """Delete one stored analysis (needs edit access)."""
    await require_file_access(
        omex_id, user, datastore_dao, workspace_dao, require_edit=True
    )
    if not await analysis_dao.delete(omex_id, analysis_id):
        raise HTTPException(status_code=404, detail="Analysis not found")


__all__ = ["LayoutRequest", "document_operations", "router"]
