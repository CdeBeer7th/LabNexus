// src/utils/analysis-api.ts
// Typed client for the case-study analysis routes
// (labnexus_server/web/api/kinetics/analysis_views.py), all under
// /api/files/enzymeml/{id}/:
//
//   layout             plate design → initial concentrations, group_id, blanks
//   initial-rates      one rate per well under one window rule
//   rate-fits          algebraic rate laws, ranked by AICc / AIC / BIC
//   rate-fits/profile  profile likelihood of one rate law
//   fit/profile        profile likelihood of the progress-curve (ODE) fit
//   simulate           forward simulation into is_simulated measurements
//   transforms         ordered time/value transforms with provenance
//   import-table       CSV/XLSX time courses (no instrument provenance)
//   analyses           stored results (list / get / delete)
//
// Results are kept server-side in `kinetic_analyses`, next to the document
// revision they read or wrote, so every number on these screens can be traced
// back to its options later.

import { apiFetch } from "./api-fetch";
import { EnzymeMLApiError } from "./enzymeml-api";

type AnyRecord = Record<string, any>;

// ── transport ───────────────────────────────────────────────────────────────

function messageFrom(detail: unknown, status: number): string {
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
        return detail
            .map((d) => (d && typeof d === "object" && "msg" in d ? String((d as AnyRecord).msg) : JSON.stringify(d)))
            .join("; ");
    }
    if (detail && typeof detail === "object" && "message" in detail) return String((detail as AnyRecord).message);
    return `Request failed with status ${status}`;
}

async function send<T>(url: string, init: RequestInit): Promise<T> {
    const response = await apiFetch(url, { credentials: "same-origin", ...init });
    if (!response.ok) {
        let detail: unknown = null;
        try {
            const body = await response.json();
            detail = body?.detail ?? body;
        } catch {
            detail = await response.text().catch(() => null);
        }
        throw new EnzymeMLApiError(response.status, detail, messageFrom(detail, response.status));
    }
    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
}

function postJson<T>(url: string, body: unknown): Promise<T> {
    return send<T>(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body ?? {}),
    });
}

const base = (omexId: string) => `/api/files/enzymeml/${encodeURIComponent(omexId)}`;

// ── shared ──────────────────────────────────────────────────────────────────

/** What every analysis request can carry. */
export interface StoreOptions {
    store?: boolean;
    label?: string | null;
}

export interface PersistOptions {
    persist?: boolean;
    expected_revision?: number | null;
}

export interface Persisted {
    persisted: boolean;
    revision?: number | null;
    operations?: number;
    analysis_id?: string;
}

export interface ConcentrationValue {
    value: number;
    unit: string;
}

// ── plate design ────────────────────────────────────────────────────────────

export interface Stock {
    species_id: string;
    concentration: number;
    unit?: string;
}

export interface LayoutRequest extends StoreOptions, PersistOptions {
    layout_csv?: string | null;
    layout?: AnyRecord | null;
    ot2_protocol?: string | null;
    /** Protocol source label (e.g. a tube variable) → what it holds. */
    ot2_stocks?: Record<string, Stock>;
    final_volume_ul?: number | null;
    file_name?: string | null;
    file_name_concentrations?: { species_id: string; default_unit?: string }[];
    constants?: Record<string, Stock>;
    proteins?: string[];
}

export interface LayoutWell {
    well: string;
    role: string;
    group: string | null;
    concentrations: Record<string, ConcentrationValue>;
}

export interface LayoutResponse extends Persisted {
    layout: { wells: LayoutWell[]; proteins: string[]; metadata: Record<string, string>; notes: string[] };
    audit: {
        matched_wells: string[];
        unmatched_layout_wells: string[];
        measurements_without_design: string[];
        blank_measurements: string[];
        created_species: string[];
        notes: string[];
    };
    provenance: {
        layout?: string;
        ot2_variables?: AnyRecord;
        ot2_transfers?: { well: string; source: string; volume_ul: number; line: number }[];
        ot2_unresolved?: string[];
        file_name?: string;
    };
}

