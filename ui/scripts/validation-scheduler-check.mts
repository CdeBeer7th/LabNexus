// Self-checks for src/utils/validation-scheduler.ts: the warnings shown on the
// Canvas must always belong to the document state that is open.
// Run with:  npm run check:validation
import { createValidationScheduler } from "../src/utils/validation-scheduler.ts";

let failures = 0;
function check(name: string, condition: boolean, detail?: unknown): void {
    if (condition) return;
    failures += 1;
    console.error(`FAIL ${name}`, detail ?? "");
}
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A "document" is the issues it has and how long validating it takes. */
type Doc = { issues: string[]; takes?: number };
const DEBOUNCE = 20;
const SETTLE = 60;

function setup() {
    let shown: string[] = [];
    const scheduler = createValidationScheduler<Doc, "v2", string>({
        validate: async (doc) => {
            await wait(doc.takes ?? 0);
            return [...doc.issues];
        },
        publish: (update) => { shown = update(shown); },
        debounceMs: DEBOUNCE,
    });
    return { scheduler, shown: () => shown };
}

{
    const { scheduler, shown } = setup();
    scheduler.load({ issues: ["a"] }, "v2");
    await wait(SETTLE);
    check("a loaded document is validated", shown().join() === "a");
    const before = shown();

    scheduler.schedule({ issues: ["a"] }, "v2");
    await wait(SETTLE);
    check("an unchanged result keeps its identity", shown() === before);

    scheduler.schedule({ issues: [] }, "v2");
    await wait(SETTLE);
    check("fixing the problem clears the warning", shown().length === 0, shown());
}
{
    const { scheduler, shown } = setup();
    scheduler.load({ issues: ["old"] }, "v2");
    await wait(SETTLE);
    scheduler.load({ issues: ["new"], takes: 20 }, "v2");
    check("loading clears the previous warnings at once", shown().length === 0, shown());
    await wait(SETTLE);
    check("then shows the new document's", shown().join() === "new", shown());
    scheduler.load({ issues: [] }, "v2");
    await wait(SETTLE);
    check("a valid document shows none", shown().length === 0, shown());
}
{
    const { scheduler, shown } = setup();
    scheduler.load({ issues: ["slow"], takes: 40 }, "v2");
    scheduler.load({ issues: ["fast"] }, "v2");
    await wait(80);
    check("a late result for a replaced document is ignored", shown().join() === "fast", shown());

    scheduler.schedule({ issues: ["edit"] }, "v2");
    scheduler.load({ issues: ["undone"] }, "v2");
    await wait(SETTLE);
    check("a pending edit does not outlive a reload", shown().join() === "undone", shown());
}
{
    const { scheduler, shown } = setup();
    const empty = shown();
    scheduler.schedule({ issues: ["gone"] }, "v2");
    scheduler.reset();
    check("a reset is visible even with no warnings", shown() !== empty);
    scheduler.load({ issues: ["gone"], takes: 20 }, "v2");
    scheduler.reset();
    await wait(SETTLE);
    check("nothing is published after closing", shown().length === 0, shown());
}

if (failures > 0) {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
}
console.log("validation scheduler checks passed");
