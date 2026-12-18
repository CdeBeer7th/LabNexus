// Self-checks for the v1 → v2 conversion: whatever state a v1 document is in,
// the result must satisfy the v2 JSON Schema, with unique ids and references
// that resolve. Run with:  npm run check:convert
import "./ts-resolve.mts";
import { readFileSync, writeFileSync } from "node:fs";

const { beginV1ToV2Conversion, finalizeV1ToV2Conversion, completeVessel } = await import(
    "../src/utils/v1-to-v2-convert.ts"
);
const { normalizeV1Identifiers } = await import("../src/utils/v1-normalize-ids.ts");
const { prepareLoadedOmexData } = await import("../src/utils/enzymeml-adapter.ts");
const { getEnzymeMLValidator } = await import("../src/utils/jsonschema-enzymeml-validator.ts");

const info = console.info;
console.info = console.debug = () => {};
const validator = await getEnzymeMLValidator();

/* eslint-disable @typescript-eslint/no-explicit-any */
let failures = 0;
function check(name: string, condition: boolean, detail?: unknown): void {
    if (condition) return;
    failures += 1;
    console.error(`FAIL ${name}`, detail ?? "");
}

const replicate = (data: unknown[], extra = {}) => ({
    id: "rep", data_type: "conc", data_unit: "mmole / l", time_unit: "min",
    time: data.map((_, i) => i), data, is_calculated: false, ...extra,
});
const make = (): any => ({
    name: "Experiment", level: 3, version: 2,
    creators: { a0: { id: "a0", given_name: "Ada", family_name: "L", mail: "a@example.org" } },
    vessels: { v0: { id: "v0", name: "Tube", volume: 10, unit: "ml", constant: true } },
    proteins: { p0: { id: "p0", name: "Enzyme", vessel_id: "v0", constant: true, sequence: "MA" } },
    reactants: {
        s0: { id: "s0", name: "Substrate", vessel_id: "v0", constant: false, smiles: "CCO" },
        s1: { id: "s1", name: "Product", vessel_id: "v0", constant: false },
    },
    complexes: { c0: { id: "c0", name: "ES", vessel_id: "v0", participants: ["p0", "s0"] } },
    reactions: {
        r0: {
            id: "r0", name: "one", reversible: true,
            educts: [{ species_id: "s0", stoichiometry: 1 }],
            products: [{ species_id: "s1", stoichiometry: 1 }],
            modifiers: [{ species_id: "p0", stoichiometry: 1, ontology: "SBO:0000020" }],
            model: {
                name: "MM", equation: "kcat*p0*s0/(Km+s0)",
                parameters: [{ name: "kcat", value: 1, unit: "1 / s" }, { name: "Km", value: 2, unit: "mmole / l" }],
            },
        },
    },
    measurements: {
        m0: {
            id: "m0", name: "Run", temperature: 310, temperature_unit: "K", ph: 7.4,
            species_dict: {
                proteins: { p0: { init_conc: 1, unit: "mmole / l", protein_id: "p0", replicates: [] } },
                reactants: { s0: { init_conc: 5, unit: "mmole / l", reactant_id: "s0", replicates: [replicate([5, 4])] } },
            },
        },
    },
    global_parameters: {},
});

/** Convert, then assert what must hold for every v2 document. */
function convert(name: string, raw: any): { doc: any; notes: string[] } {
    const { internal, issues, notes: idNotes } = beginV1ToV2Conversion(raw);
    check(`${name}: nothing blocks`, issues.length === 0, issues);
    const { document, notes } = finalizeV1ToV2Conversion(internal, idNotes);
    const doc = JSON.parse(JSON.stringify(document));
    check(`${name}: schema-valid`, validator.validate(document), validator.errors);
    check(`${name}: schema-valid as JSON`, validator.validate(doc), validator.errors);

    const ids = (list: any[]) => list.map((x) => x.id);
    const speciesIds = ids([...doc.proteins, ...doc.small_molecules, ...doc.complexes]);
    for (const [label, list] of Object.entries({
        vessels: ids(doc.vessels), species: speciesIds, reactions: ids(doc.reactions),
        measurements: ids(doc.measurements), parameters: ids(doc.parameters),
    })) {
        check(`${name}: unique ${label} ids`, new Set(list).size === list.length, list);
        check(`${name}: no blank ${label} ids`, list.every((id) => id.trim()), list);
    }
    const refs = [
        ...doc.reactions.flatMap((r: any) => [...r.reactants, ...r.products, ...r.modifiers]),
        ...doc.measurements.flatMap((m: any) => m.species_data),
    ].map((x: any) => x.species_id).concat(doc.complexes.flatMap((c: any) => c.participants));
    check(`${name}: species references resolve`, refs.every((r) => speciesIds.includes(r)), refs);
    const vesselIds = ids(doc.vessels);
    check(`${name}: vessel references resolve`,
        [...doc.proteins, ...doc.small_molecules, ...doc.complexes].every((s) => vesselIds.includes(s.vessel_id)));
    const again: string[] = [];
    normalizeV1Identifiers(internal, again);
    check(`${name}: normalising twice changes nothing`, again.length === 0, again);
    return { doc, notes };
}

