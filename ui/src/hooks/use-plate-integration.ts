// src/hooks/use-plate-integration.ts
// Plate data integration logic extracted from Canvas.tsx (lines 1286-1900).
//
// v1/v2 branch: v1 measurements hold replicates (species_dict[...][skey].replicates),
// so several selected wells each become a new replicate under one species entry.
// v2 measurements have no replicate concept — species_data holds exactly one
// data/time pair per species — so importing plate data for v2 can only ever
// write ONE well per targeted measurement. Selecting several wells for v2 is
// only valid together with "apply to all measurements" (one well per
// measurement, in order); otherwise the user is asked to select a single well.
import { useCallback, useState } from "react";
import { toast } from "sonner";
import type { ModalManager } from "./use-modal-manager";
import type {
    EnzymeMLDocument,
    EnzymeMLV2Document,
    V2Measurement,
    V2MeasurementData,
} from "@/types/enzymeml";
import {
    convertConcentrationArray,
    convertTimeToSeconds,
    convertTimeToMinutes,
    checkArrayLengths,
    getNextId,
} from "@/utils/enzymeml-utils";
import { unifiedToLegacyPlateData } from "@/utils/spectrometer-adapt";
import type { UnifiedPlateReaderOutput } from "@/types/spectrometer";

type AnyDoc = EnzymeMLDocument | EnzymeMLV2Document;

// Replaces the untyped `[type, speciesName, mkey, skey, batchMode]` tuple
// that used to flow from onOpenPlateModal through to PlateModal/ModalRegistry
// as `any[]` — positional access on that tuple (rep[0], rep[4], ...) had no
// compile-time link between the write side and the several read sides, so a
// reordering in one place wouldn't have surfaced as a type error anywhere else.
export interface AddReplicateRequest {
    type: string;
    speciesName: string | undefined;
    measurementKey: string;
    speciesKey: string;
    batchMode: boolean;
}

export const EMPTY_REPLICATE_REQUEST: AddReplicateRequest = {
    type: "",
    speciesName: undefined,
    measurementKey: "",
    speciesKey: "",
    batchMode: false,
};

function isV2Doc(doc: AnyDoc): doc is EnzymeMLV2Document {
    return Array.isArray((doc as EnzymeMLV2Document).vessels);
}

// v2 equivalent of enzymeml-utils' checkArrayLengths — v2 has at most one
// existing data array per species (no replicate list to iterate).
function checkV2ArrayLength(
    existingData: number[] | undefined,
    newLength: number,
): { existing_length: number; new_length: number } | null {
    if (!existingData || existingData.length === 0) return null;
    if (existingData.length === newLength) return null;
    return { existing_length: existingData.length, new_length: newLength };
}

function findV2Species(
    measurement: V2Measurement | undefined,
    skey: string,
): V2MeasurementData | undefined {
    return (measurement?.species_data ?? []).find((sd) => sd.species_id === skey);
}

function getNextMeasurementIdV2(items: V2Measurement[]): string {
    let max = 0;
    items.forEach((m) => {
        const num = parseInt(m.id.substring(1));
        if (!isNaN(num) && num > max) max = num;
    });
    return `m${max + 1}`;
}

// Shape of the payload WarningModal's onConfirm hands back (see
// WarningModal.tsx's local ConfirmPayload) — declared locally since that
// type isn't exported.
interface WellMismatchDetail {
    well: string;
    mismatches?: Array<{ replicate_id: string; existing_length: number; new_length: number }>;
    expectedValue?: number;
    actualValue?: number;
}

interface PlateIntegrationTempData {
    selected_file_name: string;
    plateData: {
        data: Record<string, { Absorbance?: (number | null)[]; Time?: (number | null)[] }>;
        spec: string;
    };
    selected_wells: string[];
    mkey: string;
    skey: string;
    speciesType: "proteins" | "reactants";
    existingTimeUnit: string;
    plateTimeUnit: string;
    existingConcentrationUnit: string;
    lengthMismatchDetails: WellMismatchDetail[];
    initialConcMismatchDetails: WellMismatchDetail[];
    batchMode: boolean;
}

interface PlateIntegrationConfirmPayload {
    selectedOptions: Record<string, string | boolean | number>;
    applyToAll: boolean;
    tempData: PlateIntegrationTempData;
}