export function applyPlateLayout(omexId: string, request: LayoutRequest): Promise<LayoutResponse> {
    return postJson(`${base(omexId)}/layout`, request);
}

// ── initial rates ───────────────────────────────────────────────────────────

export interface WindowRule {
    mode: "fixed" | "auto";
    t_start?: number | null;
    t_end?: number | null;
    min_points?: number;
    r2_threshold?: number;
    max_start_skip?: number;
}

export interface InitialRatesRequest extends StoreOptions {
    window: WindowRule;
    signal_species?: string | null;
    measurement_ids?: string[] | null;
    time_unit?: string;
    blanks?: "auto" | "none" | string[];
    signal_direction?: "increase" | "decrease";
    extinction_coefficient?: number | null;
    extinction_unit?: string;
    path_length_cm?: number | null;
    coupling_factor?: number;
    concentration_unit?: string;
    protein_id?: string | null;
    protein_concentration?: number | null;
    protein_unit?: string;
    specific_rate_unit?: string;
}

export interface RateRow {
    measurement_id: string;
    name: string;
    group_id: string | null;
    is_blank: boolean;
    species_id: string | null;
    data_type: string | null;
    window: {
        t_start: number;
        t_end: number;
        n_points: number;
        slope: number;
        slope_stderr: number | null;
        intercept: number;
        r_squared: number | null;
    } | null;
    blank_corrected_slope: number | null;
    rate: number | null;
    rate_stderr: number | null;
    specific_rate: number | null;
    specific_rate_stderr: number | null;
    concentrations: Record<string, ConcentrationValue & { unit_definition?: AnyRecord }>;
    flags: string[];
}

export interface RateTable {
    options: InitialRatesRequest;
    time_unit: string;
    signal_unit: string | null;
    rate_unit: string | null;
    specific_rate_unit: string | null;
    blank_slope: number | null;
    blank_slope_stderr: number | null;
    blank_ids: string[];
    rows: RateRow[];
    notes: string[];
    warnings: string[];
    analysis_id?: string;
}

export function extractInitialRates(omexId: string, request: InitialRatesRequest): Promise<RateTable> {
    return postJson(`${base(omexId)}/initial-rates`, request);
}

// ── rate-law fits ───────────────────────────────────────────────────────────

export interface RateLawTemplate {
    expression: string;
    description: string;
}

export function fetchRateLawTemplates(): Promise<Record<string, RateLawTemplate>> {
    return send("/api/kinetics/rate-law-templates", { method: "GET" });
}

export interface ParameterGuess {
    symbol: string;
    initial?: number | null;
    lower?: number | null;
    upper?: number | null;
    vary?: boolean;
}

export interface RateModelSpec {
    name?: string;
    template?: string;
    expression?: string;
    /** Expression symbol → species id in the rate table. */
    variables?: Record<string, string>;
    parameters?: ParameterGuess[];
}

export type RateWeighting = "none" | "stderr" | "replicate";
export type Criterion = "aicc" | "aic" | "bic";

export interface RateFitCommon {
    rates_analysis_id?: string | null;
    rows?: AnyRecord[] | null;
    rate_field?: "rate" | "specific_rate";
    concentration_unit?: string;
    weighting?: RateWeighting;
    group_ids?: string[] | null;
    measurement_ids?: string[] | null;
    include_blanks?: boolean;
    n_starts?: number;
    seed?: number;
}

export interface RateFitRequest extends RateFitCommon, StoreOptions {
    models: RateModelSpec[];
    criterion?: Criterion;
}

export interface RateEstimate {
    symbol: string;
    value: number;
    stderr: number | null;
    relative_stderr: number | null;
    ci_lower: number | null;
    ci_upper: number | null;
    initial: number | null;
    lower: number | null;
    upper: number | null;
    vary: boolean;
    at_bound: string | null;
}

export interface RateFitRow {
    measurement_id: string;
    group_id: string | null;
    observed: number;
    predicted: number;
    residual: number;
    sigma: number;
    [variable: string]: number | string | null;
}

