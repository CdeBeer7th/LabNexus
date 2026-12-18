// src/utils/enzymeml-diff.ts
// Turns "here is the new whole document" into "here are the entities that
// actually changed".
//
// Every editing handler in the app mutates document state through
// `setOmexData`, which historically meant POSTing the entire document on each
// edit. Rather than rewriting ~10 handler hooks to call entity endpoints
// directly — a large, risky change that would leave the app half-migrated —
// this diffs the previous and next document and emits the minimal set of
// granular operations. Handlers keep their existing shape; only the transport
// gets smarter.
//
// The diff is deliberately conservative: anything it cannot express as entity
// operations (document metadata edits, v2 creators, which carry no id to
// address) returns `null`, and the caller falls back to a whole-document save.
// A wrong-but-small request is far worse than a correct large one.

import type { EnzymeMLEntityType } from "./enzymeml-api";

export interface EntityOperation {
    op: "create" | "update" | "delete";
    /** An entity collection, or `"document"` for root-level metadata. */
    entityType: EnzymeMLEntityType | "document";
    entityId: string;
    parentId?: string;
    payload?: Record<string, unknown>;
}

/** The id used for the single root-metadata operation. */
export const DOCUMENT_ENTITY_ID = "document";

type Doc = Record<string, unknown>;

/**
 * Collections that map to an addressable entity type, listed with every
 * document key they may appear under (v1 uses `_dict` spellings).
 */
const COLLECTIONS: { type: EnzymeMLEntityType; keys: string[]; idField: string }[] = [
    { type: "vessel", keys: ["vessel_dict", "vessels"], idField: "id" },
    { type: "protein", keys: ["protein_dict", "proteins"], idField: "id" },
    { type: "small_molecule", keys: ["small_molecules"], idField: "id" },
    { type: "reactant", keys: ["reactant_dict"], idField: "id" },
    { type: "complex", keys: ["complex_dict", "complexes"], idField: "id" },
    { type: "reaction", keys: ["reaction_dict", "reactions"], idField: "id" },
    { type: "measurement", keys: ["measurement_dict", "measurements"], idField: "id" },
    { type: "equation", keys: ["equations"], idField: "species_id" },
    { type: "parameter", keys: ["parameters"], idField: "id" },
];

/**
 * Root-level fields that are not part of any entity collection. A change to
 * one of these becomes a single `document` update (PATCH …/document).
 * `modified` is not listed: the server stamps it, so a client never sends it
 * and a server-refreshed value must not read as a local edit.
 */
const SCALAR_FIELDS = [
    "name",
    "version",
    "description",
    "created",
    "pubmedid",
    "doi",
    "url",
    "references",
    // LabNexus-only STRENDA provenance (types/strenda.ts), sent as one object.
    "strenda",
];

/**
 * Operations travel together in one batch request, so the cut-over to a
 * whole-document save is about payload size and history legibility rather
 * than round trips. Past this many, one "replaced document" entry reads
 * better than a wall of per-entity rows.
 */
const MAX_OPERATIONS = 40;

function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Read a collection under whichever key this document happens to use. */
function readCollection(doc: Doc, keys: string[]): unknown {
    for (const key of keys) {
        const value = doc[key];
        if (value !== undefined && value !== null) return value;
    }
    return undefined;
}

/**
 * Index a collection by entity id, whether it arrived as a v1 dict or a v2
 * array. Returns null if any member lacks an id — an unaddressable entity means
 * the whole diff has to be abandoned rather than partially applied.
 */
function indexById(
    collection: unknown,
    idField: string,
): Map<string, Record<string, unknown>> | null {
    const out = new Map<string, Record<string, unknown>>();
    if (collection === undefined || collection === null) return out;

    if (Array.isArray(collection)) {
        for (const item of collection) {
            if (!isRecord(item)) return null;
            const id = item[idField];
            if (typeof id !== "string" || id === "") return null;
            out.set(id, item);
        }
        return out;
    }

    if (isRecord(collection)) {
        for (const [key, item] of Object.entries(collection)) {
            if (!isRecord(item)) return null;
            const id = typeof item[idField] === "string" ? String(item[idField]) : key;
            if (!id) return null;
            out.set(id, item);
        }
        return out;
    }

    return null;
}

