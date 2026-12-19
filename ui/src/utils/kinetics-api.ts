// src/utils/kinetics-api.ts
// Typed client for the kinetics router
// (labnexus_server/web/api/kinetics/views.py) and the batch-import check
// (labnexus_server/web/api/spectrometers/views.py):
//
//   POST /api/files/spectrometer/duplicates      what a batch would duplicate
//   POST /api/files/spectrometer/{id}/enzymeml   plate-reader file → EnzymeML v2 + audit
//   POST /api/files/spectrometer/enzymeml        the same for several files
//   POST /api/files/enzymeml/{id}/spectrometer-links   link several files to a document
//   POST /api/files/enzymeml/{id}/fit            global kinetic fit (optionally persisted)
//
// Errors surface as `EnzymeMLApiError`, so callers can branch on `isConflict`
// (a persist raced a collaborator) and `isValidation` (the engine or mapper
// refused, with a human-readable reason in `message`).

import { apiFetch } from "./api-fetch";
import { EnzymeMLApiError } from "./enzymeml-api";
import type { DuplicateCheck } from "./upload-clashes";

// ── Sniffing ────────────────────────────────────────────────────────────────

export interface SniffResponse {
    /** `SpectrometerModel` member name, e.g. `tecanMagellan`. */
    model: string | null;
    /** `SpectrometerModel` value — what the upload form's `model` field takes. */
    instrument: string | null;
    confidence: "strong" | "weak" | "unknown";
    evidence: string;
    candidates: string[];
}

// ── Plate reader → EnzymeML ─────────────────────────────────────────────────

export const CONCENTRATION_UNITS = ["mol / l", "mmol / l", "umol / l", "nmol / l"] as const;
export type ConcentrationUnit = (typeof CONCENTRATION_UNITS)[number];

export const VOLUME_UNITS = ["l", "ml", "ul", "nl"] as const;
export type VolumeUnit = (typeof VOLUME_UNITS)[number];

export interface ObservableBinding {
    /** Observable key from a previous mapping's `species` list. */
    observable: string;
    species_id: string;
    /** Signal per concentration unit; omit to keep the raw optical signal. */
    slope?: number | null;
    intercept?: number;
    concentration_unit?: ConcentrationUnit;
}

export interface MapRequest {
    bindings?: ObservableBinding[];
    document_name?: string | null;
    well_volume?: number | null;
    well_volume_unit?: VolumeUnit;
    include_document?: boolean;
}

export interface MappingAudit {
    notes: string[];
    refusals: string[];
    requires_curation: string[];
    points_in: number;
    points_out: number;
    points_dropped: number;
    lossless: boolean;
    /** Parser's record when the source file was edited by hand (see plate-provenance.ts). */
    provenance?: Record<string, unknown> | null;
    hand_edited_source?: boolean;
}

export interface SchemaCheck {
    checked: boolean;
    valid: boolean | null;
    errors: { path: string[]; message: string }[];
}

export interface MapResponse {
    audit: MappingAudit;
    schema: SchemaCheck;
    measurement_count: number;
    /** Species ids in the mapped document; unbound observables keep their key. */
    species: string[];
    document?: Record<string, any>;
}

// ── Fitting ─────────────────────────────────────────────────────────────────

export interface FitRequest {
    n_starts?: number;
    seed?: number;
    persist?: boolean;
    expected_revision?: number | null;
    include_report?: boolean;
    /** `replicate` weights each series by the scatter of its replicate group (`group_id`). */
    weighting?: "none" | "series_range" | "replicate";
    /** Fit only these measurements; the write-back still covers the whole document. */
    measurement_ids?: string[] | null;
    /** Fit only these replicate groups. */
    group_ids?: string[] | null;
    /** Keep the result as a stored `progress_fit` analysis. */
    store?: boolean;
    label?: string | null;
}

export interface ParameterEstimate {
    symbol: string;
    name: string;
    value: number;
    stderr: number | null;
    ci_lower: number | null;
    ci_upper: number | null;
    relative_stderr: number | null;
    initial_guess: number;
    lower_bound: number | null;
    upper_bound: number | null;
    log_fitted: boolean;
    /** `"lower"` / `"upper"` when the estimate converged onto a bound. */
    at_bound: string | null;
    unit: string | null;
}

export interface MeasurementFitStats {
    id: string;
    name: string;
    n_points: number;
    rmse: number | null;
    max_abs_residual: number | null;
}

