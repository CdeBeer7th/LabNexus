// src/utils/spectrometer-link.ts
// Links selected wells from a parsed spectrometer MeasurementGroup into an
// EnzymeML document's measurement data (Phase 9, task 32).
//
// v1 vs v2 have genuinely different data models here (verified against
// ui/src/types/enzymeml.ts and ui/src/types/enzymeml-v2-types.ts — the
// task brief's parenthetical description of this was backwards):
//   - v1 (internal dict shape) HAS replicates: MeasurementSpeciesData.replicates
//     is an array, so several wells for the same species in the same
//     measurement become several Replicate entries under one species.
//   - v2 (raw array shape) has NO replicates: V2MeasurementData carries a
//     single data/time array per species per measurement — there is no
//     sub-list to append additional wells into. Consequently, linking N
//     wells to the same species in v2 can only ever produce N *measurements*
//     (one V2MeasurementData each), never N replicates within one.
// This is why "batch-add auto-creates measurements" (task 33) matters far
// more for v2 than v1: it is v2's only mechanism for representing multiple
// wells of the same species/condition, where v1 could just add replicates.

import { getNextId } from "@/utils/enzymeml-utils";
import type {
    EnzymeMLDocument,
    EnzymeMLV2Document,
    Measurement,
    MeasurementSpeciesData,
    Replicate,
    V2Measurement,
    V2MeasurementData,
} from "@/types/enzymeml";
import type { MeasurementGroup, SeriesData } from "@/types/spectrometer";

export type SpeciesKind = "protein" | "reactant" | "small_molecule";

export type SpectrometerLinkTarget =
    | { mode: "existing"; measurementId: string }
    | { mode: "auto"; namePrefix: string; oneMeasurementPerWell: boolean };

export interface SpectrometerNaming {
    /** Name auto-created measurements "<well>_<wavelength>_<id>", e.g. A2_420nm_m1. */
    byWellWavelength: boolean;
    /** Wavelength token, e.g. "420nm". */
    wavelengthToken: string;
    /** Put first when wells of several files are added, e.g. NAD1_A2_420nm_m1. */
    file?: string;
}

export interface SpectrometerLinkArgs {
    group: MeasurementGroup;
    wellLocations: string[];
    speciesType: SpeciesKind;
    speciesId: string;
    target: SpectrometerLinkTarget;
    /** Optional naming scheme for auto-created measurements. */
    naming?: SpectrometerNaming;
}

// Name for an auto-created measurement holding one well. When byWellWavelength is
// set, the caller-supplied id is appended so each well's measurement is uniquely
// named (e.g. "A2_420nm_m1"); otherwise the legacy "<prefix> <well>" form is kept.
function autoMeasurementName(
    namePrefix: string,
    location: string,
    id: string,
    naming: SpectrometerNaming | undefined,
): string {
    if (naming?.byWellWavelength) {
        return `${naming.file ? `${naming.file}_` : ""}${location}_${naming.wavelengthToken}_${id}`;
    }
    return `${namePrefix} ${location}`;
}

export interface SpectrometerLinkResult<T> {
    doc: T;
    error?: string;
    /** Number of measurements created (0 when only appending to an existing one). */
    measurementsCreated: number;
    /** Number of wells actually written (replicates for v1, V2MeasurementData for v2). */
    wellsLinked: number;
}

function isV2Doc(
    doc: EnzymeMLDocument | EnzymeMLV2Document,
): doc is EnzymeMLV2Document {
    return Array.isArray((doc as EnzymeMLV2Document).vessels);
}

// v2's DataType is a controlled vocabulary that doesn't cover every
// instrument measurement_type (e.g. luminescence, turbidity) — leave those
// undefined rather than force an incorrect label onto a controlled field.
const MEASUREMENT_TYPE_TO_DATA_TYPE: Record<string, string> = {
    absorbance: "absorbance",
    fluorescence: "fluorescence",
};

function dataTypeFor(group: MeasurementGroup): string | undefined {
    return MEASUREMENT_TYPE_TO_DATA_TYPE[group.device_control.measurement_type];
}

function findSeries(group: MeasurementGroup, location: string): SeriesData | undefined {
    return group.series.find((s) => s.location === location);
}

// A Series carries either a `values` vector aligned to the group's shared
// `domain` (kinetic/spectral), or a scalar `value` with no domain (endpoint) —
// never both (enforced server-side). Normalise both into (data, time) pairs.
function seriesToPoints(
    group: MeasurementGroup,
    series: SeriesData,
): { data: number[]; time: number[] } {
    if (series.values) {
        return {
            data: series.values.map((v) => v ?? 0),
            time: group.domain?.values ?? series.values.map((_, i) => i),
        };
    }
    return { data: [series.value ?? 0], time: [0] };
}

