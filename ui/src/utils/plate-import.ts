// src/utils/plate-import.ts
// What the plate import dialog (components/modals/PlateImportModal.tsx) works
// out for several plate-reader files at once: names, checks across the files,
// the well bins, and the single edit that adds everything to a document.
// Pure functions. Self-checks: npm run check:plates.

import type { EnzymeMLDocument, EnzymeMLV2Document } from "@/types/enzymeml";
import type { ConcentrationUnit, MapRequest, ObservableBinding, VolumeUnit } from "@/utils/kinetics-api";
import { mergeMappedMeasurements } from "@/utils/plate-enzymeml-merge";
import { wavelengthToken, type WavelengthGroup } from "@/utils/spectrometer-adapt";
import {
    linkSpectrometerWells,
    linkSpectrometerWellsShared,
    type SharedBinInput,
    type SpeciesKind,
} from "@/utils/spectrometer-link";

export type PlateDoc = EnzymeMLDocument | EnzymeMLV2Document;

export function isV2Doc(doc: PlateDoc): doc is EnzymeMLV2Document {
    return Array.isArray((doc as EnzymeMLV2Document).vessels);
}

// ── names ───────────────────────────────────────────────────────────────────

export interface PlateFile {
    id: string;
    file_name?: string;
}

export function stem(name: string | undefined): string {
    return (name ?? "").replace(/\.[^.]+$/, "");
}

/** A name per file that tells its wells apart from the other files' wells. */
export function fileLabels(files: PlateFile[]): Map<string, string> {
    const labels = new Map<string, string>();
    const taken = new Set<string>();
    for (const file of files) {
        const base = stem(file.file_name) || "plate";
        let label = base;
        for (let n = 2; taken.has(label); n += 1) label = `${base} (${n})`;
        taken.add(label);
        labels.set(file.id, label);
    }
    return labels;
}

// ── checks across the selection ─────────────────────────────────────────────

/**
 * Files that do not read what most of the selection reads, so shared species
 * and calibration would not cover them. Returns id → what that file reads.
 */
export function differingObservables(
    files: { id: string; species: string[] }[],
): { common: string[]; differing: Map<string, string[]> } {
    const key = (species: string[]) => JSON.stringify([...species].sort());
    const counts = new Map<string, number>();
    for (const f of files) counts.set(key(f.species), (counts.get(key(f.species)) ?? 0) + 1);
    let common: string[] = [];
    let best = 0;
    for (const f of files) {
        const n = counts.get(key(f.species)) ?? 0;
        if (n > best) {
            best = n;
            common = f.species;
        }
    }
    const differing = new Map<string, string[]>();
    for (const f of files) if (key(f.species) !== key(common)) differing.set(f.id, f.species);
    return { common, differing };
}

/** One list for several files; a remark that is not about all of them names its files. */
export function combineRemarks(perFile: { label: string; items: string[] }[]): string[] {
    const by = new Map<string, string[]>();
    for (const { label, items } of perFile) {
        for (const item of new Set(items)) by.set(item, [...(by.get(item) ?? []), label]);
    }
    return [...by].map(([item, labels]) =>
        labels.length === perFile.length ? item : `${labels.join(", ")}: ${item}`,
    );
}

// ── whole plates ────────────────────────────────────────────────────────────

export interface BindingDraft {
    /** "" keeps the synthesised placeholder. */
    speciesId: string;
    slope: string;
    intercept: string;
    unit: ConcentrationUnit;
}

export const EMPTY_BINDING: BindingDraft = { speciesId: "", slope: "", intercept: "", unit: "umol / l" };

export interface PlateSettings {
    /** Per observable, for every file. */
    shared: Record<string, BindingDraft>;
    /** Per file and observable, where a file needs its own. */
    overrides: Record<string, Record<string, BindingDraft>>;
    wellVolume: string;
    wellVolumeUnit: VolumeUnit;
}

export function bindingFor(settings: PlateSettings, fileId: string, observable: string): BindingDraft {
    return settings.overrides[fileId]?.[observable] ?? settings.shared[observable] ?? EMPTY_BINDING;
}

