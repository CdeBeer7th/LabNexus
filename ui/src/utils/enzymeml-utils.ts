// src/utils/enzymeml-utils.ts
// Pure utility functions extracted from Canvas.tsx for EnzymeML data manipulation.

import { conversionFactor } from "@/lib/units";

// ── Concentration conversion lookup (unit string → factor relative to M) ──
// @deprecated kept for reference only; conversions go through src/lib/units.ts.

export const CONCENTRATION_CONVERT_DICT: Record<string, number> = {
    M: 1,
    "mol/L": 1,
    "mol/l": 1,
    "mole/L": 1,
    "mole/l": 1,
    "moles/L": 1,
    "moles/l": 1,
    mM: 1e-3,
    "mmol/L": 1e-3,
    "mmole/L": 1e-3,
    "mmole/l": 1e-3,
    "mmol/l": 1e-3,
    "millimole/L": 1e-3,
    "millimole/l": 1e-3,
    "millimoles/L": 1e-3,
    "millimoles/l": 1e-3,
    "\u00b5M": 1e-6, // µM
    uM: 1e-6,
    "\u03bcM": 1e-6, // μM (Greek mu)
    "umole/L": 1e-6,
    "umole/l": 1e-6,
    "\u03bcmole/L": 1e-6,
    "\u03bcmole/l": 1e-6,
    "umol/L": 1e-6,
    "umol/l": 1e-6,
    "\u03bcmol/L": 1e-6,
    "\u03bcmol/l": 1e-6,
    "micromole/L": 1e-6,
    "micromole/l": 1e-6,
    "micromoles/L": 1e-6,
    "micromoles/l": 1e-6,
    nM: 1e-9,
    "nmol/L": 1e-9,
    "nmol/l": 1e-9,
    "nmole/L": 1e-9,
    "nmole/l": 1e-9,
    "nanomole/L": 1e-9,
    "nanomole/l": 1e-9,
    "nanomoles/L": 1e-9,
    "nanomoles/l": 1e-9,
    pM: 1e-12,
    "pmol/L": 1e-12,
    "pmol/l": 1e-12,
    "pmole/L": 1e-12,
    "pmole/l": 1e-12,
    "picomole/L": 1e-12,
    "picomole/l": 1e-12,
    "picomoles/L": 1e-12,
    "picomoles/l": 1e-12,
    fM: 1e-15,
    "fmol/L": 1e-15,
    "fmol/l": 1e-15,
    "fmole/L": 1e-15,
    "fmole/l": 1e-15,
    "femtomole/L": 1e-15,
    "femtomole/l": 1e-15,
    "femtomoles/L": 1e-15,
    "femtomoles/l": 1e-15,
    "mol/mL": 1e3,
    "mol/ml": 1e3,
    "mole/mL": 1e3,
    "mole/ml": 1e3,
    "mmol/mL": 1,
    "mmol/ml": 1,
    "\u03bcmol/mL": 1e-3,
    "\u03bcmol/ml": 1e-3,
    "umol/mL": 1e-3,
    "umol/ml": 1e-3,
    "mmole/mL": 1,
    "mmole/ml": 1,
    "\u03bcmole/mL": 1e-3,
    "\u03bcmole/ml": 1e-3,
    "umole/mL": 1e-3,
    "umole/ml": 1e-3,
    "g/L": 1 / 180.16,
    "mg/L": 1e-3 / 180.16,
    "\u03bcg/L": 1e-6 / 180.16,
    "ug/L": 1e-6 / 180.16,
    "% (w/v)": 10 / 180.16,
    "% (v/v)": 0.01,
    "U/L": 1 / 60,
    "kU/L": 1000 / 60,
    dimensionless: 1,
};

/**
 * Convert an array of concentration values from one unit to another.
 *
 * Units are parsed by `src/lib/units.ts`, so any spelling that module
 * understands works ("mmole / l", "µg/mL", "% (w/v)" is not a unit and is
 * still rejected). Mass ⇄ amount conversions use `molecularMass` (g/mol).
 * Returns `[]` when the conversion is impossible, as before.
 */
export function convertConcentrationArray(
    array: number[],
    sourceUnitt: string,
    molecularMass: number,
    targetUnit = "M",
): number[] {
    const sourceUnit = sourceUnitt.trim();
    if (!sourceUnit || sourceUnit === targetUnit) return array;
    let ratio: number;
    try {
        ratio = conversionFactor(sourceUnit, targetUnit, {
            molecularWeight: Number.isFinite(molecularMass) && molecularMass > 0 ? molecularMass : undefined,
        });
    } catch (e) {
        console.error(`Conversion not supported: ${sourceUnit} to ${targetUnit}`, e);
        return [];
    }
    return array.map((value) => {
        if (value === null || isNaN(value)) return value;
        return value * ratio;
    });
}

