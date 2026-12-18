// src/utils/measurement-unit-warnings.ts
//
// Document-level pass over every measured series, flagging those whose unit
// does not conventionally agree with their declared data type (an
// "absorbance" in mM, a "concentration" in AU). Produces the same
// ValidationError shape the schema validator uses, so the canvas header
// count, the section badges and the warnings drawer pick them up unchanged,
// plus step-by-step guidance the drawer renders under each warning.

import type { ValidationError } from "./jsonschema-enzymeml-validator";
import type { UnitDefinition } from "@/types/enzymeml";
import { checkDataTypeUnit, type DataTypeUnitCheck } from "@/lib/units";

export const DATA_TYPE_UNIT_CODE = "DATA_TYPE_UNIT_MISMATCH";

type Series = {
    species_id?: string;
    data_type?: string;
    data_unit?: UnitDefinition | string | null;
    data_unit_def?: UnitDefinition | null;
    data?: unknown[] | null;
};

type V2Measurement = { id?: string; name?: string; species_data?: Series[] };
type V1Measurement = {
    id?: string;
    name?: string;
    species_dict?: { proteins?: Record<string, { replicates?: Series[] }>; reactants?: Record<string, { replicates?: Series[] }> };
};

function unitOf(s: Series): UnitDefinition | string | null {
    return s.data_unit_def ?? s.data_unit ?? null;
}

function toWarning(check: DataTypeUnitCheck, path: string, where: string): ValidationError | null {
    if (check.status !== "warning" && check.status !== "unknown") return null;
    return {
        code: DATA_TYPE_UNIT_CODE,
        path,
        keyword: check.status === "unknown" ? "unit" : "data_type",
        message: `${where}: ${check.message ?? "unit and data type disagree"}`,
        guidance: check.guidance,
    };
}

/** Warnings for every series in a v1 (dict) or v2 (array) document. */
export function measurementUnitWarnings(doc: unknown): ValidationError[] {
    const out: ValidationError[] = [];
    const measurements = (doc as { measurements?: unknown })?.measurements;
    if (!measurements) return out;

    if (Array.isArray(measurements)) {
        (measurements as V2Measurement[]).forEach((m, i) => {
            (m?.species_data ?? []).forEach((sd, j) => {
                if (!sd || !Array.isArray(sd.data) || sd.data.length === 0) return;
                const check = checkDataTypeUnit(sd.data_type, unitOf(sd));
                const w = toWarning(check, `/measurements/${i}/species_data/${j}/data_unit`, `${m.name || m.id || `measurement ${i + 1}`} · ${sd.species_id ?? "series"}`);
                if (w) out.push(w);
            });
        });
        return out;
    }

    for (const [mid, m] of Object.entries(measurements as Record<string, V1Measurement>)) {
        const groups = [
            ["proteins", m?.species_dict?.proteins ?? {}],
            ["reactants", m?.species_dict?.reactants ?? {}],
        ] as const;
        for (const [group, map] of groups) {
            for (const [sid, entry] of Object.entries(map)) {
                (entry?.replicates ?? []).forEach((rep, k) => {
                    if (!rep || !Array.isArray(rep.data) || rep.data.length === 0) return;
                    const check = checkDataTypeUnit(rep.data_type, unitOf(rep));
                    const w = toWarning(check, `/measurements/${mid}/species_dict/${group}/${sid}/replicates/${k}`, `${m.name || mid} · ${sid}`);
                    if (w) out.push(w);
                });
            }
        }
    }
    return out;
}
