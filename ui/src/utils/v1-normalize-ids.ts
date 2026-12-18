// src/utils/v1-normalize-ids.ts
// Gives every entity of a v1-sourced (dict-keyed) document the identifier and
// name v2 requires, and points every reference at the result.
//
// v1 identifies an entity by its dict key and leaves `id` optional, so a
// document can arrive with ids missing, duplicated, or disagreeing with their
// key. v2 stores arrays: without a unique `id` on the object itself the entity
// is both schema-invalid and unreferenceable. Existing ids are always kept;
// one is generated only when there is nothing usable or it is already taken.

import type { Author, EnzymeMLDocument } from "@/types/enzymeml";

type Entity = Record<string, unknown>;
type Dict = Record<string, Entity>;

/** A non-blank string (numbers are accepted as their digits), else undefined. */
export function cleanText(value: unknown): string | undefined {
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
    return typeof value === "string" && value.trim() ? value : undefined;
}

/** First of `prefix0`, `prefix1`, … not in `used`; the result is reserved. */
function nextId(prefix: string, used: Set<string>): string {
    let n = 0;
    while (used.has(`${prefix}${n}`)) n += 1;
    const id = `${prefix}${n}`;
    used.add(id);
    return id;
}

/** `base`, or `base_2`, `base_3`, … if taken; the result is reserved. */
export function uniqueId(base: string, used: Set<string>): string {
    let id = base;
    for (let n = 2; used.has(id); n += 1) id = `${base}_${n}`;
    used.add(id);
    return id;
}

/** Collection entries with their dict key; array items have no key. */
function entriesOf(collection: unknown): Array<[string | undefined, Entity]> {
    const pairs: Array<[string | undefined, unknown]> = Array.isArray(collection)
        ? collection.map((item) => [undefined, item])
        : Object.entries((collection ?? {}) as Record<string, unknown>);
    return pairs.filter(
        (pair): pair is [string | undefined, Entity] =>
            pair[1] !== null && typeof pair[1] === "object",
    );
}

interface Rekeyed {
    dict: Dict;
    /** Every old spelling (id or dict key) → final id. */
    aliases: Map<string, string>;
}

function rekey(
    entries: Array<[string | undefined, Entity]>,
    label: string,
    prefix: string,
    used: Set<string>,
    notes: string[],
): Rekeyed {
    const ids: Array<string | undefined> = entries.map(() => undefined);
    const claim = (i: number, candidate: string | undefined) => {
        if (ids[i] !== undefined || candidate === undefined || used.has(candidate)) return;
        used.add(candidate);
        ids[i] = candidate;
    };

    // Own ids first, then dict keys, and only then generated ids, so that a
    // fallback never takes an id another entity already carries.
    entries.forEach(([, item], i) => claim(i, cleanText(item.id)));
    entries.forEach(([key], i) => claim(i, cleanText(key)));

    const dict: Dict = {};
    const finalIds = entries.map(([key, item], i) => {
        const own = cleanText(item.id);
        const id = ids[i] ?? nextId(prefix, used);
        const name = cleanText(item.name);
        if (own !== id) {
            const previous = own ?? cleanText(key);
            if (ids[i] !== undefined && own === undefined) {
                notes.push(`${label} "${name ?? id}" had no id — its key "${id}" is used (required by v2).`);
            } else if (previous === undefined) {
                notes.push(`${label} "${name ?? "unnamed"}" had no id — generated "${id}" (required by v2).`);
            } else {
                notes.push(
                    `${label} "${name ?? previous}" shared the id "${previous}" with another entry — now "${id}" (v2 ids must be unique).`,
                );
            }
        }
        if (label === "Creator") {
            dict[id] = { ...item, id };
        } else {
            if (name === undefined)
                notes.push(`${label} "${id}" had no name — its id is used instead (required by v2).`);
            dict[id] = { ...item, id, name: name ?? id };
        }
        return id;
    });

    // An entity's final id outranks another entity's dict key of the same text.
    const aliases = new Map(finalIds.map((id) => [id, id]));
    entries.forEach(([key], i) => {
        if (key !== undefined && !aliases.has(key)) aliases.set(key, finalIds[i]);
    });
    return { dict, aliases };
}

/** v1 `reactants` folded together with any `small_molecules` the document also
 *  carries. `reactants` is what v1 editing writes to, so it wins per field. */
function collectSmallMolecules(
    internal: EnzymeMLDocument,
): Array<[string | undefined, Entity]> {
    const merged = new Map<unknown, [string | undefined, Entity]>();
    const add = (collection: unknown) => {
        entriesOf(collection).forEach(([key, item]) => {
            const { smiles, ...rest } = item;
            const entry: Entity = {
                ...rest,
                canonical_smiles: cleanText(smiles) ?? item.canonical_smiles,
            };
            // An entry with neither key nor id can only stand for itself.
            const slot = key ?? cleanText(item.id) ?? item;
            const defined = Object.entries(entry).filter(([, v]) => v !== null && v !== undefined);
            merged.set(slot, [key, { ...merged.get(slot)?.[1], ...Object.fromEntries(defined) }]);
        });
    };
    add(internal.small_molecules);
    add(internal.reactants);
    return [...merged.values()];
}

