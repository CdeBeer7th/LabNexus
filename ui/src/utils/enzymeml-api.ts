// src/utils/enzymeml-api.ts
// Typed client for the granular EnzymeML endpoints
// (labnexus_server/web/api/rest/enzymeml_views.py).
//
// These replace the whole-document `POST /api/update_omex_state` for *edits*:
// changing one vessel sends that vessel, not the entire document. Import,
// export and conversion still go through the whole-document endpoints.
//
// Every mutation returns the document's new `revision`. Callers can pass the
// revision they believe is current as `expectedRevision`; the server turns a
// mismatch into a 409 rather than silently overwriting a collaborator's edit.
// The canvas editor uses the per-entity `baseRevision` instead (a 409 only if
// an intervening revision touched the same entities), and normally sends its
// batches over the document WebSocket — these are its fallback.

import { apiFetch } from "./api-fetch";

export type EnzymeMLEntityType =
    | "creator"
    | "vessel"
    | "protein"
    | "small_molecule"
    | "reactant"
    | "complex"
    | "reaction"
    | "equation"
    | "parameter"
    | "measurement"
    | "measurement_data";

export interface DocumentResponse {
    file_id: string;
    revision: number;
    source_version: "v1" | "v2";
    document: Record<string, unknown>;
}

export interface EntityResponse {
    entity_type: EnzymeMLEntityType;
    entity_id: string | null;
    revision: number;
    entity: Record<string, unknown> | null;
}

export interface EntityListResponse {
    entity_type: EnzymeMLEntityType;
    revision: number;
    entities: Record<string, unknown>[];
}

export interface ChangeEntry {
    id: string;
    revision: number;
    seq: number;
    operation: "create" | "update" | "delete" | "replace" | "restore" | "import";
    entity_type: string;
    entity_id: string | null;
    parent_id: string | null;
    summary: string | null;
    user_id: string | null;
    user_label: string | null;
    reverts_revision: number | null;
    created_at: string;
}

export interface ChangeLogResponse {
    file_id: string;
    revision: number;
    /** False when the newest revision is the import itself: nothing to revert. */
    can_undo: boolean;
    total: number;
    entries: ChangeEntry[];
}

export interface RestoreResponse {
    file_id: string;
    revision: number;
    restored_to: number;
    document: Record<string, unknown>;
}

/** A failed request, carrying enough detail for the UI to react specifically. */
export class EnzymeMLApiError extends Error {
    readonly status: number;
    readonly detail: unknown;

    constructor(status: number, detail: unknown, message: string) {
        super(message);
        this.name = "EnzymeMLApiError";
        this.status = status;
        this.detail = detail;
    }

    /** A concurrent edit moved the document on; the client must resync. */
    get isConflict(): boolean {
        return this.status === 409;
    }

    /** The payload was rejected by validation, not by permissions or state. */
    get isValidation(): boolean {
        return this.status === 422;
    }
}

function describe(status: number, detail: unknown): string {
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
        // FastAPI validation errors: [{loc, msg, ...}]
        const parts = detail
            .map((item) => {
                if (typeof item === "string") return item;
                if (item && typeof item === "object" && "msg" in item) {
                    const loc = Array.isArray((item as { loc?: unknown[] }).loc)
                        ? (item as { loc: unknown[] }).loc.join(".")
                        : "";
                    const msg = String((item as { msg: unknown }).msg);
                    return loc ? `${loc}: ${msg}` : msg;
                }
                return JSON.stringify(item);
            })
            .filter(Boolean);
        if (parts.length) return parts.join("; ");
    }
    return `Request failed with status ${status}`;
}

async function request<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await apiFetch(url, {
        credentials: "same-origin",
        ...init,
        headers: { "Content-Type": "application/json", ...(init?.headers ?? {}) },
    });

    if (!response.ok) {
        let detail: unknown = null;
        try {
            const body = await response.json();
            detail = body?.detail ?? body;
        } catch {
            detail = await response.text().catch(() => null);
        }
        throw new EnzymeMLApiError(
            response.status,
            detail,
            describe(response.status, detail),
        );
    }

    if (response.status === 204) return undefined as T;
    return (await response.json()) as T;
}

function query(params: Record<string, string | number | undefined | null>): string {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
        if (value !== undefined && value !== null) search.set(key, String(value));
    }
    const qs = search.toString();
    return qs ? `?${qs}` : "";
}

const base = (fileId: string) => `/api/enzymeml/${encodeURIComponent(fileId)}`;

// ── reads ───────────────────────────────────────────────────────────────────

export function fetchDocument(fileId: string): Promise<DocumentResponse> {
    return request<DocumentResponse>(`${base(fileId)}/document`);
}

export interface DocumentMetadataResponse {
    file_id: string;
    revision: number;
    source_version: string;
    metadata: DocumentMetadata;
}

/** Root-level document fields (`modified` is stamped by the server). */
export interface DocumentMetadata {
    name?: string | null;
    version?: string | null;
    description?: string | null;
    created?: string | null;
    modified?: string | null;
    pubmedid?: string | null;
    doi?: string | null;
    url?: string | null;
    references?: string[] | null;
}