export interface RateFit {
    model: { name: string; expression: string; variables: Record<string, string> };
    parameters: RateEstimate[];
    converged: boolean;
    message: string;
    n_points: number;
    n_parameters: number;
    ssr: number | null;
    chi2: number | null;
    reduced_chi2: number | null;
    aic: number | null;
    aicc: number | null;
    bic: number | null;
    r_squared: number | null;
    correlation: { symbols: string[]; matrix: (number | null)[][] };
    weighting: string;
    rows: RateFitRow[];
    notes: string[];
    warnings: string[];
}

export interface ComparisonRow {
    rank: number;
    model: string;
    n_parameters: number;
    n_points: number;
    ssr: number | null;
    chi2: number | null;
    reduced_chi2: number | null;
    aic: number | null;
    aicc: number | null;
    bic: number | null;
    akaike_weight: number;
    converged: boolean;
    warnings: number;
    [delta: `delta_${string}`]: number;
}

export interface ModelComparison {
    criterion: Criterion;
    table: ComparisonRow[];
    fits: RateFit[];
    failures: { model: string; error: string }[] | AnyRecord[];
    notes: string[];
    analysis_id?: string;
}

export function fitRateLaws(omexId: string, request: RateFitRequest): Promise<ModelComparison> {
    return postJson(`${base(omexId)}/rate-fits`, request);
}

// ── profile likelihood ──────────────────────────────────────────────────────

export interface ProfileOptions {
    symbols?: string[] | null;
    n_points?: number;
    span_decades?: number;
    span_stderr?: number;
    level?: number;
    threshold_mode?: "likelihood_ratio" | "absolute";
    refine_steps?: number;
}

export type Verdict = "identifiable" | "practically_non_identifiable" | "structurally_non_identifiable";

export interface ParameterProfile {
    symbol: string;
    estimate: number;
    chi2_0: number;
    n_points_data: number;
    threshold_ratio: number;
    threshold_delta_chi2: number;
    threshold_mode: string;
    ci_lower: number | null;
    ci_upper: number | null;
    verdict: Verdict;
    scanned: number[];
    points: { value: number; chi2: number; ratio: number; others: Record<string, number> }[];
    notes: string[];
}

export interface ProfileResponse {
    fit: AnyRecord;
    profiles: ParameterProfile[];
    analysis_id?: string;
}

export interface RateProfileRequest extends RateFitCommon, ProfileOptions, StoreOptions {
    model: RateModelSpec;
}

export function profileRateLaw(omexId: string, request: RateProfileRequest): Promise<ProfileResponse> {
    return postJson(`${base(omexId)}/rate-fits/profile`, request);
}

export interface DocumentProfileRequest extends ProfileOptions, StoreOptions {
    n_starts?: number;
    seed?: number;
    weighting?: "none" | "series_range" | "replicate";
    measurement_ids?: string[] | null;
    group_ids?: string[] | null;
}

export function profileProgressFit(omexId: string, request: DocumentProfileRequest): Promise<ProfileResponse> {
    return postJson(`${base(omexId)}/fit/profile`, request);
}

// ── simulation ──────────────────────────────────────────────────────────────

export interface SimulationCondition {
    initial: Record<string, number>;
    times: number[];
    name?: string | null;
    unit?: string | null;
    time_unit?: string | null;
    group_id?: string | null;
}

export interface SimulateRequest extends StoreOptions, PersistOptions {
    conditions?: SimulationCondition[];
    from_measurements?: boolean;
    measurement_ids?: string[] | null;
    parameters?: Record<string, number>;
    noise?: "none" | "multiplicative" | "additive";
    noise_level?: number;
    seed?: number;
    species?: string[] | null;
    id_prefix?: string;
}

export interface SimulateResponse extends Persisted {
    measurements: AnyRecord[];
    parameters: Record<string, number>;
    concentration_unit: string;
    time_unit: string;
    notes: string[];
}

