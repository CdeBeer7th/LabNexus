import type { UnitDefinition } from "@/types/enzymeml";

export type AnalysisMeasurementData = {
    species_id: string;
    /** Normalized type, used to decide which analyses apply. */
    data_type: string;
    /**
     * The document's own `data_type`, un-normalized. Needed to find the same
     * series on other measurements, since `data_type` above has been folded
     * ('abs' → 'absorbance') and no longer matches what is stored.
     */
    source_data_type?: string;
    time: number[];
    data: number[];
    data_unit?: UnitDefinition | string;
    initial?: number;
    prepared?: number;
};

/** Common trigger/placement props shared by all three popovers. */
export type AnalysisPopoverChrome = {
    measurementData: AnalysisMeasurementData;
    trigger?: React.ReactNode;
    className?: string;
    popoverAlign?: "start" | "center" | "end";
    popoverSide?: "top" | "right" | "bottom" | "left";
    defaultOpen?: boolean;
};

export type PeakAnalysisApplyResult = {
    area: number;
    method: string;
    r2?: number;
    unit: string;
    baselineCorrected: boolean;
    convertedValue?: number;
    convertedUnit?: string;
    warnings: string[];
    domainStart: number;
    domainEnd: number;
    pointsUsed: number;
    windowed: boolean;
};

/**
 * A Beer-Lambert conversion to apply, described rather than pre-computed.
 *
 * The converted values are deliberately *not* carried here. Applying to every
 * measurement means converting each one's own source series — a plate's wells
 * hold different absorbances — so the handler recomputes per measurement from
 * these constants. Passing one measurement's values would have made the batch
 * case silently copy the visible well's numbers onto all the others.
 */
export type DeriveSeriesResult = {
    sourceSpeciesId: string;
    /** `data_type` of the series being converted, used to find it elsewhere. */
    sourceDataType: string;
    direction: "absorbanceToConcentration" | "concentrationToAbsorbance";
    /**
     * ε already normalised by `beerLambertScaling` (src/lib/units.ts) so that
     * the handler's plain `A = ε·ℓ·c` with ℓ in cm yields `targetUnit`.
     */
    extinctionCoefficient: number;
    /** Path length in centimetres. */
    pathLength: number;
    /** Unit of the normalised ε, recorded on its Parameter (e.g. "1/(µM·cm)"). */
    epsilonUnit?: string;
    targetDataType: "absorbance" | "concentration";
    targetUnit: string;
    /** Convert every measurement carrying this species + data type. */
    applyToAll: boolean;
};

/**
 * A single labelled scalar the user chose to keep — an area over a window, or a
 * slope at a point. Both end up as an EnzymeML Parameter; `kind` and `label`
 * are what make its name say where it came from, since Parameter has no other
 * field that could.
 */
export type AnalysisParameterResult = {
    speciesId: string;
    kind: "area" | "slope";
    label: string;
    value: number;
    unit: string;
    /** Window integrated over, or the x position differentiated at. */
    at: { start: number; end: number } | { point: number };
};
