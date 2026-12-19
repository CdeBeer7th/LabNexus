/** Matches the `duration-200` of `Collapse`. */
export const COLLAPSE_MS = 200;

export type Sort<K extends string> = { key: K; desc: boolean } | null;

export function nextSort<K extends string>(prev: Sort<K>, key: K): Sort<K> {
    return { key, desc: prev?.key === key && !prev.desc };
}

type SortValue = string | number | undefined;

/** Natural order for text; rows without a value always go last. */
export function sortBy<T, K extends string>(
    items: T[],
    sort: Sort<K>,
    valueOf: (item: T, key: K) => SortValue,
): T[] {
    if (!sort) return items;
    const sign = sort.desc ? -1 : 1;
    return [...items].sort((a, b) => {
        const x = valueOf(a, sort.key);
        const y = valueOf(b, sort.key);
        if (x === undefined || y === undefined) {
            return Number(x === undefined) - Number(y === undefined);
        }
        if (typeof x === "number" && typeof y === "number") return sign * (x - y);
        return sign * String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: "base" });
    });
}

export const timeValue = (value?: string): number | undefined => {
    const time = value ? new Date(value).getTime() : NaN;
    return Number.isNaN(time) ? undefined : time;
};
