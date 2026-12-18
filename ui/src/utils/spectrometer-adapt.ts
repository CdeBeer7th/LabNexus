// src/utils/spectrometer-adapt.ts
// Adapters that turn the structured plate-reader export (UnifiedPlateReaderOutput,
// served by GET /api/files/spectrometer/{id}) into the shapes the EnzymeML import
// flows consume. This is what lets both the legacy per-species replicate importer
// and the consolidated link/create modal read the *newer* structured endpoint for
// v1 and v2 documents alike — the legacy /files/getplatedata endpoint is no longer
// called from anywhere.

import type {
    EnzymeMLV2Document,
    V2Measurement,
    V2MeasurementData,
    V2Vessel,
    V2Protein,
    V2SmallMolecule,
    DataType,
} from "@/types/enzymeml";
import { unitFromString } from "@/lib/units";
import type {
    MeasurementGroup,
    SeriesData,
    UnifiedPlateReaderOutput,
} from "@/types/spectrometer";

// A well address like "A1", "H12", "AC7" (1–2 row letters, 1–2 col digits).
const WELL_RE = /^[A-Z]{1,2}\d{1,2}$/;

// v2's DataType controlled vocabulary doesn't cover every instrument
// measurement_type — leave the rest undefined rather than mislabel the field.
const MEASUREMENT_TYPE_TO_DATA_TYPE: Record<string, DataType> = {
    absorbance: "absorbance",
    fluorescence: "fluorescence",
};

export function dataTypeForGroup(group: MeasurementGroup): DataType | undefined {
    return MEASUREMENT_TYPE_TO_DATA_TYPE[group.device_control.measurement_type];
}

// A compact, name-safe wavelength token for measurement names, e.g. "420nm".
// Falls back to emission/excitation wavelength, then the measurement type when
// no detector wavelength is reported.
export function wavelengthToken(group: MeasurementGroup): string {
    const dc = group.device_control;
    const wl =
        dc.detector_wavelength ??
        dc.emission_wavelength ??
        dc.excitation_wavelength;
    if (wl) return `${wl.value}${wl.unit}`;
    return dc.measurement_type;
}

export interface WavelengthGroup {
    /** Index into UnifiedPlateReaderOutput.measurement_groups. */
    index: number;
    group: MeasurementGroup;
    /** Human label, e.g. "340 nm" or "fluorescence". */
    label: string;
    /** Detector wavelength in nm when known, else null. */
    wavelength: number | null;
}

// Key used to tell two measurement_groups apart as "different wavelengths" —
// same detector wavelength (or, lacking one, same measurement type) means the
// same acquisition context from the user's point of view.
function wavelengthKey(group: MeasurementGroup): string {
    const wl = group.device_control.detector_wavelength;
    return wl ? `${wl.value}${wl.unit}` : group.device_control.measurement_type;
}

// Some instrument exports split what is really a single read into several
// measurement_groups that all share the same detector wavelength (e.g. one
// section per plate half). Concatenating their series into one synthetic
// group means the wells from every section are selectable together, instead
// of presenting several dropdown entries that look identical (same label,
// same wavelength) but each only expose a subset of the wells.
function mergeMeasurementGroups(groups: MeasurementGroup[]): MeasurementGroup {
    if (groups.length === 1) return groups[0];
    const [first] = groups;
    return {
        ...first,
        series: groups.flatMap((g) => g.series),
        auxiliary: groups.flatMap((g) => g.auxiliary ?? []),
    };
}