/** The mapping request for one file, or why its settings cannot be used. */
export function buildMapRequest(
    settings: PlateSettings,
    fileId: string,
    observables: string[],
    documentName: string | null,
): MapRequest | string {
    const bindings: ObservableBinding[] = [];
    for (const observable of observables) {
        const draft = bindingFor(settings, fileId, observable);
        const slopeText = draft.slope.trim();
        if (!draft.speciesId && !slopeText) continue;
        const species_id = draft.speciesId || observable;
        if (!slopeText) {
            bindings.push({ observable, species_id });
            continue;
        }
        const slope = Number(slopeText);
        const intercept = draft.intercept.trim() ? Number(draft.intercept) : 0;
        if (!Number.isFinite(slope) || slope === 0)
            return `Calibration slope for ${observable} must be a non-zero number.`;
        if (!Number.isFinite(intercept)) return `Calibration intercept for ${observable} must be a number.`;
        bindings.push({ observable, species_id, slope, intercept, concentration_unit: draft.unit });
    }
    let well_volume: number | null = null;
    if (settings.wellVolume.trim()) {
        well_volume = Number(settings.wellVolume);
        if (!Number.isFinite(well_volume) || well_volume <= 0) return "Well volume must be a positive number.";
    }
    return {
        bindings,
        well_volume,
        well_volume_unit: settings.wellVolumeUnit,
        document_name: documentName,
        include_document: true,
    };
}

export interface MappedPlate {
    /** Put before every well name; "" leaves them as they are. */
    prefix: string;
    document: Record<string, unknown>;
}

export interface PlatesMerge {
    document: Record<string, unknown>;
    measurementsAdded: number;
    speciesAdded: string[];
    vesselAdded: boolean;
}

/** Fold every mapped plate into one document. */
export function mergePlates(document: Record<string, unknown>, plates: MappedPlate[]): PlatesMerge {
    const out: PlatesMerge = { document, measurementsAdded: 0, speciesAdded: [], vesselAdded: false };
    for (const plate of plates) {
        const step = mergeMappedMeasurements(out.document, plate.document, { namePrefix: plate.prefix });
        out.document = step.document;
        out.measurementsAdded += step.measurementsAdded;
        out.speciesAdded.push(...step.speciesAdded);
        out.vesselAdded ||= step.vesselAdded;
    }
    return out;
}

/** One new document holding every mapped plate. */
export function documentFromPlates(name: string, plates: MappedPlate[]): Record<string, unknown> {
    const [first] = plates;
    return mergePlates({ ...first.document, name, measurements: [] }, plates).document;
}

/**
 * List the data files among a v2 document's references. Done in the same edit
 * as the measurements, so the import is one revision and one undo.
 */
export function withReferences<T>(document: T, references: string[]): T {
    if (!isV2Doc(document as PlateDoc)) return document;
    const current = (document as { references?: string[] | null }).references ?? [];
    const missing = references.filter((r) => !current.includes(r));
    return missing.length === 0 ? document : { ...document, references: [...current, ...missing] };
}

// ── chosen wells ────────────────────────────────────────────────────────────

/** The wells of one file assigned to one species at one detector wavelength. */
export interface WellBin {
    id: string;
    fileId: string;
    speciesType: SpeciesKind;
    speciesId: string;
    wavelengthIdx: string;
    wells: string[];
}

export function binId(fileId: string, speciesId: string, wavelengthIdx: string): string {
    return `${fileId}::${speciesId}::${wavelengthIdx}`;
}

/** Set a bin's wells, adding the bin if it is new and dropping it when empty. */
export function setBinWells(bins: WellBin[], bin: Omit<WellBin, "id" | "wells">, wells: string[]): WellBin[] {
    const id = binId(bin.fileId, bin.speciesId, bin.wavelengthIdx);
    if (wells.length === 0) return bins.filter((b) => b.id !== id);
    if (bins.some((b) => b.id === id)) return bins.map((b) => (b.id === id ? { ...b, wells } : b));
    return [...bins, { ...bin, id, wells }];
}

export interface PlateWells {
    label: string;
    groups: WavelengthGroup[];
}

/**
 * Give other files the same bins as `from`, replacing theirs. Wavelengths are
 * matched by label; `skipped` names what a file does not have.
 */
