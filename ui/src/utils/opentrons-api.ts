// src/utils/opentrons-api.ts
// Typed client for Opentrons protocols
// (labnexus_server/web/api/opentrons/views.py). Errors surface as
// `EnzymeMLApiError` with a human-readable `message`.

import { apiFetch } from "./api-fetch";
import { EnzymeMLApiError } from "./enzymeml-api";

/** `type` of a stored protocol file; mirrors SPEC_TYPE in opentrons_bridge. */
export const OPENTRONS_FILE_TYPE = "Opentrons Protocol";

export const isOpentronsFile = (file: { type?: string }): boolean => file.type === OPENTRONS_FILE_TYPE;

export interface ProtocolVerdict {
    status: "valid" | "invalid" | "unverified";
    method: "simulate" | "analysis" | null;
    message: string;
    error_type: string | null;
    engine_version: string | null;
    checked_at: string;
}

export interface ProtocolLabware {
    id: string;
    name: string;
    load_name: string | null;
    label: string | null;
    location: string | null;
    category: string | null;
    brand: string | null;
    well_capacity: number | null;
    temperature: number | null;
    /** Name of the protocol variable holding it; absent on older reports. */
    variable?: string | null;
}

export interface ProtocolSource {
    key: string;
    name: string;
    description: string | null;
    color: string | null;
    /** False when the protocol draws from a well without saying what is in it. */
    declared: boolean;
    /** Name of the protocol variable holding the well, when not declared. */
    variable?: string | null;
    /** Default species name: declared name, variable or position. */
    suggested_name?: string | null;
    labware_id: string | null;
    wells: string[];
}

export interface ProtocolWell {
    /** Source key → µL. */
    contents: Record<string, number>;
    volume: number;
}

export interface ProtocolPlate {
    labware_id: string;
    wells: Record<string, ProtocolWell>;
}

export interface ProtocolReport {
    verdict: ProtocolVerdict;
    name: string;
    author: string | null;
    description: string | null;
    extra_metadata: Record<string, string>;
    protocol_type: "python" | "json";
    api_level: string | null;
    robot: string | null;
    parameters: { name: string; description: string | null; value: string; unit: string | null }[];
    labware: ProtocolLabware[];
    pipettes: { name: string; mount: string }[];
    modules: { model: string; location: string | null; temperatures: number[] }[];
    sources: ProtocolSource[];
    plates: ProtocolPlate[];
    transfers: { source: string; destination: string; volume: number; count: number }[];
    command_counts: Record<string, number>;
    command_count: number;
    delay_seconds: number;
    run_log: { level: number; text: string }[];
    run_log_length: number;
    custom_labware: string[];
    notes: string[];
}

export interface StoredProtocol {
    file_id: string;
    file_name: string;
    workspace_id: string | null;
    report: ProtocolReport;
}

export const STOCK_UNITS = ["mol / l", "mmol / l", "umol / l", "nmol / l", "g / l"] as const;
export type StockUnit = (typeof STOCK_UNITS)[number];

export interface SourceBinding {
    key: string;
    role: "small_molecule" | "protein" | "skip";
    name?: string | null;
    species_id?: string | null;
    stock?: number | null;
    stock_unit?: StockUnit;
}

export interface VesselBinding {
    labware_id: string;
    role: "new" | "skip";
    name?: string | null;
    vessel_id?: string | null;
}

/** What to create in the document. */
export type ProtocolPart = "vessels" | "species" | "measurements";

export interface ProtocolDocumentRequest {
    include: ProtocolPart[];
    vessels: VesselBinding[];
    sources: SourceBinding[];
    labware_ids: string[];
    document_name?: string | null;
    omex_file_id?: string | null;
}

export interface ProtocolDocumentResult {
    file_id: string;
    workspace_id: string | null;
    created: boolean;
    revision: number | null;
    vessels_added: number;
    species_added: number;
    measurements_added: number;
    requires_curation: string[];
}

async function send<T>(url: string, init: RequestInit = {}): Promise<T> {
    const response = await apiFetch(url, { credentials: "same-origin", ...init });
    const body = await response.json().catch(() => null);
    if (!response.ok) {
        const detail = body?.detail;
        throw new EnzymeMLApiError(
            response.status,
            detail,
            typeof detail === "string" ? detail : `Request failed with status ${response.status}`,
        );
    }
    return body as T;
}

const base = (fileId: string) => `/api/files/opentrons/${encodeURIComponent(fileId)}`;

export function uploadProtocol(workspaceId: string, protocol: File, labware: File[]): Promise<StoredProtocol> {
    const form = new FormData();
    form.append("file", protocol);
    for (const definition of labware) form.append("labware", definition);
    return send(`/api/files/opentrons/upload?workspace_id=${encodeURIComponent(workspaceId)}`, {
        method: "POST",
        body: form,
    });
}

export const getProtocol = (fileId: string): Promise<StoredProtocol> => send(base(fileId));

export const verifyProtocol = (fileId: string): Promise<StoredProtocol> =>
    send(`${base(fileId)}/verify`, { method: "POST" });

export const writeProtocolDocument = (
    fileId: string,
    request: ProtocolDocumentRequest,
): Promise<ProtocolDocumentResult> =>
    send(`${base(fileId)}/document`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
    });

/** What to call a liquid: its declared name, variable or position. */
export const sourceLabel = (source: ProtocolSource): string => source.suggested_name || source.name;

export const labwareLabel = (labware: ProtocolLabware | undefined): string =>
    labware ? labware.label || labware.name : "Labware";