{
    const { doc } = convert("complete document", make());
    check("ids are kept", doc.proteins[0].id === "p0" && doc.measurements[0].id === "m0");
    check("SMILES carried", doc.small_molecules[0].canonical_smiles === "CCO");
    check("modifier role from its SBO term", doc.reactions[0].modifiers[0].role === "inhibitor");
    check("kinetic law keeps its variables", doc.reactions[0].kinetic_law.variables.length === 2);
}
{
    const raw = make();
    for (const c of ["vessels", "proteins", "reactants", "complexes", "reactions", "measurements", "creators"])
        for (const item of Object.values<any>(raw[c])) delete item.id;
    const { doc } = convert("ids only as dict keys", raw);
    check("dict keys become ids", doc.small_molecules.map((s: any) => s.id).join() === "s0,s1");
}
{
    const raw = make();
    raw.vessels = [{ name: "Tube", volume: 1, unit: "ml" }];
    raw.proteins = [{ name: "Enzyme", vessel_id: "v0" }];
    raw.reactants = [{ name: "A", vessel_id: "v0" }, { id: "s0", name: "B", vessel_id: "v0" }];
    raw.complexes = {};
    raw.reactions = { "": { educts: [{ species_id: "s0" }, { species_id: null }] } };
    raw.measurements = { "": { species_dict: {} } };
    const { doc, notes } = convert("no ids at all", raw);
    check("a generated id avoids existing ones",
        doc.small_molecules.map((s: any) => s.id).join() === "s1,s0", doc.small_molecules);
    check("missing name falls back to the id", doc.reactions[0].name === doc.reactions[0].id);
    check("generated ids are reported", notes.some((n) => n.includes('generated "s1"')), notes);
}
{
    // Protein and reactant share an id; the measurement buckets tell them apart.
    const raw = make();
    raw.reactants.p0 = { ...raw.reactants.s0, id: "p0", name: "Clash" };
    raw.measurements.m0.species_dict.reactants.p0 = { init_conc: 9, unit: "mmole / l", replicates: [] };
    const { doc } = convert("id shared across species", raw);
    const clash = doc.small_molecules.find((s: any) => s.name === "Clash").id;
    check("measurement data follows the renamed species",
        doc.measurements[0].species_data.find((d: any) => d.species_id === clash)?.initial === 9);
}
{
    const raw = make();
    raw.proteins = { enzyme: { ...raw.proteins.p0 } };
    raw.measurements.m0.species_dict.proteins = { enzyme: { init_conc: 1, replicates: [] } };
    convert("references by a dict key that differs from the id", raw);
}
{
    const raw = make();
    raw.description = null; raw.references = null; raw.doi = null;
    raw.proteins.p0.ecnumber = null; raw.proteins.p0.organism_tax_id = 9606;
    raw.complexes.c0.participants = null;
    raw.vessels.v0.unit = { id: null, name: "ml", base_units: [{ kind: "litre", exponent: 1, multiplier: null, scale: -3 }] };
    raw.reactions.r0.reversible = null;
    raw.reactions.r0.educts[0].stoichiometry = 0;
    raw.reactions.r0.model.variables = [];
    raw.reactions.r0.model.parameters[0] = { name: "kcat", value: null, unit: { name: "1 / s", base_units: [{ kind: "bogus", exponent: 1 }] } };
    const m = raw.measurements.m0;
    m.ph = 15; m.temperature = "310"; m.temperature_unit = null;
    m.species_dict.reactants.s0.replicates = [
        replicate([5, null, 3], { data_type: "biomass" }), replicate([1, 2]), replicate([3, 4]),
    ];
    raw.measurements.m0_s0_rep1 = { id: "m0_s0_rep1", name: "Taken", species_dict: {} };
    const { doc, notes } = convert("nulls, server-shaped units and v1-only values", raw);
    const s0 = doc.measurements[0].species_data.find((d: any) => d.species_id === "s0");
    check("bad point dropped from both axes", `${s0.data}|${s0.time}` === "5,3|0,2", s0);
    check("every replicate kept", doc.measurements.length === 4);
    check("omissions are reported",
        ["pH 15", "biomass", "1 point"].every((t) => notes.some((n) => n.includes(t))), notes);
    check("unusable base units re-derived from the name",
        doc.parameters[0].unit.base_units[0].kind === "second", doc.parameters[0]);
    check("parameters become variables when v1 lists none",
        doc.reactions[0].kinetic_law.variables.map((v: any) => v.symbol).join() === "kcat,Km");
}
{
    const raw = make();
    raw.reactions.r1 = structuredClone(raw.reactions.r0);
    raw.reactions.r1.id = "r1";
    raw.reactions.r1.model.equation = "kcat*p0*s0/(Km+s0+Km_app)";
    raw.reactions.r1.model.parameters[1].value = 7;
    const { doc } = convert("same parameter name, different value", raw);
    const values = Object.fromEntries(doc.parameters.map((p: any) => [p.symbol, p.value]));
    check("both values survive, equal ones are shared",
        JSON.stringify(values) === '{"kcat":1,"Km":2,"Km_r1":7}', values);
    check("only the whole symbol is renamed",
        doc.reactions[1].kinetic_law.equation === "kcat*p0*s0/(Km_r1+s0+Km_app)");
}
{
    const raw = make();
    raw.equations = [{ species_id: "s0", equation: "-k*s0", equation_type: "ode", variables: [{ id: "k", name: "k", symbol: "k" }] }];
    raw.parameters = [{ id: "k", name: "rate", symbol: "k", value: 3, upper_bound: 9, fit: false }];
    const loaded = prepareLoadedOmexData(structuredClone(raw));
    check("equations added in the Canvas do not make a v1 document v2", loaded.version === "v1");
    check("and are still there to edit", (loaded.data as any).equations.s0.equation === "-k*s0");
    const { doc } = convert("equations added in the Canvas", raw);
    const k = doc.parameters.find((p: any) => p.id === "k");
    check("equation and parameter carried over",
        doc.equations[0].equation_type === "ode" && k.upper_bound === 9 && k.symbol === "k" && k.fit === false, k);
}
{
    const raw = make();
    raw.vessels.v0.volume = null;
    raw.vessels.v0.unit = null;
    raw.proteins.p0.vessel_id = "gone";
    const { internal, issues } = beginV1ToV2Conversion(raw);
    check("missing volume and unknown vessel block conversion",
        issues.map((i) => i.kind).join() === "missing-vessel,incomplete-vessel", issues);
    internal.proteins.p0.vessel_id = "v0";
    const fixed = completeVessel(internal, "v0", 2, "mL");
    check("completing the vessel makes it valid",
        validator.validate(finalizeV1ToV2Conversion(fixed).document), validator.errors);
}

