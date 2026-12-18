// src/utils/plate-enzymeml-merge.ts
// Fold the measurements of a server-mapped plate-reader document
// (POST /api/files/spectrometer/{id}/enzymeml) into an open EnzymeML v2
// document.
//
// The mapped document is self-contained: one `plate` vessel, one small
// molecule per observable (a curated id when the user bound one, otherwise the
// observable key) and one measurement per well. Merging keeps what the open
// document already defines and only adds what is missing:
//
//  - species already present (by id, across small molecules, proteins and
//    complexes) are reused, never duplicated or overwritten;
//  - new placeholder species are attached to the document's first vessel, and
//    the mapped `plate` vessel is only added when the document has none;
//  - measurement ids are de-duplicated (`well_A1` → `well_A1_2`), so importing
//    the same plate twice cannot clobber the first import.

type AnyRecord = Record<string, any>;

export interface MergeResult {
    document: AnyRecord;
    measurementsAdded: number;
    speciesAdded: string[];
    vesselAdded: boolean;
}

function uniqueId(base: string, taken: Set<string>): string {
    if (!taken.has(base)) {
        taken.add(base);
        return base;
    }
    let n = 2;
    while (taken.has(`${base}_${n}`)) n += 1;
    const id = `${base}_${n}`;
    taken.add(id);
    return id;
}

export function mergeMappedMeasurements(
    current: AnyRecord,
    mapped: AnyRecord,
    options: { namePrefix?: string } = {},
): MergeResult {
    const prefix = options.namePrefix?.trim();
    const vessels: AnyRecord[] = Array.isArray(current.vessels) ? [...current.vessels] : [];
    const smallMolecules: AnyRecord[] = Array.isArray(current.small_molecules)
        ? [...current.small_molecules]
        : [];
    const measurements: AnyRecord[] = Array.isArray(current.measurements)
        ? [...current.measurements]
        : [];

    let vesselAdded = false;
    let vesselId: string | undefined = vessels[0]?.id;
    if (!vesselId) {
        const mappedVessel = (mapped.vessels ?? [])[0];
        if (mappedVessel) {
            vessels.push(structuredClone(mappedVessel));
            vesselId = mappedVessel.id;
            vesselAdded = true;
        }
    }

    const knownSpecies = new Set<string>(
        [
            ...smallMolecules,
            ...(Array.isArray(current.proteins) ? current.proteins : []),
            ...(Array.isArray(current.complexes) ? current.complexes : []),
        ]
            .map((s: AnyRecord) => s?.id)
            .filter(Boolean),
    );

    const speciesAdded: string[] = [];
    for (const molecule of mapped.small_molecules ?? []) {
        if (!molecule?.id || knownSpecies.has(molecule.id)) continue;
        smallMolecules.push({ ...structuredClone(molecule), vessel_id: vesselId ?? molecule.vessel_id });
        knownSpecies.add(molecule.id);
        speciesAdded.push(molecule.id);
    }

    const takenIds = new Set<string>(measurements.map((m) => m?.id).filter(Boolean));
    let measurementsAdded = 0;
    for (const measurement of mapped.measurements ?? []) {
        const copy = structuredClone(measurement);
        copy.id = uniqueId(String(copy.id ?? "well"), takenIds);
        if (prefix) copy.name = `${prefix} ${copy.name ?? ""}`.trim();
        measurements.push(copy);
        measurementsAdded += 1;
    }

    return {
        document: {
            ...current,
            vessels,
            small_molecules: smallMolecules,
            measurements,
        },
        measurementsAdded,
        speciesAdded,
        vesselAdded,
    };
}