// The "wavelength divisions" the user selects between: every non-temperature
// group, merged so that groups sharing the same wavelength collapse into one
// selectable entry (see mergeMeasurementGroups above).
export function absorbanceGroups(data: UnifiedPlateReaderOutput): WavelengthGroup[] {
    const nonTemperature = data.measurement_groups
        .map((group, index) => ({ group, index }))
        .filter(
            ({ group }) => group.device_control.measurement_type !== "temperature",
        );

    const buckets = new Map<string, { group: MeasurementGroup; index: number }[]>();
    for (const entry of nonTemperature) {
        const key = wavelengthKey(entry.group);
        const bucket = buckets.get(key);
        if (bucket) bucket.push(entry);
        else buckets.set(key, [entry]);
    }

    return Array.from(buckets.values()).map((entries) => {
        const { index } = entries[0];
        const group = mergeMeasurementGroups(entries.map((e) => e.group));
        const wl = group.device_control.detector_wavelength;
        const label = wl
            ? `${wl.value} ${wl.unit}`
            : group.device_control.measurement_type;
        return { index, group, label, wavelength: wl ? wl.value : null };
    });
}

export interface WellSeries {
    Absorbance: (number | null)[];
    Time: (number | null)[];
}

export interface GroupWellData {
    /** Well address → its measured series + shared axis (as "Time"). */
    data: Record<string, WellSeries>;
    /** Unit of the shared axis (time for kinetics, wavelength for spectra). */
    timeUnit: string;
    /** Unit of the measured signal, e.g. "AU". */
    dataUnit: string;
    /** Well addresses present in this group, in file order. */
    wells: string[];
}

// Expand one columnar group into the per-well { Absorbance, Time } shape the
// integration logic expects. The group domain (shared x-axis) is re-attached to
// every well as "Time"; a scalar (endpoint) series becomes a single point.
export function groupWellData(group: MeasurementGroup): GroupWellData {
    const domainValues = group.domain?.values ?? null;
    const timeUnit = group.domain?.unit ?? "s";
    const out: Record<string, WellSeries> = {};
    const wells: string[] = [];
    for (const s of group.series) {
        if (!WELL_RE.test(s.location)) continue;
        wells.push(s.location);
        if (s.values) {
            out[s.location] = {
                Absorbance: s.values,
                Time: domainValues ?? s.values.map((_, i) => i),
            };
        } else {
            out[s.location] = {
                Absorbance: [s.value ?? null],
                Time: [0],
            };
        }
    }
    return { data: out, timeUnit, dataUnit: group.measure_unit, wells };
}

function seriesToPoints(
    group: MeasurementGroup,
    series: SeriesData,
): { data: number[]; time: number[] } {
    if (series.values) {
        const data: number[] = [];
        const time: number[] = [];
        const axis = group.domain?.values ?? series.values.map((_, i) => i);
        series.values.forEach((v, i) => {
            if (v === null) return;
            data.push(v);
            time.push(axis[i]);
        });
        return { data, time };
    }
    return { data: [series.value ?? 0], time: [0] };
}

// ── Legacy per-species replicate importer bridge ─────────────────────────────
//
// The Canvas "import replicates for this species" flow (use-plate-integration.ts)
// was written against the old /files/getplatedata response shape
// ({ data: { well: { Absorbance, Time } }, spec }). This turns the structured
// export into that same shape for a chosen wavelength group so that flow — with
// all its unit-conversion / mismatch handling — can read the structured endpoint
// unchanged. `timeUnit` replaces the old model-name guess for the axis unit.

export interface LegacyPlateData {
    data: Record<string, WellSeries>;
    spec: string;
    timeUnit: string;
    /** The wavelength group index actually used, or -1 if none. */
    groupIndex: number;
}

export function unifiedToLegacyPlateData(
    data: UnifiedPlateReaderOutput,
    groupIndex?: number,
): LegacyPlateData {
    const groups = absorbanceGroups(data);
    const chosen =
        (groupIndex !== undefined
            ? groups.find((g) => g.index === groupIndex)
            : undefined) ?? groups[0];
    const spec = data.metadata.device.model_number ?? "";
    if (!chosen) return { data: {}, spec, timeUnit: "s", groupIndex: -1 };
    const gw = groupWellData(chosen.group);
    return { data: gw.data, spec, timeUnit: gw.timeUnit, groupIndex: chosen.index };
}

// ── New-document creation ────────────────────────────────────────────────────

export type PlaceholderSpeciesKind = "protein" | "small_molecule";

export const PLATE_SPECIES_NAME = "Plate species";

