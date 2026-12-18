/* eslint-disable @typescript-eslint/no-explicit-any */

import {
    areCompatible as unitsAreCompatible,
    conversionFactor,
    convertValue,
    isAmountMassConvertible as unitsIsAmountMassConvertible,
    signatureOf,
    toUnitDefinition,
    type UnitLike,
    type UnitSignature,
} from "@/lib/units";

/** A unit as a string ("mM", "mg/mL"), a UnitDefinition, or a bare base unit. */
export type UnitInput = UnitLike | Record<string, any>;


export type PeakAreaOptions = {
    method?: string;
    baseline?: string;
    subtractBaseline?: boolean;
    degree?: number;
};

export type PeakAreaResult = {
    area?: number;
    method?: string;
    baselineCorrected?: boolean;
    r2?: number;
    slope?: number;
    intercept?: number;
    coeffs?: number[];
    degree?: number;
};

export default class MetricConverter {
    // -----------------------------------------------------------------------
    // Units — thin wrappers over src/lib/units.ts, kept so existing callers
    // (analysis popovers, species handlers) need no changes. All parsing,
    // prefix handling, spellings, dimensional analysis and conversion live
    // there; nothing unit-related is hard-coded here any more.
    // -----------------------------------------------------------------------

    static resolveUnit(input: UnitInput) {
        if (!input) throw new Error("Unit input required");
        return toUnitDefinition(input as UnitLike);
    }

    static getSignature(unitDef: UnitInput): UnitSignature {
        return signatureOf(MetricConverter.resolveUnit(unitDef));
    }

    static areCompatible(sig1: UnitSignature, sig2: UnitSignature) {
        return unitsAreCompatible(sig1, sig2);
    }

    static isAmountMassConvertible(sig1: UnitSignature, sig2: UnitSignature) {
        return unitsIsAmountMassConvertible(sig1, sig2);
    }

    /** Factor such that `value_to = value_from × factor` (no temperature offsets). */
    static conversionFactor(
        fromUnit: UnitInput,
        toUnit: UnitInput,
        options: { mw?: number; molecularMass?: number } = {},
    ) {
        return conversionFactor(MetricConverter.resolveUnit(fromUnit), MetricConverter.resolveUnit(toUnit), {
            molecularWeight: options.mw ?? options.molecularMass ?? undefined,
        });
    }

    static convert(
        value: number,
        fromUnit: UnitInput,
        toUnit: UnitInput,
        options: { mw?: number; molecularMass?: number; dataType?: string | null } = {},
    ) {
        try {
            return convertValue(value, MetricConverter.resolveUnit(fromUnit), MetricConverter.resolveUnit(toUnit), {
                molecularWeight: options.mw ?? options.molecularMass ?? undefined,
            });
        } catch (e) {
            const prefix = options.dataType ? `${options.dataType}: ` : "";
            throw new Error(prefix + (e instanceof Error ? e.message : String(e)));
        }
    }

    static subtractLinearBaseline(time: number[], signal: number[]) {
        if (time.length < 2) return signal.slice();
        const n = time.length;
        const x1 = time[0], y1 = signal[0];
        const x2 = time[n - 1], y2 = signal[n - 1];
        const slope = (y2 - y1) / (x2 - x1 || 1);
        return signal.map((y, i) => y - (slope * (time[i] - x1) + y1));
    }

    static trapezoidalIntegration(time: number[], signal: number[]) {
        let area = 0;
        for (let i = 0; i < time.length - 1; i++) {
            const dt = time[i + 1] - time[i];
            area += dt * (signal[i] + signal[i + 1]) / 2;
        }
        return area;
    }