/** Structural equality, order-sensitive for arrays. */
function deepEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (typeof a !== typeof b) return false;
    if (a === null || b === null) return false;

    if (Array.isArray(a) || Array.isArray(b)) {
        if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
        return a.every((item, index) => deepEqual(item, b[index]));
    }

    if (isRecord(a) && isRecord(b)) {
        const aKeys = Object.keys(a);
        const bKeys = Object.keys(b);
        if (aKeys.length !== bKeys.length) return false;
        return aKeys.every(
            (key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]),
        );
    }

    // NaN shows up in measurement series where a point was unreadable; treat
    // two NaNs as unchanged so they don't force a save on every keystroke.
    if (typeof a === "number" && typeof b === "number") {
        return Number.isNaN(a) && Number.isNaN(b);
    }

    return false;
}

/**
 * Compute the granular operations that turn `previous` into `next`.
 *
 * Returns `null` when the change cannot be represented as entity operations, in
 * which case the caller should fall back to a whole-document save.
 */
export function diffDocuments(previous: Doc, next: Doc): EntityOperation[] | null {
    if (!isRecord(previous) || !isRecord(next)) return null;

    // Root metadata: send only the fields that changed, as one operation.
    const operations: EntityOperation[] = [];
    const metadata: Record<string, unknown> = {};
    for (const field of SCALAR_FIELDS) {
        if (!deepEqual(previous[field], next[field])) {
            metadata[field] = next[field] === undefined ? null : next[field];
        }
    }
    if (Object.keys(metadata).length > 0) {
        operations.push({
            op: "update",
            entityType: "document",
            entityId: DOCUMENT_ENTITY_ID,
            payload: metadata,
        });
    }

    // v2 creators carry no id, so they cannot be addressed individually.
    if (!deepEqual(readCollection(previous, ["author", "creators"]),
                   readCollection(next, ["author", "creators"]))) {
        return null;
    }


    for (const { type, keys, idField } of COLLECTIONS) {
        const before = indexById(readCollection(previous, keys), idField);
        const after = indexById(readCollection(next, keys), idField);
        if (before === null || after === null) return null;

        for (const [id, item] of after) {
            const prior = before.get(id);
            if (prior === undefined) {
                operations.push({
                    op: "create",
                    entityType: type,
                    entityId: id,
                    payload: item,
                });
            } else if (!deepEqual(prior, item)) {
                operations.push({
                    op: "update",
                    entityType: type,
                    entityId: id,
                    payload: item,
                });
            }
        }

        for (const id of before.keys()) {
            if (!after.has(id)) {
                operations.push({ op: "delete", entityType: type, entityId: id });
            }
        }

        if (operations.length > MAX_OPERATIONS) return null;
    }

    return operations;
}

/**
 * Order operations so references resolve: species before the reactions and
 * measurements that name them, and deletions after the edits that stop
 * referencing what is being removed.
 */
const CREATE_ORDER: EnzymeMLEntityType[] = [
    "vessel",
    "protein",
    "small_molecule",
    "reactant",
    "complex",
    "parameter",
    "equation",
    "reaction",
    "measurement",
];

export function orderOperations(operations: EntityOperation[]): EntityOperation[] {
    const rank = (op: EntityOperation): number => {
        // Root metadata first: it never depends on an entity, and a rename
        // should land before the edits made under the new name.
        if (op.entityType === "document") return -1;
        const typeRank = CREATE_ORDER.indexOf(op.entityType);
        const base = typeRank === -1 ? CREATE_ORDER.length : typeRank;
        // creates/updates first (0..n), then deletes in reverse dependency order
        if (op.op === "delete") return 1000 + (CREATE_ORDER.length - base);
        return base;
    };
    return [...operations].sort((a, b) => rank(a) - rank(b));
}

// ── three-way merge ─────────────────────────────────────────────────────────
//
// Collaborative editing needs the inverse of the diff above: given the state
// both sides started from (`base`), the local editor's state (`mine`) and the
// state the server now holds (`theirs`), produce the document to show — the
// server's state with the local edits that have not reached it yet laid on
// top. Granularity matches the server's conflict check: whole entities, plus
// individual root fields. Where both sides changed the same entity to
// different values, `theirs` wins — it reached the server first, and the
// server would refuse the local edit as stale anyway — and the clash is
// reported so the editor can say what was overridden.

