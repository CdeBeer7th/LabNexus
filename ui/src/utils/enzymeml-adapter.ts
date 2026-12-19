// src/utils/enzymeml-adapter.ts
// Bidirectional conversion between EnzymeML v1/v2 formats and the
// internal dict-based format used throughout the UI.
// The internal format uses v2 semantics; v1 docs are converted on load.

import type {
    EnzymeMLVersion,
    EnzymeMLDocument,
    EnzymeMLV2Document,
    V2Measurement,
    V2MeasurementData,
    V2Reaction,
    V2Protein,
    V2SmallMolecule,
    V2Complex,
    V2Vessel,
    V2Creator,
    Measurement,
    SpeciesDict,
    MeasurementSpeciesData,
    Replicate,
    Reaction,
    Protein,
    Reactant,
    Complex,
    Vessel,
    Author,
    SmallMolecule,
    UnitDefinition,
    ModifierRole,
    ReactionElement,
    DataType,
    EquationType,
    BaseUnit,
    KineticParameter,
    Parameter,
    Variable,
} from "@/types/enzymeml";
import { formatUnit, isUnitType, unitFromString } from "@/lib/units";
import { cleanText, uniqueId } from "./v1-normalize-ids";

// ── Data type mappings between v1 and v2 ──

const V2_TO_V1_DATA_TYPE: Record<string, string> = {
    absorbance: "abs",
    amount: "amount",
    concentration: "conc",
    conversion: "conversion",
    fluorescence: "fluorescence",
    peakarea: "peak-area",
    transmittance: "transmittance",
    turnover: "turnover",
    yield: "yield",
};

const V1_TO_V2_DATA_TYPE: Record<string, string> = Object.fromEntries(
    Object.entries(V2_TO_V1_DATA_TYPE).map(([k, v]) => [v, k]),
);

// ── Version detection ──

// Top-level entity collections. v2 stores each as an array, v1 (and the
// internal editing format) as a dict — the shape is the version discriminator.
const COLLECTION_KEYS = [
    "vessels",
    "small_molecules",
    "proteins",
    "reactants",
    "complexes",
    "reactions",
    "measurements",
] as const;

// Equations and parameters added to a v1 document in the Canvas are read back
// from the server as arrays beside its dict-shaped entities, so on their own
// they say nothing about the version unless no entity collection is present.
const V2_ONLY_COLLECTION_KEYS = ["equations", "parameters"] as const;

/**
 * Detect which EnzymeML version a raw data object represents.
 *
 * Detection is by collection *shape*, NOT the `version` string: the internal
 * editing format for v1-sourced documents carries `version: "2.0"` (and
 * `_enzymemlVersion: "v2"`) even though its collections are dict-shaped, so the
 * version string cannot be trusted. Array-shaped collections → v2; dict-shaped
 * collections → v1.
 */
export function detectEnzymeMLVersion(data: any): EnzymeMLVersion {
    if (!data || typeof data !== "object") return "v1";

    // v2 uses arrays for top-level collections.
    if (COLLECTION_KEYS.some((key) => Array.isArray(data[key]))) return "v2";

    // v1 legacy `_dict` suffixed keys, or any dict-shaped collection.
    if (data.vessel_dict || data.reactant_dict || data.protein_dict) return "v1";
    if (
        COLLECTION_KEYS.some(
            (key) =>
                data[key] && typeof data[key] === "object" && !Array.isArray(data[key]),
        )
    )
        return "v1";

    if (V2_ONLY_COLLECTION_KEYS.some((key) => Array.isArray(data[key]))) return "v2";

    // Default: dict-shaped/internal format.
    return "v1";
}

// ── Unit helpers ──

/** Convert a UnitDefinition object to a human-readable string: the display
 *  name when there is one, otherwise the base units in PyEnzyme v1 naming
 *  ("mmole / l"), which is what the v1 dict format expects. */
function unitDefToString(unit: UnitDefinition | undefined | null): string {
    if (!unit) return "";
    if (unit.name) return unit.name;
    if (!unit.base_units?.length) return "";
    return formatUnit(unit, { style: "pyenzyme-v1" });
}

/** Convert a unit string to a UnitDefinition. The string is kept as the
 *  display name; when it is a recognised unit ("mmole / l", "mg/mL", "min")
 *  the base units are filled in too, so a v1 document arrives in v2 with
 *  complete, validatable units rather than name-only stubs. */
function stringToUnitDef(unitStr: string): UnitDefinition {
    return unitFromString(unitStr);
}

// ── v2 schema coercion helpers ──
// v2 forbids null and unknown keys throughout, where v1 writes explicit nulls
// and the odd number-as-string. Each helper returns `undefined` (the key is
// then absent) rather than letting an invalid value through.

/** A finite number, or a string spelling one; anything else is undefined. */
export function toFiniteNumber(value: unknown): number | undefined {
    const n =
        typeof value === "string" && value.trim() ? Number(value) : value;
    return typeof n === "number" && Number.isFinite(n) ? n : undefined;
}