    static linearRegression(time: number[], signal: number[]) {
        const n = time.length;
        if (n < 2) throw new Error("Need at least 2 points for linear regression");
        let sumX = 0, sumY = 0, sumXY = 0, sumX2 = 0;
        for (let i = 0; i < n; i++) {
            const x = time[i], y = signal[i];
            sumX += x; sumY += y; sumXY += x * y; sumX2 += x * x;
        }
        const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX || 1);
        const intercept = (sumY - slope * sumX) / n;
        const meanY = sumY / n;
        let ssTot = 0, ssRes = 0;
        for (let i = 0; i < n; i++) {
            const y = signal[i], f = slope * time[i] + intercept;
            ssTot += (y - meanY) ** 2;
            ssRes += (y - f) ** 2;
        }
        const r2 = ssTot > 0 ? 1 - ssRes / ssTot : 1;
        return { slope, intercept, r2 };
    }

    static polyFitLeastSquares(time: number[], signal: number[], degree = 2) {
        const n = time.length;
        if (n <= degree) throw new Error("Need more points than degree for polyfit");
        const m = degree + 1;
        const A = Array.from({ length: m }, () => Array(m).fill(0));
        const b = Array(m).fill(0);
        for (let i = 0; i < n; i++) {
            const x = time[i];
            const y = signal[i];
            let xp = 1;
            for (let j = 0; j < m; j++) {
                b[j] += y * xp;
                let xq = xp;
                for (let k = 0; k < m; k++) {
                    A[j][k] += xq;
                    xq *= x;
                }
                xp *= x;
            }
        }
        const coeffs = MetricConverter._solveLinearSystem(A, b);
        const meanY = signal.reduce((a, c) => a + c, 0) / n;
        let ssTot = 0, ssRes = 0;
        for (let i = 0; i < n; i++) {
            const y = signal[i];
            let f = 0, xp = 1;
            for (let j = 0; j < m; j++) { f += coeffs[j] * xp; xp *= time[i]; }
            ssTot += (y - meanY) ** 2;
            ssRes += (y - f) ** 2;
        }
        const r2 = ssTot > 0 ? 1 - ssRes / ssTot : 1;
        return { coeffs, r2 };
    }

    static _solveLinearSystem(A: number[][], b: number[]) {
        const n = b.length;
        const M = A.map((row, i) => [...row, b[i]]);
        for (let i = 0; i < n; i++) {
            let max = i;
            for (let k = i + 1; k < n; k++) if (Math.abs(M[k][i]) > Math.abs(M[max][i])) max = k;
            [M[i], M[max]] = [M[max], M[i]];
            const piv = M[i][i];
            if (Math.abs(piv) < 1e-12) throw new Error("Singular matrix in polyfit");
            for (let j = i; j <= n; j++) M[i][j] /= piv;
            for (let k = 0; k < n; k++) {
                if (k === i) continue;
                const f = M[k][i];
                for (let j = i; j <= n; j++) M[k][j] -= f * M[i][j];
            }
        }
        return M.map(row => row[n]);
    }

    static integratePolynomial(coeffs: number[], tStart: number, tEnd: number) {
        let area = 0;
        for (let i = 0; i < coeffs.length; i++) {
            const c = coeffs[i];
            const exp = i + 1;
            area += c * (Math.pow(tEnd, exp) - Math.pow(tStart, exp)) / exp;
        }
        return area;
    }

    static evalPolynomial(coeffs: number[], x: number) {
        let f = 0, xp = 1;
        for (const c of coeffs) { f += c * xp; xp *= x; }
        return f;
    }

    static estimatePeakArea(time: number[] = [], signal: number[] = [], options: PeakAreaOptions = {}): PeakAreaResult {
        if (!Array.isArray(time) || !Array.isArray(signal) || time.length !== signal.length || time.length === 0) {
            throw new Error("time and signal must be matching non-empty arrays");
        }
        const method = (options.method || "trapezoidal").toLowerCase();
        let sig = signal;
        const baselineCorrected = options.baseline === "linear" || !!options.subtractBaseline;
        if (baselineCorrected) {
            sig = MetricConverter.subtractLinearBaseline(time, signal);
        }
        if (method === "trapezoidal" || method === "trapz") {
            const area = MetricConverter.trapezoidalIntegration(time, sig);
            return { area, method: "trapezoidal", baselineCorrected };
        }
        if (method === "linear") {
            return { ...MetricConverter.linearRegression(time, sig), method: "linear", baselineCorrected };
        }
        if (method === "polyfit" || method === "polynomial") {
            const degree = options.degree ?? 2;
            const { coeffs, r2 } = MetricConverter.polyFitLeastSquares(time, sig, degree);
            const area = MetricConverter.integratePolynomial(coeffs, time[0], time[time.length - 1]);
            return { area, coeffs, r2, degree, method: "polyfit", baselineCorrected };
        }
        if (method === "simpson" && time.length % 2 === 1) {
            let area = 0;
            for (let i = 0; i < time.length - 2; i += 2) {
                const h = (time[i + 2] - time[i]) / 2;
                area += (h / 3) * (sig[i] + 4 * sig[i + 1] + sig[i + 2]);
            }
            return { area, method: "simpson", baselineCorrected };
        }
        if (method === "simpson") {
            throw new Error("Simpson's rule requires an odd number of data points");
        }
        throw new Error(`Unsupported peak area method: ${method}. Use trapezoidal, linear, polyfit.`);
    }

    static processMeasurementData(
        measurementData: Record<string, any>,
        options: { estimatePeakArea?: boolean; peakAreaOptions?: PeakAreaOptions } = {},
    ) {
        if (!measurementData || !measurementData.data || !measurementData.time) {
            throw new Error("Invalid MeasurementData: requires data and time arrays");
        }
        const { data_type, data, time, data_unit, species_id } = measurementData;
        const result: Record<string, any> = { species_id, data_type, originalLength: data.length };
        if (data_type === "peakarea") {
            result.peakArea = data[0] || 0;
            result.unit = data_unit;
        } else if (["absorbance", "fluorescence", "transmittance"].includes(data_type) && options.estimatePeakArea) {
            const est = MetricConverter.estimatePeakArea(time, data, options.peakAreaOptions || {});
            result.estimatedPeakArea = est.area;
            result.fit = est;
            result.unit = data_unit;
        }
        return result;
    }

    // -----------------------------------------------------------------------
    // Differentiation
    // -----------------------------------------------------------------------

    /**
     * Slope at `x` of the quadratic through three (x, y) samples.
     *
     * This is the derivative of the Lagrange interpolant, which is why it is
     * used at every node below instead of a plain difference quotient: it is
     * exact for anything quadratic or lower *at arbitrary spacing*. A central
     * difference only achieves that when the two neighbours are equidistant, so
     * on an irregular grid — a trace sampled fast through a transient and
     * slowly afterwards, which is the normal shape of this data — it silently
     * loses an order of accuracy exactly where the curve is most interesting.
     */
    private static lagrangeSlope(
        x: number,
        a: number, fa: number,
        b: number, fb: number,
        c: number, fc: number,
    ): number {
        const ab = a - b, ac = a - c, bc = b - c;
        if (ab === 0 || ac === 0 || bc === 0) {
            throw new Error("Duplicate time points cannot be differentiated");
        }
        return (
            (fa * (2 * x - b - c)) / (ab * ac) +
            (fb * (2 * x - a - c)) / (-ab * bc) +
            (fc * (2 * x - a - b)) / (ac * bc)
        );
    }

    /**
     * Pointwise slope dy/dx at each sample of a series.
     *
     * Every node — including the two endpoints — uses the three-point Lagrange
     * slope above, taking its two neighbours in the interior and the two points
     * inward at each end. A one-sided two-point difference at the ends is only
     * first-order accurate, and the ends are precisely where a user who has
     * narrowed the domain to a peak will be reading values off.
     */
    static derivativeSeries(time: number[], signal: number[]): number[] {
        if (
            !Array.isArray(time) ||
            !Array.isArray(signal) ||
            time.length !== signal.length
        ) {
            throw new Error("time and signal must be matching arrays");
        }
        const n = time.length;
        if (n < 2) throw new Error("Need at least 2 points to differentiate");

        // Two points admit only one slope — the secant through them.
        if (n === 2) {
            const m = (signal[1] - signal[0]) / (time[1] - time[0] || 1);
            return [m, m];
        }

        const out = new Array<number>(n);
        for (let i = 0; i < n; i++) {
            const j = i === 0 ? 1 : i === n - 1 ? n - 2 : i;
            out[i] = MetricConverter.lagrangeSlope(
                time[i],
                time[j - 1], signal[j - 1],
                time[j], signal[j],
                time[j + 1], signal[j + 1],
            );
        }
        return out;
    }

    /**
     * Slope at arbitrary x positions, which need not coincide with samples.
     *
     * The derivative is evaluated at every sample and then linearly
     * interpolated to the requested points, rather than differencing the two
     * samples that happen to bracket each point. Bracketing would make the
     * answer depend on where the point sits between two samples — two points a
     * hair apart inside one interval would report the identical slope, and the
     * value would jump discontinuously on crossing a sample. Interpolating the
     * derivative gives a slope that varies continuously along the curve.
     *
     * Positions outside the sampled range are clamped to the endpoints;
     * extrapolating a rate beyond the data would be inventing a measurement.
     */
    static derivativeAt(
        time: number[],
        signal: number[],
        positions: number[],
    ): number[] {
        const slopes = MetricConverter.derivativeSeries(time, signal);
        const n = time.length;

        return positions.map((x) => {
            if (!Number.isFinite(x)) throw new Error("Point must be a finite number");
            if (x <= time[0]) return slopes[0];
            if (x >= time[n - 1]) return slopes[n - 1];

            let hi = 1;
            while (hi < n - 1 && time[hi] < x) hi++;
            const lo = hi - 1;
            const span = time[hi] - time[lo];
            if (span === 0) return slopes[lo];
            const w = (x - time[lo]) / span;
            return slopes[lo] + w * (slopes[hi] - slopes[lo]);
        });
    }

    // -----------------------------------------------------------------------
    // Beer-Lambert
    // -----------------------------------------------------------------------

    /**
     * Beer-Lambert: `A = ε · ℓ · c`.
     *
     * Units are the caller's responsibility and are not checked here, because
     * only the caller knows them: ε is quoted in the reciprocal of whatever
     * concentration unit is wanted (M⁻¹cm⁻¹ yields molar, mM⁻¹cm⁻¹ yields
     * millimolar) and ℓ in the matching length. Getting that pairing wrong is
     * off by orders of magnitude, not by a little, so the UI states the implied
     * output unit rather than silently guessing one.
     *
     * `direction` is which way to compute, named for the input:
     *  - "absorbanceToConcentration": c = A / (ε · ℓ)
     *  - "concentrationToAbsorbance": A = ε · ℓ · c
     */
    static beerLambert(
        values: number[],
        options: {
            extinctionCoefficient: number;
            pathLength: number;
            direction: "absorbanceToConcentration" | "concentrationToAbsorbance";
        },
    ): number[] {
        const { extinctionCoefficient: eps, pathLength: l, direction } = options;
        if (!Number.isFinite(eps) || eps === 0) {
            throw new Error("Extinction coefficient must be a non-zero number.");
        }
        if (!Number.isFinite(l) || l === 0) {
            throw new Error("Path length must be a non-zero number.");
        }
        if (!Array.isArray(values) || values.length === 0) {
            throw new Error("No data points to convert.");
        }
        const factor = eps * l;
        return direction === "absorbanceToConcentration"
            ? values.map((v) => v / factor)
            : values.map((v) => v * factor);
    }
}
