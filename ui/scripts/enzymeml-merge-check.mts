// Self-checks for the collaborative-editing merge in src/utils/enzymeml-diff.ts.
// Run with:  npm run check:merge
// (the module is dependency-free apart from an erased `import type`, so Node
//  executes it directly — no test runner needed).
import {
    diffDocuments,
    mergeDocuments,
    documentsEqual,
} from "../src/utils/enzymeml-diff.ts";

let failures = 0;
function check(name: string, condition: boolean, detail?: unknown): void {
    if (condition) return;
    failures += 1;
    console.error(`FAIL ${name}`, detail ?? "");
}

const base = {
    name: "Run",
    modified: "t0",
    creators: [{ given_name: "Ada" }],
    vessels: [{ id: "v0", name: "cuvette" }],
    proteins: [
        { id: "p0", name: "ADH" },
        { id: "p1", name: "LDH" },
    ],
    parameters: [{ id: "k", value: 1 }],
};
const clone = <T,>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

// 1. Edits to different entities both survive.
{
    const mine = clone(base);
    mine.vessels[0].name = "flask";
    const theirs = clone(base);
    theirs.proteins[0].name = "ADH2";
    theirs.modified = "t1";
    const { merged, conflicts } = mergeDocuments(base, mine, theirs);
    check("different entities: no conflict", conflicts.length === 0, conflicts);
    check("different entities: mine kept", (merged.vessels as typeof base.vessels)[0].name === "flask");
    check("different entities: theirs kept", (merged.proteins as typeof base.proteins)[0].name === "ADH2");
    check("server-owned modified comes from theirs", merged.modified === "t1");
    // What is left to send is exactly the local edit.
    const ops = diffDocuments(theirs, merged);
    check("pending diff is the local edit only", ops?.length === 1 && ops[0].entityId === "v0", ops);
}

// 2. Same entity changed differently: theirs wins, reported.
{
    const mine = clone(base);
    mine.vessels[0].name = "flask";
    const theirs = clone(base);
    theirs.vessels[0].name = "beaker";
    const { merged, conflicts } = mergeDocuments(base, mine, theirs);
    check("same entity: conflict reported", conflicts.join() === "vessel v0", conflicts);
    check("same entity: theirs wins", (merged.vessels as typeof base.vessels)[0].name === "beaker");
}

// 3. Same change on both sides is not a conflict (own write echoed back).
{
    const mine = clone(base);
    mine.parameters[0].value = 2;
    const { merged, conflicts } = mergeDocuments(base, mine, clone(mine));
    check("identical change: no conflict", conflicts.length === 0, conflicts);
    check("identical change: equal to theirs", documentsEqual(merged, mine));
}

// 4. Creates and deletes on either side.
{
    const mine = clone(base);
    mine.proteins.push({ id: "p2", name: "new" });
    mine.proteins = mine.proteins.filter((p) => p.id !== "p1");
    const theirs = clone(base);
    theirs.parameters.push({ id: "k2", value: 3 });
    const { merged, conflicts } = mergeDocuments(base, mine, theirs);
    const ids = (merged.proteins as { id: string }[]).map((p) => p.id);
    check("create/delete: no conflict", conflicts.length === 0, conflicts);
    check("create/delete: local create kept, local delete applied", ids.join() === "p0,p2", ids);
    check("create/delete: their create kept", (merged.parameters as unknown[]).length === 2);
}

// 5. I edited what they deleted: their delete wins, reported.
{
    const mine = clone(base);
    mine.proteins[1].name = "LDH-edited";
    const theirs = clone(base);
    theirs.proteins = theirs.proteins.filter((p) => p.id !== "p1");
    const { merged, conflicts } = mergeDocuments(base, mine, theirs);
    check("edit vs delete: reported", conflicts.join() === "protein p1", conflicts);
    check("edit vs delete: stays deleted", (merged.proteins as unknown[]).length === 1);
}

// 6. v1 dict-keyed collections keep their shape.
{
    const v1base = { name: "v1", vessel_dict: { v0: { id: "v0", name: "a" } } };
    const mine = clone(v1base);
    mine.vessel_dict.v0.name = "b";
    const theirs = { ...clone(v1base), vessel_dict: { ...v1base.vessel_dict, v1: { id: "v1", name: "c" } } };
    const { merged } = mergeDocuments(v1base, mine, theirs);
    const dict = merged.vessel_dict as Record<string, { name: string }>;
    check("v1 dict: shape kept", !Array.isArray(dict) && dict.v0.name === "b" && dict.v1.name === "c", dict);
}

// 7. Root fields merge individually; no base keeps mine whole.
{
    const mine = { ...clone(base), name: "Mine" };
    const theirs = { ...clone(base), description: "theirs" };
    const { merged, conflicts } = mergeDocuments(base, mine, theirs);
    check("root fields: both kept", merged.name === "Mine" && merged.description === "theirs" && conflicts.length === 0);
    check("no base: mine kept whole", mergeDocuments(null, mine, theirs).merged === mine);
}

if (failures > 0) {
    console.error(`${failures} merge check(s) failed`);
    process.exit(1);
}
console.log("enzymeml merge checks passed");
