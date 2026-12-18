// src/utils/v1-to-v2-convert.ts
// Client-side v1 -> v2 document conversion for the Convert page.
//
// The mechanical shape conversion (dict-keyed v1 -> array-keyed v2, including
// replicate expansion) is done by enzymeml-adapter's v1ToInternal/internalToV2.
// This module adds the layer the Convert page needs on top of that: detecting
// v2-required data v1 documents commonly don't have (a vessel per species, a
// complete creator/author), plain mutation helpers the page uses to resolve
// those gaps in place, and a human-readable summary of what conversion
// will/did change automatically.

import { v1ToInternal, internalToV2, toFiniteNumber, toUnitDef } from "./enzymeml-adapter";
import { normalizeV1Identifiers } from "./v1-normalize-ids";
import type {
    Author,
    Complex,
    EnzymeMLDocument,
    EnzymeMLV2Document,
    Protein,
    Reactant,
    SmallMolecule,
    Vessel,
} from "@/types/enzymeml";

export type ConversionIssueKind =
    | "no-vessels"
    | "missing-vessel"
    | "incomplete-vessel"
    | "no-creators"
    | "missing-creator-field";

export type ConversionSpeciesKind = "proteins" | "reactants" | "complexes";

/** Which literal dict on the internal document a vessel-assignment fix must write to. */
export type ConversionDictField = "proteins" | "reactants" | "small_molecules" | "complexes";

export interface ConversionIssue {
    /** Stable key, usable as a React list key and for marking an issue resolved. */
    id: string;
    kind: ConversionIssueKind;
    severity: "blocking";
    message: string;
    speciesKind?: ConversionSpeciesKind;
    dictField?: ConversionDictField;
    speciesId?: string;
    speciesName?: string;
    creatorId?: string;
    vesselId?: string;
    field?: "given_name" | "family_name" | "mail";
}

const CREATOR_FIELDS = ["given_name", "family_name", "mail"] as const;
const CREATOR_FIELD_LABELS: Record<(typeof CREATOR_FIELDS)[number], string> = {
    given_name: "first name",
    family_name: "last name",
    mail: "email",
};

/** Which internal dict currently holds author/creator entries for this doc.
 * v1ToInternal always populates `creators` (never `author`); v2ToInternal
 * always populates `author`. Convert only ever operates on v1-sourced docs,
 * but this checks both so the helpers stay correct if that ever changes. */
function creatorDictField(internal: EnzymeMLDocument): "author" | "creators" {
    return internal.author ? "author" : "creators";
}

/** Species dict entries checked for a vessel assignment. Complexes and small
 * molecules/reactants aren't schema-required to carry a vessel_id, but
 * LabNexus treats it as a data-quality requirement for conversion — most
 * downstream displays (Canvas vessel views, exports) assume every physical
 * species is placed in a vessel. */
function collectSpeciesNeedingVessel(internal: EnzymeMLDocument): Array<{
    kind: ConversionSpeciesKind;
    dictField: ConversionDictField;
    id: string;
    name: string;
    vessel_id?: string;
}> {
    const out: Array<{
        kind: ConversionSpeciesKind;
        dictField: ConversionDictField;
        id: string;
        name: string;
        vessel_id?: string;
    }> = [];

    Object.values(internal.proteins || {}).forEach((p: Protein) => {
        out.push({ kind: "proteins", dictField: "proteins", id: p.id, name: p.name, vessel_id: p.vessel_id });
    });

    // Mirror internalToV2's own preference: small_molecules if populated, else reactants.
    const usingSmallMolecules = Boolean(
        internal.small_molecules && Object.keys(internal.small_molecules).length > 0,
    );
    const dictField: ConversionDictField = usingSmallMolecules ? "small_molecules" : "reactants";
    const smallMoleculeSource: Record<string, SmallMolecule | Reactant> = usingSmallMolecules
        ? internal.small_molecules!
        : internal.reactants || {};
    Object.values(smallMoleculeSource).forEach((sm) => {
        out.push({ kind: "reactants", dictField, id: sm.id, name: sm.name, vessel_id: sm.vessel_id });
    });

    Object.values(internal.complexes || {}).forEach((c: Complex) => {
        out.push({ kind: "complexes", dictField: "complexes", id: c.id, name: c.name, vessel_id: c.vessel_id });
    });

    return out;
}