function v1SpeciesDictKey(type: SpeciesKind): "proteins" | "reactants" {
    return type === "protein" ? "proteins" : "reactants";
}

// ── v1 (has replicates) ──────────────────────────────────────────────────────

function buildReplicateV1(
    group: MeasurementGroup,
    series: SeriesData,
    speciesId: string,
    existingIds: Set<string>,
): Replicate {
    let n = existingIds.size;
    let id = `r${n}`;
    while (existingIds.has(id)) {
        n += 1;
        id = `r${n}`;
    }
    existingIds.add(id);
    const { data, time } = seriesToPoints(group, series);
    return {
        id,
        species_id: speciesId,
        data_type: dataTypeFor(group),
        data_unit: group.measure_unit,
        time_unit: group.domain?.unit ?? "s",
        time,
        data,
        is_calculated: false,
    };
}

function ensureSpeciesEntryV1(
    speciesDict: Record<string, MeasurementSpeciesData>,
    speciesId: string,
    measurementId: string,
    group: MeasurementGroup,
): MeasurementSpeciesData {
    const existing = speciesDict[speciesId];
    if (existing) return existing;
    const created: MeasurementSpeciesData = {
        species_id: speciesId,
        measurement_id: measurementId,
        replicates: [],
        unit: group.measure_unit,
    };
    speciesDict[speciesId] = created;
    return created;
}

function newMeasurementV1(
    measurements: Record<string, Measurement>,
    group: MeasurementGroup,
    name: string,
): Measurement {
    const id = getNextId(measurements, "m");
    return {
        id,
        name,
        temperature: null,
        temperature_unit: null,
        ph: null,
        species_dict: { proteins: {}, reactants: {} },
        global_time: group.domain?.values ?? [],
        global_time_unit: group.domain?.unit ?? "min",
        uri: null,
        creator_id: null,
    };
}

export function linkSpectrometerWellsV1(
    doc: EnzymeMLDocument,
    args: SpectrometerLinkArgs,
): SpectrometerLinkResult<EnzymeMLDocument> {
    const { group, wellLocations, speciesType, speciesId, target, naming } = args;
    const dictKey = v1SpeciesDictKey(speciesType);
    const measurements = { ...doc.measurements };

    const seriesList = wellLocations
        .map((loc) => findSeries(group, loc))
        .filter((s): s is SeriesData => !!s);
    if (seriesList.length === 0) {
        return { doc, error: "No matching wells found in this group.", measurementsCreated: 0, wellsLinked: 0 };
    }

    let measurementsCreated = 0;

    if (target.mode === "existing") {
        const measurement = measurements[target.measurementId];
        if (!measurement) {
            return { doc, error: "Selected measurement not found.", measurementsCreated: 0, wellsLinked: 0 };
        }
        const nextMeasurement = structuredClone(measurement);
        const speciesDict = nextMeasurement.species_dict[dictKey];
        const entry = ensureSpeciesEntryV1(speciesDict, speciesId, target.measurementId, group);
        const existingIds = new Set(entry.replicates.map((r) => r.id));
        for (const series of seriesList) {
            entry.replicates.push(buildReplicateV1(group, series, speciesId, existingIds));
        }
        measurements[target.measurementId] = nextMeasurement;
        return {
            doc: { ...doc, measurements },
            measurementsCreated: 0,
            wellsLinked: seriesList.length,
        };
    }

    // auto-create
    if (target.oneMeasurementPerWell) {
        for (const series of seriesList) {
            const m = newMeasurementV1(
                measurements,
                group,
                `${target.namePrefix} ${series.location}`,
            );
            m.name = autoMeasurementName(
                target.namePrefix,
                series.location,
                m.id,
                naming,
            );
            const entry = ensureSpeciesEntryV1(m.species_dict[dictKey], speciesId, m.id, group);
            entry.replicates.push(buildReplicateV1(group, series, speciesId, new Set()));
            measurements[m.id] = m;
            measurementsCreated += 1;
        }
    } else {
        const m = newMeasurementV1(measurements, group, target.namePrefix);
        if (naming?.byWellWavelength) {
            m.name = `${naming.file ? `${naming.file}_` : ""}${naming.wavelengthToken}_${m.id}`;
        }
        const entry = ensureSpeciesEntryV1(m.species_dict[dictKey], speciesId, m.id, group);
        const existingIds = new Set<string>();
        for (const series of seriesList) {
            entry.replicates.push(buildReplicateV1(group, series, speciesId, existingIds));
        }
        measurements[m.id] = m;
        measurementsCreated = 1;
    }

    return {
        doc: { ...doc, measurements },
        measurementsCreated,
        wellsLinked: seriesList.length,
    };
}

// ── v2 (no replicates) ───────────────────────────────────────────────────────

function getNextMeasurementIdV2(items: V2Measurement[]): string {
    let max = 0;
    items.forEach((m) => {
        const num = parseInt(m.id.substring(1));
        if (!isNaN(num) && num > max) max = num;
    });
    return `m${max + 1}`;
}

