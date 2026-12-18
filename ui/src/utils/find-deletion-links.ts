// src/utils/find-deletion-links.ts
// Utility to find cross-references before deleting linkable EnzymeML objects.
// Single source of truth for both v1 (dict-keyed internal doc) and v2
// (array-keyed raw doc) shapes — callers must not reintroduce inline
// `find*LinksV2` duplicates; branch here via `isV2Doc` instead.
//
// Distinction (based on EnzymeML JSON-Schema v1/v2):
//   blockers  — references via REQUIRED fields; deletion must be blocked until unlinked
//   warnings  — references via OPTIONAL fields; orphaned but safe to delete (user warned)

import type { EnzymeMLDocument, EnzymeMLV2Document } from "@/types/enzymeml";

type AnyDoc = EnzymeMLDocument | EnzymeMLV2Document;

export interface DeletionLinksResult {
    /** Links where the referencing field is required → deletion is blocked. */
    blockers: string[];
    /** Links where the referencing field is optional → orphaned but deletable. */
    warnings: string[];
    canDelete: boolean;
    /**
     * Machine-readable identifiers backing the `blockers` strings, populated
     * only where a caller needs to act on them (e.g. vessel reassignment).
     * Absent (not just empty) when a function doesn't support this.
     */
    blockingItems?: Array<{ id: string; kind: string }>;
}

function isV2Doc(doc: AnyDoc): doc is EnzymeMLV2Document {
    return Array.isArray((doc as EnzymeMLV2Document).vessels);
}

// Normalises a v1 dict or v2 array collection into a uniform {id, value}[],
// using the dict key for v1 and `.id` for v2 (falling back to array index).
function collectionEntries<T>(collection: unknown): Array<{ id: string; value: T }> {
    if (Array.isArray(collection)) {
        return collection.map((value, i) => ({
            id: (value as { id?: string })?.id ?? String(i),
            value,
        }));
    }
    if (collection && typeof collection === "object") {
        return Object.entries(collection as Record<string, T>).map(([id, value]) => ({
            id,
            value,
        }));
    }
    return [];
}

// A reaction's substrate-side elements are `educts` in v1, `reactants` in v2.
function reactionSubstrates(doc: AnyDoc, reaction: any): any[] {
    return isV2Doc(doc) ? (reaction.reactants ?? []) : (reaction.educts ?? []);
}

// ── Vessels ──────────────────────────────────────────────────────────────────
// Per app requirements (see query + deletion specs): vessel assignment on species
// is treated as a hard link for data integrity. Deletion is BLOCKED until all
// affected objects are re-assigned to a different vessel (prevents orphans).
// (Schema allows optional, but UI enforces re-assignment before vessel removal.)

export function findVesselLinks(doc: AnyDoc, vesselId: string): DeletionLinksResult {
    const blockers: string[] = [];
    const blockingItems: Array<{ id: string; kind: string }> = [];

    const record = (kind: string, id: string, name: string | undefined) => {
        blockers.push(`${kind} "${name || id}" (${id}) — assign another vessel first`);
        blockingItems.push({ id, kind });
    };

    collectionEntries<any>(doc.proteins).forEach(({ id, value: p }) => {
        if (p.vessel_id === vesselId) record("Protein", id, p.name);
    });
    collectionEntries<any>(doc.complexes).forEach(({ id, value: c }) => {
        if (c.vessel_id === vesselId) record("Complex", id, c.name);
    });
    collectionEntries<any>(doc.small_molecules).forEach(({ id, value: sm }) => {
        if (sm.vessel_id === vesselId) record("Small Molecule", id, sm.name);
    });
    if (!isV2Doc(doc)) {
        collectionEntries<any>(doc.reactants).forEach(({ id, value: r }) => {
            if (r.vessel_id === vesselId) record("Reactant", id, r.name);
        });
    }

    return { blockers, warnings: [], canDelete: blockers.length === 0, blockingItems };
}

// ── Shared participant scan (complexes / reactions / equations) ─────────────
// complex.participants        → REQUIRED (complex definition depends on it) → blocker
// reaction educts|reactants/products/modifiers → REQUIRED → blocker
// document-level equation.species_id → REQUIRED (equation describes it) → blocker
function scanParticipantBlockers(
    doc: AnyDoc,
    targetId: string,
    noun: string,
    opts?: { excludeComplexId?: string },
): string[] {
    const blockers: string[] = [];
    const v2 = isV2Doc(doc);

    collectionEntries<any>(doc.complexes).forEach(({ id, value: c }) => {
        if (opts?.excludeComplexId && id === opts.excludeComplexId) return;
        if (c.participants?.includes(targetId)) {
            blockers.push(
                `Complex "${c.name}" (${id}) includes this ${noun} as a participant — please remove it from the complex first`,
            );
        }
    });

    collectionEntries<any>(doc.reactions).forEach(({ id, value: r }) => {
        const name = r.name ?? id;
        reactionSubstrates(doc, r).forEach((e: any) => {
            if (e.species_id === targetId)
                blockers.push(
                    `Reaction "${name}" (${id}) uses this ${noun} as ${v2 ? "a reactant" : "an educt"} — please remove it from the reaction first`,
                );
        });
        (r.products ?? []).forEach((p: any) => {
            if (p.species_id === targetId)
                blockers.push(
                    `Reaction "${name}" (${id}) uses this ${noun} as a product — please remove it from the reaction first`,
                );
        });
        (r.modifiers ?? []).forEach((m: any) => {
            if (m.species_id === targetId)
                blockers.push(
                    `Reaction "${name}" (${id}) uses this ${noun} as a modifier — please remove it from the reaction first`,
                );
        });
    });

    collectionEntries<any>(doc.equations).forEach(({ id, value: e }) => {
        if (e.species_id === targetId)
            blockers.push(
                `Equation "${e.species_id ?? id}" references this ${noun} — please update or remove the equation first`,
            );
    });

    return blockers;
}

