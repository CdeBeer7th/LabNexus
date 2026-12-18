// src/utils/strenda.ts
// Helpers for the LabNexus-only STRENDA provenance extension (types/strenda.ts).
//
// The `strenda` key may sit on the document root and on any species (v1 dict
// collections or v2 arrays). It is not part of EnzymeML, so it is removed
// before schema validation (the v2 JSON Schema forbids unknown properties) and
// the server removes it from every export.

import type { StrendaDocumentProvenance, StrendaSpeciesProvenance } from "@/types/strenda";

export const STRENDA_KEY = "strenda";

/** Root collections that hold species, in every spelling v1 and v2 use. */
const SPECIES_COLLECTIONS = [
    "proteins",
    "protein_dict",
    "small_molecules",
    "reactants",
    "reactant_dict",
    "complexes",
    "complex_dict",
];

/** Short, shared wording for the "not exported" notice. */
export const STRENDA_EXPORT_NOTICE =
    "Saved in LabNexus only. EnzymeML has no field for this information, so it is left out of every export (JSON, JSON-LD, YAML, SBML and OMEX).";

function withoutKey(item: unknown): unknown {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return item;
    if (!(STRENDA_KEY in item)) return item;
    const rest = { ...(item as Record<string, unknown>) };
    delete rest[STRENDA_KEY];
    return rest;
}

/** A shallow copy of `doc` without any `strenda` key (input is not mutated). */
export function stripStrendaExtension<T>(doc: T): T {
    if (doc === null || typeof doc !== "object" || Array.isArray(doc)) return doc;
    const out = withoutKey(doc) as Record<string, unknown>;
    for (const key of SPECIES_COLLECTIONS) {
        const coll = out[key];
        if (Array.isArray(coll)) {
            out[key] = coll.map(withoutKey);
        } else if (coll && typeof coll === "object") {
            out[key] = Object.fromEntries(
                Object.entries(coll as Record<string, unknown>).map(([k, v]) => [k, withoutKey(v)]),
            );
        }
    }
    return out as T;
}

function clean(value: string | undefined): string | undefined {
    const text = value?.trim();
    return text ? text : undefined;
}

/** Split a comma-separated list into trimmed, unique, non-empty names. */
export function parseNameList(value: string): string[] {
    const out: string[] = [];
    for (const part of value.split(",")) {
        const name = part.trim();
        if (name && !out.includes(name)) out.push(name);
    }
    return out;
}

/** Species provenance with blanks dropped, or undefined when nothing is left. */
export function buildSpeciesProvenance(input: {
    gene_names?: string;
    preparation?: string;
    purity?: string;
}): StrendaSpeciesProvenance | undefined {
    const out: StrendaSpeciesProvenance = {};
    const genes = input.gene_names !== undefined ? parseNameList(input.gene_names) : [];
    if (genes.length) out.gene_names = genes;
    const preparation = clean(input.preparation);
    if (preparation) out.preparation = preparation;
    const purity = clean(input.purity);
    if (purity) out.purity = purity;
    return Object.keys(out).length ? out : undefined;
}

/** Document provenance with blanks dropped, or undefined when nothing is left. */
export function buildDocumentProvenance(
    input: StrendaDocumentProvenance,
): StrendaDocumentProvenance | undefined {
    const out: StrendaDocumentProvenance = {};
    const assay = clean(input.assay_method);
    if (assay) out.assay_method = assay;
    const analysis = clean(input.analysis_method);
    if (analysis) out.analysis_method = analysis;
    const calibration = clean(input.instrument_calibration);
    if (calibration) out.instrument_calibration = calibration;
    return Object.keys(out).length ? out : undefined;
}

/** Whether a document carries any STRENDA provenance at all. */
export function hasStrendaProvenance(doc: unknown): boolean {
    if (doc === null || typeof doc !== "object") return false;
    const record = doc as Record<string, unknown>;
    if (record[STRENDA_KEY]) return true;
    return SPECIES_COLLECTIONS.some((key) => {
        const coll = record[key];
        const items = Array.isArray(coll) ? coll : coll && typeof coll === "object" ? Object.values(coll) : [];
        return items.some(
            (item) => item !== null && typeof item === "object" && Boolean((item as Record<string, unknown>)[STRENDA_KEY]),
        );
    });
}
