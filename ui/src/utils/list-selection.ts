// src/utils/list-selection.ts
// Multi-selection over an ordered list, as file managers do it: plain click,
// Ctrl/Cmd to toggle, Shift for a range from the anchor, Ctrl+Shift to add a
// range. Pure functions over ids; the component maps events onto them.
// Self-checks: npm run check:batch.

export interface ListSelection {
    selected: ReadonlySet<string>;
    /** What an additive range builds on: the selection when the anchor was set. */
    base: ReadonlySet<string>;
    /** Where a range starts. */
    anchor: string | null;
    /** The row the keyboard is on. */
    active: string | null;
}

const settled = (
    selected: ReadonlySet<string>,
    anchor: string | null,
    active: string | null,
): ListSelection => ({ selected, base: selected, anchor, active });

export const EMPTY_SELECTION: ListSelection = settled(new Set(), null, null);

export function selectOnly(id: string): ListSelection {
    return settled(new Set([id]), id, id);
}

export function selectAll(state: ListSelection, order: string[]): ListSelection {
    return settled(new Set(order), null, state.active);
}

export function selectNone(state: ListSelection): ListSelection {
    return settled(new Set(), null, state.active);
}

export function toggle(state: ListSelection, id: string): ListSelection {
    const selected = new Set(state.selected);
    if (!selected.delete(id)) selected.add(id);
    return settled(selected, id, id);
}

/**
 * Select from the anchor to `id`. Plain, the range replaces the selection.
 * Additive, it is laid over the selection and gives every row the anchor's
 * state, so Ctrl+dragging from a row just deselected deselects.
 */
export function selectRange(
    state: ListSelection,
    order: string[],
    id: string,
    additive = false,
): ListSelection {
    const to = order.indexOf(id);
    if (to < 0) return state;
    const hasAnchor = state.anchor !== null && order.includes(state.anchor);
    const anchor = hasAnchor ? (state.anchor as string) : id;
    const from = order.indexOf(anchor);
    const range = order.slice(Math.min(from, to), Math.max(from, to) + 1);

    if (!additive) {
        return { selected: new Set(range), base: new Set([anchor]), anchor, active: id };
    }
    const selecting = !hasAnchor || state.base.has(anchor);
    const selected = new Set(state.base);
    for (const row of range) {
        if (selecting) selected.add(row);
        else selected.delete(row);
    }
    return { selected, base: state.base, anchor, active: id };
}

/** Move the keyboard row by `delta`, clamped; with `extend`, select up to it. */
export function moveActive(
    state: ListSelection,
    order: string[],
    delta: number,
    extend: { range: boolean; additive: boolean },
): ListSelection {
    if (order.length === 0) return state;
    const at = state.active === null ? -1 : order.indexOf(state.active);
    const next = at < 0 ? (delta > 0 ? 0 : order.length - 1) : at + delta;
    const id = order[Math.max(0, Math.min(order.length - 1, next))];
    if (!extend.range) return { ...state, active: id };
    const anchored = state.anchor === null ? { ...state, anchor: state.active } : state;
    return selectRange(anchored, order, id, extend.additive);
}

/** Forget rows that are no longer listed. */
export function keepListed(state: ListSelection, order: string[]): ListSelection {
    const listed = new Set(order);
    const selected = new Set([...state.selected].filter((id) => listed.has(id)));
    const still = (id: string | null) => (id !== null && listed.has(id) ? id : null);
    return settled(selected, still(state.anchor), still(state.active));
}