export function copyBins(
    bins: WellBin[],
    from: string,
    plates: Map<string, PlateWells>,
    to: string[],
): { bins: WellBin[]; skipped: string[] } {
    const source = bins.filter((b) => b.fileId === from);
    const sourceGroups = plates.get(from)?.groups ?? [];
    let out = bins;
    const skipped: string[] = [];
    for (const fileId of to) {
        const plate = plates.get(fileId);
        if (fileId === from || !plate) continue;
        out = out.filter((b) => b.fileId !== fileId);
        for (const bin of source) {
            const wavelength = sourceGroups.find((g) => String(g.index) === bin.wavelengthIdx)?.label;
            const match = plate.groups.find((g) => g.label === wavelength);
            const has = new Set(match?.group.series.map((s) => s.location));
            const wells = bin.wells.filter((w) => has.has(w));
            if (wells.length < bin.wells.length) {
                skipped.push(
                    match
                        ? `${plate.label} has ${wells.length} of the ${bin.wells.length} wells at ${wavelength}`
                        : `${plate.label} has no ${wavelength} reading`,
                );
            }
            if (match) out = setBinWells(out, { ...bin, fileId, wavelengthIdx: String(match.index) }, wells);
        }
    }
    return { bins: out, skipped };
}

export interface LinkWellsOptions {
    /** `shared`: one measurement per well; `auto`: one per bin and well; or an existing one. */
    build: "shared" | "auto" | "existing";
    existingMeasurementId: string;
    namePrefix: string;
    oneMeasurementPerWell: boolean;
    nameByWavelength: boolean;
}

export interface LinkWellsResult {
    doc: PlateDoc;
    error?: string;
    measurementsCreated: number;
    wellsLinked: number;
}

/** Add every bin of every file. With several files, names start with the file's label. */
export function linkBins(
    doc: PlateDoc,
    bins: WellBin[],
    plates: Map<string, PlateWells>,
    options: LinkWellsOptions,
): LinkWellsResult {
    const fail = (error: string): LinkWellsResult => ({ doc, error, measurementsCreated: 0, wellsLinked: 0 });
    const fileIds = [...new Set(bins.map((b) => b.fileId))];
    const several = fileIds.length > 1;

    if (options.build === "existing" && isV2Doc(doc)) {
        // Each series would silently replace the previous one.
        const species = bins.map((b) => b.speciesId);
        if (new Set(species).size < species.length)
            return fail(
                "A v2 measurement holds one series per species, and a species is assigned more than once. " +
                    "Create new measurements instead.",
            );
    }

    let next = doc;
    let measurementsCreated = 0;
    let wellsLinked = 0;
    for (const fileId of fileIds) {
        const plate = plates.get(fileId);
        const groupOf = (bin: WellBin) =>
            plate?.groups.find((g) => String(g.index) === bin.wavelengthIdx)?.group;
        const own = bins.filter((b) => b.fileId === fileId);
        const prefix = several ? (plate?.label ?? "") : options.namePrefix.trim() || "Well";
        const steps: (() => ReturnType<typeof linkSpectrometerWells>)[] = [];

        if (options.build === "shared") {
            const inputs: SharedBinInput[] = [];
            for (const bin of own) {
                const group = groupOf(bin);
                if (!group) return fail(`Could not read ${plate?.label ?? "a file"} at the chosen wavelength.`);
                inputs.push({ group, speciesType: bin.speciesType, speciesId: bin.speciesId, wells: bin.wells });
            }
            steps.push(() => linkSpectrometerWellsShared(next, { bins: inputs, namePrefix: prefix }));
        } else {
            for (const bin of own) {
                const group = groupOf(bin);
                if (!group) return fail(`Could not read ${plate?.label ?? "a file"} at the chosen wavelength.`);
                steps.push(() =>
                    linkSpectrometerWells(next, {
                        group,
                        wellLocations: bin.wells,
                        speciesType: bin.speciesType,
                        speciesId: bin.speciesId,
                        target:
                            options.build === "existing"
                                ? { mode: "existing", measurementId: options.existingMeasurementId }
                                : {
                                      mode: "auto",
                                      namePrefix: prefix,
                                      oneMeasurementPerWell: options.oneMeasurementPerWell,
                                  },
                        naming: {
                            byWellWavelength: options.nameByWavelength,
                            wavelengthToken: wavelengthToken(group),
                            file: several ? plate?.label : undefined,
                        },
                    }),
                );
            }
        }
        for (const step of steps) {
            const result = step();
            if (result.error) return fail(several ? `${plate?.label}: ${result.error}` : result.error);
            next = result.doc;
            measurementsCreated += result.measurementsCreated;
            wellsLinked += result.wellsLinked;
        }
    }
    return { doc: next, measurementsCreated, wellsLinked };
}
