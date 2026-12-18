// src/types/enzymeml-v1-types.ts
// Raw V1 document shape and validation — EnzymeML v1 (PyEnzyme 1.x dict-based format).
// Import shared unit types from enzymeml.ts barrel.

import type { Vessel, Protein, Reactant, Measurement, Complex, Reaction, Author } from "./enzymeml";

// ── V1 raw document shape (as loaded from JSON, before conversion) ──

export type EnzymeMLV1RawDocument = {
    // Core collections — v1 uses either _dict-suffixed or plain keys
    vessel_dict?: Record<string, Vessel>;
    vessels?: Record<string, Vessel>;
    measurement_dict?: Record<string, Measurement>;
    measurements?: Record<string, Measurement>;
    protein_dict?: Record<string, Protein>;
    proteins?: Record<string, Protein>;
    reactant_dict?: Record<string, Reactant>;
    reactants?: Record<string, Reactant>;
    author?: Record<string, Author>;
    complexes?: Record<string, Complex>;
    reactions?: Record<string, Reaction>;

    // Document metadata
    name?: string;
    description?: string;
    pubmedid?: string;
    url?: string;
    doi?: string;
    created?: string;
    modified?: string;
    references?: string[];
};

export const V1_COLLECTION_KEYS = [
    "vessel_dict", "vessels",
    "measurement_dict", "measurements",
    "protein_dict", "proteins",
    "reactant_dict", "reactants",
] as const;

function isRecord(val: unknown): val is Record<string, unknown> {
    return val !== null && typeof val === "object" && !Array.isArray(val);
}

export function validateEnzymeMLV1(
    data: unknown,
): { valid: true; doc: EnzymeMLV1RawDocument } | { valid: false; error: string } {
    if (!isRecord(data)) {
        return { valid: false, error: "Expected a JSON object." };
    }

    // v2 is distinguished by array-based collections. A `version` string is NOT
    // a reliable discriminator: the internal format carries `version: "2.0"`
    // even for v1-sourced documents, and raw v1 files may declare their own
    // version. Array-shaped collections are the authoritative v2 signal.
    if (Array.isArray(data.vessels) || Array.isArray(data.small_molecules)) {
        return {
            valid: false,
            error: "This looks like an EnzymeML v2 document (array-based collections). Use the v2 import tab instead.",
        };
    }

    const hasCollection = V1_COLLECTION_KEYS.some(
        (key) => key in data && isRecord(data[key]),
    );
    if (!hasCollection) {
        return {
            valid: false,
            error: "No recognised EnzymeML v1 data found. Expected at least one of: vessels, reactants, proteins, or measurements.",
        };
    }

    // Verify that present collections are objects, not unexpected types
    for (const key of V1_COLLECTION_KEYS) {
        if (key in data && !isRecord(data[key])) {
            return {
                valid: false,
                error: `"${key}" must be an object (dictionary), not ${Array.isArray(data[key]) ? "an array" : typeof data[key]}.`,
            };
        }
    }

    return { valid: true, doc: data as EnzymeMLV1RawDocument };
}