function isVesselComplete(vessel: Vessel): boolean {
    return (
        toFiniteNumber(vessel.volume) !== undefined &&
        toUnitDef(vessel.unit, vessel.unit_def) !== undefined
    );
}

/**
 * Find everything about a v1-sourced document (already normalised to the
 * internal dict format via v1ToInternal) that must be resolved before it can
 * be converted to a valid v2 document. All returned issues are "blocking" —
 * things the UI must prompt the user to fix, as opposed to the auto-fixed
 * conditions (missing `reversible`, multi-replicate expansion) that
 * `internalToV2` handles silently and reports via its `notes` output.
 */
export function analyzeConversionRequirements(
    internal: EnzymeMLDocument,
): ConversionIssue[] {
    const issues: ConversionIssue[] = [];
    const vesselIds = Object.keys(internal.vessels || {});

    for (const sp of collectSpeciesNeedingVessel(internal)) {
        if (sp.vessel_id) continue;
        if (vesselIds.length === 0) {
            issues.push({
                id: `no-vessels:${sp.kind}:${sp.id}`,
                kind: "no-vessels",
                severity: "blocking",
                message: `"${sp.name}" has no vessel, and this document has no vessels yet.`,
                speciesKind: sp.kind,
                dictField: sp.dictField,
                speciesId: sp.id,
                speciesName: sp.name,
            });
        } else {
            issues.push({
                id: `missing-vessel:${sp.kind}:${sp.id}`,
                kind: "missing-vessel",
                severity: "blocking",
                message: `"${sp.name}" has no vessel assigned.`,
                speciesKind: sp.kind,
                dictField: sp.dictField,
                speciesId: sp.id,
                speciesName: sp.name,
            });
        }
    }

    // v1 lets a vessel omit its volume and unit; v2 requires both, and neither
    // can be made up on the user's behalf.
    for (const vessel of Object.values(internal.vessels || {})) {
        if (isVesselComplete(vessel)) continue;
        issues.push({
            id: `incomplete-vessel:${vessel.id}`,
            kind: "incomplete-vessel",
            severity: "blocking",
            message: `Vessel "${vessel.name}" needs a volume and a unit.`,
            vesselId: vessel.id,
        });
    }

    const creators = Object.values(internal.author ?? internal.creators ?? {});
    if (creators.length === 0) {
        issues.push({
            id: "no-creators",
            kind: "no-creators",
            severity: "blocking",
            message:
                "This document has no creators. v2 requires at least one, with a first name, last name, and email.",
        });
    } else {
        creators.forEach((c: Author) => {
            CREATOR_FIELDS.forEach((field) => {
                if (!c[field] || !String(c[field]).trim()) {
                    issues.push({
                        id: `missing-creator-field:${c.id}:${field}`,
                        kind: "missing-creator-field",
                        severity: "blocking",
                        message: `Creator "${c.given_name || c.family_name || c.id}" is missing a ${CREATOR_FIELD_LABELS[field]}.`,
                        creatorId: c.id,
                        field,
                    });
                }
            });
        });
    }

    return issues;
}

/**
 * Load a raw v1 document into the internal dict format, give every entity the
 * unique id and name v2 requires (see v1-normalize-ids.ts), and analyze it.
 * `notes` describes the ids and names that had to be filled in; pass them on
 * to finalizeV1ToV2Conversion.
 */
export function beginV1ToV2Conversion(v1Raw: unknown): {
    internal: EnzymeMLDocument;
    issues: ConversionIssue[];
    notes: string[];
} {
    const notes: string[] = [];
    const internal = normalizeV1Identifiers(v1ToInternal(v1Raw ?? {}), notes);
    return { internal, issues: analyzeConversionRequirements(internal), notes };
}

export interface ConversionResult {
    document: EnzymeMLV2Document;
    /** Human-readable summary of every automatic change conversion made. */
    notes: string[];
}

/**
 * Build the final v2 document from a (fully resolved — see
 * analyzeConversionRequirements) internal document, collecting an
 * explanation of every automatic change made along the way.
 */
