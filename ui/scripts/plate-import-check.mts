// Self-checks for adding several plate-reader files to a document
// (src/utils/plate-import.ts). Run with:  npm run check:plates
import "./ts-resolve.mts";

const {
    EMPTY_BINDING,
    buildMapRequest,
    combineRemarks,
    copyBins,
    differingObservables,
    documentFromPlates,
    fileLabels,
    linkBins,
    mergePlates,
    setBinWells,
    withReferences,
} = await import("../src/utils/plate-import.ts");

/* eslint-disable @typescript-eslint/no-explicit-any */
let failures = 0;
function check(name: string, actual: unknown, expected: unknown): void {
    if (JSON.stringify(actual) === JSON.stringify(expected)) return;
    failures += 1;
    console.error(`FAIL ${name}`, { actual, expected });
}

// ── names and remarks ──
check(
    "labels are unique",
    [...fileLabels([{ id: "a", file_name: "p.xlsx" }, { id: "b", file_name: "p.xls" }, { id: "c" }]).values()],
    ["p", "p (2)", "plate"],
);
const odd = differingObservables([
    { id: "a", species: ["OD420"] },
    { id: "b", species: ["OD340", "OD280"] },
    { id: "c", species: ["OD280", "OD340"] },
]);
check("the odd file out is found, order aside", [odd.common, [...odd.differing]], [["OD340", "OD280"], [["a", ["OD420"]]]]);
check("one file never differs", differingObservables([{ id: "a", species: ["x"] }]).differing.size, 0);
check(
    "remarks shared by all are not repeated",
    combineRemarks([{ label: "A", items: ["x", "y"] }, { label: "B", items: ["x"] }]),
    ["x", "A: y"],
);

// ── settings ──
const settings: any = {
    shared: { OD340: { ...EMPTY_BINDING, speciesId: "s1", slope: "2" } },
    overrides: { b: { OD340: { ...EMPTY_BINDING, speciesId: "s1", slope: "3", intercept: "0.1" } } },
    wellVolume: "200",
    wellVolumeUnit: "ul",
};
const slope = (id: string) => (buildMapRequest(settings, id, ["OD340"], null) as any).bindings[0].slope;
check("a file's own calibration wins", [slope("a"), slope("b")], [2, 3]);
check(
    "settings a file has no observable for are left out",
    (buildMapRequest(settings, "a", ["OD420"], null) as any).bindings,
    [],
);
check(
    "a zero slope is refused",
    typeof buildMapRequest({ ...settings, shared: { o: { ...EMPTY_BINDING, slope: "0" } } }, "a", ["o"], null),
    "string",
);

// ── whole plates ──
const mapped = (species: string) => ({
    version: "2.0",
    vessels: [{ id: "plate" }],
    small_molecules: [{ id: species, vessel_id: "plate" }],
    measurements: [
        { id: "well_A1", name: "A1", species_data: [{ species_id: species }] },
        { id: "well_A2", name: "A2", species_data: [{ species_id: species }] },
    ],
});
const open: any = { vessels: [{ id: "v0" }], small_molecules: [], proteins: [], measurements: [], references: ["doi"] };
const merged = mergePlates(open, [
    { prefix: "P1", document: mapped("OD340") },
    { prefix: "P2", document: mapped("OD340") },
]);
check("every plate is added", merged.measurementsAdded, 4);
check("a species both plates have is added once", merged.speciesAdded, ["OD340"]);
check("wells are told apart", (merged.document.measurements as any[]).map((m) => [m.id, m.name]), [
    ["well_A1", "P1 A1"],
    ["well_A2", "P1 A2"],
    ["well_A1_2", "P2 A1"],
    ["well_A2_2", "P2 A2"],
]);
check("the open document is not touched", open.measurements.length, 0);
const fresh: any = documentFromPlates("both", [
    { prefix: "P1", document: mapped("OD340") },
    { prefix: "P2", document: mapped("OD420") },
]);
check(
    "a new document holds every plate",
    [fresh.name, fresh.vessels.length, fresh.small_molecules.length, fresh.measurements.length],
    ["both", 1, 2, 4],
);