/** Non-finite statistics (undefined R², singular correlation) arrive as `null`. */
export interface FitResult {
    converged: boolean;
    message: string;
    n_function_evaluations: number;
    n_points: number;
    n_parameters: number;
    ssr: number | null;
    rmse: number | null;
    r_squared: number | null;
    aic: number | null;
    aicc?: number | null;
    bic: number | null;
    /** Weighted sum of squares (equals `ssr` when unweighted). */
    chi2?: number | null;
    reduced_chi2?: number | null;
    weighting?: string;
    /** The measurements that entered the fit. */
    measurement_ids?: string[];
    concentration_unit: string;
    time_unit: string;
    parameters: ParameterEstimate[];
    correlation: { symbols: string[]; matrix: (number | null)[][] };
    per_measurement: MeasurementFitStats[];
    notes: string[];
    warnings: string[];
}

export interface FitResponse {
    fit: FitResult;
    persisted: boolean;
    revision?: number | null;
    report_markdown?: string;
    analysis_id?: string;
}

// ── transport ───────────────────────────────────────────────────────────────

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
        const message =
            typeof detail === "string"
                ? detail
                : Array.isArray(detail)
                  ? detail.map((d) => (d && typeof d === "object" && "msg" in d ? String(d.msg) : JSON.stringify(d))).join("; ")
                  : `Request failed with status ${response.status}`;
        throw new EnzymeMLApiError(response.status, detail, message);
    }
    return (await response.json()) as T;
}

function postJson<T>(url: string, body: unknown): Promise<T> {
    return send<T>(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body ?? {}),
    });
}

/**
 * An upload sent with `reject_mismatch` was refused: its content clearly comes
 * from another instrument than the chosen one. Nothing was stored.
 */
export class InstrumentMismatchError extends Error {
    readonly sniff: SniffResponse;
    constructor(message: string, sniff: SniffResponse) {
        super(message);
        this.name = "InstrumentMismatchError";
        this.sniff = sniff;
    }
}

/** Which of these files, by digest, a workspace already holds. */
export function checkSpectrometerDuplicates(
    workspaceId: string,
    files: { size: number; sha256: string }[],
): Promise<DuplicateCheck> {
    return postJson<DuplicateCheck>("/api/files/spectrometer/duplicates", {
        workspace_id: workspaceId,
        files,
    });
}

/** Convert a stored plate-reader file into an EnzymeML v2 document (not saved). */
export function mapSpectrometerToEnzymeML(specId: string, request: MapRequest = {}): Promise<MapResponse> {
    return postJson<MapResponse>(
        `/api/files/spectrometer/${encodeURIComponent(specId)}/enzymeml`,
        request,
    );
}

/** A mapped file, or why the server refused it. */
export type FileMapping = { result: MapResponse; error?: undefined } | { result?: undefined; error: string };

/** The server's cap on files per mapping request. */
const MAP_BATCH = 10;

/**
 * Map several stored files, as `mapSpectrometerToEnzymeML` does one. A refused
 * file has an `error`; a failed request fails the files it carried.
 */
export async function mapSpectrometerFiles(
    files: { specId: string; request: MapRequest }[],
): Promise<Map<string, FileMapping>> {
    const out = new Map<string, FileMapping>();
    for (let i = 0; i < files.length; i += MAP_BATCH) {
        const batch = files.slice(i, i + MAP_BATCH);
        try {
            const { results } = await postJson<{
                results: { spec_id: string; result?: MapResponse; error?: { status: number; detail: string } }[];
            }>("/api/files/spectrometer/enzymeml", {
                files: batch.map((f) => ({ spec_id: f.specId, request: f.request })),
            });
            for (const r of results)
                out.set(
                    r.spec_id,
                    r.result ? { result: r.result } : { error: r.error?.detail ?? "Could not read this file." },
                );
        } catch (err) {
            const error = err instanceof Error ? err.message : "Could not read this file.";
            for (const f of batch) out.set(f.specId, { error });
        }
    }
    return out;
}

export interface SpectrometerLinkInput {
    spectrometer_file_id: string;
    well_mapping?: string | null;
    group_index?: number | null;
    label?: string | null;
}

/**
 * Link files to a document, all or none. Resolves to the references they have
 * in a v2 document; unless `writeReferences`, the caller adds those itself, in
 * the same edit as the measurements.
 */
export async function linkSpectrometerFiles(
    omexId: string,
    links: SpectrometerLinkInput[],
    writeReferences: boolean,
): Promise<string[]> {
    const { references } = await postJson<{ references: Record<string, string> }>(
        `/api/files/enzymeml/${encodeURIComponent(omexId)}/spectrometer-links`,
        { links, write_references: writeReferences },
    );
    return Object.values(references);
}

/** Fit a stored v2 document's parameters to all of its measurements at once. */
export function fitEnzymeMLDocument(omexId: string, request: FitRequest = {}): Promise<FitResponse> {
    return postJson<FitResponse>(`/api/files/enzymeml/${encodeURIComponent(omexId)}/fit`, request);
}