/** Convert all time values in a measurement to seconds. */
export function convertTimeToSeconds(measurement: any): any {
    if (
        measurement.global_time &&
        measurement.global_time.length > 0 &&
        measurement.global_time_unit !== "s"
    ) {
        measurement.global_time_unit = "s";
        measurement.global_time = measurement.global_time.map((time: any) =>
            time === "0" ? 0 : parseFloat(time) * 60,
        );
    }
    Object.values(measurement.species_dict.proteins || {}).forEach((protein: any) => {
        (protein.replicates || []).forEach((replicate: any) => {
            if (replicate.time_unit === "min") {
                replicate.time = replicate.time.map(
                    (time: any) => parseFloat(time) * 60,
                );
                replicate.time_unit = "s";
            }
        });
    });
    Object.values(measurement.species_dict.reactants || {}).forEach((reactant: any) => {
        (reactant.replicates || []).forEach((replicate: any) => {
            if (replicate.time_unit === "min") {
                replicate.time = replicate.time.map(
                    (time: any) => parseFloat(time) * 60,
                );
                replicate.time_unit = "s";
            }
        });
    });
    return measurement;
}

/** Convert all time values in a measurement to minutes. */
export function convertTimeToMinutes(measurement: any): any {
    if (
        measurement.global_time &&
        measurement.global_time.length > 0 &&
        measurement.global_time_unit !== "min"
    ) {
        measurement.global_time_unit = "min";
        measurement.global_time = measurement.global_time.map((time: any) =>
            time === "0" ? 0 : parseFloat(time) / 60,
        );
    }
    Object.values(measurement.species_dict.proteins || {}).forEach((protein: any) => {
        (protein.replicates || []).forEach((replicate: any) => {
            if (replicate.time_unit === "s") {
                replicate.time = replicate.time.map(
                    (time: any) => parseFloat(time) / 60,
                );
                replicate.time_unit = "min";
            }
        });
    });
    Object.values(measurement.species_dict.reactants || {}).forEach((reactant: any) => {
        (reactant.replicates || []).forEach((replicate: any) => {
            if (replicate.time_unit === "s") {
                replicate.time = replicate.time.map(
                    (time: any) => parseFloat(time) / 60,
                );
                replicate.time_unit = "min";
            }
        });
    });
    return measurement;
}

/** Linear interpolation of data points from source to target x-coordinates. */
export function interpolateDataPoints(
    sourceX: number[],
    sourceY: number[],
    targetX: number[],
): number[] {
    const result: number[] = [];
    for (let i = 0; i < targetX.length; i++) {
        const x = targetX[i];
        let lowerIndex = -1;
        let upperIndex = -1;
        for (let j = 0; j < sourceX.length - 1; j++) {
            if (sourceX[j] <= x && x <= sourceX[j + 1]) {
                lowerIndex = j;
                upperIndex = j + 1;
                break;
            }
        }
        if (lowerIndex === -1) {
            result.push(x <= sourceX[0] ? sourceY[0] : sourceY[sourceY.length - 1]);
            continue;
        }
        const x0 = sourceX[lowerIndex];
        const x1 = sourceX[upperIndex];
        const y0 = sourceY[lowerIndex];
        const y1 = sourceY[upperIndex];
        result.push(y0 + ((x - x0) * (y1 - y0)) / (x1 - x0));
    }
    return result;
}

export interface ArrayClash {
    species: string;
    replicate_id: string;
    existing_length: number;
    new_length: number;
}

/** Check if new data array length conflicts with existing replicate lengths. */
export function checkArrayLengths(data: any, mkey: string, new_array: any[]): ArrayClash[] {
    const protein_reps = data.measurements[mkey].species_dict.proteins;
    const reac_reps = data.measurements[mkey].species_dict.reactants;
    const new_length = new_array.length;
    const clashes: ArrayClash[] = [];

    Object.entries(protein_reps).forEach(([key, value]: [string, any]) => {
        value.replicates.forEach((rep_value: any) => {
            if (new_length !== rep_value.data.length) {
                clashes.push({
                    species: key,
                    replicate_id: rep_value.id,
                    existing_length: rep_value.data.length,
                    new_length,
                });
            }
        });
    });
    Object.entries(reac_reps).forEach(([key, value]: [string, any]) => {
        value.replicates.forEach((rep_value: any) => {
            if (new_length !== rep_value.data.length) {
                clashes.push({
                    species: key,
                    replicate_id: rep_value.id,
                    existing_length: rep_value.data.length,
                    new_length,
                });
            }
        });
    });
    return clashes;
}

/** Format array length clashes into user-readable messages. */
export function displayArrayClashes(clashes: ArrayClash[], new_id: string | null = null): string[] {
    const user_message: string[] = [];
    if (clashes.length === 0) {
        user_message.push(`${new_id} Concentration Mismatch: Data-series added.`);
    } else {
        clashes.forEach((clash) => {
            user_message.push(
                `${new_id} Concentration Mismatch: Data-Series Length Mismatch`,
            );
            user_message.push(
                `Replicate ${clash.replicate_id} in ${clash.species} has a different length (${clash.existing_length}) compared to the new data (${clash.new_length}). Manually override to add data.`,
            );
        });
    }
    return user_message;
}

/** Generate the next sequential ID for a given prefix (e.g., "p" → "p3"). */
export function getNextId(data: Record<string, any>, prefix: string): string {
    let max = 0;
    Object.keys(data).forEach((key) => {
        const num = parseInt(key.substring(prefix.length));
        if (!isNaN(num) && num > max) max = num;
    });
    return `${prefix}${max + 1}`;
}