function toTextList(value: unknown): string[] | undefined {
    if (!Array.isArray(value)) return undefined;
    return value.map(cleanText).filter((t) => t !== undefined);
}

/** The unit as a schema-valid UnitDefinition. v1 carries a unit as a string,
 *  as a UnitDefinition beside it (`*_def`), or — read back from the server —
 *  as a UnitDefinition in the unit field itself. */
export function toUnitDef(value: unknown, def?: unknown): UnitDefinition | undefined {
    const source = def && typeof def === "object" ? def : value;
    if (!source || typeof source !== "object") {
        const text = cleanText(source);
        return text === undefined ? undefined : stringToUnitDef(text);
    }
    const { id, name, base_units } = source as Record<string, unknown>;
    const unitName = cleanText(name) ?? cleanText(value);
    const baseUnits = (Array.isArray(base_units) ? base_units : []).map(
        (raw: Record<string, unknown> | null): BaseUnit | null => {
            const kind = String(raw?.kind ?? "").toLowerCase();
            const exponent = toFiniteNumber(raw?.exponent) ?? 1;
            if (!isUnitType(kind) || !Number.isInteger(exponent)) return null;
            return {
                kind,
                exponent,
                multiplier: toFiniteNumber(raw?.multiplier),
                scale: toFiniteNumber(raw?.scale),
            };
        },
    );
    const usable = baseUnits.length > 0 && baseUnits.every((u) => u !== null);
    if (!usable) {
        // Never export part of a unit: re-derive it from the name instead.
        return unitName === undefined ? undefined : stringToUnitDef(unitName);
    }
    return { id: cleanText(id), name: unitName, base_units: baseUnits };
}

const EQUATION_TYPES = new Set(["assignment", "initialAssignment", "ode", "rateLaw"]);

function toEquationType(value: unknown): EquationType {
    return (EQUATION_TYPES.has(value as string) ? value : "rateLaw") as EquationType;
}

const MODIFIER_ROLES = new Set([
    "activator", "additive", "biocatalyst", "buffer", "catalyst", "inhibitor", "solvent",
]);

/** v1 expresses a modifier's role as an SBO term (PyEnzyme 1.x `SBOTerm`). */
const SBO_TO_MODIFIER_ROLE: Record<string, string> = {
    "SBO:0000013": "catalyst",
    "SBO:0000020": "inhibitor",
    "SBO:0000021": "activator", // potentiator
    "SBO:0000461": "activator", // essential activator
    "SBO:0000462": "activator", // non-essential activator
};

/** Drop points whose value or time is not a number, keeping both lists aligned. */
function cleanSeries(
    data: unknown,
    time: unknown,
): { data?: number[]; time?: number[]; dropped: number } {
    const values = Array.isArray(data) ? data : [];
    const times = Array.isArray(time) ? time : [];
    const out = { data: [] as number[], time: [] as number[], dropped: 0 };
    for (let i = 0; i < Math.max(values.length, times.length); i += 1) {
        const value = toFiniteNumber(values[i]);
        const at = toFiniteNumber(times[i]);
        if (
            (i < values.length && value === undefined) ||
            (i < times.length && at === undefined)
        ) {
            out.dropped += 1;
            continue;
        }
        if (value !== undefined) out.data.push(value);
        if (at !== undefined) out.time.push(at);
    }
    return out;
}

/** Replace whole-symbol occurrences of `from` in an equation. */
function renameSymbol(equation: string, from: string, to: string): string {
    const escaped = from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return equation.replace(
        new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, "gu"),
        () => to,
    );
}

// ── V1 → Internal (dict) conversion ──
// Normalises a legacy v1 document (already dict-shaped from the server) into
// the canonical internal format with v2-aligned metadata and small_molecules.

/** Key an array of entities by `idField`; a dict is returned as it is. */
function keyedBy(collection: unknown, ...idFields: string[]): Record<string, any> {
    if (!Array.isArray(collection)) return (collection ?? {}) as Record<string, any>;
    return Object.fromEntries(
        collection
            .filter((item) => item && typeof item === "object")
            .map((item, i) => [
                idFields.map((f) => cleanText(item[f])).find(Boolean) ?? String(i),
                item,
            ]),
    );
}