export function usePlateIntegration(
    omexData: AnyDoc,
    setOmexData: (updater: any) => void,
    modal: ModalManager,
) {
    const [onAddReplicate, setOnAddPlateReplicate] = useState<AddReplicateRequest>(
        EMPTY_REPLICATE_REQUEST,
    );
    const [tempPlateData, setTempPlateData] = useState<any>(null);

    const onOpenPlateModal = useCallback(
        (type: string, mkey: string, skey: string, batchMode = false) => {
            const isProtein = type === "Protein";
            let speciesName: string | undefined;
            if (isV2Doc(omexData)) {
                speciesName = isProtein
                    ? (omexData.proteins ?? []).find((p) => p.id === skey)?.name
                    : (omexData.small_molecules ?? []).find((s) => s.id === skey)?.name;
            } else {
                speciesName = isProtein
                    ? omexData.proteins[skey]?.name
                    : omexData.reactants[skey]?.name;
            }
            setOnAddPlateReplicate({
                type,
                speciesName,
                measurementKey: mkey,
                speciesKey: skey,
                batchMode,
            });
            modal.openModal("plate", {});
        },
        [omexData, modal],
    );

    const checkReplicateQuantitativeUnitConsistencyForMeasurement = (m_data: any) => {
        const protein_reps = m_data.species_dict.proteins;
        const reac_reps = m_data.species_dict.reactants;
        const protein_units: string[] = [];
        const reac_units: string[] = [];

        Object.entries(protein_reps).forEach(([, value]: [string, any]) => {
            value.replicates.forEach((rep_value: any) => {
                if (!protein_units.includes(rep_value.data_unit)) {
                    protein_units.push(rep_value.data_unit);
                }
            });
        });
        Object.entries(reac_reps).forEach(([, value]: [string, any]) => {
            value.replicates.forEach((rep_value: any) => {
                if (!reac_units.includes(rep_value.data_unit)) {
                    reac_units.push(rep_value.data_unit);
                }
            });
        });

        return { proteins: protein_units, reactants: reac_units };
    };

    const handlePlateIntegration = useCallback(
        async (
            selected_wells: string[],
            selected_file: string,
            selected_file_name: string,
            groupIndex = 0,
        ) => {
            const skey = onAddReplicate.speciesKey;
            const mkey = onAddReplicate.measurementKey;
            const batchMode = onAddReplicate.batchMode;
            const messages: string[] = [];
            const modalOptions: any[] = [];
            let hasLengthMismatch = false;
            let hasInitialConcMismatch = false;

            const v2 = isV2Doc(omexData);
            const speciesType = skey[0] === "p" ? "proteins" : "reactants";

            try {
                // Read the structured plate export (v1/v2) and adapt it to the
                // legacy { data, spec, timeUnit } shape this flow was built on.
                // The old /files/getplatedata endpoint is no longer used.
                const response = await fetch(
                    `/api/files/spectrometer/${selected_file}`,
                    {
                        method: "GET",
                        headers: { "Content-Type": "application/json" },
                        credentials: "same-origin",
                    },
                );

                if (!response.ok) {
                    throw new Error(`HTTP error! Status: ${response.status}`);
                }

                const structured =
                    (await response.json()) as UnifiedPlateReaderOutput;
                // eslint-disable-next-line @typescript-eslint/no-explicit-any
                const data: any = unifiedToLegacyPlateData(structured, groupIndex);

                let lightPathLength: number | null;
                let extinctionCoefficient: number | null;
                let molecular_mass: number | null;
                let existingTimeUnit: string;
                let existingConcentrationUnit: string;

                if (batchMode) {
                    // No target measurement exists yet — each selected well will
                    // become its own new measurement, so there's nothing "existing"
                    // to compare against or inherit units from.
                    lightPathLength = null;
                    extinctionCoefficient = null;
                    molecular_mass = null;
                    existingTimeUnit = data.timeUnit;
                    existingConcentrationUnit = "dimensionless";
                } else if (v2) {
                    const measurement = (omexData.measurements ?? []).find(
                        (m) => m.id === mkey,
                    );
                    const speciesEntry = findV2Species(measurement, skey);
                    const speciesDef =
                        skey[0] === "p"
                            ? (omexData.proteins ?? []).find((p) => p.id === skey)
                            : (omexData.small_molecules ?? []).find((s) => s.id === skey);

                    lightPathLength = null;
                    extinctionCoefficient = null;
                    molecular_mass = null;
                    void speciesDef;
                    existingTimeUnit =
                        (typeof speciesEntry?.time_unit === "string"
                            ? speciesEntry.time_unit
                            : speciesEntry?.time_unit?.name) || "s";
                    existingConcentrationUnit =
                        (typeof speciesEntry?.data_unit === "string"
                            ? speciesEntry.data_unit
                            : speciesEntry?.data_unit?.name) || "species_na";
                } else {
                    const measurements = omexData.measurements;
                    const proteinData = omexData.proteins;
                    const reactantData = omexData.reactants;

                    lightPathLength =
                        measurements[mkey].species_dict[speciesType][skey].lightPathLength ||
                        (skey[0] === "p"
                            ? proteinData[skey].lightPathLength
                            : reactantData[skey].lightPathLength) ||
                        null;
                    extinctionCoefficient =
                        measurements[mkey].species_dict[speciesType][skey]
                            .extinctionCoefficient ||
                        (skey[0] === "p"
                            ? proteinData[skey].extinctionCoefficient
                            : reactantData[skey].extinctionCoefficient) ||
                        null;
                    molecular_mass =
                        (skey[0] === "p"
                            ? proteinData[skey].molecular_mass
                            : reactantData[skey].molecular_mass) ?? null;
                    existingTimeUnit = measurements[mkey].global_time_unit || "s";
                    const speciesDict = measurements[mkey].species_dict;
                    existingConcentrationUnit =
                        speciesDict[speciesType][skey]?.unit || "species_na";
                }

                const plateTimeUnit = data.timeUnit;
                const timeUnitsDiffer = !batchMode && plateTimeUnit !== existingTimeUnit;

                if (batchMode) {
                    messages.push(
                        `Creating ${selected_wells.length} new measurement${selected_wells.length === 1 ? "" : "s"} — one per selected well.`,
                    );
                } else if (timeUnitsDiffer) {
                    messages.push(
                        "Time unit discrepancy detected between plate data and existing measurement.",
                    );
                    modalOptions.push({
                        id: "timeUnitConversion",
                        label: "Time Unit Conversion",
                        type: "select",
                        defaultValue: "convertToSeconds",
                        choices: [
                            {
                                value: "convertToSeconds",
                                label: "Convert all time-series of this measurement to seconds, including new additions",
                            },
                            {
                                value: "convertToMinutes",
                                label: "Convert all time-series of this measurement to minutes, including new additions",
                            },
                        ],
                        description: "Select how to handle the time unit discrepancy",
                    });
                } else {
                    messages.push(
                        `Time unit consistency verified (${existingTimeUnit}). No conversion required.`,
                    );
                }

                if (batchMode || existingConcentrationUnit !== "dimensionless") {
                    if (!batchMode) {
                        messages.push(
                            `The existing data specifies a standard quantitative unit (${existingConcentrationUnit}) inconsistent with new absorbance data (dimensionless).`,
                        );
                    }

                    const choices = [
                        ...(batchMode
                            ? []
                            : [
                                  {
                                      value: "keepExisting",
                                      label: `Use pre-existing global unit(s) (${existingConcentrationUnit}) (no conversion)`,
                                  },
                              ]),
                        {
                            value: "useAbsorbance",
                            label: "Define new data as absorbance (dimensionless) (may result in inconsistent units)",
                        },
                        {
                            value: "convertAllSpeciesToMolarConcentration",
                            label: `Convert to Molar (mole / l) concentration using the Beer-Lambert Law`,
                        },
                        {
                            value: "convertAllSpeciesToMolarConcentrationWithMolMass",
                            label: `Convert to Molar (mole / l) concentration using the Beer-Lambert Law with provision for mass/volume units.`,
                        },
                    ];

                    modalOptions.push({
                        id: "concentrationUnitHandling",
                        label: "Concentration Unit Handling",
                        type: "select",
                        defaultValue: "useAbsorbance",
                        choices: choices,
                        description: batchMode
                            ? "Select how to interpret the new plate data"
                            : "Select how to handle the inconsistent measurement units",
                    });
                }

                const lengthMismatchDetails: any[] = [];
                const initialConcMismatchDetails: any[] = [];

                for (const well of batchMode ? [] : selected_wells) {
                    if (!data.data[well]) continue;

                    const wellData = data.data[well];
                    const data_array = wellData.Absorbance || [];

                    const parsed_data: number[] = [];
                    for (let i = 0; i < data_array.length; i++) {
                        if (data_array[i] !== null) {
                            parsed_data.push(parseFloat(data_array[i]));
                        }
                    }

                    if (v2) {
                        const measurement = (omexData.measurements ?? []).find(
                            (m) => m.id === mkey,
                        );
                        const speciesEntry = findV2Species(measurement, skey);
                        const mismatch = checkV2ArrayLength(
                            speciesEntry?.data,
                            parsed_data.length,
                        );
                        if (mismatch) {
                            hasLengthMismatch = true;
                            lengthMismatchDetails.push({
                                well,
                                mismatches: [
                                    { ...mismatch, replicate_id: `${skey}_data` },
                                ],
                            });
                        }
                        if (parsed_data[0] !== speciesEntry?.initial) {
                            hasInitialConcMismatch = true;
                            initialConcMismatchDetails.push({
                                well,
                                expectedValue: speciesEntry?.initial,
                                actualValue: parsed_data[0],
                            });
                        }
                    } else {
                        const check = checkArrayLengths(omexData, mkey, parsed_data);
                        if (check.length > 0) {
                            hasLengthMismatch = true;
                            lengthMismatchDetails.push({
                                well,
                                mismatches: check,
                            });
                        }

                        const species =
                            omexData.measurements[mkey].species_dict[speciesType][skey];
                        if (parsed_data[0] !== species.init_conc) {
                            hasInitialConcMismatch = true;
                            initialConcMismatchDetails.push({
                                well,
                                expectedValue: species.init_conc,
                                actualValue: parsed_data[0],
                            });
                        }
                    }
                }

                if (hasLengthMismatch) {
                    messages.push(
                        "Data length inconsistency detected between new plate data and existing measurement data.",
                    );
                    lengthMismatchDetails.forEach((detail: any) => {
                        detail.mismatches.forEach((mismatch: any) => {
                            messages.push(
                                `Well ${detail.well}: Data length (${mismatch.new_length}) conflicts with existing replicate ${mismatch.replicate_id} length (${mismatch.existing_length})`,
                            );
                        });
                    });
                    modalOptions.push({
                        id: "lengthMismatchHandling",
                        label: "Length Mismatch Handling",
                        type: "select",
                        defaultValue: "overrideExisting",
                        choices: [
                            {
                                value: "overrideExisting",
                                label: v2
                                    ? "Replace the existing data series with the new one"
                                    : "Merge existing time markers with new data (non-contiguous results)",
                            },
                            {
                                value: "skipMismatched",
                                label: "Skip mismatched wells",
                            },
                        ],
                        description: "Select how to handle data length inconsistencies",
                    });
                }

                if (hasInitialConcMismatch) {
                    messages.push(
                        "Initial concentration inconsistencies detected between plate data and species definition.",
                    );
                    initialConcMismatchDetails.forEach((detail: any) => {
                        messages.push(
                            `Well ${detail.well}: First data point (${detail.actualValue}) differs from defined initial concentration (${detail.expectedValue})`,
                        );
                    });
                    modalOptions.push({
                        id: "initialConcHandling",
                        label: "Initial Concentration Handling",
                        type: "select",
                        defaultValue: "useDefinition",
                        choices: [
                            {
                                value: "useDefinition",
                                label: "Keep existing definition",
                            },
                            {
                                value: "useFirstPoint",
                                label: "Update to match first data point",
                            },
                        ],
                        description:
                            "Select how to handle initial concentration discrepancies",
                    });
                }
                modalOptions.push({
                    id: "lightPathLength",
                    defaultValue: lightPathLength,
                });
                modalOptions.push({
                    id: "extinctionCoefficient",
                    defaultValue: extinctionCoefficient,
                });
                modalOptions.push({
                    id: "molecular_mass",
                    defaultValue: molecular_mass,
                });
                modalOptions.push({
                    id: "normalizeData",
                    label: "Data Normalization",
                    type: "checkbox",
                    defaultValue: false,
                    description:
                        "Normalize absorbance values relative to initial reading",
                });

                const measurementCount = v2
                    ? (omexData.measurements ?? []).length
                    : Object.keys(omexData.measurements).length;

                if (!batchMode && v2 && selected_wells.length > 1 && measurementCount < 2) {
                    toast.error(
                        "A v2 measurement holds one data series per species — select a " +
                            "single well, or add more measurements to map one well to each.",
                    );
                    return;
                }

                const tempData = {
                    selected_file_name,
                    plateData: data,
                    selected_wells,
                    mkey,
                    skey,
                    speciesType,
                    existingTimeUnit,
                    plateTimeUnit,
                    existingConcentrationUnit,
                    lengthMismatchDetails,
                    initialConcMismatchDetails,
                    batchMode,
                };

                setTempPlateData(tempData);

                const showApplyToAll = !batchMode && measurementCount > 1;

                modal.openModal("warning", {
                    title: batchMode ? "Create Measurements from Wells" : "Data Integration Options",
                    message: messages,
                    options: modalOptions,
                    showReview: true,
                    applyToAllOption: showApplyToAll,
                    onConfirm: handlePlateDataIntegrationConfirm,
                    tempData: tempData,
                });
                return tempData;
            } catch (error: any) {
                console.error(`Error processing plate data:`, error);
                toast.error(`Failed to process plate data: ${error.message}`);
            }
        },
        [onAddReplicate, omexData],
    );

    const handlePlateDataIntegrationConfirmV2 = useCallback(
        (userChoices: PlateIntegrationConfirmPayload) => {
            const { selectedOptions, applyToAll } = userChoices;
            const {
                plateData,
                selected_wells,
                mkey,
                skey,
                existingTimeUnit,
                plateTimeUnit,
                lengthMismatchDetails,
                initialConcMismatchDetails,
            } = userChoices.tempData;

            const doc = omexData as EnzymeMLV2Document;
            const allMeasurements = doc.measurements ?? [];
            const measkeyToProcess = applyToAll
                ? allMeasurements.map((m) => m.id)
                : [mkey];

            if (selected_wells.length > 1 && selected_wells.length !== measkeyToProcess.length) {
                toast.error(
                    `Selected ${selected_wells.length} wells but ${measkeyToProcess.length} ` +
                        "measurement(s) are targeted — a v2 measurement can only hold one well " +
                        "per species. Select one well per targeted measurement.",
                );
                return;
            }

            const timeUnitChoice = selectedOptions.timeUnitConversion;
            const targetTimeUnit =
                timeUnitChoice === "convertToSeconds"
                    ? "s"
                    : timeUnitChoice === "convertToMinutes"
                      ? "min"
                      : existingTimeUnit;

            const wellsToApply =
                selected_wells.length > 1 ? selected_wells : [selected_wells[0]];

            setOmexData((prev: EnzymeMLV2Document) => {
                const nextMeasurements = (prev.measurements ?? []).map((measurement) => {
                    const idx = measkeyToProcess.indexOf(measurement.id);
                    if (idx === -1) return measurement;

                    const well = wellsToApply[wellsToApply.length > 1 ? idx : 0];
                    const wellData = plateData.data[well];
                    if (!wellData) return measurement;

                    const hasLengthMismatchForWell = lengthMismatchDetails.some(
                        (detail) => detail.well === well,
                    );
                    if (
                        hasLengthMismatchForWell &&
                        selectedOptions.lengthMismatchHandling === "skipMismatched"
                    ) {
                        return measurement;
                    }

                    const data_array = wellData.Absorbance || [];
                    const time_array = wellData.Time || [];
                    const existing = findV2Species(measurement, skey);

                    const parsed_data: number[] = [];
                    const converted_time: number[] = [];
                    for (let i = 0; i < data_array.length; i++) {
                        if (data_array[i] === null) continue;
                        let value = Number(data_array[i]);

                        if (selectedOptions.normalizeData) {
                            const initialValue = Number(data_array[0]);
                            if (initialValue !== 0) value = value / initialValue;
                        } else if (
                            selectedOptions.concentrationUnitHandling ===
                                "convertAllSpeciesToMolarConcentration" ||
                            selectedOptions.concentrationUnitHandling ===
                                "convertAllSpeciesToMolarConcentrationWithMolMass"
                        ) {
                            // v2's V2MeasurementData carries no stored
                            // extinctionCoefficient/lightPathLength (unlike v1's
                            // MeasurementSpeciesData) — only the review-step
                            // values entered for this import apply.
                            const ec = selectedOptions.extinctionCoefficient;
                            const pl = selectedOptions.pathLength;
                            if (ec && pl) value = value / (Number(ec) * Number(pl));
                        }
                        parsed_data.push(value);

                        let timeValue = Number(time_array[i]);
                        if (plateTimeUnit !== targetTimeUnit) {
                            if (plateTimeUnit === "min" && targetTimeUnit === "s") {
                                timeValue *= 60;
                            } else if (plateTimeUnit === "s" && targetTimeUnit === "min") {
                                timeValue /= 60;
                            }
                        }
                        converted_time.push(timeValue);
                    }

                    let initial = existing?.initial;
                    if (
                        initialConcMismatchDetails.some((d) => d.well === well) &&
                        selectedOptions.initialConcHandling === "useFirstPoint"
                    ) {
                        initial = parsed_data[0];
                    }

                    const dataUnit =
                        selectedOptions.concentrationUnitHandling ===
                        "convertAllSpeciesToMolarConcentration"
                            ? "mole / l"
                            : selectedOptions.concentrationUnitHandling === "useAbsorbance"
                              ? "dimensionless"
                              : (existing?.data_unit ?? "dimensionless");

                    const newEntry: V2MeasurementData = {
                        ...existing,
                        species_id: skey,
                        initial,
                        data: parsed_data,
                        time: converted_time,
                        time_unit: { name: targetTimeUnit },
                        data_unit:
                            typeof dataUnit === "string" ? { name: dataUnit } : dataUnit,
                        data_type:
                            selectedOptions.concentrationUnitHandling ===
                            "convertAllSpeciesToMolarConcentration"
                                ? "concentration"
                                : "absorbance",
                        is_simulated: false,
                    };

                    const speciesData = measurement.species_data ?? [];
                    const sdIdx = speciesData.findIndex((sd) => sd.species_id === skey);
                    const nextSpeciesData =
                        sdIdx >= 0
                            ? speciesData.map((sd, i) => (i === sdIdx ? newEntry : sd))
                            : [...speciesData, newEntry];

                    return { ...measurement, species_data: nextSpeciesData };
                });

                return { ...prev, measurements: nextMeasurements };
            });

            toast.success(
                "Plate data integrated successfully according to specifications!",
            );
            setTempPlateData(null);
        },
        [omexData, setOmexData],
    );

    const handlePlateDataIntegrationConfirmV1 = useCallback(
        (userChoices: any) => {
            const { selectedOptions, applyToAll } = userChoices;

            const {
                selected_file_name,
                plateData,
                selected_wells,
                mkey,
                skey,
                speciesType,
                existingTimeUnit,
                plateTimeUnit,
                existingConcentrationUnit,
                lengthMismatchDetails,
                initialConcMismatchDetails,
            } = userChoices.tempData as {
                speciesType: "proteins" | "reactants";
                [key: string]: any;
            };

            const doc = omexData as EnzymeMLDocument;
            let updatedMeasData = structuredClone(doc.measurements);

            const measkeyToProcess = applyToAll
                ? Object.keys(updatedMeasData)
                : [mkey];

            const timeUnitChoice = selectedOptions.timeUnitConversion;
            let targetTimeUnit = existingTimeUnit;

            if (timeUnitChoice === "convertToSeconds") {
                targetTimeUnit = "s";
                measkeyToProcess.forEach((mk: string) => {
                    if (updatedMeasData[mk].global_time_unit === "min") {
                        updatedMeasData[mk] = convertTimeToSeconds(updatedMeasData[mk]);
                    }
                });
            } else if (timeUnitChoice === "convertToMinutes") {
                targetTimeUnit = "min";
                measkeyToProcess.forEach((mk: string) => {
                    if (updatedMeasData[mk].global_time_unit === "s") {
                        updatedMeasData[mk] = convertTimeToMinutes(updatedMeasData[mk]);
                    }
                });
            }

            if (
                (selectedOptions.concentrationUnitHandling ===
                    "convertAllSpeciesToMolarConcentration" ||
                    selectedOptions.concentrationUnitHandling ===
                        "convertAllSpeciesToMolarConcentrationWithMolMass") &&
                (existingConcentrationUnit !== "dimensionless" ||
                    existingConcentrationUnit !== "mole / l")
            ) {
                measkeyToProcess.forEach((currentMkey: string) => {
                    const current_temp_meas = updatedMeasData[currentMkey];
                    Object.values(
                        current_temp_meas.species_dict.proteins || {},
                    ).forEach((protein: any) => {
                        const prot_id = protein.protein_id;
                        const old_prot_unit = protein.unit;
                        current_temp_meas.species_dict.proteins[prot_id].unit =
                            "mole / l";

                        const updatedReplicates = protein.replicates.map(
                            (replicate: any) => {
                                if (
                                    replicate.data_unit !== "dimensionless" &&
                                    replicate.data_unit !== "mole / l"
                                ) {
                                    const def_molw =
                                        doc.proteins[skey]?.molecular_mass || null;
                                    if (
                                        !def_molw &&
                                        selectedOptions.concentrationUnitHandling ===
                                            "convertAllSpeciesToMolarConcentrationWithMolMass"
                                    ) {
                                        console.warn(
                                            "Molecular mass not found for species",
                                        );
                                        return replicate;
                                    }
                                    return {
                                        ...replicate,
                                        data: convertConcentrationArray(
                                            replicate.data,
                                            old_prot_unit,
                                            def_molw!,
                                        ),
                                        data_unit: "mole / l",
                                    };
                                }
                                return replicate;
                            },
                        );

                        updatedMeasData[currentMkey].species_dict.proteins[
                            prot_id
                        ].replicates = updatedReplicates;
                    });

                    Object.values(
                        current_temp_meas.species_dict.reactants || {},
                    ).forEach((reactant: any) => {
                        const react_id = reactant.reactant_id;
                        const old_react_unit = reactant.unit;
                        current_temp_meas.species_dict.reactants[react_id].unit =
                            "mole / l";

                        const updatedReplicates = reactant.replicates.map(
                            (replicate: any) => {
                                if (
                                    replicate.data_unit !== "dimensionless" &&
                                    replicate.data_unit !== "mole / l"
                                ) {
                                    const def_molw =
                                        doc.reactants[skey]?.molecular_mass || null;
                                    if (
                                        !def_molw &&
                                        selectedOptions.concentrationUnitHandling ===
                                            "convertAllSpeciesToMolarConcentrationWithMolMass"
                                    ) {
                                        console.warn(
                                            "Molecular weight not found for species",
                                        );
                                        return replicate;
                                    }
                                    return {
                                        ...replicate,
                                        data: convertConcentrationArray(
                                            replicate.data,
                                            old_react_unit,
                                            def_molw!,
                                        ),
                                        data_unit: "mole / l",
                                    };
                                }
                                return replicate;
                            },
                        );

                        updatedMeasData[currentMkey].species_dict.reactants[
                            react_id
                        ].replicates = updatedReplicates;
                    });
                });
            }

            for (const well of selected_wells) {
                let newname: string;
                if (!plateData.data[well]) continue;

                newname = `${selected_file_name}_` + well + "_0";
                if (
                    updatedMeasData[mkey].species_dict[speciesType][
                        skey
                    ].replicates.filter((r: any) => r.id.startsWith(newname)).length > 0
                ) {
                    newname =
                        `${selected_file_name}_` +
                        well +
                        `_${
                            updatedMeasData[mkey].species_dict[speciesType][
                                skey
                            ].replicates.filter((r: any) => r.id.startsWith(newname))
                                .length
                        }`;
                }

                const wellData = plateData.data[well];

                const hasLengthMismatchForWell = lengthMismatchDetails.some(
                    (detail: any) => detail.well === well,
                );

                if (
                    hasLengthMismatchForWell &&
                    selectedOptions.lengthMismatchHandling === "skipMismatched"
                ) {
                    continue;
                }

                for (const currentMkey of measkeyToProcess) {
                    const data_array = wellData.Absorbance || [];
                    const time_array = wellData.Time || [];

                    const parsed_data: number[] = [];
                    const converted_time: number[] = [];

                    for (let i = 0; i < data_array.length; i++) {
                        if (data_array[i] !== null) {
                            let value = parseFloat(data_array[i]);

                            const species =
                                updatedMeasData[currentMkey].species_dict[speciesType][
                                    skey
                                ];
                            if (selectedOptions.normalizeData) {
                                const initialValue = parseFloat(data_array[0]);
                                if (initialValue !== 0) {
                                    value = value / initialValue;
                                }
                            } else if (
                                selectedOptions.concentrationUnitHandling ===
                                    "convertAllSpeciesToMolarConcentration" ||
                                selectedOptions.concentrationUnitHandling ===
                                    "convertAllSpeciesToMolarConcentrationWithMolMass"
                            ) {
                                const ec =
                                    selectedOptions.extinctionCoefficient ||
                                    species.extinctionCoefficient;
                                const pl =
                                    selectedOptions.pathLength ||
                                    species.lightPathLength;

                                if (ec && pl) {
                                    value = value / (ec * pl);
                                }
                            }

                            parsed_data.push(value);

                            let timeValue = parseFloat(time_array[i]);
                            if (plateTimeUnit !== targetTimeUnit) {
                                if (
                                    plateTimeUnit === "min" &&
                                    targetTimeUnit === "s"
                                ) {
                                    timeValue *= 60;
                                } else if (
                                    plateTimeUnit === "s" &&
                                    targetTimeUnit === "min"
                                ) {
                                    timeValue /= 60;
                                }
                            }
                            converted_time.push(timeValue);
                        }
                    }

                    const species =
                        updatedMeasData[currentMkey].species_dict[speciesType][skey];
                    if (
                        initialConcMismatchDetails.some(
                            (detail: any) => detail.well === well,
                        )
                    ) {
                        if (
                            selectedOptions.initialConcHandling === "useFirstPoint"
                        ) {
                            species.init_conc = parsed_data[0];
                        }
                    }

                    const replicateLength = species.replicates.length;
                    species.replicates[`${replicateLength}`] = {
                        data_unit:
                            selectedOptions.concentrationUnitHandling ===
                            "convertAllSpeciesToMolarConcentration"
                                ? "mole / l"
                                : selectedOptions.concentrationUnitHandling ===
                                    "useAbsorbance"
                                  ? "dimensionless"
                                  : species.unit,
                        data: parsed_data,
                        time: converted_time,
                        time_unit: targetTimeUnit,
                        data_type:
                            selectedOptions.concentrationUnitHandling ===
                            "convertAllSpeciesToMolarConcentration"
                                ? "concentration"
                                : selectedOptions.normalizeData
                                  ? "normalized_absorbance"
                                  : "absorbance",
                        is_calculated:
                            selectedOptions.concentrationUnitHandling ===
                            "convertAllSpeciesToMolarConcentration",
                        uri: "labnexus.live",
                        species_id: skey,
                        id: newname,
                    };

                    updatedMeasData[currentMkey].global_time_unit = targetTimeUnit;
                }
            }

            setOmexData((prev: EnzymeMLDocument) => ({
                ...prev,
                measurements: updatedMeasData,
            }));

            toast.success(
                "Plate data integrated successfully according to specifications!",
            );

            setTempPlateData(null);
        },
        [omexData, setOmexData],
    );

    // Batch mode: one new measurement per selected well, each carrying a single
    // replicate (v1) or species_data entry (v2) for the chosen species — there's
    // no existing measurement to merge into, so none of the mismatch-handling
    // options from the non-batch flow apply here.
    const buildWellSeries = (
        wellData: { Absorbance?: (number | null)[]; Time?: (number | null)[] },
        selectedOptions: Record<string, string | boolean | number>,
    ): { data: number[]; time: number[] } => {
        const data_array = wellData.Absorbance || [];
        const time_array = wellData.Time || [];
        const parsed_data: number[] = [];
        const converted_time: number[] = [];

        for (let i = 0; i < data_array.length; i++) {
            if (data_array[i] === null) continue;
            let value = Number(data_array[i]);

            if (selectedOptions.normalizeData) {
                const initialValue = Number(data_array[0]);
                if (initialValue !== 0) value = value / initialValue;
            } else if (
                selectedOptions.concentrationUnitHandling ===
                    "convertAllSpeciesToMolarConcentration" ||
                selectedOptions.concentrationUnitHandling ===
                    "convertAllSpeciesToMolarConcentrationWithMolMass"
            ) {
                const ec = selectedOptions.extinctionCoefficient;
                const pl = selectedOptions.pathLength;
                if (ec && pl) value = value / (Number(ec) * Number(pl));
            }
            parsed_data.push(value);
            converted_time.push(Number(time_array[i]));
        }

        return { data: parsed_data, time: converted_time };
    };

    const batchDataUnit = (
        selectedOptions: Record<string, string | boolean | number>,
    ): string =>
        selectedOptions.concentrationUnitHandling === "convertAllSpeciesToMolarConcentration"
            ? "mole / l"
            : "dimensionless";

    const batchDataType = (
        selectedOptions: Record<string, string | boolean | number>,
    ): string =>
        selectedOptions.concentrationUnitHandling === "convertAllSpeciesToMolarConcentration"
            ? "concentration"
            : selectedOptions.normalizeData
              ? "normalized_absorbance"
              : "absorbance";

    const handlePlateDataIntegrationConfirmBatchV1 = useCallback(
        (userChoices: PlateIntegrationConfirmPayload) => {
            const { selectedOptions } = userChoices;
            const { selected_file_name, plateData, selected_wells, skey, speciesType, plateTimeUnit } =
                userChoices.tempData;

            // Computed from stable inputs (not inside the updater) so the
            // toast count can't drift if React invokes the updater more than
            // once (e.g. StrictMode).
            const createdCount = selected_wells.filter((w) => plateData.data[w]).length;

            setOmexData((prev: EnzymeMLDocument) => {
                const updatedMeasData = structuredClone(prev.measurements);
                const dataUnit = batchDataUnit(selectedOptions);

                for (const well of selected_wells) {
                    const wellData = plateData.data[well];
                    if (!wellData) continue;

                    const { data, time } = buildWellSeries(wellData, selectedOptions);
                    const newId = getNextId(updatedMeasData, "m");

                    const speciesEntry = {
                        init_conc: data[0] ?? null,
                        measurement_id: newId,
                        [speciesType === "proteins" ? "protein_id" : "reactant_id"]: skey,
                        unit: dataUnit,
                        replicates: [
                            {
                                id: "r0",
                                species_id: skey,
                                measurement_id: newId,
                                data,
                                time,
                                time_unit: plateTimeUnit,
                                data_unit: dataUnit,
                                data_type: batchDataType(selectedOptions),
                                is_calculated:
                                    selectedOptions.concentrationUnitHandling ===
                                    "convertAllSpeciesToMolarConcentration",
                                uri: "labnexus.live",
                            },
                        ],
                    };

                    updatedMeasData[newId] = {
                        id: newId,
                        name: `${selected_file_name}_${well}`,
                        temperature: null,
                        temperature_unit: null,
                        ph: null,
                        species_dict: {
                            proteins: speciesType === "proteins" ? { [skey]: speciesEntry } : {},
                            reactants: speciesType === "reactants" ? { [skey]: speciesEntry } : {},
                        },
                        global_time: time,
                        global_time_unit: plateTimeUnit,
                        uri: null,
                        creator_id: null,
                    };
                }

                return { ...prev, measurements: updatedMeasData };
            });

            toast.success(
                `Created ${createdCount} new measurement${createdCount === 1 ? "" : "s"} from selected wells.`,
            );
            setTempPlateData(null);
        },
        [setOmexData],
    );

    const handlePlateDataIntegrationConfirmBatchV2 = useCallback(
        (userChoices: PlateIntegrationConfirmPayload) => {
            const { selectedOptions } = userChoices;
            const { selected_file_name, plateData, selected_wells, skey, plateTimeUnit } =
                userChoices.tempData;

            const createdCount = selected_wells.filter((w) => plateData.data[w]).length;

            setOmexData((prev: EnzymeMLV2Document) => {
                const existing = prev.measurements ?? [];
                const newMeasurements: V2Measurement[] = [];
                let nextNum = parseInt(getNextMeasurementIdV2(existing).substring(1), 10);
                const dataUnit = batchDataUnit(selectedOptions);

                for (const well of selected_wells) {
                    const wellData = plateData.data[well];
                    if (!wellData) continue;

                    const { data, time } = buildWellSeries(wellData, selectedOptions);
                    const id = `m${nextNum}`;
                    nextNum += 1;

                    newMeasurements.push({
                        id,
                        name: `${selected_file_name}_${well}`,
                        species_data: [
                            {
                                species_id: skey,
                                initial: data[0],
                                data,
                                time,
                                time_unit: { name: plateTimeUnit },
                                data_unit: { name: dataUnit },
                                data_type: batchDataType(
                                    selectedOptions,
                                ) as V2MeasurementData["data_type"],
                                is_simulated: false,
                            },
                        ],
                    });
                }

                return { ...prev, measurements: [...existing, ...newMeasurements] };
            });

            toast.success(
                `Created ${createdCount} new measurement${createdCount === 1 ? "" : "s"} from selected wells.`,
            );
            setTempPlateData(null);
        },
        [setOmexData],
    );

    const handlePlateDataIntegrationConfirm = useCallback(
        (userChoices: PlateIntegrationConfirmPayload) => {
            const v2Doc = isV2Doc(omexData);
            if (userChoices.tempData.batchMode) {
                if (v2Doc) {
                    handlePlateDataIntegrationConfirmBatchV2(userChoices);
                } else {
                    handlePlateDataIntegrationConfirmBatchV1(userChoices);
                }
            } else if (v2Doc) {
                handlePlateDataIntegrationConfirmV2(userChoices);
            } else {
                handlePlateDataIntegrationConfirmV1(userChoices);
            }
        },
        [
            omexData,
            handlePlateDataIntegrationConfirmV1,
            handlePlateDataIntegrationConfirmV2,
            handlePlateDataIntegrationConfirmBatchV1,
            handlePlateDataIntegrationConfirmBatchV2,
        ],
    );

    return {
        onAddReplicate,
        tempPlateData,
        onOpenPlateModal,
        handlePlateIntegration,
        handlePlateDataIntegrationConfirm,
        checkReplicateQuantitativeUnitConsistencyForMeasurement,
    };
}

export type PlateHandlers = ReturnType<typeof usePlateIntegration>;