// ── Species (proteins / reactants / small molecules) ────────────────────────
// Covers all three species-like entity kinds — they share identical link
// semantics (complex participant / reaction role / equation subject are
// blockers; measurement data is a warning), so one function serves all three
// rather than duplicating the scan per kind.
export function findSpeciesLinks(doc: AnyDoc, speciesId: string): DeletionLinksResult {
    const blockers = scanParticipantBlockers(doc, speciesId, "species");
    const warnings: string[] = [];

    if (isV2Doc(doc)) {
        (doc.measurements ?? []).forEach((m) => {
            if ((m.species_data ?? []).some((sd) => sd.species_id === speciesId)) {
                warnings.push(
                    `Measurement "${m.name}" (${m.id}) contains data for this species — its data will be removed`,
                );
            }
        });
    } else {
        Object.entries(doc.measurements || {}).forEach(([measId, m]: [string, any]) => {
            const inProteins = !!m.species_dict?.proteins?.[speciesId];
            const inReactants = !!m.species_dict?.reactants?.[speciesId];
            if (inProteins || inReactants)
                warnings.push(
                    `Measurement "${m.name}" (${measId}) contains data for this species — its data will be removed`,
                );
        });
    }

    return { blockers, warnings, canDelete: blockers.length === 0 };
}

// ── Complexes ─────────────────────────────────────────────────────────────────
// Same link semantics as species, minus measurement data (complexes aren't
// measured directly) and excluding self when scanning other complexes'
// participants.
export function findComplexLinks(doc: AnyDoc, complexId: string): DeletionLinksResult {
    const blockers = scanParticipantBlockers(doc, complexId, "complex", {
        excludeComplexId: complexId,
    });
    return { blockers, warnings: [], canDelete: blockers.length === 0 };
}

// ── Shared helpers for parameters/equations ─────────────────────────────────
// EnzymeML stores equations/parameters either as a v1 dict (keyed by id/species)
// or a v2 array. Normalise both to a plain list of entries for scanning.
function toEntryList(collection: unknown): any[] {
    if (Array.isArray(collection)) return collection;
    if (collection && typeof collection === "object") return Object.values(collection);
    return [];
}

// A symbol is "referenced" by an expression string when it appears as a whole
// token (not as a substring of a longer identifier such as "k_cat" vs "k").
function expressionReferencesSymbol(expression: unknown, symbol: string): boolean {
    if (typeof expression !== "string" || !symbol) return false;
    const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?<![\\w])${escaped}(?![\\w])`).test(expression);
}

// ── Parameters ────────────────────────────────────────────────────────────────
// Parameters have no foreign key; they are associated by symbol. A parameter is:
//   blocker  — used in a reaction's kinetic law (the rate law needs it)
//   warning  — used in a document-level equation (orphans the expression)
export function findParameterLinks(
    doc: AnyDoc,
    parameterId: string,
): DeletionLinksResult {
    const blockers: string[] = [];
    const warnings: string[] = [];

    const params = toEntryList((doc as any).parameters);
    const param = params.find((p: any) => p?.id === parameterId);
    const symbol: string = param?.symbol ?? parameterId;

    collectionEntries<any>(doc.reactions).forEach(({ id, value: r }) => {
        const law = r.kinetic_law ?? r.model;
        const vars = law?.variables ?? [];
        const inVars = Array.isArray(vars) && vars.some((v: any) => v?.symbol === symbol);
        if (inVars || expressionReferencesSymbol(law?.equation, symbol)) {
            blockers.push(
                `Reaction "${r.name ?? id}" (${id}) uses this parameter in its kinetic law — update the rate law first`,
            );
        }
    });

    toEntryList((doc as any).equations).forEach((e: any) => {
        const eqId = e?.species_id ?? e?.id ?? "equation";
        const vars = e?.variables ?? [];
        const inVars = Array.isArray(vars) && vars.some((v: any) => v?.symbol === symbol);
        if (inVars || expressionReferencesSymbol(e?.equation, symbol)) {
            warnings.push(
                `Equation "${eqId}" references this parameter — its expression will be left with an undefined symbol`,
            );
        }
    });

    return { blockers, warnings, canDelete: blockers.length === 0 };
}

// ── Equations ─────────────────────────────────────────────────────────────────
// Document-level equations are keyed by the species they describe; nothing in
// the schema requires them, so deletion is never blocked. Warn when the described
// species is still an active participant elsewhere (the model becomes incomplete).
export function findEquationLinks(doc: AnyDoc, speciesId: string): DeletionLinksResult {
    const warnings: string[] = [];

    collectionEntries<any>(doc.reactions).forEach(({ id, value: r }) => {
        const participants = [
            ...reactionSubstrates(doc, r),
            ...(r.products ?? []),
            ...(r.modifiers ?? []),
        ];
        if (participants.some((p: any) => p?.species_id === speciesId)) {
            warnings.push(
                `Reaction "${r.name ?? id}" (${id}) still involves this species — its rate model will be incomplete`,
            );
        }
    });

    return { blockers: [], warnings, canDelete: true };
}
