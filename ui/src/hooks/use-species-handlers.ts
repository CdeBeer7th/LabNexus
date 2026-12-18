// src/hooks/use-species-handlers.ts
import { useCallback, useState } from "react";
import { toast } from "sonner";
import type { ModalManager } from "./use-modal-manager";
import type {
    AnalysisParameterResult,
    DeriveSeriesResult,
    PeakAnalysisApplyResult,
} from "@/components/display/PeakAnalysisPopover";
import type {
    EnzymeMLDocument,
    EnzymeMLV2Document,
    SpeciesType,
    V2Protein,
    V2SmallMolecule,
    V2Complex,
    V2MeasurementData,
    Parameter,
} from "@/types/enzymeml";
import MetricConverter from "@/lib/metric-converter";
import { findSpeciesLinks } from "@/utils/find-deletion-links";
import { useLatestRef } from "./use-latest-ref";

type AnyDoc = EnzymeMLDocument | EnzymeMLV2Document;

function isV2Doc(doc: AnyDoc): doc is EnzymeMLV2Document {
    return Array.isArray((doc as EnzymeMLV2Document).vessels);
}

// In v2, "reactant" is treated as "small_molecule" for backwards-compat with
// callers that still use the v1 vocabulary. Complexes have their own collection.
function v2TypeKey(
    type: SpeciesType,
): "proteins" | "small_molecules" | "complexes" {
    if (type === "protein") return "proteins";
    if (type === "complex") return "complexes";
    return "small_molecules";
}

// v1 measurements only carry proteins/reactants in their species_dict; complexes
// are a v2-only measurement species, so they never reach this v1 mapping.
function v1SpeciesDictKey(type: SpeciesType): "proteins" | "reactants" {
    return type === "protein" ? "proteins" : "reactants";
}

/**
 * Adds or replaces a derived MeasurementData on a v2 measurement, beside the
 * series it was derived from.
 *
 * Derived data belongs to the measurement it came from: a concentration curve
 * computed from an absorbance trace was recorded in the same run, at the same
 * timepoints, on the same species. `species_data` is a flat array with no
 * uniqueness constraint on `species_id`, so several entries for one species —
 * distinguished by `data_type` — is what the schema already allows.
 *
 * Note this cuts against the assumption stated in `enzymeml-adapter.ts` that
 * "v2 measurements hold one data series per species", which is why the v1→v2
 * conversion splits each extra replicate into its own measurement. That remains
 * true of *replicates* (repeat observations of the same quantity, which have no
 * other way to be told apart); it is not true of derived series, which
 * `data_type` distinguishes. Every read path here selects by `data_type`, so
 * both shapes resolve correctly.
 *
 * Keyed on (species_id, data_type), so re-deriving replaces rather than
 * appending a second copy.
 */
function upsertSpeciesDataV2(
    doc: EnzymeMLV2Document,
    measurementId: string,
    entry: V2MeasurementData,
): EnzymeMLV2Document {
    return {
        ...doc,
        measurements: (doc.measurements ?? []).map((m) => {
            if (m.id !== measurementId) return m;
            const sd = m.species_data ?? [];
            const idx = sd.findIndex(
                (d) =>
                    d.species_id === entry.species_id &&
                    d.data_type === entry.data_type,
            );
            return {
                ...m,
                species_data:
                    idx >= 0 ? sd.map((d, i) => (i === idx ? entry : d)) : [...sd, entry],
            };
        }),
    };
}

/**
 * Records a scalar constant as an EnzymeML Parameter, named and symbolled so it
 * is traceable to the measurement and species it was used for.
 *
 * Parameter is the only place in either schema that will hold these: every
 * species and MeasurementData definition in both the v1 and v2 schemas sets
 * `additionalProperties: false`, so fields like `extinctionCoefficient` cannot
 * be attached to the thing they describe. A Parameter carries a free-form
 * `name` and `symbol`, which is what makes the link expressible at all.
 *
 * Upserted on `id`, so re-deriving with a different ε overwrites rather than
 * accumulating a parameter per attempt.
 */