export function v1ToInternal(v1: any): EnzymeMLDocument {
    const doc: EnzymeMLDocument = {
        vessels: v1.vessels ?? v1.vessel_dict ?? {},
        measurements: v1.measurements ?? v1.measurement_dict ?? {},
        proteins: v1.proteins ?? v1.protein_dict ?? {},
        reactants: v1.reactants ?? v1.reactant_dict ?? {},
        creators: v1.creators ?? v1.author ?? {},
        complexes: v1.complexes ?? v1.complex_dict ?? {},
        reactions: v1.reactions ?? v1.reaction_dict ?? {},
        small_molecules: v1.small_molecules ?? {},
        name: v1.name ?? "Untitled",
        description: v1.description,
        created: v1.created,
        modified: v1.modified,
        references: v1.references,
        // v1 root citation fields (PyEnzyme 1.x). Kept as-is so a v1
        // document round-trips losslessly; internalToV2 folds them into
        // `references` when the document is upgraded.
        pubmedid: v1.pubmedid,
        doi: v1.doi,
        url: v1.url,
        // LabNexus-only STRENDA provenance (see types/strenda.ts). Species
        // objects are taken over whole, so only the root copy needs carrying.
        strenda: v1.strenda,

        version: "2.0",
        _enzymemlVersion: "v2",
        // Raw v1 (PyEnzyme 1.x) has no top-level equations and names its global
        // parameters `global_parameters`; `equations` / `parameters` are the
        // ones added to the document in the Canvas.
        equations: keyedBy(v1.equations, "species_id"),
        parameters: {
            ...keyedBy(v1.global_parameters, "id", "name"),
            ...keyedBy(v1.parameters, "id", "name"),
        },
    };

    // Derive small_molecules from reactants when the v1 doc has none
    if (!Array.isArray(doc.reactants) && Object.keys(doc.small_molecules!).length === 0 && Object.keys(doc.reactants).length > 0) {
        const sm: Record<string, SmallMolecule> = {};
        for (const [id, r] of Object.entries(doc.reactants)) {
            sm[id] = {
                id: r.id,
                name: r.name,
                constant: r.constant,
                canonical_smiles: r.smiles,
                inchi: r.inchi,
                vessel_id: r.vessel_id,
            };
        }
        doc.small_molecules = sm;
    }

    // Normalise v1 abbreviated data types to v2 full names in replicates
    for (const meas of Object.values(doc.measurements)) {
        for (const bucket of [meas.species_dict?.proteins, meas.species_dict?.reactants]) {
            if (!bucket) continue;
            for (const sd of Object.values(bucket)) {
                for (const rep of sd.replicates ?? []) {
                    if (rep.data_type && V1_TO_V2_DATA_TYPE[rep.data_type]) {
                        rep.data_type = V1_TO_V2_DATA_TYPE[rep.data_type];
                    }
                }
            }
        }
    }

    // Carry over transient file state if present
    if (v1.currentWorkingFile) doc.currentWorkingFile = v1.currentWorkingFile;
    if (v1.readings) doc.readings = v1.readings;
    if (v1.time) doc.time = v1.time;
    if (v1.t_indexed) doc.t_indexed = v1.t_indexed;
    if (v1.r_indexed) doc.r_indexed = v1.r_indexed;

    return doc;
}

// ── V2 → Internal (dict) conversion ──

