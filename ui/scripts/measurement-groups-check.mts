// Self-checks for measurement groups (src/utils/measurement-groups.ts) and the
// operations their edits are saved as (src/utils/enzymeml-diff.ts).
// Run with:  npm run check:groups
import {
    applyGroupChange,
    dissolveGroup,
    groupEntries,
    groupNameError,
    nextGroupName,
} from "../src/utils/measurement-groups.ts";
import { diffDocuments } from "../src/utils/enzymeml-diff.ts";

let failures = 0;
function check(name: string, actual: unknown, expected: unknown): void {
    if (JSON.stringify(actual) === JSON.stringify(expected)) return;
    failures += 1;
    console.error(`FAIL ${name}`, { actual, expected });
}

type M = { id: string; group_id?: string | null };
const doc: M[] = [
    { id: "m1", group_id: "A" },
    { id: "m2" },
    { id: "m3", group_id: "B" },
    { id: "m4", group_id: "A" },
    { id: "m5", group_id: null },
];
const show = (ms: M[]) => ms.map((m) => `${m.id}:${m.group_id ?? "-"}`).join(" ");

// ── listing ──
check(
    "members are gathered at the first one",
    groupEntries(doc.map((m): [string, M] => [m.id, m])).map((i) =>
        i.kind === "single" ? i.key : `${i.groupId}(${i.members.map((m) => m.key).join()})`,
    ),
    ["A(m1,m4)", "m2", "B(m3)", "m5"],
);

// ── names ──
check("first free name", nextGroupName([{ group_id: "Group 1" }, { group_id: "Group 3" }]), "Group 2");
check("name required", groupNameError("  ", doc, null), "Group name is required");
check("name taken", groupNameError(" B ", doc, "A"), "Another group already has this name");
check("own name is fine", groupNameError("A", doc, "A"), null);
check("name too long", groupNameError("x".repeat(101), doc, null), "Use at most 100 characters");

// ── edits ──
check(
    "create, moving a member of another group",
    show(applyGroupChange(doc, { current: null, name: " C ", add: ["m2", "m3"], remove: [] })),
    "m1:A m2:C m3:C m4:A m5:-",
);
check(
    "rename with one added and one removed",
    show(applyGroupChange(doc, { current: "A", name: "Z", add: ["m5"], remove: ["m4"] })),
    "m1:Z m2:- m3:B m4:- m5:Z",
);
check(
    "a member added by someone else survives",
    show(applyGroupChange([...doc, { id: "m6", group_id: "A" }], { current: "A", name: "A", add: [], remove: ["m1"] })),
    "m1:- m2:- m3:B m4:A m5:- m6:A",
);
check("dissolve", show(dissolveGroup(doc, "A")), "m1:- m2:- m3:B m4:- m5:-");
check("an ungrouped measurement has no group_id key", "group_id" in dissolveGroup(doc, "A")[0], false);

// ── saving ──
const operations = diffDocuments(
    { measurements: doc },
    { measurements: applyGroupChange(doc, { current: "A", name: "A", add: ["m2"], remove: ["m4"] }) },
);
check(
    "only touched measurements are sent",
    operations?.map((o) => `${o.op} ${o.entityId}`),
    ["update m2", "update m4"],
);

if (failures > 0) {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
}
console.log("measurement groups: all checks passed");