function buildLinkedParameter(
    kind: "epsilon" | "path_length",
    measurementId: string,
    speciesId: string,
    value: number,
    unitName?: string,
): Parameter {
    const spec = {
        epsilon: { prefix: "eps", symbol: "ε", label: "Extinction coefficient" },
        path_length: { prefix: "l", symbol: "ℓ", label: "Path length" },
    }[kind];
    return {
        id: `${spec.prefix}_${measurementId}_${speciesId}`,
        name: `${spec.label} (${measurementId} · ${speciesId})`,
        symbol: `${spec.symbol}_${measurementId}_${speciesId}`,
        value,
        constant: true,
        ...(unitName ? { unit: { name: unitName } } : {}),
    };
}

function upsertParameters(doc: AnyDoc, params: Parameter[]): AnyDoc {
    if (isV2Doc(doc)) {
        const existing = doc.parameters ?? [];
        const next = [...existing];
        for (const param of params) {
            const idx = next.findIndex((p) => p.id === param.id);
            if (idx >= 0) next[idx] = param;
            else next.push(param);
        }
        return { ...doc, parameters: next };
    }
    // The internal v1 shape keys parameters by id rather than listing them.
    const existing = doc.parameters ?? {};
    const next = { ...existing };
    for (const param of params) next[param.id] = param;
    return { ...doc, parameters: next };
}

