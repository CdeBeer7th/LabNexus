/**
 * Structural equality for JSON-like data: primitives, arrays, and plain
 * objects. `NaN` is treated as equal to itself (unlike `===`), and key order
 * is ignored. Not intended for Maps/Sets/Dates/class instances — it is built
 * for the plain number/string/array/object shapes that make up chart series
 * and similar derived data, where reference identity churns on every upstream
 * update but the content is usually unchanged.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;

    // Both NaN → equal (a === b already caught every other primitive match).
    if (typeof a === "number" && typeof b === "number") {
        return Number.isNaN(a) && Number.isNaN(b);
    }

    if (
        typeof a !== "object" ||
        typeof b !== "object" ||
        a === null ||
        b === null
    ) {
        return false;
    }

    const aIsArray = Array.isArray(a);
    const bIsArray = Array.isArray(b);
    if (aIsArray !== bIsArray) return false;

    if (aIsArray && bIsArray) {
        if (a.length !== b.length) return false;
        for (let i = 0; i < a.length; i++) {
            if (!deepEqual(a[i], b[i])) return false;
        }
        return true;
    }

    const aObj = a as Record<string, unknown>;
    const bObj = b as Record<string, unknown>;
    const aKeys = Object.keys(aObj);
    if (aKeys.length !== Object.keys(bObj).length) return false;

    for (const key of aKeys) {
        if (!Object.prototype.hasOwnProperty.call(bObj, key)) return false;
        if (!deepEqual(aObj[key], bObj[key])) return false;
    }
    return true;
}
