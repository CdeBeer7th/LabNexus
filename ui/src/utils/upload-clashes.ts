// src/utils/upload-clashes.ts
// What a batch of files would duplicate or clash with, worked out before any of
// them is uploaded. Self-checks: npm run check:batch.

/** Reply of POST /api/files/spectrometer/duplicates. */
export interface DuplicateCheck {
    /** Stored files with the same bytes as a candidate. */
    matches: { file_id: string; file_name: string; uploaded_date: string; sha256: string }[];
    /** Every file name in use in the workspace. */
    file_names: string[];
}

export interface UploadFile {
    id: string;
    name: string;
    /** `null` when the browser could not hash it (no secure context). */
    sha256: string | null;
}

export interface Clash {
    /**
     * `stored`: the workspace holds a file with the same content.
     * `batch`: an earlier file of this selection has the same content.
     * `name`: different content, but the name is taken.
     */
    kind: "stored" | "batch" | "name";
    /** Name of the file it clashes with. */
    other: string;
    /** For `name`: whether the other file is stored or part of this selection. */
    inBatch: boolean;
}

/** `file_name` is `String(200)` in the database. */
const MAX_NAME = 200;

const nameKey = (name: string) => name.normalize("NFC").toLowerCase();

export function findClashes(files: UploadFile[], check: DuplicateCheck): Map<string, Clash> {
    const stored = new Map<string, string>();
    for (const m of check.matches) if (!stored.has(m.sha256)) stored.set(m.sha256, m.file_name);
    const storedNames = new Map(check.file_names.map((n) => [nameKey(n), n]));
    const batch = new Map<string, string>();
    const batchNames = new Map<string, string>();

    const clashes = new Map<string, Clash>();
    for (const { id, name, sha256 } of files) {
        const key = nameKey(name);
        const same = sha256 === null ? undefined : stored.get(sha256);
        const sameInBatch = sha256 === null ? undefined : batch.get(sha256);
        const takenBy = storedNames.get(key);
        const takenInBatch = batchNames.get(key);

        if (same !== undefined) clashes.set(id, { kind: "stored", other: same, inBatch: false });
        else if (sameInBatch !== undefined) clashes.set(id, { kind: "batch", other: sameInBatch, inBatch: true });
        else if (takenBy !== undefined) clashes.set(id, { kind: "name", other: takenBy, inBatch: false });
        else if (takenInBatch !== undefined) clashes.set(id, { kind: "name", other: takenInBatch, inBatch: true });

        if (sha256 !== null && !batch.has(sha256)) batch.set(sha256, name);
        if (!batchNames.has(key)) batchNames.set(key, name);
    }
    return clashes;
}

/**
 * The name each file is stored under: its own if free, else `name (2).xlsx`,
 * `name (3).xlsx`, ... A name that some file of the batch already has is never
 * handed to another one.
 */
export function assignNames(
    files: { id: string; name: string }[],
    taken: string[],
): Map<string, string> {
    const used = new Set(taken.map(nameKey));
    const own = new Set(files.map((f) => nameKey(f.name)));
    const names = new Map<string, string>();
    for (const { id, name } of files) {
        let free = name;
        if (used.has(nameKey(name))) {
            const dot = name.lastIndexOf(".");
            const stem = dot > 0 ? name.slice(0, dot) : name;
            const ext = dot > 0 ? name.slice(dot) : "";
            for (let n = 2; used.has(nameKey(free)) || own.has(nameKey(free)); n++) {
                const suffix = ` (${n})${ext}`;
                free = stem.slice(0, MAX_NAME - suffix.length) + suffix;
            }
        }
        used.add(nameKey(free));
        names.set(id, free);
    }
    return names;
}

/**
 * SHA-256 hex digest, or `null` where the browser offers no Web Crypto: it
 * exists only on https and localhost.
 */
export async function sha256Hex(file: Blob): Promise<string | null> {
    if (!globalThis.crypto?.subtle) return null;
    const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