export function useSpeciesHandlers(
    omexData: AnyDoc,
    setOmexData: (updater: any) => void,
    modal: ModalManager,
    selectedMeasurementKey: string | null,
) {
    // Live-doc ref keeps the lookup/delete handlers stable across edits — see
    // the matching comment in use-author-handlers.ts.
    const docRef = useLatestRef(omexData);

    const [addSpeciesType, setAddSpeciesType] = useState<SpeciesType>("protein");

    const handleAddExistNewSpecies = useCallback(
        (type: SpeciesType, key: string) => {
            setAddSpeciesType(type);
            modal.openModal("addSpecies", {
                speciesType: type,
                measurementKey: key,
                tab: "existing",
            });
        },
        [modal],
    );

    const addExistingSpecies = useCallback(
        (formdata: any) => {
            const mkey = modal.modalData.measurementKey || selectedMeasurementKey;
            const type: SpeciesType = modal.modalData.speciesType || addSpeciesType;
            if (!mkey) return;

            // Compute the assigned-measurement count from the current (pre-update)
            // doc rather than inside the setOmexData updater, since React may
            // invoke that updater more than once (e.g. StrictMode) and a closure
            // counter mutated there would double-count.
            let assignedCount = 0;
            const omexData = docRef.current;
            if (isV2Doc(omexData)) {
                const existing = omexData.measurements ?? [];
                const targetIds = formdata.applyToAll
                    ? existing.map((m) => m.id)
                    : [mkey];
                assignedCount = existing.filter(
                    (m) =>
                        targetIds.includes(m.id) &&
                        !(m.species_data ?? []).some(
                            (d) => d.species_id === formdata.speciesData,
                        ),
                ).length;
            } else {
                const targetIds = formdata.applyToAll
                    ? Object.keys(omexData.measurements)
                    : [mkey];
                const dictKey = v1SpeciesDictKey(type);
                assignedCount = targetIds.filter((id) => {
                    const measurement = omexData.measurements[id];
                    return measurement && !measurement.species_dict[dictKey][formdata.speciesData];
                }).length;
            }

            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    const existing = prev.measurements ?? [];
                    const targetIds = formdata.applyToAll
                        ? existing.map((m) => m.id)
                        : [mkey];
                    const nextMeasurements = existing.map((m) => {
                        if (!targetIds.includes(m.id)) return m;
                        const sd = m.species_data ?? [];
                        if (sd.some((d) => d.species_id === formdata.speciesData))
                            return m;
                        const newEntry: V2MeasurementData = {
                            species_id: formdata.speciesData,
                            initial:
                                parseFloat(formdata.initialConcentration) || undefined,
                            // V2 stores a structured UnitDefinition; fall back to a
                            // name-only def if the form only carried a string.
                            data_unit:
                                formdata.concentrationUnitDef ??
                                (formdata.concentrationUnit
                                    ? { name: formdata.concentrationUnit }
                                    : undefined),
                            is_simulated: false,
                        };
                        return { ...m, species_data: [...sd, newEntry] };
                    });
                    return { ...prev, measurements: nextMeasurements };
                }

                const newMeasData = structuredClone(prev.measurements);
                const targetIds = formdata.applyToAll
                    ? Object.keys(newMeasData)
                    : [mkey];
                for (const id of targetIds) {
                    const measurement = newMeasData[id];
                    if (!measurement) continue;
                    if (type === "reactant") {
                        if (measurement.species_dict.reactants[formdata.speciesData])
                            continue;
                        measurement.species_dict.reactants[formdata.speciesData] = {
                            init_conc: parseFloat(formdata.initialConcentration) || null,
                            measurement_id: id,
                            reactant_id: formdata.speciesData,
                            replicates: [],
                            unit: formdata.concentrationUnit,
                        };
                    } else if (type === "protein") {
                        if (measurement.species_dict.proteins[formdata.speciesData])
                            continue;
                        measurement.species_dict.proteins[formdata.speciesData] = {
                            init_conc: parseFloat(formdata.initialConcentration) || null,
                            measurement_id: id,
                            protein_id: formdata.speciesData,
                            replicates: [],
                            unit: formdata.concentrationUnit,
                        };
                    }
                }
                return { ...prev, measurements: newMeasData };
            });

            if (formdata.applyToAll) {
                toast.success(
                    assignedCount > 0
                        ? `Assigned to ${assignedCount} measurement${assignedCount === 1 ? "" : "s"}.`
                        : "Already assigned to every measurement.",
                );
            }
            modal.closeModal();
        },
        [modal, addSpeciesType, selectedMeasurementKey, setOmexData, docRef],
    );

    const handleUpdateSpeciesData = useCallback(
        (
            speciesType: SpeciesType,
            measurementKey: string,
            speciesId: string,
            form: Record<string, unknown>,
        ) => {
            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    return {
                        ...prev,
                        measurements: (prev.measurements ?? []).map((m) => {
                            if (m.id !== measurementKey) return m;
                            const sd = m.species_data ?? [];
                            const idx = sd.findIndex((d) => d.species_id === speciesId);
                            const existing = idx >= 0 ? sd[idx] : undefined;
                            const unitDef =
                                (form.unitDef as V2MeasurementData["data_unit"]) ??
                                (form.unit
                                    ? { name: String(form.unit) }
                                    : existing?.data_unit);
                            const parseOptional = (v: unknown) => {
                                if (v === "" || v == null) return undefined;
                                const n = parseFloat(String(v));
                                return Number.isFinite(n) ? n : undefined;
                            };
                            const nextEntry: V2MeasurementData = {
                                ...(existing ?? { species_id: speciesId }),
                                initial: parseOptional(form.init_conc),
                                prepared: parseOptional(form.prepared),
                                data_type: (form.data_type as V2MeasurementData["data_type"]) ??
                                    existing?.data_type,
                                data_unit: unitDef,
                                is_simulated: Boolean(form.is_simulated),
                            };
                            const nextSd =
                                idx >= 0
                                    ? sd.map((d, i) => (i === idx ? nextEntry : d))
                                    : [...sd, nextEntry];
                            return { ...m, species_data: nextSd };
                        }),
                    };
                }

                const newMeasData = structuredClone(prev.measurements);
                const dictKey = v1SpeciesDictKey(speciesType);
                const speciesEntry =
                    newMeasData[measurementKey]?.species_dict?.[dictKey]?.[speciesId] as
                        | Record<string, unknown>
                        | undefined;
                if (speciesEntry) {
                    speciesEntry.unit = form.unit != null ? String(form.unit) : speciesEntry.unit;
                    speciesEntry.init_conc = parseFloat(String(form.init_conc)) || null;
                    if (form.prepared !== "" && form.prepared != null) {
                        speciesEntry.prepared = parseFloat(String(form.prepared));
                    }
                    if (form.data_type) speciesEntry.data_type = form.data_type;
                    speciesEntry.is_simulated = Boolean(form.is_simulated);
                }
                return { ...prev, measurements: newMeasData };
            });
        },
        [setOmexData],
    );

    /**
     * Records a calculated area as its own `peakarea` MeasurementData on the
     * measurement, alongside the series it was derived from.
     *
     * This previously wrote the area into the source species' `prepared` field
     * and overwrote its `data_unit`. That was wrong twice over: `prepared` is
     * the prepared concentration of a species, not an integral of its signal
     * (so an absorbance-time curve's area landed in a field the rest of the app
     * reads as a concentration), and rewriting `data_unit` relabelled the
     * *original* time-series with the area's unit — AU·s on data still recorded
     * in AU. Both corrupted the source data to store a derived value.
     *
     * EnzymeML already has somewhere correct to put this: `peakarea` is a
     * `DataType`, so the area belongs in a MeasurementData of its own — added
     * (like a derived series) to the source measurement's `species_data` on v2,
     * or as an extra replicate on v1. A re-run replaces that rather than
     * appending a second, so recalculating with different bounds or a different
     * method doesn't accumulate duplicates.
     *
     * Known limitation: EnzymeML gives MeasurementData nowhere to record *which
     * window* was integrated, so the bounds live only in the toast and the
     * returned result. Two areas over different windows of the same curve are
     * indistinguishable once written.
     */
    const handleApplyPeakAnalysis = useCallback(
        (measurementKey: string, speciesId: string, result: PeakAnalysisApplyResult) => {
            const value = result.convertedValue ?? result.area;
            const unitLabel = result.convertedUnit ?? result.unit;

            // Checked up front against the live document rather than by setting
            // a flag inside the updater below: an updater is a pure function
            // React may defer, re-run, or call twice, so nothing outside it can
            // depend on it having run.
            const doc = docRef.current;
            const hasTarget = isV2Doc(doc)
                ? (doc.measurements ?? []).some(
                      (m) =>
                          m.id === measurementKey &&
                          (m.species_data ?? []).some((d) => d.species_id === speciesId),
                  )
                : (["proteins", "reactants"] as const).some((bucket) =>
                      Boolean(
                          doc.measurements?.[measurementKey]?.species_dict?.[bucket]?.[
                              speciesId
                          ],
                      ),
                  );

            if (!hasTarget) {
                toast.error(
                    `Could not record the area — ${speciesId} has no data on this measurement.`,
                );
                return;
            }

            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    const source = (prev.measurements ?? []).find(
                        (m) => m.id === measurementKey,
                    );
                    const sourceEntry = (source?.species_data ?? []).find(
                        (d) => d.species_id === speciesId,
                    );
                    return upsertSpeciesDataV2(prev, measurementKey, {
                        species_id: speciesId,
                        data_type: "peakarea",
                        // A single scalar, not a series. `time` carries the
                        // window's end so data/time stay the same length
                        // (EnzymeML pairs them elementwise).
                        data: [value],
                        time: [result.domainEnd],
                        data_unit: { name: unitLabel },
                        time_unit: sourceEntry?.time_unit,
                        is_simulated: false,
                    });
                }

                // v1 has no species_data array; its equivalent unit is a
                // replicate on the species, which carries its own data_type.
                const newMeasData = structuredClone(prev.measurements);
                const measurement = newMeasData[measurementKey];
                if (!measurement?.species_dict) return prev;

                for (const bucket of ["proteins", "reactants"] as const) {
                    const entry = measurement.species_dict[bucket]?.[speciesId] as
                        | Record<string, unknown>
                        | undefined;
                    if (!entry) continue;
                    const reps = (entry.replicates as Array<Record<string, unknown>>) ?? [];
                    const areaReplicate: Record<string, unknown> = {
                        id: `${speciesId}_peakarea`,
                        species_id: speciesId,
                        data_type: "peakarea",
                        data: [value],
                        time: [result.domainEnd],
                        data_unit: unitLabel,
                        time_unit: reps[0]?.time_unit,
                        is_calculated: true,
                    };
                    const existingIdx = reps.findIndex(
                        (r) => r.data_type === "peakarea",
                    );
                    if (existingIdx >= 0) reps[existingIdx] = areaReplicate;
                    else reps.push(areaReplicate);
                    entry.replicates = reps;
                }
                return { ...prev, measurements: newMeasData };
            });

            const range = result.windowed
                ? ` over ${result.domainStart.toPrecision(4)}–${result.domainEnd.toPrecision(4)}`
                : "";
            toast.success(
                `Area recorded for ${speciesId}: ${value.toPrecision(4)} ${unitLabel}${range}`,
            );
        },
        [setOmexData, docRef],
    );

    /**
     * Adds a Beer-Lambert–derived series alongside the one it came from,
     * leaving the source series untouched — for the selected measurement, or
     * for every measurement carrying that species and data type.
     *
     * A batch re-derives from each measurement's own source series rather than
     * copying converted values, which is the whole point: the wells of a plate
     * hold different absorbances, and the same ε and ℓ applied to each is what
     * "convert them all" means.
     *
     * The derived series goes beside its source: another MeasurementData on the
     * same v2 measurement (see `upsertSpeciesDataV2`), or an extra replicate on
     * the species for v1. Re-deriving replaces the previous result rather than
     * appending another, so adjusting ε and running again doesn't leave a trail
     * of stale series behind.
     *
     * ε and the path length are recorded as EnzymeML Parameters named and
     * symbolled for this (measurement, species) pair — see
     * `buildLinkedParameter` for why Parameter is the only schema-legal home
     * for them.
     */
    const handleDeriveSpeciesSeries = useCallback(
        (measurementKey: string, result: DeriveSeriesResult) => {
            const {
                sourceSpeciesId,
                sourceDataType,
                direction,
                extinctionCoefficient,
                pathLength,
                epsilonUnit,
                targetDataType,
                targetUnit,
                applyToAll,
            } = result;

            const convert = (values: number[]) =>
                MetricConverter.beerLambert(values, {
                    extinctionCoefficient,
                    pathLength,
                    direction,
                });

            // Validated once, here, rather than counted per measurement inside
            // the updater below: ε and ℓ are the same for every target, so
            // either all convert or none do — and a counter mutated inside a
            // functional updater is unreliable, since React may defer it or run
            // it twice.
            try {
                convert([1]);
            } catch (e) {
                toast.error(
                    e instanceof Error ? e.message : "Beer-Lambert conversion failed.",
                );
                return;
            }

            const doc = docRef.current;

            // Which measurements to touch. In batch mode every measurement that
            // actually carries this species *with this data type* — a plate has
            // wells that were never read for this species, and inventing a
            // derived series for them would be fabricating data.
            const v2Targets = isV2Doc(doc)
                ? (doc.measurements ?? [])
                      .filter(
                          (m) =>
                              (applyToAll || m.id === measurementKey) &&
                              (m.species_data ?? []).some(
                                  (d) =>
                                      d.species_id === sourceSpeciesId &&
                                      d.data_type === sourceDataType &&
                                      Array.isArray(d.data) &&
                                      d.data.length > 0,
                              ),
                      )
                      .map((m) => m.id)
                : [];

            const v1Targets = !isV2Doc(doc)
                ? Object.entries(doc.measurements ?? {})
                      .filter(([id, m]) => {
                          if (!applyToAll && id !== measurementKey) return false;
                          const dict = (
                              m as {
                                  species_dict?: Record<
                                      string,
                                      Record<
                                          string,
                                          { replicates?: Array<Record<string, unknown>> }
                                      >
                                  >;
                              }
                          )?.species_dict;
                          return (["proteins", "reactants"] as const).some((bucket) =>
                              (dict?.[bucket]?.[sourceSpeciesId]?.replicates ?? []).some(
                                  (r) =>
                                      r.data_type === sourceDataType &&
                                      Array.isArray(r.data) &&
                                      (r.data as number[]).length > 0,
                              ),
                          );
                      })
                      .map(([id]) => id)
                : [];

            const targetCount = isV2Doc(doc) ? v2Targets.length : v1Targets.length;
            if (targetCount === 0) {
                toast.error(
                    `Could not add the series — no measurement carries ${sourceSpeciesId} as ${sourceDataType}.`,
                );
                return;
            }

            // ε is a property of the substance, not of any one run, so a batch
            // records one pair of constants for the species rather than an
            // identical pair per measurement — 96 wells would otherwise add 192
            // parameters saying the same thing.
            const paramScope = applyToAll ? "all" : measurementKey;
            const linkedParameters = [
                buildLinkedParameter(
                    "epsilon",
                    paramScope,
                    sourceSpeciesId,
                    extinctionCoefficient,
                    // For concentration → absorbance the target is AU, so
                    // "1/(AU·cm)" was recorded; the popover now states the unit.
                    epsilonUnit ?? `1/(${targetUnit}·cm)`,
                ),
                buildLinkedParameter("path_length", paramScope, sourceSpeciesId, pathLength, "cm"),
            ];

            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    let next: EnzymeMLV2Document = prev;
                    for (const id of v2Targets) {
                        const measurement = (next.measurements ?? []).find(
                            (m) => m.id === id,
                        );
                        const source = (measurement?.species_data ?? []).find(
                            (d) =>
                                d.species_id === sourceSpeciesId &&
                                d.data_type === sourceDataType,
                        );
                        if (!source?.data?.length) continue;
                        next = upsertSpeciesDataV2(next, id, {
                            species_id: sourceSpeciesId,
                            data_type: targetDataType,
                            data: convert(source.data),
                            time: source.time,
                            data_unit: { name: targetUnit },
                            time_unit: source.time_unit,
                            // Calculated from measured data, not simulated from
                            // a model — `is_simulated` would claim the wrong
                            // provenance.
                            is_simulated: false,
                        });
                    }
                    return upsertParameters(next, linkedParameters);
                }

                const newMeasData = structuredClone(prev.measurements);
                for (const id of v1Targets) {
                    const measurement = newMeasData[id];
                    if (!measurement?.species_dict) continue;
                    for (const bucket of ["proteins", "reactants"] as const) {
                        const entry = measurement.species_dict[bucket]?.[
                            sourceSpeciesId
                        ] as Record<string, unknown> | undefined;
                        if (!entry) continue;
                        const reps =
                            (entry.replicates as Array<Record<string, unknown>>) ?? [];
                        const source = reps.find(
                            (r) =>
                                r.data_type === sourceDataType &&
                                Array.isArray(r.data) &&
                                (r.data as number[]).length > 0,
                        );
                        if (!source) continue;
                        const derivedReplicate: Record<string, unknown> = {
                            id: `${sourceSpeciesId}_${targetDataType}`,
                            species_id: sourceSpeciesId,
                            data_type: targetDataType,
                            data: convert(source.data as number[]),
                            time: source.time,
                            data_unit: targetUnit,
                            time_unit: source.time_unit,
                            is_calculated: true,
                        };
                        const existingIdx = reps.findIndex(
                            (r) => r.data_type === targetDataType,
                        );
                        if (existingIdx >= 0) reps[existingIdx] = derivedReplicate;
                        else reps.push(derivedReplicate);
                        entry.replicates = reps;
                    }
                }
                return upsertParameters(
                    { ...prev, measurements: newMeasData },
                    linkedParameters,
                );
            });

            const scope =
                targetCount === 1
                    ? `for ${sourceSpeciesId}`
                    : `for ${sourceSpeciesId} across ${targetCount} measurements`;
            toast.success(
                `Added ${targetDataType} series ${scope} (${targetUnit}); ε and ℓ saved as parameters.`,
            );
        },
        [setOmexData, docRef],
    );

    const handleSaveAnalysisParameter = useCallback(
        (measurementKey: string, result: AnalysisParameterResult) => {
            const { speciesId, kind, label, value, unit, at } = result;
            const slug =
                label
                    .toLowerCase()
                    .replace(/[^a-z0-9]+/g, "_")
                    .replace(/^_+|_+$/g, "") || kind;
            const where =
                "point" in at
                    ? `at ${at.point.toPrecision(4)}`
                    : `over ${at.start.toPrecision(4)}–${at.end.toPrecision(4)}`;

            setOmexData((prev: AnyDoc) =>
                upsertParameters(prev, [
                    {
                        id: `${kind}_${measurementKey}_${speciesId}_${slug}`,
                        name: `${label} (${measurementKey} · ${speciesId}, ${where})`,
                        symbol: `${kind === "area" ? "A" : "v"}_${speciesId}_${slug}`,
                        value,
                        constant: true,
                        ...(unit ? { unit: { name: unit } } : {}),
                    },
                ]),
            );

            toast.success(
                `Saved "${label}" = ${value.toPrecision(4)}${unit ? ` ${unit}` : ""} as a parameter.`,
            );
        },
        [setOmexData],
    );

    const handleDeleteReplicate = useCallback(
        (mkey: string, skey: string, replicate_id: string) => {
            setOmexData((prev: AnyDoc) => {
                if (isV2Doc(prev)) {
                    // V2 measurements store data inline (no replicate ids); nothing
                    // to remove on a per-replicate basis. Treat as a no-op.
                    return prev;
                }
                const newMeasData = structuredClone(prev.measurements);
                const speciesType = skey[0] === "p" ? "proteins" : "reactants";
                newMeasData[mkey].species_dict[speciesType][skey].replicates =
                    newMeasData[mkey].species_dict[speciesType][skey].replicates.filter(
                        (r: any) => r.id !== replicate_id,
                    );
                return { ...prev, measurements: newMeasData };
            });
        },
        [setOmexData],
    );

    const handleDeleteSpeciesModal = useCallback(
        (type: SpeciesType, mkey: string, skey: string) => {
            const omexData = docRef.current;
            let found = false;
            const messages: string[] = [];
            let title: string;

            const lookupName = (): string | undefined => {
                if (isV2Doc(omexData)) {
                    if (type === "protein")
                        return (omexData.proteins ?? []).find((p) => p.id === skey)
                            ?.name;
                    if (type === "complex")
                        return (omexData.complexes ?? []).find((c) => c.id === skey)
                            ?.name;
                    return (omexData.small_molecules ?? []).find((s) => s.id === skey)
                        ?.name;
                }
                if (type === "protein") return omexData.proteins?.[skey]?.name;
                if (type === "reactant") return omexData.reactants?.[skey]?.name;
                return omexData.small_molecules?.[skey]?.name;
            };
            const speciesName = lookupName();

            if (isV2Doc(omexData)) {
                (omexData.measurements ?? []).forEach((m) => {
                    if (m.species_data?.some((sd) => sd.species_id === skey)) {
                        found = true;
                        messages.push(`Measurement ${m.id} contains ${speciesName}.`);
                        title = `Deleting this species will also delete its data! Would you like to delete this species from all measurements or only ${m.id} ${m.name}?`;
                    }
                });
            } else {
                const speciesKey = v1SpeciesDictKey(type);
                Object.entries(omexData.measurements).forEach(
                    ([elemKey, elemVal]: [string, any]) => {
                        if (elemVal.species_dict?.[speciesKey]?.[skey]) {
                            found = true;
                            messages.push(
                                `Measurement ${elemKey} contains ${speciesName}.`,
                            );
                            title = `Deleting this species will also delete its replicates! Would you like to delete this species from all measurements or only ${elemKey} ${omexData.measurements[elemKey].name}?`;
                        }
                    },
                );
            }
            if (!found) {
                title = `Deleting this species will also delete its replicates! Are you sure?`;
            }

            modal.openModal("deleteSpecies", {
                speciesMeta: [type, mkey, skey],
                title: title!,
                message: messages,
            });
        },
        [docRef, modal],
    );

    const handleDeleteSpecieMeas = useCallback(() => {
        const speciesMeta = modal.modalData.speciesMeta;
        if (!speciesMeta) return;
        const [type, mkey, skey] = speciesMeta as [SpeciesType, string, string];

        setOmexData((prev: AnyDoc) => {
            if (isV2Doc(prev)) {
                const nextMeasurements = (prev.measurements ?? []).map((m) =>
                    m.id !== mkey
                        ? m
                        : {
                              ...m,
                              species_data: (m.species_data ?? []).filter(
                                  (sd) => sd.species_id !== skey,
                              ),
                          },
                );
                return { ...prev, measurements: nextMeasurements };
            }
            const newMeasData = structuredClone(prev.measurements);
            const speciesType = v1SpeciesDictKey(type);
            delete newMeasData[mkey].species_dict[speciesType][skey];
            return { ...prev, measurements: newMeasData };
        });
        modal.closeModal();
    }, [modal, setOmexData]);

    const handleDeleteSpecieAll = useCallback(() => {
        const speciesMeta = modal.modalData.speciesMeta;
        if (!speciesMeta) return;

        const [speciesType, , skey] = speciesMeta as [SpeciesType, string, string];

        const links = findSpeciesLinks(docRef.current, skey);
        if (links.blockers.length > 0) {
            modal.openModal("warning", {
                title: `Unable to delete species ${skey} because it is still linked to other objects.`,
                message: [
                    ...links.blockers,
                    "Please remove the above occurences before deleting the species globally.",
                ],
            });
            return;
        }

        setOmexData((prev: AnyDoc) => {
            if (isV2Doc(prev)) {
                const collKey = v2TypeKey(speciesType);
                const existing = (prev[collKey] ?? []) as Array<
                    V2Protein | V2SmallMolecule | V2Complex
                >;
                const nextMeasurements = (prev.measurements ?? []).map((m) => ({
                    ...m,
                    species_data: (m.species_data ?? []).filter(
                        (sd) => sd.species_id !== skey,
                    ),
                }));
                return {
                    ...prev,
                    [collKey]: existing.filter((s) => s.id !== skey),
                    measurements: nextMeasurements,
                };
            }
            const newMeasData = structuredClone(prev.measurements);
            const dictKey = v1SpeciesDictKey(speciesType);
            const topKey =
                speciesType === "protein"
                    ? "proteins"
                    : speciesType === "reactant"
                      ? "reactants"
                      : "small_molecules";

            Object.keys(newMeasData).forEach((mkey) => {
                if (newMeasData[mkey].species_dict?.[dictKey]?.[skey]) {
                    delete newMeasData[mkey].species_dict[dictKey][skey];
                }
            });

            const { [skey]: _, ...restSpecies } =
                ((prev as any)[topKey] as Record<string, any>) ?? {};
            return { ...prev, measurements: newMeasData, [topKey]: restSpecies };
        });
        modal.closeModal();
    }, [modal, docRef, setOmexData]);

    const handleConvertUnits = useCallback(
        (
            measurementKeys: string[],
            fromUnit: string,
            toUnit: string,
        ) => {
            if (!fromUnit || !toUnit || fromUnit === toUnit) return;

            try {
                const convFactor = MetricConverter.convert(1, fromUnit, toUnit);
                if (!Number.isFinite(convFactor) || convFactor === 1) return;

                setOmexData((prev: AnyDoc) => {
                    if (isV2Doc(prev)) {
                        return {
                            ...prev,
                            measurements: (prev.measurements ?? []).map((m) => {
                                if (!measurementKeys.includes(m.id)) return m;

                                const nextSpeciesData = (m.species_data ?? []).map(
                                    (sd) => {
                                        const unitName =
                                            typeof sd.data_unit === "object"
                                                ? (sd.data_unit as any).name
                                                : sd.data_unit;

                                        if (unitName !== fromUnit) return sd;

                                        const convertedData = Array.isArray(sd.data)
                                            ? sd.data.map((v) =>
                                                  typeof v === "number"
                                                      ? v * convFactor
                                                      : v,
                                              )
                                            : sd.data;

                                        return {
                                            ...sd,
                                            data: convertedData,
                                            data_unit:
                                                typeof sd.data_unit === "object"
                                                    ? { ...sd.data_unit, name: toUnit }
                                                    : { name: toUnit },
                                        };
                                    },
                                );

                                return { ...m, species_data: nextSpeciesData };
                            }),
                        };
                    }

                    const newMeasData = structuredClone(prev.measurements);
                    measurementKeys.forEach((mkey) => {
                        const measurement = newMeasData[mkey];
                        if (!measurement?.species_dict) return;

                        for (const bucket of ["proteins", "reactants"] as const) {
                            const species = measurement.species_dict[bucket] as
                                | Record<string, any>
                                | undefined;
                            if (!species) continue;

                            Object.values(species).forEach((entry: any) => {
                                if (typeof entry !== "object" || entry.unit !== fromUnit)
                                    return;

                                entry.unit = toUnit;
                                const reps = (entry.replicates as Array<any>) ?? [];
                                reps.forEach((rep) => {
                                    if (rep.data_unit === fromUnit) {
                                        rep.data_unit = toUnit;
                                    }
                                    if (Array.isArray(rep.data)) {
                                        rep.data = rep.data.map((v: number) =>
                                            typeof v === "number" ? v * convFactor : v,
                                        );
                                    }
                                });
                            });
                        }
                    });

                    return { ...prev, measurements: newMeasData };
                });

                const measurementCount = measurementKeys.length;
                toast.success(
                    `Converted ${measurementCount} measurement${measurementCount > 1 ? "s" : ""} from ${fromUnit} to ${toUnit}`,
                );
            } catch (error) {
                toast.error(
                    `Unit conversion failed: ${error instanceof Error ? error.message : "Unknown error"}`,
                );
            }
        },
        [setOmexData],
    );

    return {
        addSpeciesType,
        handleAddExistNewSpecies,
        addExistingSpecies,
        handleUpdateSpeciesData,
        handleApplyPeakAnalysis,
        handleDeriveSpeciesSeries,
        handleSaveAnalysisParameter,
        handleConvertUnits,
        handleDeleteReplicate,
        handleDeleteSpeciesModal,
        handleDeleteSpecieMeas,
        handleDeleteSpecieAll,
    };
}