export type DocumentMetadataPatch = Omit<DocumentMetadata, "modified">;

/** Rename the document or change its root metadata; one undoable revision. */
export function updateDocumentMetadata(
    fileId: string,
    patch: DocumentMetadataPatch,
    options: Pick<MutationOptions, "expectedRevision"> = {},
): Promise<DocumentMetadataResponse> {
    return request<DocumentMetadataResponse>(
        `${base(fileId)}/document${query({ expected_revision: options.expectedRevision })}`,
        { method: "PATCH", body: JSON.stringify(patch) },
    );
}

export function fetchRevision(
    fileId: string,
): Promise<{ file_id: string; revision: number }> {
    return request(`${base(fileId)}/revision`);
}

export function fetchEntities(
    fileId: string,
    entityType: EnzymeMLEntityType,
    parentId?: string,
): Promise<EntityListResponse> {
    return request<EntityListResponse>(
        `${base(fileId)}/entities/${entityType}${query({ parent_id: parentId })}`,
    );
}

// ── writes ──────────────────────────────────────────────────────────────────

export interface MutationOptions {
    parentId?: string;
    expectedRevision?: number;
}

export function createEntity(
    fileId: string,
    entityType: EnzymeMLEntityType,
    payload: Record<string, unknown>,
    options: MutationOptions = {},
): Promise<EntityResponse> {
    return request<EntityResponse>(
        `${base(fileId)}/entities/${entityType}${query({
            parent_id: options.parentId,
            expected_revision: options.expectedRevision,
        })}`,
        { method: "POST", body: JSON.stringify(payload) },
    );
}

export function updateEntity(
    fileId: string,
    entityType: EnzymeMLEntityType,
    entityId: string,
    payload: Record<string, unknown>,
    options: MutationOptions = {},
): Promise<EntityResponse> {
    return request<EntityResponse>(
        `${base(fileId)}/entities/${entityType}/${encodeURIComponent(entityId)}${query({
            parent_id: options.parentId,
            expected_revision: options.expectedRevision,
        })}`,
        { method: "PATCH", body: JSON.stringify(payload) },
    );
}

export function deleteEntity(
    fileId: string,
    entityType: EnzymeMLEntityType,
    entityId: string,
    options: MutationOptions = {},
): Promise<EntityResponse> {
    return request<EntityResponse>(
        `${base(fileId)}/entities/${entityType}/${encodeURIComponent(entityId)}${query({
            parent_id: options.parentId,
            expected_revision: options.expectedRevision,
        })}`,
        { method: "DELETE" },
    );
}

export interface BatchOperationPayload {
    op: "create" | "update" | "delete";
    /** An entity type, or `"document"` for a root-metadata patch. */
    entity_type: EnzymeMLEntityType | "document";
    entity_id?: string | null;
    parent_id?: string | null;
    payload?: Record<string, unknown> | null;
}

export interface BatchResponse {
    file_id: string;
    revision: number;
    /** The server-stamped modification time. */
    modified: string | null;
    applied: number;
}

/**
 * Apply several operations atomically as ONE revision.
 *
 * This is how a canvas edit is saved: the operations the diff produced for one
 * gesture travel together, land under a single revision (so "undo" reverts the
 * whole gesture, not its last fragment), and trigger one broadcast. A rejected
 * operation rolls the whole batch back.
 */
export function applyOperations(
    fileId: string,
    operations: BatchOperationPayload[],
    options: Pick<MutationOptions, "expectedRevision"> & { baseRevision?: number | null } = {},
): Promise<BatchResponse> {
    return request<BatchResponse>(
        `${base(fileId)}/batch${query({
            expected_revision: options.expectedRevision,
            base_revision: options.baseRevision,
        })}`,
        { method: "POST", body: JSON.stringify({ operations }) },
    );
}

/**
 * Replace the whole document — the editor's fallback, while its socket is
 * down, for a change a batch cannot express. `baseRevision` is enforced
 * strictly: any intervening revision is a 409.
 */
export function replaceDocument(
    fileId: string,
    document: unknown,
    options: { baseRevision?: number | null } = {},
): Promise<BatchResponse> {
    return request<BatchResponse>(
        `${base(fileId)}/document${query({ base_revision: options.baseRevision })}`,
        { method: "PUT", body: JSON.stringify(document) },
    );
}

// ── history ─────────────────────────────────────────────────────────────────

export function fetchChanges(
    fileId: string,
    limit = 50,
    offset = 0,
): Promise<ChangeLogResponse> {
    return request<ChangeLogResponse>(
        `${base(fileId)}/changes${query({ limit, offset })}`,
    );
}

export function undoLastChange(fileId: string): Promise<RestoreResponse> {
    return request<RestoreResponse>(`${base(fileId)}/undo`, { method: "POST" });
}

export function restoreRevision(
    fileId: string,
    targetRevision: number,
): Promise<RestoreResponse> {
    return request<RestoreResponse>(`${base(fileId)}/restore/${targetRevision}`, {
        method: "POST",
    });
}