export function v2ToInternal(v2Doc: EnzymeMLV2Document): EnzymeMLDocument {
    const doc: EnzymeMLDocument = {
        vessels: {},
        measurements: {},
        proteins: {},
        reactants: {},
        author: {},
        complexes: {},
        reactions: {},
        small_molecules: {},
        name: v2Doc.name,
        description: v2Doc.description,
        created: v2Doc.created,
        modified: v2Doc.modified,
        references: v2Doc.references,
        version: v2Doc.version,
        _enzymemlVersion: "v2",
    };

    // Creators → author dict
    doc.author = doc.author ?? {};
    (v2Doc.creators || []).forEach((c: V2Creator, i: number) => {
        const id = `a${i}`;
        doc.author![id] = {
            id,
            given_name: c.given_name,
            family_name: c.family_name,
            mail: c.mail,
            anonymity: false,
        };
    });

    // Vessels → vessel dict
    (v2Doc.vessels || []).forEach((v: V2Vessel) => {
        doc.vessels[v.id] = {
            id: v.id,
            name: v.name,
            volume: v.volume,
            unit: unitDefToString(v.unit),
            unit_def: v.unit,
            constant: v.constant,
        };
    });

    // Proteins → protein dict
    (v2Doc.proteins || []).forEach((p: V2Protein) => {
        doc.proteins[p.id] = {
            id: p.id,
            name: p.name,
            constant: p.constant,
            sequence: p.sequence,
            ecnumber: p.ecnumber,
            organism: p.organism,
            organism_tax_id: p.organism_tax_id,
            uniprotid: undefined,
            references: p.references,
            vessel_id: p.vessel_id,
            init_conc: 0,
            unit: "",
            boundary: false,
        };
    });

    // Small molecules → both small_molecules dict and reactants dict
    (v2Doc.small_molecules || []).forEach((sm: V2SmallMolecule) => {
        doc.small_molecules![sm.id] = {
            id: sm.id,
            name: sm.name,
            constant: sm.constant,
            canonical_smiles: sm.canonical_smiles,
            inchi: sm.inchi,
            inchikey: sm.inchikey,
            synonymous_names: sm.synonymous_names,
            references: sm.references,
            vessel_id: sm.vessel_id,
        };
        // Also map to reactants for v1 compatibility
        doc.reactants[sm.id] = {
            id: sm.id,
            name: sm.name,
            constant: sm.constant,
            smiles: sm.canonical_smiles,
            inchi: sm.inchi,
            chebi_id: undefined,
            vessel_id: sm.vessel_id,
            init_conc: 0,
            unit: "",
            boundary: false,
        };
    });

    // Complexes → complex dict
    (v2Doc.complexes || []).forEach((c: V2Complex) => {
        doc.complexes[c.id] = {
            id: c.id,
            name: c.name,
            constant: c.constant,
            participants: c.participants || [],
            vessel_id: c.vessel_id,
            init_conc: 0,
            unit: "",
            boundary: false,
        };
    });

    // Reactions → reaction dict (v2 "reactants" → v1 "educts")
    (v2Doc.reactions || []).forEach((r: V2Reaction) => {
        const reaction: Reaction = {
            id: r.id,
            name: r.name,
            reversible: r.reversible,
            educts: (r.reactants || []).map((e) => ({
                species_id: e.species_id,
                stoichiometry: e.stoichiometry,
            })),
            products: (r.products || []).map((p) => ({
                species_id: p.species_id,
                stoichiometry: p.stoichiometry,
            })),
            modifiers: (r.modifiers || []).map((m) => ({
                species_id: m.species_id,
                role: m.role,
            })),
            model: null,
        };

        // Convert kinetic_law Equation to inline KineticModel (preserving v2 extras)
        if (r.kinetic_law) {
            reaction.model = {
                name: r.kinetic_law.equation_type || "rateLaw",
                equation: r.kinetic_law.equation,
                parameters: [],
                equation_type: r.kinetic_law.equation_type,
                variables: r.kinetic_law.variables,
            };
        }

        doc.reactions[r.id] = reaction;
    });

    // Measurements → measurements dict
    (v2Doc.measurements || []).forEach((m: V2Measurement) => {
        const speciesDict: SpeciesDict = { proteins: {}, reactants: {} };

        (m.species_data || []).forEach((sd: V2MeasurementData) => {
            const isProtein = sd.species_id in doc.proteins;
            const speciesType = isProtein ? "proteins" : "reactants";
            const idField = isProtein ? "protein_id" : "reactant_id";

            const entry: MeasurementSpeciesData = {
                init_conc: sd.initial ?? null,
                measurement_id: m.id,
                [idField]: sd.species_id,
                species_id: sd.species_id,
                replicates: [],
                unit: unitDefToString(sd.data_unit),
                unit_def: sd.data_unit,
                prepared: sd.prepared,
            };

            // If data exists, create a single replicate from it
            if (sd.data && sd.data.length > 0) {
                const replicate: Replicate = {
                    id: `${sd.species_id}_rep0`,
                    species_id: sd.species_id,
                    measurement_id: m.id,
                    data: sd.data,
                    time: sd.time || [],
                    data_unit: unitDefToString(sd.data_unit),
                    time_unit: unitDefToString(sd.time_unit),
                    data_unit_def: sd.data_unit,
                    time_unit_def: sd.time_unit,
                    data_type: sd.data_type
                        ? (V2_TO_V1_DATA_TYPE[sd.data_type] || sd.data_type)
                        : "conc",
                    is_calculated: sd.is_simulated ?? false,
                };
                entry.replicates.push(replicate);
            }

            speciesDict[speciesType][sd.species_id] = entry;
        });

        const measurement: Measurement = {
            id: m.id,
            name: m.name,
            temperature: m.temperature ?? null,
            temperature_unit: m.temperature_unit
                ? unitDefToString(m.temperature_unit)
                : null,
            temperature_unit_def: m.temperature_unit,
            ph: m.ph ?? null,
            global_time: [],
            global_time_unit: null,
            species_dict: speciesDict,
            group_id: m.group_id,
        };

        doc.measurements[m.id] = measurement;
    });

    // Top-level equations and parameters (v2-only, dict-keyed)
    doc.equations = Object.fromEntries(
        (v2Doc.equations || []).map((e) => [e.species_id, e]),
    );
    doc.parameters = Object.fromEntries(
        (v2Doc.parameters || []).map((p) => [p.id, p]),
    );

    return doc;
}

// ── Internal (dict) → V2 conversion ──