{
    // A stored conversion comes back as PyEnzyme's JSON-LD, whose contexts make
    // every collection a `@list`; the Canvas must not warn about a valid one.
    const { validateEnzymeMLJsonLd } = await import("../src/utils/jsonld-enzymeml-validator.ts");
    const list = (id: string) => ({ "@id": id, "@container": "@list" });
    const stored = (name?: string) => ({
        "@type": ["enzml:EnzymeMLDocument"],
        "@context": {
            "@vocab": "http://www.enzymeml.org/v2/", enzml: "http://www.enzymeml.org/v2/",
            schema: "https://schema.org/", name: "schema:title",
            creators: list("schema:creator"), vessels: list("enzml:EnzymeMLDocument/vessels"),
            proteins: list("enzml:EnzymeMLDocument/proteins"), parameters: list("enzml:EnzymeMLDocument/parameters"),
        },
        name: "Stored", version: "2.0", creators: [],
        vessels: [{ id: "v0", name, volume: 1, unit: { id: null, name: "ml", base_units: [] }, constant: true }],
        proteins: ["p0", "p1"].map((id) => ({ id, name: id, constant: true, vessel_id: "v0" })),
        parameters: [{ id: "k", name: "k", symbol: "k", value: null, fit: true }],
    });
    const good = await validateEnzymeMLJsonLd(stored("Tube"));
    check("a stored v2 document validates", good.valid, good.errors);
    check("its collections keep every entry",
        (good.expansion?.mapped as any)?.proteins.map((p: any) => p.id).join() === "p0,p1");
    const bad = await validateEnzymeMLJsonLd(stored());
    check("a real fault in one is still found", bad.errors.map((e) => e.path).join() === "/vessels/0", bad.errors);
}

// Any v1 JSON given on the command line; `--out FILE` writes the last result.
const args = process.argv.slice(2);
const outAt = args.indexOf("--out");
const out = outAt >= 0 ? args.splice(outAt, 2)[1] : undefined;
for (const file of args) {
    const { doc } = convert(file, JSON.parse(readFileSync(file, "utf8")));
    if (out) writeFileSync(out, JSON.stringify(doc));
}

if (failures > 0) {
    console.error(`${failures} check(s) failed`);
    process.exit(1);
}
info("v1 → v2 conversion checks passed");