function buildMeasurementDataV2(
    group: MeasurementGroup,
    series: SeriesData,
    speciesId: string,
): V2MeasurementData {
    const { data, time } = seriesToPoints(group, series);
    return {
        species_id: speciesId,
        data,
        time,
        data_type: dataTypeFor(group) as V2MeasurementData["data_type"],
        data_unit: { name: group.measure_unit },
        time_unit: { name: group.domain?.unit ?? "s" },
        is_simulated: false,
    };
}

export function linkSpectrometerWellsV2(
    doc: EnzymeMLV2Document,
    args: SpectrometerLinkArgs,
): SpectrometerLinkResult<EnzymeMLV2Document> {
    const { group, wellLocations, speciesId, target, naming } = args;
    const existing = doc.measurements ?? [];

    const seriesList = wellLocations
        .map((loc) => findSeries(group, loc))
        .filter((s): s is SeriesData => !!s);
    if (seriesList.length === 0) {
        return { doc, error: "No matching wells found in this group.", measurementsCreated: 0, wellsLinked: 0 };
    }

    if (target.mode === "existing") {
        if (seriesList.length > 1) {
            return {
                doc,
                error:
                    "A v2 measurement holds one data series per species — select a single well, " +
                    "or switch to \"Auto-create measurements\" to add one measurement per well.",
                measurementsCreated: 0,
                wellsLinked: 0,
            };
        }
        const measurement = existing.find((m) => m.id === target.measurementId);
        if (!measurement) {
            return { doc, error: "Selected measurement not found.", measurementsCreated: 0, wellsLinked: 0 };
        }
        const speciesData = measurement.species_data ?? [];
        const newEntry = buildMeasurementDataV2(group, seriesList[0], speciesId);
        const idx = speciesData.findIndex((sd) => sd.species_id === speciesId);
        const nextSpeciesData =
            idx >= 0
                ? speciesData.map((sd, i) => (i === idx ? newEntry : sd))
                : [...speciesData, newEntry];
        const nextMeasurements = existing.map((m) =>
            m.id === target.measurementId ? { ...m, species_data: nextSpeciesData } : m,
        );
        return {
            doc: { ...doc, measurements: nextMeasurements },
            measurementsCreated: 0,
            wellsLinked: 1,
        };
    }

    // auto-create — always one measurement per well in v2 (no replicate concept
    // to fall back on, unlike v1's "one measurement, several replicates" option).
    const newMeasurements: V2Measurement[] = [];
    let nextNum = parseInt(getNextMeasurementIdV2(existing).substring(1), 10);
    for (const series of seriesList) {
        const id = `m${nextNum}`;
        nextNum += 1;
        newMeasurements.push({
            id,
            name: autoMeasurementName(
                target.namePrefix,
                series.location,
                id,
                naming,
            ),
            species_data: [buildMeasurementDataV2(group, series, speciesId)],
        });
    }

    return {
        doc: { ...doc, measurements: [...existing, ...newMeasurements] },
        measurementsCreated: newMeasurements.length,
        wellsLinked: seriesList.length,
    };
}

// ── Dispatcher ───────────────────────────────────────────────────────────────

export function linkSpectrometerWells(
    doc: EnzymeMLDocument | EnzymeMLV2Document,
    args: SpectrometerLinkArgs,
): SpectrometerLinkResult<EnzymeMLDocument | EnzymeMLV2Document> {
    if (isV2Doc(doc)) return linkSpectrometerWellsV2(doc, args);
    return linkSpectrometerWellsV1(doc, args);
}

// ── Shared-per-well grouping ──────────────────────────────────────────────────
//
// An alternative to the per-bin auto-create above. Instead of every
// (species, wavelength) bin becoming its own measurement, all the species and
// wavelengths measured in the SAME well are combined into a single measurement
// for that well. The union of every bin's wells defines the measurements, and
// each measurement carries one series slot per bin (i.e. per species/wavelength
// "column"). Where a well was actually measured for a bin it gets that well's
// real data; where it wasn't — a well that only appears in some bins, or one not
// read at every wavelength — the slot is still created but left EMPTY, so the
// missing species/wavelength is represented for that well without fabricating
// data for it.

export interface SharedBinInput {
    group: MeasurementGroup;
    speciesType: SpeciesKind;
    speciesId: string;
    wells: string[];
}

export interface SharedLinkArgs {
    bins: SharedBinInput[];
    /** Measurement name prefix, e.g. "Well" → "Well A1". */
    namePrefix: string;
}