export interface MergeResult {
    merged: Doc;
    /** Entities / root fields both sides changed differently ("vessel v0"). */
    conflicts: string[];
}

/** Root fields the server stamps; the local copy never wins them. */
const SERVER_OWNED_FIELDS = new Set(["modified"]);

/** Structural equality for documents (key order ignored, NaN equals NaN). */
export function documentsEqual(a: unknown, b: unknown): boolean {
    return deepEqual(a, b);
}

/** Resolve one value three ways; `label` names it in the conflict list. */
function mergeValue(
    base: unknown,
    mine: unknown,
    theirs: unknown,
    label: string,
    conflicts: string[],
): unknown {
    if (deepEqual(mine, base)) return theirs; // only they changed it (or nobody)
    if (deepEqual(theirs, base) || deepEqual(theirs, mine)) return mine;
    conflicts.push(label);
    return theirs;
}

function mergeCollection(
    type: string,
    idField: string,
    base: unknown,
    mine: unknown,
    theirs: unknown,
    conflicts: string[],
): unknown {
    const b = indexById(base, idField);
    const m = indexById(mine, idField);
    const t = indexById(theirs, idField);
    // An unaddressable member: fall back to treating the collection as one value.
    if (b === null || m === null || t === null) {
        return mergeValue(base, mine, theirs, type, conflicts);
    }

    const out: [string, Record<string, unknown>][] = [];
    // Their order first: it is the server's, which every other client shows.
    for (const [id, theirItem] of t) {
        const baseItem = b.get(id);
        const myItem = m.get(id);
        const label = `${type} ${id}`;
        if (myItem === undefined) {
            if (baseItem === undefined) {
                out.push([id, theirItem]); // they created it
            } else if (!deepEqual(theirItem, baseItem)) {
                conflicts.push(label); // I deleted what they edited: keep theirs
                out.push([id, theirItem]);
            } // else: I deleted it and they left it alone — stays deleted
            continue;
        }
        const merged = mergeValue(baseItem, myItem, theirItem, label, conflicts);
        out.push([id, merged as Record<string, unknown>]);
    }
    for (const [id, myItem] of m) {
        if (t.has(id)) continue;
        const baseItem = b.get(id);
        if (baseItem === undefined) {
            out.push([id, myItem]); // I created it; not on the server yet
        } else if (!deepEqual(myItem, baseItem)) {
            conflicts.push(`${type} ${id}`); // they deleted what I edited
        } // else: they deleted it — stays deleted
    }

    const shapeOf = theirs ?? mine;
    if (Array.isArray(shapeOf) || shapeOf === undefined || shapeOf === null) {
        return out.map(([, item]) => item);
    }
    return Object.fromEntries(out);
}

/**
 * Lay the local edits made since `base` over `theirs`. With no `base` there
 * is nothing to tell local edits from stale values, so `mine` is kept whole
 * (its changes then go out as the next save).
 */
export function mergeDocuments(base: Doc | null, mine: Doc | null, theirs: Doc): MergeResult {
    if (mine == null) return { merged: theirs, conflicts: [] };
    if (base == null) return { merged: mine, conflicts: [] };

    const conflicts: string[] = [];
    const merged: Doc = {};
    const collectionKeys = new Map<string, { type: string; idField: string }>();
    for (const { type, keys, idField } of COLLECTIONS) {
        for (const key of keys) collectionKeys.set(key, { type, idField });
    }

    const keys = new Set([...Object.keys(base), ...Object.keys(mine), ...Object.keys(theirs)]);
    for (const key of keys) {
        let value: unknown;
        const collection = collectionKeys.get(key);
        if (SERVER_OWNED_FIELDS.has(key)) {
            value = theirs[key];
        } else if (collection) {
            value = mergeCollection(
                collection.type,
                collection.idField,
                base[key],
                mine[key],
                theirs[key],
                conflicts,
            );
        } else {
            value = mergeValue(base[key], mine[key], theirs[key], `document.${key}`, conflicts);
        }
        if (value !== undefined) merged[key] = value;
    }
    return { merged, conflicts };
}