check("references are added once", withReferences(open, ["doi", "f1"]).references, ["doi", "f1"]);
check("v1 documents have no references", "references" in withReferences({ vessels: {} } as any, ["f1"]), false);

// ── chosen wells ──
const group = (nm: number, wells: string[]): any => ({
    measure_unit: "AU",
    device_control: { measurement_type: "absorbance", detector_wavelength: { value: nm, unit: "nm" } },
    domain: { values: [0, 1], unit: "s" },
    series: wells.map((location) => ({ location, values: [nm, nm] })),
});
const plate = (label: string, ...groups: [number, number, string[]][]): any => ({
    label,
    groups: groups.map(([index, nm, wells]) => ({ index, label: `${nm} nm`, wavelength: nm, group: group(nm, wells) })),
});
const plates = new Map([
    ["a", plate("PA", [0, 340, ["A1", "A2"]], [1, 420, ["A1"]])],
    ["b", plate("PB", [2, 340, ["A1"]])],
]);
const bin = (fileId: string, speciesId: string, wavelengthIdx: string) => ({
    fileId,
    speciesType: "reactant" as const,
    speciesId,
    wavelengthIdx,
});
let bins = setBinWells([], bin("a", "s1", "0"), ["A1", "A2"]);
bins = setBinWells(bins, bin("a", "s2", "1"), ["A1"]);
bins = setBinWells(bins, bin("b", "s9", "2"), ["A1"]);
check("an emptied bin goes away", setBinWells(bins, bin("b", "s9", "2"), []).length, 2);
const copied = copyBins(bins, "a", plates, ["a", "b"]);
check(
    "bins are copied by wavelength, replacing the file's own",
    copied.bins.filter((b) => b.fileId === "b").map((b) => [b.speciesId, b.wavelengthIdx, b.wells]),
    [["s1", "2", ["A1"]]],
);
check("what a file lacks is reported", copied.skipped.length, 2);

const options = {
    build: "shared" as const,
    existingMeasurementId: "",
    namePrefix: "Well",
    oneMeasurementPerWell: true,
    nameByWavelength: true,
};
const names = (r: any) => r.doc.measurements.map((m: any) => m.name);
const shared = linkBins(open, copied.bins, plates, options);
check("shared: wells of two files stay apart", names(shared), ["PA A1", "PA A2", "PB A1"]);
check("shared: counts", [shared.measurementsCreated, shared.wellsLinked], [3, 4]);
check("one file keeps the typed prefix", names(linkBins(open, bins.slice(0, 1), plates, options)), ["Well A1", "Well A2"]);
check("auto: names carry the file", names(linkBins(open, copied.bins, plates, { ...options, build: "auto" })), [
    "PA_A1_340nm_m1",
    "PA_A2_340nm_m2",
    "PA_A1_420nm_m3",
    "PB_A1_340nm_m4",
]);
const into: any = { ...open, measurements: [{ id: "m1", name: "x", species_data: [] }] };
const existing = { ...options, build: "existing" as const, existingMeasurementId: "m1" };
const clash = linkBins(into, [...setBinWells([], bin("a", "s1", "1"), ["A1"]), ...setBinWells([], bin("b", "s1", "2"), ["A1"])], plates, existing);
check("a species is not silently overwritten", [!!clash.error, clash.doc === into], [true, true]);
const v1: any = { vessels: {}, measurements: {}, proteins: {}, reactants: {} };
const v1Out: any = linkBins(v1, copied.bins, plates, { ...options, build: "auto", oneMeasurementPerWell: false });
check("v1: a bin's wells become replicates", Object.values(v1Out.doc.measurements).map((m: any) => m.species_dict.reactants[Object.keys(m.species_dict.reactants)[0]].replicates.length), [2, 1, 1]);

if (failures > 0) {
    console.error(`${failures} plate import check(s) failed`);
    process.exit(1);
}
console.info("plate import checks passed");
