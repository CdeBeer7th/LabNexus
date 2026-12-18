// src/utils/enzymeml-entity-validation.ts
// Client-side validation for granular EnzymeML entity writes.
//
// This mirrors the server DTOs in labnexus_server/web/api/rest/enzymeml_schema.py.
// The server remains authoritative — this exists so a bad edit is caught at the
// point the user made it, with a message pointing at the field, instead of
// surfacing as a 422 after a round trip.
//
// Keep the two in step: a rule added here without a server counterpart is not
// enforced for API clients, and one added there without a counterpart here just
// means a slower error.

import type { EnzymeMLEntityType } from "./enzymeml-api";

export interface FieldIssue {
    field: string;
    message: string;
}

export interface ValidationResult {
    valid: boolean;
    issues: FieldIssue[];
}

const OK: ValidationResult = { valid: true, issues: [] };

function fail(issues: FieldIssue[]): ValidationResult {
    return { valid: issues.length === 0, issues };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Ids are cross-referenced by string, so whitespace would break matching. */
function checkId(
    payload: Record<string, unknown>,
    field: string,
    issues: FieldIssue[],
): void {
    const value = payload[field];
    if (value === undefined || value === null || value === "") {
        issues.push({ field, message: `${field} is required.` });
        return;
    }
    if (typeof value !== "string") {
        issues.push({ field, message: `${field} must be a string.` });
        return;
    }
    if (/\s/.test(value)) {
        issues.push({ field, message: `${field} must not contain whitespace.` });
    }
    if (value.length > 100) {
        issues.push({ field, message: `${field} must be 100 characters or fewer.` });
    }
}

function checkNumber(
    payload: Record<string, unknown>,
    field: string,
    issues: FieldIssue[],
    opts: { min?: number; max?: number } = {},
): void {
    const value = payload[field];
    if (value === undefined || value === null || value === "") return;
    const num = typeof value === "number" ? value : Number(value);
    if (!Number.isFinite(num)) {
        issues.push({ field, message: `${field} must be a number.` });
        return;
    }
    if (opts.min !== undefined && num < opts.min) {
        issues.push({ field, message: `${field} must be at least ${opts.min}.` });
    }
    if (opts.max !== undefined && num > opts.max) {
        issues.push({ field, message: `${field} must be at most ${opts.max}.` });
    }
}

function checkStringArray(
    payload: Record<string, unknown>,
    field: string,
    issues: FieldIssue[],
): void {
    const value = payload[field];
    if (value === undefined || value === null) return;
    if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
        issues.push({ field, message: `${field} must be a list of strings.` });
    }
}

function checkSeries(
    payload: Record<string, unknown>,
    issues: FieldIssue[],
): void {
    const data = payload.data;
    const time = payload.time;
    for (const [field, value] of [
        ["data", data],
        ["time", time],
    ] as const) {
        if (value === undefined || value === null) continue;
        if (!Array.isArray(value) || value.some((v) => typeof v !== "number")) {
            issues.push({ field, message: `${field} must be a list of numbers.` });
        }
    }
    // A measurement is (time, value) pairs — mismatched lengths misalign every
    // point downstream, so this is an error rather than something to truncate.
    if (
        Array.isArray(data) &&
        Array.isArray(time) &&
        data.length > 0 &&
        time.length > 0 &&
        data.length !== time.length
    ) {
        issues.push({
            field: "time",
            message: `data and time must have the same length (got ${data.length} and ${time.length}).`,
        });
    }
}

type Validator = (payload: Record<string, unknown>) => ValidationResult;

const validators: Partial<Record<EnzymeMLEntityType, Validator>> = {
    vessel: (payload) => {
        const issues: FieldIssue[] = [];
        checkId(payload, "id", issues);
        checkNumber(payload, "volume", issues, { min: 0 });
        return fail(issues);
    },

    protein: (payload) => {
        const issues: FieldIssue[] = [];
        checkId(payload, "id", issues);
        checkStringArray(payload, "references", issues);
        return fail(issues);
    },

    small_molecule: (payload) => {
        const issues: FieldIssue[] = [];
        checkId(payload, "id", issues);
        checkStringArray(payload, "synonymous_names", issues);
        checkStringArray(payload, "references", issues);
        return fail(issues);
    },

    reactant: (payload) => {
        const issues: FieldIssue[] = [];
        checkId(payload, "id", issues);
        return fail(issues);
    },

    complex: (payload) => {
        const issues: FieldIssue[] = [];
        checkId(payload, "id", issues);
        checkStringArray(payload, "participants", issues);
        return fail(issues);
    },

    reaction: (payload) => {
        const issues: FieldIssue[] = [];
        checkId(payload, "id", issues);
        for (const bucket of ["reactants", "educts", "products", "modifiers"]) {
            const value = payload[bucket];
            if (value === undefined || value === null) continue;
            if (!Array.isArray(value)) {
                issues.push({ field: bucket, message: `${bucket} must be a list.` });
                continue;
            }
            value.forEach((element, index) => {
                if (!isRecord(element) || typeof element.species_id !== "string") {
                    issues.push({
                        field: `${bucket}[${index}].species_id`,
                        message: "Each participant needs a species_id.",
                    });
                }
            });
        }
        return fail(issues);
    },

    equation: (payload) => {
        const issues: FieldIssue[] = [];
        checkId(payload, "species_id", issues);
        const type = payload.equation_type;
        const allowed = ["assignment", "initialAssignment", "ode", "rateLaw"];
        if (type !== undefined && type !== null && !allowed.includes(String(type))) {
            issues.push({
                field: "equation_type",
                message: `equation_type must be one of: ${allowed.join(", ")}.`,
            });
        }
        return fail(issues);
    },

    parameter: (payload) => {
        const issues: FieldIssue[] = [];
        checkId(payload, "id", issues);
        checkNumber(payload, "stderr", issues, { min: 0 });
        checkNumber(payload, "value", issues);
        checkNumber(payload, "lower_bound", issues);
        checkNumber(payload, "upper_bound", issues);
        const lower = payload.lower_bound;
        const upper = payload.upper_bound;
        if (
            typeof lower === "number" &&
            typeof upper === "number" &&
            upper < lower
        ) {
            issues.push({
                field: "upper_bound",
                message: "upper_bound must be greater than or equal to lower_bound.",
            });
        }
        return fail(issues);
    },

    measurement: (payload) => {
        const issues: FieldIssue[] = [];
        checkId(payload, "id", issues);
        checkNumber(payload, "ph", issues, { min: 0, max: 14 });
        checkNumber(payload, "temperature", issues);
        return fail(issues);
    },

    measurement_data: (payload) => {
        const issues: FieldIssue[] = [];
        checkId(payload, "species_id", issues);
        checkSeries(payload, issues);
        return fail(issues);
    },

    creator: () => OK,
};

/** Validate an entity payload before sending it to the granular endpoints. */
export function validateEntity(
    entityType: EnzymeMLEntityType,
    payload: unknown,
): ValidationResult {
    if (!isRecord(payload)) {
        return fail([{ field: "", message: "Payload must be an object." }]);
    }
    const validator = validators[entityType];
    return validator ? validator(payload) : OK;
}

/** One-line summary suitable for a toast. */
export function summariseIssues(issues: FieldIssue[]): string {
    return issues.map((i) => (i.field ? `${i.field}: ${i.message}` : i.message)).join(" ");
}