/**
 * Return a copy of `internal` in which every creator, vessel, species,
 * reaction and measurement is keyed by a unique `id` it also carries, has a
 * name, and is referenced by that id everywhere. Small molecules end up in
 * `small_molecules` only. A `vessel_id` naming no vessel is cleared, so it is
 * reported as a missing vessel rather than exported as a dangling reference.
 *
 * Idempotent: a normalised document comes back unchanged, with no notes.
 */
export function normalizeV1Identifiers(
    internal: EnzymeMLDocument,
    notes: string[] = [],
): EnzymeMLDocument {
    const creators = rekey(entriesOf(internal.author ?? internal.creators), "Creator", "a", new Set(), []);
    const vessels = rekey(entriesOf(internal.vessels), "Vessel", "v", new Set(), notes);

    // Proteins, small molecules and complexes are all referenced through the
    // same `species_id`, so they share one id space.
    const speciesIds = new Set<string>();
    const proteins = rekey(entriesOf(internal.proteins), "Protein", "p", speciesIds, notes);
    const molecules = rekey(
        collectSmallMolecules(internal),
        "Small molecule",
        "s",
        speciesIds,
        notes,
    );
    const complexes = rekey(entriesOf(internal.complexes), "Complex", "c", speciesIds, notes);
    const reactions = rekey(entriesOf(internal.reactions), "Reaction", "r", new Set(), notes);
    const measurements = rekey(entriesOf(internal.measurements), "Measurement", "m", new Set(), notes);

    const resolve = (ref: unknown, ...order: Rekeyed[]): string | undefined => {
        const id = cleanText(ref);
        if (id === undefined) return undefined;
        for (const { aliases } of order) {
            const hit = aliases.get(id);
            if (hit !== undefined) return hit;
        }
        return id;
    };
    const species = (ref: unknown) => resolve(ref, proteins, molecules, complexes);

    const placed = (dict: Dict): Dict =>
        Object.fromEntries(
            Object.entries(dict).map(([id, item]) => [
                id,
                { ...item, vessel_id: vessels.aliases.get(cleanText(item.vessel_id) ?? "") },
            ]),
        );

    const elements = (list: unknown, reactionId: string, kind: string): Entity[] =>
        entriesOf(list).flatMap(([, el]) => {
            const speciesId = species(el.species_id);
            if (speciesId === undefined) {
                notes.push(`Reaction "${reactionId}": a ${kind} naming no species was left out.`);
                return [];
            }
            return [{ ...el, species_id: speciesId }];
        });

    const bucket = (entries: unknown, ...order: Rekeyed[]): Dict => {
        const out: Dict = {};
        for (const [key, entry] of entriesOf(entries)) {
            const id = resolve(
                key ?? entry.species_id ?? entry.protein_id ?? entry.reactant_id,
                ...order,
            );
            if (id === undefined) continue;
            const replicates = entriesOf(entry.replicates).map(([, rep]) => rep);
            const earlier = out[id];
            // Two spellings of one species: keep the data of both.
            out[id] = earlier
                ? { ...earlier, replicates: [...(earlier.replicates as Entity[]), ...replicates] }
                : { ...entry, species_id: id, replicates };
        }
        return out;
    };

    return {
        ...internal,
        author: undefined,
        creators: creators.dict as Record<string, Author>,
        vessels: vessels.dict,
        proteins: placed(proteins.dict),
        reactants: {},
        small_molecules: placed(molecules.dict),
        complexes: Object.fromEntries(
            Object.entries(placed(complexes.dict)).map(([id, c]) => [
                id,
                {
                    ...c,
                    participants: (Array.isArray(c.participants) ? c.participants : [])
                        .map(species)
                        .filter((p) => p !== undefined),
                },
            ]),
        ),
        reactions: Object.fromEntries(
            Object.entries(reactions.dict).map(([id, r]) => [
                id,
                {
                    ...r,
                    educts: elements(r.educts, id, "reactant"),
                    products: elements(r.products, id, "product"),
                    modifiers: elements(r.modifiers, id, "modifier"),
                },
            ]),
        ),
        measurements: Object.fromEntries(
            Object.entries(measurements.dict).map(([id, m]) => {
                const speciesDict = (m.species_dict ?? {}) as Record<string, unknown>;
                return [
                    id,
                    {
                        ...m,
                        species_dict: {
                            proteins: bucket(speciesDict.proteins, proteins, molecules, complexes),
                            reactants: bucket(speciesDict.reactants, molecules, complexes, proteins),
                        },
                    },
                ];
            }),
        ),
        equations: Object.fromEntries(
            entriesOf(internal.equations).map(([, eq], i) => [
                String(i),
                {
                    ...eq,
                    species_id:
                        reactions.aliases.get(cleanText(eq.species_id) ?? "") ??
                        species(eq.species_id),
                },
            ]),
        ),
    } as unknown as EnzymeMLDocument;
}