export function simulateDocument(omexId: string, request: SimulateRequest): Promise<SimulateResponse> {
    return postJson(`${base(omexId)}/simulate`, request);
}

// ── transforms ──────────────────────────────────────────────────────────────

export type TransformOp = "time_offset" | "time_zero" | "time_scale" | "trim" | "value_offset" | "value_scale";

export interface TransformOperation {
    op: TransformOp;
    value?: number | null;
    t_min?: number | null;
    t_max?: number | null;
    unit?: string | null;
    measurement_ids?: string[] | null;
    group_ids?: string[] | null;
    species_ids?: string[] | null;
}

export interface TransformResponse extends Persisted {
    steps: (TransformOperation & { step: number; series: number; measurements: string[]; points_removed?: number })[];
    changed_measurements: string[];
    notes: string[];
    document?: AnyRecord;
    base_revision?: number | null;
}

export function applyTransforms(
    omexId: string,
    request: { operations: TransformOperation[] } & StoreOptions & PersistOptions,
): Promise<TransformResponse> {
    return postJson(`${base(omexId)}/transforms`, request);
}

// ── table import ────────────────────────────────────────────────────────────

export interface SpeciesColumn {
    column: string;
    species_id: string;
    unit?: string;
    data_type?: string;
}

export interface TableMapping {
    time_column: string;
    time_unit?: string;
    columns_are?: "measurements" | "species";
    species_id?: string | null;
    unit?: string;
    data_type?: string;
    value_columns?: string[] | null;
    species_columns?: SpeciesColumn[];
    measurement_column?: string | null;
    group_column?: string | null;
    sheet?: string | null;
    id_prefix?: string;
}

export interface TableImportResponse extends Persisted {
    measurement_count: number;
    species: string[];
    rows_read: number;
    notes: string[];
    requires_curation: string[];
    measurements?: AnyRecord[];
}

export function importTable(
    omexId: string,
    file: File,
    mapping: TableMapping,
    options: PersistOptions = {},
): Promise<TableImportResponse> {
    const form = new FormData();
    form.append("file", file);
    form.append("mapping", JSON.stringify(mapping));
    form.append("persist", options.persist ? "true" : "false");
    if (options.expected_revision != null) form.append("expected_revision", String(options.expected_revision));
    return send(`${base(omexId)}/import-table`, { method: "POST", body: form });
}

// ── stored analyses ─────────────────────────────────────────────────────────

export type AnalysisKind =
    | "layout"
    | "initial_rates"
    | "model_comparison"
    | "profile"
    | "progress_fit"
    | "simulation"
    | "transform"
    | "table_import";

export interface AnalysisSummary {
    id: string;
    file_id: string;
    kind: AnalysisKind | string;
    label: string | null;
    document_revision: number | null;
    source_analysis_id: string | null;
    created_by: string | null;
    created_at: string | null;
}

export interface AnalysisFull extends AnalysisSummary {
    parameters: AnyRecord;
    result: AnyRecord;
}

export function listAnalyses(omexId: string, kind?: AnalysisKind): Promise<AnalysisSummary[]> {
    const query = kind ? `?kind=${encodeURIComponent(kind)}` : "";
    return send(`${base(omexId)}/analyses${query}`, { method: "GET" });
}

export function fetchAnalysis(omexId: string, analysisId: string): Promise<AnalysisFull> {
    return send(`${base(omexId)}/analyses/${encodeURIComponent(analysisId)}`, { method: "GET" });
}

export function deleteAnalysis(omexId: string, analysisId: string): Promise<void> {
    return send(`${base(omexId)}/analyses/${encodeURIComponent(analysisId)}`, { method: "DELETE" });
}

export const ANALYSIS_KIND_LABELS: Record<string, string> = {
    layout: "Plate design",
    initial_rates: "Initial rates",
    model_comparison: "Rate-law fits",
    profile: "Profile likelihood",
    progress_fit: "Progress-curve fit",
    simulation: "Simulation",
    transform: "Transforms",
    table_import: "Table import",
};