// Row/column sort key so measurements come out in plate order (A1, A2, … B1…).
function wellSortKey(loc: string): [number, number] {
    const m = /^([A-Za-z]+)(\d+)$/.exec(loc);
    if (!m) return [0, 0];
    let row = 0;
    for (const ch of m[1].toUpperCase()) row = row * 26 + (ch.charCodeAt(0) - 64);
    return [row, parseInt(m[2], 10)];
}

function unionWellsSorted(bins: SharedBinInput[]): string[] {
    const seen = new Set<string>();
    for (const b of bins) for (const w of b.wells) seen.add(w);
    return [...seen].sort((a, z) => {
        const ka = wellSortKey(a);
        const kz = wellSortKey(z);
        return ka[0] - kz[0] || ka[1] - kz[1];
    });
}

function measurementName(namePrefix: string, well: string): string {
    return `${namePrefix} ${well}`.trim();
}

// A species-data slot with the correct type/units but no samples — the "this
// species/wavelength wasn't measured in this well" placeholder.
function buildEmptyMeasurementDataV2(
    group: MeasurementGroup,
    speciesId: string,
): V2MeasurementData {
    return {
        species_id: speciesId,
        data: [],
        time: [],
        data_type: dataTypeFor(group) as V2MeasurementData["data_type"],
        data_unit: { name: group.measure_unit },
        time_unit: { name: group.domain?.unit ?? "s" },
        is_simulated: false,
    };
}

export function linkSpectrometerWellsSharedV2(
    doc: EnzymeMLV2Document,
    args: SharedLinkArgs,
): SpectrometerLinkResult<EnzymeMLV2Document> {
    const bins = args.bins.filter((b) => b.wells.length > 0);
    if (bins.length === 0) {
        return { doc, error: "No wells to link.", measurementsCreated: 0, wellsLinked: 0 };
    }
    const wells = unionWellsSorted(bins);
    const existing = doc.measurements ?? [];
    let nextNum = parseInt(getNextMeasurementIdV2(existing).substring(1), 10);

    const created: V2Measurement[] = [];
    let wellsLinked = 0;
    for (const well of wells) {
        const id = `m${nextNum}`;
        nextNum += 1;
        const species_data: V2MeasurementData[] = bins.map((b) => {
            const series = b.wells.includes(well)
                ? findSeries(b.group, well)
                : undefined;
            if (series) {
                wellsLinked += 1;
                return buildMeasurementDataV2(b.group, series, b.speciesId);
            }
            return buildEmptyMeasurementDataV2(b.group, b.speciesId);
        });
        created.push({ id, name: measurementName(args.namePrefix, well), species_data });
    }

    return {
        doc: { ...doc, measurements: [...existing, ...created] },
        measurementsCreated: created.length,
        wellsLinked,
    };
}

export function linkSpectrometerWellsSharedV1(
    doc: EnzymeMLDocument,
    args: SharedLinkArgs,
): SpectrometerLinkResult<EnzymeMLDocument> {
    const bins = args.bins.filter((b) => b.wells.length > 0);
    if (bins.length === 0) {
        return { doc, error: "No wells to link.", measurementsCreated: 0, wellsLinked: 0 };
    }
    const wells = unionWellsSorted(bins);
    const measurements = { ...doc.measurements };

    let measurementsCreated = 0;
    let wellsLinked = 0;
    for (const well of wells) {
        // Global time is a per-measurement field; seed it from a bin that
        // actually holds this well (falling back to the first bin).
        const primary = bins.find((b) => b.wells.includes(well)) ?? bins[0];
        const m = newMeasurementV1(
            measurements,
            primary.group,
            measurementName(args.namePrefix, well),
        );
        for (const b of bins) {
            const dictKey = v1SpeciesDictKey(b.speciesType);
            // ensureSpeciesEntryV1 creates the species entry (with an empty
            // replicates list) even when this well has no data for the bin —
            // that empty entry IS the "missing species/wavelength" placeholder.
            const entry = ensureSpeciesEntryV1(
                m.species_dict[dictKey],
                b.speciesId,
                m.id,
                b.group,
            );
            if (b.wells.includes(well)) {
                const series = findSeries(b.group, well);
                if (series) {
                    entry.replicates.push(
                        buildReplicateV1(
                            b.group,
                            series,
                            b.speciesId,
                            new Set(entry.replicates.map((r) => r.id)),
                        ),
                    );
                    wellsLinked += 1;
                }
            }
        }
        measurements[m.id] = m;
        measurementsCreated += 1;
    }

    return {
        doc: { ...doc, measurements },
        measurementsCreated,
        wellsLinked,
    };
}

export function linkSpectrometerWellsShared(
    doc: EnzymeMLDocument | EnzymeMLV2Document,
    args: SharedLinkArgs,
): SpectrometerLinkResult<EnzymeMLDocument | EnzymeMLV2Document> {
    if (isV2Doc(doc)) return linkSpectrometerWellsSharedV2(doc, args);
    return linkSpectrometerWellsSharedV1(doc, args);
}
