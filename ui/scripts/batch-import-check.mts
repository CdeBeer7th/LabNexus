// Self-checks for the batch import's selection and clash logic
// (src/utils/list-selection.ts, src/utils/upload-clashes.ts).
// Run with:  npm run check:batch
import {
    EMPTY_SELECTION,
    keepListed,
    moveActive,
    selectAll,
    selectNone,
    selectOnly,
    selectRange,
    toggle,
    type ListSelection,
} from "../src/utils/list-selection.ts";
import { assignNames, findClashes, sha256Hex } from "../src/utils/upload-clashes.ts";

let failures = 0;
function check(name: string, actual: unknown, expected: unknown): void {
    if (JSON.stringify(actual) === JSON.stringify(expected)) return;
    failures += 1;
    console.error(`FAIL ${name}`, { actual, expected });
}

const order = ["a", "b", "c", "d", "e"];
const picked = (s: ListSelection) => order.filter((id) => s.selected.has(id)).join("");
const shift = { range: true, additive: false };
const plain = { range: false, additive: false };

// ── selection ──
const all = selectAll(EMPTY_SELECTION, order);
check("select all", picked(all), "abcde");
check("select none", picked(selectNone(all)), "");
check("a click selects one row", picked(selectOnly("b")), "b");
check("toggle adds", picked(toggle(selectOnly("b"), "d")), "bd");
check("toggle removes", picked(toggle(all, "c")), "abde");

const range = selectRange(selectOnly("b"), order, "d");
check("shift selects a range", picked(range), "bcd");
check("the range pivots on its anchor", picked(selectRange(range, order, "a")), "ab");
check("ctrl+shift keeps the rest", picked(selectRange(toggle(selectOnly("a"), "c"), order, "d", true)), "acd");
check("ctrl+shift after shift extends it", picked(selectRange(range, order, "e", true)), "bcde");

const painted = selectRange(toggle(all, "b"), order, "d", true);
check("ctrl+drag from a deselected row deselects", picked(painted), "ae");
check("dragging back restores the rows left", picked(selectRange(painted, order, "c", true)), "ade");
check("after select none, ctrl+shift selects", picked(selectRange(selectNone(all), order, "c", true)), "c");

let keys = moveActive(all, order, 1, plain);
check("the first arrow lands on the first row", keys.active, "a");
check("arrows leave the selection alone", picked(keys), "abcde");
keys = moveActive(moveActive(keys, order, 1, plain), order, 1, shift);
check("shift+arrow selects from the active row", [picked(keys), keys.active], ["bc", "c"]);
check("moving stops at the end", moveActive(keys, order, 99, plain).active, "e");
check("an empty list is left alone", moveActive(EMPTY_SELECTION, [], 1, plain), EMPTY_SELECTION);

const kept = keepListed(selectRange(selectOnly("b"), order, "d"), ["a", "d"]);
check("removed rows are forgotten", [picked(kept), kept.anchor, kept.active], ["d", null, "d"]);

// ── clashes ──
const none = { matches: [], file_names: [] };
const file = (id: string, name: string, sha256: string | null = id) => ({ id, name, sha256 });
const kinds = (files: ReturnType<typeof file>[], reply: Parameters<typeof findClashes>[1]) =>
    [...findClashes(files, reply)].map(([id, c]) => `${id}:${c.kind}:${c.other}`);

check("distinct files do not clash", kinds([file("1", "a.xlsx"), file("2", "b.xlsx")], none), []);
check(
    "content already stored under another name",
    kinds([file("1", "a.xlsx", "x")], {
        matches: [{ file_id: "f", file_name: "old.xlsx", uploaded_date: "", sha256: "x" }],
        file_names: ["old.xlsx"],
    }),
    ["1:stored:old.xlsx"],
);
check(
    "a copy within the batch flags the later one",
    kinds([file("1", "a.xlsx", "x"), file("2", "b.xlsx", "x")], none),
    ["2:batch:a.xlsx"],
);
check(
    "names clash whatever their case",
    kinds([file("1", "Run.xlsx"), file("2", "b.xlsx"), file("3", "B.XLSX")], { matches: [], file_names: ["run.XLSX"] }),
    ["1:name:run.XLSX", "3:name:b.xlsx"],
);
check(
    "unhashed files are not taken for copies of each other",
    kinds([file("1", "a.xlsx", null), file("2", "b.xlsx", null)], none),
    [],
);

const names = (list: string[], taken: string[]) =>
    [...assignNames(list.map((name, i) => ({ id: String(i), name })), taken).values()];
check("free names are kept", names(["a.xlsx", "b.xlsx"], ["c.xlsx"]), ["a.xlsx", "b.xlsx"]);
check("taken names are numbered", names(["a.xlsx", "a.xlsx"], ["a.xlsx", "a (2).xlsx"]), ["a (3).xlsx", "a (4).xlsx"]);
check("a name in the batch is not given away", names(["a.txt", "a (2).txt"], ["a.txt"]), ["a (3).txt", "a (2).txt"]);
check("a numbered name fits the column", names([`${"x".repeat(195)}.xlsx`], [`${"x".repeat(195)}.xlsx`])[0].length, 200);

check(
    "sha256",
    await sha256Hex(new Blob(["abc"])),
    "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
);

if (failures > 0) {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
}
console.log("batch import: all checks passed");
