// src/utils/measurement-groups.ts
// Measurement groups: the v2 measurements that share a `group_id`.
//
// EnzymeML has no group entity, only that field, so a group's id is its name
// and a group exists as long as one measurement carries it. Everything here is
// pure; self-checks: `npm run check:groups`.

/** Width of `eml_measurements.group_id`. */
export const MAX_GROUP_NAME_LENGTH = 100;

interface Groupable {
    id?: string;
    group_id?: unknown;
}

export function groupIdOf(measurement: Groupable | null | undefined): string | null {
    const id = measurement?.group_id;
    return id === undefined || id === null || id === "" ? null : String(id);
}

export type PickerItem<T> =
    | { kind: "single"; key: string; measurement: T }
    | { kind: "group"; groupId: string; members: { key: string; measurement: T }[] };

/**
 * The measurement list with each group gathered into one item, at the place of
 * its first member. Document order is kept otherwise.
 */
export function groupEntries<T extends Groupable>(entries: [string, T][]): PickerItem<T>[] {
    const items: PickerItem<T>[] = [];
    const groups = new Map<string, { key: string; measurement: T }[]>();
    for (const [key, measurement] of entries) {
        const groupId = groupIdOf(measurement);
        if (groupId === null) {
            items.push({ kind: "single", key, measurement });
            continue;
        }
        const members = groups.get(groupId);
        if (members) {
            members.push({ key, measurement });
        } else {
            const first = [{ key, measurement }];
            groups.set(groupId, first);
            items.push({ kind: "group", groupId, members: first });
        }
    }
    return items;
}

/** A name for a new group that no measurement uses yet. */
export function nextGroupName(measurements: Groupable[]): string {
    const taken = new Set(measurements.map(groupIdOf));
    let n = 1;
    while (taken.has(`Group ${n}`)) n += 1;
    return `Group ${n}`;
}

/** Why `name` cannot be used, or null. `current` is the group being edited. */
export function groupNameError(
    name: string,
    measurements: Groupable[],
    current: string | null,
): string | null {
    const trimmed = name.trim();
    if (!trimmed) return "Group name is required";
    if (trimmed.length > MAX_GROUP_NAME_LENGTH) {
        return `Use at most ${MAX_GROUP_NAME_LENGTH} characters`;
    }
    if (trimmed !== current && measurements.some((m) => groupIdOf(m) === trimmed)) {
        return "Another group already has this name";
    }
    return null;
}

export interface GroupChange {
    /** The group being edited; null creates one. */
    current: string | null;
    name: string;
    /** Measurement ids to put in the group. */
    add: string[];
    /** Measurement ids to take out of it. */
    remove: string[];
}

/**
 * Apply a change to the live measurements. Membership arrives as additions and
 * removals, not a full list, so a measurement a collaborator put in the group
 * meanwhile stays in it. Untouched measurements keep their identity.
 */
export function applyGroupChange<T extends Groupable>(
    measurements: T[],
    { current, name, add, remove }: GroupChange,
): T[] {
    const groupId = name.trim();
    const adding = new Set(add);
    const removing = new Set(remove);
    return measurements.map((m) => {
        const id = m.id ?? "";
        const isMember = current !== null && groupIdOf(m) === current;
        if (adding.has(id) || (isMember && !removing.has(id))) {
            return groupIdOf(m) === groupId ? m : { ...m, group_id: groupId };
        }
        return isMember ? withoutGroup(m) : m;
    });
}

/** Take every measurement out of a group, which ends it. */
export function dissolveGroup<T extends Groupable>(measurements: T[], groupId: string): T[] {
    return measurements.map((m) => (groupIdOf(m) === groupId ? withoutGroup(m) : m));
}

/** The key is dropped, not set to null: the schema only allows a string. */
export function withoutGroup<T extends Groupable>(measurement: T): T {
    const rest = { ...measurement };
    delete rest.group_id;
    return rest;
}