export function finalizeV1ToV2Conversion(
    internal: EnzymeMLDocument,
    priorNotes: string[] = [],
): ConversionResult {
    const notes: string[] = [
        'v1 "reactants" are represented in v2 as "small molecules".',
        ...priorNotes,
    ];
    const document = internalToV2(internal, notes);
    return { document, notes };
}

// ── Mutation helpers — resolve a single ConversionIssue in place ──
// All return a new EnzymeMLDocument (shallow-cloned along the changed path)
// so callers can use them directly as React state updaters.

export function assignVesselToSpecies(
    internal: EnzymeMLDocument,
    dictField: ConversionDictField,
    speciesId: string,
    vesselId: string,
): EnzymeMLDocument {
    const dict = (internal[dictField] ?? {}) as Record<string, { vessel_id?: string }>;
    const entry = dict[speciesId];
    if (!entry) return internal;
    return {
        ...internal,
        [dictField]: {
            ...dict,
            [speciesId]: { ...entry, vessel_id: vesselId },
        },
    };
}

/** Assign one vessel to every species currently missing one — the common case
 * (a single-vessel experiment) shouldn't require picking the same vessel N times. */
export function assignVesselToAllUnassigned(
    internal: EnzymeMLDocument,
    vesselId: string,
): EnzymeMLDocument {
    let next = internal;
    for (const sp of collectSpeciesNeedingVessel(internal)) {
        if (!sp.vessel_id) {
            next = assignVesselToSpecies(next, sp.dictField, sp.id, vesselId);
        }
    }
    return next;
}

export function addVessel(
    internal: EnzymeMLDocument,
    vessel: { name: string; volume: number; unit: string },
): { internal: EnzymeMLDocument; vesselId: string } {
    const existingIds = new Set(Object.keys(internal.vessels || {}));
    let n = existingIds.size + 1;
    let id = `v${n}`;
    while (existingIds.has(id)) {
        n += 1;
        id = `v${n}`;
    }
    const newVessel: Vessel = {
        id,
        name: vessel.name,
        volume: vessel.volume,
        unit: vessel.unit,
        constant: true,
    };
    return {
        internal: { ...internal, vessels: { ...(internal.vessels || {}), [id]: newVessel } },
        vesselId: id,
    };
}

/** Fill in the volume and unit of a vessel that came without them. */
export function completeVessel(
    internal: EnzymeMLDocument,
    vesselId: string,
    volume: number,
    unit: string,
): EnzymeMLDocument {
    const entry = internal.vessels?.[vesselId];
    if (!entry) return internal;
    return {
        ...internal,
        vessels: {
            ...internal.vessels,
            [vesselId]: { ...entry, volume, unit, unit_def: undefined },
        },
    };
}

export function addCreator(
    internal: EnzymeMLDocument,
    creator: { given_name: string; family_name: string; mail: string },
): EnzymeMLDocument {
    const dictField = creatorDictField(internal);
    const existing = (internal[dictField] ?? {}) as Record<string, Author>;
    const existingIds = new Set(Object.keys(existing));
    let n = existingIds.size;
    let id = `a${n}`;
    while (existingIds.has(id)) {
        n += 1;
        id = `a${n}`;
    }
    const newAuthor: Author = {
        id,
        given_name: creator.given_name,
        family_name: creator.family_name,
        mail: creator.mail,
        anonymity: false,
    };
    return {
        ...internal,
        [dictField]: { ...existing, [id]: newAuthor },
    };
}

export function setCreatorField(
    internal: EnzymeMLDocument,
    creatorId: string,
    field: "given_name" | "family_name" | "mail",
    value: string,
): EnzymeMLDocument {
    const dictField = creatorDictField(internal);
    const existing = (internal[dictField] ?? {}) as Record<string, Author>;
    const entry = existing[creatorId];
    if (!entry) return internal;
    return {
        ...internal,
        [dictField]: { ...existing, [creatorId]: { ...entry, [field]: value } },
    };
}

/** All creators currently on the document, regardless of completeness — used
 * to render an editable list once at least one creator issue is present. */
export function listCreators(internal: EnzymeMLDocument): Author[] {
    return Object.values(internal.author ?? internal.creators ?? {});
}