/** Turn a v1 citation field into the URL form a v2 reference expects. */
export function citationToReference(
    kind: "doi" | "pubmedid" | "url",
    value: string | null | undefined,
): string | undefined {
    const v = (value ?? "").trim();
    if (!v) return undefined;
    if (kind === "doi") {
        if (/^https?:\/\//i.test(v)) return v;
        return `https://doi.org/${v.replace(/^doi:\s*/i, "")}`;
    }
    if (kind === "pubmedid") {
        if (/^https?:\/\//i.test(v)) return v;
        return `https://pubmed.ncbi.nlm.nih.gov/${v.replace(/^pmid:?\s*/i, "")}/`;
    }
    return v;
}

function mergeReferences(
    existing: string[] | undefined,
    extra: (string | undefined)[],
): string[] | undefined {
    const out: string[] = [];
    for (const r of [...(existing ?? []), ...extra]) {
        const t = (r ?? "").trim();
        if (t && !out.includes(t)) out.push(t);
    }
    return out.length ? out : existing;
}

/**
 * Build a v2 document from the internal format. Every value is checked against
 * what the v2 schema accepts; whatever had to be defaulted, renamed or left out
 * is reported through `notes`. Entities are expected to carry unique ids and
 * names already (normalizeV1Identifiers), and vessels a volume and unit.
 */
export function internalToV2(
    internal: EnzymeMLDocument,
    notes?: string[],
): EnzymeMLV2Document {
    const conversionNotes = notes ?? [];
    const v2Doc: EnzymeMLV2Document = {
        name: cleanText(internal.name) ?? "Untitled",
        version: /^\d+\.\d+$/.test(internal.version ?? "") ? internal.version! : "2.0",
        description: cleanText(internal.description),
        created: cleanText(internal.created),
        modified: cleanText(internal.modified),
        // v2 has a single `references` list; v1's pubmedid / doi / url become
        // resolvable links in it so no citation is lost on upgrade.
        references: mergeReferences(toTextList(internal.references), [
            citationToReference("doi", cleanText(internal.doi)),
            citationToReference("pubmedid", cleanText(internal.pubmedid)),
            citationToReference("url", cleanText(internal.url)),
        ]),
        creators: [],
        vessels: [],
    };

    // Author dict → creators array. v2ToInternal writes `author`; v1ToInternal
    // writes `creators` (both dict-keyed at this stage) — accept either so a
    // v1-sourced internal doc doesn't silently lose its authors here.
    v2Doc.creators = Object.values(internal.author ?? internal.creators ?? {}).map(
        (a: Author) => ({
            given_name: a.given_name,
            family_name: a.family_name,
            mail: a.mail,
        }),
    );

    // Vessel dict → vessels array
    v2Doc.vessels = Object.values(internal.vessels || {}).map(
        (v: Vessel) => ({
            id: v.id,
            name: v.name,
            volume: toFiniteNumber(v.volume) as number,
            unit: toUnitDef(v.unit, v.unit_def) as UnitDefinition,
            constant: v.constant ?? true,
        }),
    );

    // Protein dict → proteins array
    v2Doc.proteins = Object.values(internal.proteins || {}).map(
        (p: Protein) => ({
            id: p.id,
            name: p.name,
            constant: p.constant ?? true,
            sequence: cleanText(p.sequence),
            ecnumber: cleanText(p.ecnumber),
            organism: cleanText(p.organism),
            organism_tax_id: cleanText(p.organism_tax_id),
            references: toTextList(p.references),
            vessel_id: cleanText(p.vessel_id),
        }),
    );

    // Small molecules dict → small_molecules array (prefer small_molecules over reactants)
    const molecules: Array<SmallMolecule & { smiles?: string }> = Object.values(
        internal.small_molecules && Object.keys(internal.small_molecules).length > 0
            ? internal.small_molecules
            : (internal.reactants as Record<string, Reactant>) || {},
    );
    v2Doc.small_molecules = molecules.map((sm) => ({
        id: sm.id,
        name: sm.name,
        constant: sm.constant ?? false,
        canonical_smiles: cleanText(sm.canonical_smiles) ?? cleanText(sm.smiles),
        inchi: cleanText(sm.inchi),
        inchikey: cleanText(sm.inchikey),
        synonymous_names: toTextList(sm.synonymous_names),
        references: toTextList(sm.references),
        vessel_id: cleanText(sm.vessel_id),
    }));

    // Complex dict → complexes array
    v2Doc.complexes = Object.values(internal.complexes || {}).map(
        (c: Complex) => ({
            id: c.id,
            name: c.name,
            constant: c.constant ?? false,
            participants: toTextList(c.participants) ?? [],
            vessel_id: cleanText(c.vessel_id),
        }),
    );

    // v1 kinetic parameters have no `id`/`symbol` (identified by `name` alone)
    // and a plain string `unit`, unlike v2's `Parameter` (id + symbol required,
    // unit is a structured UnitDefinition) — reshape on the way in. v1 also
    // commonly stores estimated parameters *inline* on each reaction's kinetic
    // model (`Reaction.model.parameters[]`) rather than in a document-level
    // dict, so both sources feed the same map and are promoted to the v2
    // document's single top-level `parameters[]` array below.
    type LooseParameter = KineticParameter & Partial<Parameter> & { unit_def?: UnitDefinition };
    const parameterMap = new Map<string, Parameter>();
    const parameterIds = new Set<string>();
    const addParameter = (id: string, symbol: string, p: LooseParameter) => {
        parameterMap.set(id, {
            id,
            name: cleanText(p.name) ?? id,
            symbol,
            value: toFiniteNumber(p.value),
            unit: toUnitDef(p.unit, p.unit_def),
            initial_value: toFiniteNumber(p.initial_value),
            upper_bound: toFiniteNumber(p.upper_bound ?? p.upper),
            lower_bound: toFiniteNumber(p.lower_bound ?? p.lower),
            stderr: toFiniteNumber(p.stderr ?? p.stdev),
            constant: p.constant ?? undefined,
            fit: p.fit ?? undefined,
        });
    };

    // Seed with document-level parameters (v1 `global_parameters`) first, so
    // they keep their names over a same-named reaction-local one.
    Object.entries(internal.parameters || {}).forEach(([key, raw]) => {
        if (!raw || typeof raw !== "object") return;
        const p = raw as unknown as LooseParameter;
        const base = cleanText(p.id) ?? cleanText(key) ?? "k";
        const id = uniqueId(base, parameterIds);
        addParameter(id, cleanText(p.symbol) ?? cleanText(p.name) ?? id, p);
    });

    /** Register one reaction's inline parameter. Returns the id it ended up
     *  under, and whether that is a new entry. A v1 inline parameter is scoped
     *  to its reaction, so "Km" on two reactions may be two quantities: equal
     *  (or value-less, or explicitly global) ones are shared, anything else
     *  gets an id of its own instead of silently losing its value. */
    const registerLocalParameter = (
        p: LooseParameter,
        reactionId: string,
    ): { id: string; symbol: string; isNew: boolean } => {
        const name = cleanText(p.name) ?? cleanText(p.symbol) ?? cleanText(p.id);
        if (name === undefined) {
            const id = uniqueId(`k_${reactionId}`.replace(/[^\p{L}\p{N}_]/gu, "_"), parameterIds);
            addParameter(id, id, p);
            return { id, symbol: id, isNew: true };
        }
        const existing =
            parameterMap.get(name) ??
            [...parameterMap.values()].find((q) => q.symbol === name);
        if (!existing) {
            const id = uniqueId(name, parameterIds);
            addParameter(id, name, p);
            return { id, symbol: name, isNew: true };
        }
        const same = (a: unknown, b: unknown) =>
            toFiniteNumber(a) === undefined || toFiniteNumber(a) === toFiniteNumber(b);
        if (
            p.is_global ||
            (same(p.value, existing.value) &&
                same(p.initial_value, existing.initial_value) &&
                same(p.upper_bound ?? p.upper, existing.upper_bound) &&
                same(p.lower_bound ?? p.lower, existing.lower_bound) &&
                same(p.stderr ?? p.stdev, existing.stderr) &&
                (toFiniteNumber(p.value) === undefined ||
                    JSON.stringify(toUnitDef(p.unit, p.unit_def)) ===
                        JSON.stringify(existing.unit)))
        ) {
            return { id: existing.id, symbol: existing.symbol, isNew: false };
        }
        const id = uniqueId(
            `${name}_${reactionId}`.replace(/[^\p{L}\p{N}_]/gu, "_"),
            parameterIds,
        );
        addParameter(id, id, p);
        return { id, symbol: id, isNew: true };
    };

    /** Variables with the id, name and symbol v2 requires; any one will do. */
    const toVariables = (raw: unknown): Variable[] =>
        (Array.isArray(raw) ? raw : []).flatMap((v: Partial<Variable> | null) => {
            const symbol = cleanText(v?.symbol) ?? cleanText(v?.id) ?? cleanText(v?.name);
            if (symbol === undefined) return [];
            return [{ id: cleanText(v?.id) ?? symbol, name: cleanText(v?.name) ?? symbol, symbol }];
        });

    // Reaction dict → reactions array (v1 "educts" → v2 "reactants")
    v2Doc.reactions = Object.values(internal.reactions || {}).map(
        (r: Reaction) => {
            if (r.reversible === undefined || r.reversible === null) {
                conversionNotes.push(
                    `Reaction "${r.name || r.id}" had no reversible flag — defaulted to false (required by v2).`,
                );
            }
            const toElements = (elements: ReactionElement[] | undefined) =>
                (elements || []).map((e) => {
                    const given = toFiniteNumber(e.stoichiometry);
                    if (given !== undefined && given <= 0) {
                        conversionNotes.push(
                            `Reaction "${r.name || r.id}": stoichiometry ${given} of "${e.species_id}" was set to 1 (v2 requires a positive number).`,
                        );
                    }
                    return {
                        species_id: e.species_id,
                        stoichiometry: given !== undefined && given > 0 ? given : 1,
                    };
                });
            const v2r: V2Reaction = {
                id: r.id,
                name: r.name,
                reversible: r.reversible ?? false,
                reactants: toElements(r.educts),
                products: toElements(r.products),
                modifiers: (r.modifiers || []).map((m) => {
                    const given = String(m.role ?? "").toLowerCase();
                    const role = MODIFIER_ROLES.has(given)
                        ? given
                        : SBO_TO_MODIFIER_ROLE[m.ontology ?? ""];
                    if (role === undefined) {
                        conversionNotes.push(
                            `Reaction "${r.name || r.id}": modifier "${m.species_id}" had no recognised role — defaulted to "catalyst" (required by v2).`,
                        );
                    }
                    return {
                        species_id: m.species_id,
                        role: (role ?? "catalyst") as ModifierRole,
                    };
                }),
            };

            // Convert inline KineticModel to kinetic_law Equation (preserve v2 extras)
            if (r.model) {
                let equation = cleanText(r.model.equation);
                let variables = toVariables(r.model.variables);
                const localParams = (r.model.parameters ?? []).filter(Boolean).map((p) => {
                    const entry = registerLocalParameter(p, r.id);
                    const from = cleanText(p.name);
                    if (from !== undefined && from !== entry.symbol) {
                        if (equation) equation = renameSymbol(equation, from, entry.symbol);
                        variables = variables.map((v) =>
                            v.symbol === from
                                ? { id: entry.id, name: v.name, symbol: entry.symbol }
                                : v,
                        );
                        conversionNotes.push(
                            `Reaction "${r.name || r.id}": kinetic parameter "${from}" is now "${entry.symbol}", in its equation too — another parameter already has that name (v2 parameters are shared by the whole document).`,
                        );
                    }
                    return entry;
                });
                const newlyAdded = localParams.filter((p) => p.isNew);
                if (newlyAdded.length > 0) {
                    conversionNotes.push(
                        `Reaction "${r.name || r.id}": ${newlyAdded.length} kinetic parameter${
                            newlyAdded.length === 1 ? "" : "s"
                        } (${newlyAdded.map((p) => p.symbol).join(", ")}) moved from the reaction's inline model to the document's top-level parameters (required by v2).`,
                    );
                }
                if (variables.length === 0) {
                    variables = localParams.map(({ id, symbol }) => ({ id, name: symbol, symbol }));
                }

                if (equation !== undefined) {
                    v2r.kinetic_law = {
                        species_id: r.id,
                        equation,
                        equation_type: toEquationType(r.model.equation_type),
                        variables: variables.length > 0 ? variables : undefined,
                    };
                }
            }

            return v2r;
        },
    );

    // Measurement dict → measurements array.
    //
    // v2 `V2MeasurementData` holds one flat data/time series per species (no
    // replicate concept, unlike v1's `MeasurementSpeciesData.replicates[]`).
    // A species with N replicates keeps its first replicate on the original
    // measurement and spins each additional replicate off into its own new
    // sibling measurement containing just that species and that one
    // replicate — this is the only way to preserve every replicate's data
    // without silently dropping or merging it. See `spectrometer-link.ts`'s
    // `linkSpectrometerWellsV2` for the same "one measurement per extra data
    // series" pattern applied to well-linking.
    v2Doc.measurements = [];
    const measurementIds = new Set(
        Object.values(internal.measurements || {}).map((m) => m.id),
    );
    Object.values(internal.measurements || {}).forEach((m: Measurement) => {
        const speciesData: V2MeasurementData[] = [];
        const extraMeasurements: V2Measurement[] = [];

        const ph = toFiniteNumber(m.ph);
        const phValid = ph !== undefined && ph >= 0 && ph <= 14;
        if (ph !== undefined && !phValid) {
            conversionNotes.push(
                `Measurement "${m.name}": pH ${ph} was left out (v2 only allows 0–14).`,
            );
        }
        const conditions = {
            ph: phValid ? ph : undefined,
            temperature: toFiniteNumber(m.temperature),
            temperature_unit: toUnitDef(m.temperature_unit, m.temperature_unit_def),
            group_id: cleanText(m.group_id),
        };

        const buildDataEntry = (
            speciesId: string,
            sd: MeasurementSpeciesData,
            rep: Replicate | null,
        ): V2MeasurementData => {
            const base: V2MeasurementData = {
                species_id: speciesId,
                initial: toFiniteNumber(sd.init_conc),
                prepared: toFiniteNumber(sd.prepared),
                data_unit: toUnitDef(sd.unit, sd.unit_def),
            };
            if (!rep) return base;

            const { data, time, dropped } = cleanSeries(rep.data, rep.time);
            if (dropped > 0) {
                conversionNotes.push(
                    `Measurement "${m.name}": ${dropped} point${dropped === 1 ? "" : "s"} of species "${speciesId}" without a numeric value or time ${dropped === 1 ? "was" : "were"} left out (not allowed in v2).`,
                );
            }
            const rawType = cleanText(rep.data_type);
            const dataType =
                rawType === undefined ? undefined : (V1_TO_V2_DATA_TYPE[rawType] ?? rawType);
            const typeValid = dataType !== undefined && dataType in V2_TO_V1_DATA_TYPE;
            if (dataType !== undefined && !typeValid) {
                conversionNotes.push(
                    `Measurement "${m.name}": the data type "${rawType}" of species "${speciesId}" has no v2 equivalent and was left unset; the data itself is kept.`,
                );
            }
            return {
                ...base,
                data,
                time,
                data_type: typeValid ? (dataType as DataType) : undefined,
                data_unit: toUnitDef(rep.data_unit, rep.data_unit_def) ?? base.data_unit,
                time_unit: toUnitDef(rep.time_unit, rep.time_unit_def),
                is_simulated: rep.is_calculated ?? undefined,
            };
        };

        const emitSpecies = (
            speciesId: string,
            sd: MeasurementSpeciesData,
        ) => {
            const reps = sd.replicates ?? [];
            if (reps.length === 0) {
                speciesData.push(buildDataEntry(speciesId, sd, null));
                return;
            }

            // First replicate stays on the original measurement.
            speciesData.push(buildDataEntry(speciesId, sd, reps[0]));

            // Every additional replicate becomes its own new measurement.
            reps.slice(1).forEach((rep, i) => {
                const extraId = uniqueId(`${m.id}_${speciesId}_rep${i + 1}`, measurementIds);
                extraMeasurements.push({
                    id: extraId,
                    name: `${m.name} (${speciesId} replicate ${i + 2})`,
                    ...conditions,
                    species_data: [buildDataEntry(speciesId, sd, rep)],
                });
                conversionNotes.push(
                    `Measurement "${m.name}": species "${speciesId}" replicate ${
                        i + 2
                    } of ${reps.length} was split into a new measurement "${extraId}" (v2 measurements hold one data series per species).`,
                );
            });
        };

        // Proteins
        Object.entries(m.species_dict?.proteins || {}).forEach(
            ([speciesId, sd]: [string, MeasurementSpeciesData]) =>
                emitSpecies(speciesId, sd),
        );

        // Reactants
        Object.entries(m.species_dict?.reactants || {}).forEach(
            ([speciesId, sd]: [string, MeasurementSpeciesData]) =>
                emitSpecies(speciesId, sd),
        );

        v2Doc.measurements!.push(
            { id: m.id, name: m.name, ...conditions, species_data: speciesData },
            ...extraMeasurements,
        );
    });

    // Top-level equations (dict → array). Parameters were already collected
    // into parameterMap above (document-level + every reaction's inline model).
    v2Doc.equations = Object.values(internal.equations || {}).flatMap((e) => {
        const speciesId = cleanText(e.species_id);
        const equation = cleanText(e.equation);
        if (speciesId === undefined || equation === undefined) {
            conversionNotes.push(
                `Equation "${equation ?? speciesId ?? ""}" was left out: v2 requires both a target and an expression.`,
            );
            return [];
        }
        const variables = toVariables(e.variables);
        return [{
            species_id: speciesId,
            equation,
            equation_type: toEquationType(e.equation_type),
            variables: variables.length > 0 ? variables : undefined,
        }];
    });
    v2Doc.parameters = Array.from(parameterMap.values());

    return v2Doc;
}

// ── JSON-LD field normalisation ──

/**
 * Recursively convert `ld_*` prefixed keys back to `@*` JSON-LD keywords.
 * The API / database layer may serialise JSON-LD `@` keys as `ld_*` to
 * avoid issues with JSON parsers that choke on `@` in keys (e.g. GraphQL).
 *
 * Examples:  ld_context → @context,  ld_type → @type,  ld_id → @id
 *
 * This is a lossless round-trip: only the exact prefix `ld_` followed by a
 * lower-case keyword is converted; all other keys are passed through unchanged.
 */
export function convertLdFields(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(convertLdFields);
    }
    if (value !== null && typeof value === "object") {
        const result: Record<string, unknown> = {};
        for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
            const normalised = key.startsWith("ld_") ? `@${key.slice(3)}` : key;
            result[normalised] = convertLdFields(val);
        }
        return result;
    }
    return value;
}

/**
 * Normalize API/DB payload for in-memory editing.
 * v1 documents are converted to the internal dict format; v2 arrays are kept.
 */
export function prepareLoadedOmexData(raw: unknown): {
    data: EnzymeMLDocument | EnzymeMLV2Document;
    version: EnzymeMLVersion;
} {
    const converted = convertLdFields(raw);
    const version = detectEnzymeMLVersion(converted);
    if (version === "v1") {
        // A doc already carrying the internal marker was adapted and saved on a
        // previous session; re-running v1ToInternal would wipe internal-only
        // fields (creators, equations, parameters). Use it as-is.
        const hasInternalMarker = Boolean(
            (converted as { _enzymemlVersion?: unknown })._enzymemlVersion,
        );
        const data = hasInternalMarker
            ? (converted as EnzymeMLDocument)
            : v1ToInternal(converted);
        return { data, version: "v1" };
    }
    return {
        data: converted as EnzymeMLV2Document,
        version: "v2",
    };
}
