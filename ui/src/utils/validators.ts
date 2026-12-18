// src/utils/validators.ts
// Shared schema-aligned validators for EnzymeML v2 fields.

/** v2 schema: Measurement.ph ∈ [0, 14] */
export function isValidPh(value: number | string | null | undefined): boolean {
    if (value === null || value === undefined || value === "") return true;
    const n = typeof value === "string" ? parseFloat(value) : value;
    if (!Number.isFinite(n)) return false;
    return n >= 0 && n <= 14;
}

/** v2 schema: ReactionElement.stoichiometry > 0 (exclusive minimum) */
export function isValidStoichiometry(
    value: number | string | null | undefined,
): boolean {
    if (value === null || value === undefined || value === "") return false;
    const n = typeof value === "string" ? parseFloat(value) : value;
    if (!Number.isFinite(n)) return false;
    return n > 0;
}

/** A required non-empty string (after trim). Used for Parameter.symbol, Variable.symbol etc. */
export function isNonEmptyString(value: unknown): boolean {
    return typeof value === "string" && value.trim().length > 0;
}

/** v2 ModifierRole enum. */
export const MODIFIER_ROLES = [
    "activator",
    "additive",
    "biocatalyst",
    "buffer",
    "catalyst",
    "inhibitor",
    "solvent",
] as const;

export type ModifierRole = (typeof MODIFIER_ROLES)[number];

/** v2 EquationType enum. */
export const EQUATION_TYPES = [
    "assignment",
    "initialAssignment",
    "ode",
    "rateLaw",
] as const;

export type EquationType = (typeof EQUATION_TYPES)[number];

/** v2 DataTypes enum — full set of 9 values (schema-canonical). */
export const DATA_TYPES = [
    "absorbance",
    "amount",
    "concentration",
    "conversion",
    "fluorescence",
    "peakarea",
    "transmittance",
    "turnover",
    "yield",
] as const;

export type DataType = (typeof DATA_TYPES)[number];