export interface BuildNewPlateDocOptions {
    group: MeasurementGroup;
    wellLocations: string[];
    speciesKind: PlaceholderSpeciesKind;
    docName: string;
    /** Free-text analyst name from the file; mapped whole into given_name. */
    analyst?: string | null;
    /** Container type from the file, used as the placeholder vessel name. */
    containerType?: string | null;
    /** Compartment temperature, applied to every created measurement. */
    compartmentTemp?: { value: number; unit: string } | null;
    /** Name each measurement "<well>_<wavelength>_<id>", e.g. A2_420nm_m1. */
    nameByWellWavelength?: boolean;
    /** Wavelength token used when nameByWellWavelength is set, e.g. "420nm". */
    wavelengthToken?: string;
}

export interface BuildNewPlateDocResult {
    doc: EnzymeMLV2Document;
    measurementsCreated: number;
    speciesId: string;
}

// Patch the empty v2 skeleton returned by POST /files/omex/create into a document
// seeded from the selected plate wells. The chosen species is a disabled
// placeholder ("Plate species") the user edits later in the canvas; everything
// else is populated from what the file actually carries (analyst, container type,
// compartment temperature, measured data + its data/time units).
export function buildNewPlateDoc(
    skeleton: EnzymeMLV2Document,
    opts: BuildNewPlateDocOptions,
): BuildNewPlateDocResult {
    const {
        group,
        wellLocations,
        speciesKind,
        docName,
        analyst,
        containerType,
        compartmentTemp,
        nameByWellWavelength,
        wavelengthToken: wlToken,
    } = opts;

    const vesselId = "v0";
    const speciesId = speciesKind === "protein" ? "p0" : "s0";

    const vessel: V2Vessel = {
        id: vesselId,
        name: containerType?.trim() || "Plate",
        volume: 0,
        unit: unitFromString("µL"),
        constant: false,
    };

    const dataType = dataTypeForGroup(group);
    const seriesByLoc = new Map(group.series.map((s) => [s.location, s]));

    const measurements: V2Measurement[] = [];
    let n = 0;
    for (const loc of wellLocations) {
        const series = seriesByLoc.get(loc);
        if (!series) continue;
        const { data, time } = seriesToPoints(group, series);
        n += 1;
        const speciesData: V2MeasurementData = {
            species_id: speciesId,
            initial: data[0],
            data,
            time,
            data_type: dataType,
            data_unit: unitFromString(group.measure_unit),
            time_unit: unitFromString(group.domain?.unit ?? "s"),
            is_simulated: false,
        };
        const id = `m${n}`;
        const name =
            nameByWellWavelength && wlToken
                ? `${loc}_${wlToken}_${id}`
                : series.sample_identifier?.trim() || loc;
        const measurement: V2Measurement = {
            id,
            name,
            species_data: [speciesData],
        };
        if (compartmentTemp) {
            measurement.temperature = compartmentTemp.value;
            measurement.temperature_unit = unitFromString(compartmentTemp.unit);
        }
        measurements.push(measurement);
    }

    const protein: V2Protein = {
        id: speciesId,
        name: PLATE_SPECIES_NAME,
        constant: false,
        vessel_id: vesselId,
    };
    const smallMolecule: V2SmallMolecule = {
        id: speciesId,
        name: PLATE_SPECIES_NAME,
        constant: false,
        vessel_id: vesselId,
    };

    const doc: EnzymeMLV2Document = {
        ...skeleton,
        name: docName || skeleton.name,
        creators: analyst?.trim()
            ? [{ given_name: analyst.trim(), family_name: "", mail: "" }]
            : (skeleton.creators ?? []),
        vessels: [vessel],
        proteins: speciesKind === "protein" ? [protein] : (skeleton.proteins ?? []),
        small_molecules:
            speciesKind === "small_molecule"
                ? [smallMolecule]
                : (skeleton.small_molecules ?? []),
        measurements,
    };

    return { doc, measurementsCreated: measurements.length, speciesId };
}
