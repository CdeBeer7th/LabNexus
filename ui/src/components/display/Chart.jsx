import React, { lazy, Suspense, useMemo, useState, useCallback, useEffect, useRef } from 'react';
import {
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  ReferenceArea,
  ReferenceLine,
  ComposedChart,
} from 'recharts';
import { Activity, ArrowLeftRight, BarChart3, ZoomOut } from 'lucide-react';
// The analysis popovers (unit conversion, integration, differentiation)
// only mount when opened, so their code stays out of the Canvas chunk until
// then. `import()` is shared with the other lazy users of this module.
const ConvertPopover = lazy(() =>
  import('./PeakAnalysisPopover').then((m) => ({ default: m.ConvertPopover })),
);
const IntegratePopover = lazy(() =>
  import('./PeakAnalysisPopover').then((m) => ({ default: m.IntegratePopover })),
);
const DifferentiatePopover = lazy(() =>
  import('./PeakAnalysisPopover').then((m) => ({ default: m.DifferentiatePopover })),
);
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Button } from "@/components/ui/button";
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  formatAxisTick,
  niceAxis,
} from "@/utils/chart-units";
import { rafThrottle } from "@/utils/throttle";
import { formatNumber, tickLabelWidth } from "@/lib/number-format";
import MetricConverter from "@/lib/metric-converter";
import { describeUnitInput, suggestUnits } from "@/lib/units";

const BASE_COLORS = [
  'var(--chart-1)',
  'var(--chart-2)',
  'var(--chart-3)',
  'var(--chart-4)',
  'var(--chart-5)',
];

function generateColors(count) {
  if (count <= BASE_COLORS.length) return BASE_COLORS.slice(0, count);
  const colors = [...BASE_COLORS];
  for (let i = BASE_COLORS.length; i < count; i++) {
    const hue = (i * (360 / count)) % 360;
    colors.push(`hsl(${hue} 70% 50%)`);
  }
  return colors;
}

const CHART_HEIGHT = 420;
// Kept tight so the plot area fills as much of the container as possible. The
// axis *titles* live outside the chart (the rotated Y <span> column and the X
// <p> below), so these only govern the gap between the plot and its own tick
// labels — shrinking them slides the ticks outward toward those fixed titles
// and hands the reclaimed space to the plot. Values are floored by what each
// edge still needs so nothing clips: `top` covers the top Y tick's overflow,
// `right` the last X tick's, and the axis width/height below cover the labels.
const CHART_MARGIN = { top: 8, right: 14, left: 0, bottom: 2 };
// Fallback only: the live width is sized from the longest formatted tick (see
// `yAxisWidth` in the component), so "-1.25e-5" or "1.2e7" are never clipped.
const Y_AXIS_WIDTH = 48;
const X_AXIS_HEIGHT = 26;
function getChartRoot(containerEl) {
  return containerEl?.querySelector('[data-slot="chart"]') ?? containerEl;
}

function getPlotRect(containerEl, yAxisWidth = Y_AXIS_WIDTH) {
  const root = getChartRoot(containerEl);
  if (!root) return null;

  const grid = root.querySelector('.recharts-cartesian-grid');
  if (grid) {
    const rect = grid.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) return rect;
  }

  const surface = root.querySelector('.recharts-surface');
  if (!surface) return null;
  const rect = surface.getBoundingClientRect();
  return {
    left: rect.left + yAxisWidth,
    top: rect.top + CHART_MARGIN.top,
    width: rect.width - yAxisWidth - CHART_MARGIN.right,
    height: rect.height - X_AXIS_HEIGHT - CHART_MARGIN.bottom,
  };
}

function resolvePointerEvent(e) {
  const native = e?.nativeEvent ?? e?.event ?? e;
  if (!native || typeof native.clientX !== 'number') return null;
  return {
    clientX: native.clientX,
    clientY: native.clientY,
    shiftKey: Boolean(native.shiftKey),
    button: native.button ?? 0,
  };
}

function pointerToData(clientX, clientY, plotRect, domains) {
  if (!plotRect || plotRect.width <= 0 || plotRect.height <= 0) return null;
  const xRatio = Math.min(
    1,
    Math.max(0, (clientX - plotRect.left) / plotRect.width),
  );
  const yRatio = Math.min(
    1,
    Math.max(0, (clientY - plotRect.top) / plotRect.height),
  );
  const { left, right, bottom, top } = domains;
  return {
    x: left + xRatio * (right - left),
    y: top - yRatio * (top - bottom),
  };
}

function shouldIgnoreChartPointer(target) {
  if (!target || typeof target.closest !== 'function') return false;
  return Boolean(
    target.closest('.recharts-legend-wrapper')
    || target.closest('button')
    || target.closest('[role="combobox"]'),
  );
}

function hasActiveSelection(state) {
  // Cleared ref-area fields are '' (not null/undefined), so this must check
  // for that explicitly — `'' != null` is true, which previously made this
  // return true permanently instead of only during an active box-selection.
  return (
    state.refAreaLeft !== '' && state.refAreaLeft != null
    && state.refAreaRight !== '' && state.refAreaRight != null
    && state.refAreaTop !== '' && state.refAreaTop != null
    && state.refAreaBottom !== '' && state.refAreaBottom != null
  );
}

function buildTicksInRange(min, max, spacing) {
  if (!Number.isFinite(spacing) || spacing <= 0) return [min, max];
  const start = Math.ceil(min / spacing - 1e-12) * spacing;
  const ticks = [];
  for (let v = start; v <= max + spacing * 0.001; v += spacing) {
    ticks.push(Number(v.toPrecision(12)));
  }
  if (ticks.length === 0) return [min, max];
  return ticks;
}

function buildZoomDomains(x1, x2, y1, y2, dataType, { snap = true } = {}) {
  const left = Math.min(x1, x2);
  const right = Math.max(x1, x2);
  const bottom = Math.min(y1, y2);
  const top = Math.max(y1, y2);
  const xNice = niceAxis(left, right);
  const yNice = computeScientificYAxis([bottom, top], dataType);

  if (snap) {
    return {
      left: xNice.min,
      right: xNice.max,
      bottom: yNice.min,
      top: yNice.max,
      xTicks: xNice.ticks,
      yTicks: yNice.ticks,
      xSpacing: xNice.tickSpacing,
      ySpacing: yNice.tickSpacing,
    };
  }

  return {
    left,
    right,
    bottom,
    top,
    xTicks: buildTicksInRange(left, right, xNice.tickSpacing),
    yTicks: buildTicksInRange(bottom, top, yNice.tickSpacing),
    xSpacing: xNice.tickSpacing,
    ySpacing: yNice.tickSpacing,
  };
}

function zoomAroundAnchor(domains, anchor, direction, dataType) {
  const zoomFactor = direction < 0 ? 0.9 : 1.1;
  const xSpan = domains.right - domains.left;
  const ySpan = domains.top - domains.bottom;
  if (xSpan <= 0 || ySpan <= 0) return null;

  const nextXSpan = xSpan * zoomFactor;
  const nextYSpan = ySpan * zoomFactor;
  const xRatio = (anchor.x - domains.left) / xSpan;
  const yRatio = (anchor.y - domains.bottom) / ySpan;

  const left = anchor.x - nextXSpan * xRatio;
  const right = left + nextXSpan;

  const bottom = anchor.y - nextYSpan * yRatio;
  const top = bottom + nextYSpan;

  return buildZoomDomains(left, right, bottom, top, dataType, { snap: false });
}

function hasChartPoints(series) {
  return series.some((s) => Array.isArray(s.xValues) && s.xValues.length > 0);
}


function normalizeSeries(series) {
  return series.map((s) => {
    const yUnit = s.yUnit ?? s.dataUnit ?? "Unknown";
    const yValues = s.yValues ?? [];
    return {
      ...s,
      xValues: s.xValues ?? [],
      yValues,
      yUnit,
      xUnit:
        s.xUnit ??
        s.timeUnit ??
        resolveTimeUnitFromDef(s.xUnitDef ?? s.timeUnitDef) ??
        "",
    };
  });
}

function computeScientificYAxis(yValues, dataType) {
  if (!yValues.length) return niceAxis(0, 1);
  const yMin = Math.min(...yValues);
  const yMax = Math.max(...yValues);
  const span = yMax - yMin || Math.abs(yMax) || 1;
  const type = String(dataType ?? '').toLowerCase();
  const anchorZero =
    yMin >= 0 &&
    (type.includes('absorbance') ||
      type.includes('fluorescence') ||
      type.includes('transmittance') ||
      type.includes('amount') ||
      type === 'unknown');
  const pad = span * 0.06;
  const axisMin = anchorZero ? 0 : yMin - pad;
  const axisMax = yMax + pad;
  return niceAxis(axisMin, axisMax);
}

const PEAK_ANALYSIS_DATA_TYPES = new Set([
  'peakarea',
  'absorbance',
  'fluorescence',
  'transmittance',
]);

function normalizePeakAnalysisDataType(rawType, yUnit, fallbackDisplayType) {
  const t = String(rawType ?? '').toLowerCase().trim();
  if (t === 'abs' || t === 'dimensionless' || t.includes('absorbance')) return 'absorbance';
  if (t === 'peak-area' || t === 'peak_area') return 'peakarea';
  if (t === 'fluorescence' || t.includes('fluorescence')) return 'fluorescence';
  if (t === 'transmittance' || t.includes('transmittance')) return 'transmittance';
  if (t === 'peakarea') return 'peakarea';
  if (t === 'conc') return 'concentration';
  if (t === 'concentration') return 'concentration';
  if (t === 'amount') return 'amount';

  if (!t || t === 'unknown' || t === 'unknown/inconsistent') {
    const display = String(fallbackDisplayType ?? '').toLowerCase();
    if (display.includes('absorbance')) return 'absorbance';
    if (display.includes('fluorescence')) return 'fluorescence';
    if (display.includes('transmittance')) return 'transmittance';

    const unit = String(yUnit ?? '').toLowerCase();
    if (unit === 'dimensionless' || unit === 'a.u.' || unit === 'au' || unit === 'u.a.') {
      return 'absorbance';
    }
  }
  return t;
}

function isPeakAnalysisEligible(dataType) {
  return PEAK_ANALYSIS_DATA_TYPES.has(String(dataType ?? '').toLowerCase());
}

const UNIT_CONVERSION_DATA_TYPES = new Set([
  'concentration',
  'amount',
  'peakarea',
  ...PEAK_ANALYSIS_DATA_TYPES,
]);

function isUnitConversionEligible(dataType) {
  return UNIT_CONVERSION_DATA_TYPES.has(String(dataType ?? '').toLowerCase());
}

function buildYAxisLabel(yAxisLabel, unit, dataType) {
  const base =
    dataType && dataType !== "Unknown"
      ? dataType
      : cleanLabelStatic(yAxisLabel).replace(/\([^)]*\)\s*$/, "").trim() || "Value";
  return unit ? `${base} (${unit})` : base;
}

function cleanLabelStatic(label) {
  if (typeof label !== "string") return String(label ?? "");
  return label
    .replace(/\s*\(\s*(undefined|null|NaN)\s*\)/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function resolveTimeUnitFromDef(unitDef) {
  if (!unitDef) return "";
  if (typeof unitDef === "string") return unitDef.trim();
  if (unitDef.name) return String(unitDef.name);
  if (unitDef.id) return String(unitDef.id);
  const bu = unitDef.base_units?.[0];
  if (bu?.kind) return String(bu.kind);
  return "";
}

function buildTimeAxisLabel(xAxisLabel, seriesUnits) {
  const cleaned = cleanLabelStatic(xAxisLabel);
  const propMatch = cleaned.match(/\(([^)]+)\)\s*$/);
  const propUnit = propMatch?.[1]?.trim();
  const validPropUnit =
    propUnit && propUnit.length > 0 && !/^(undefined|null|nan)$/i.test(propUnit)
      ? propUnit
      : "";
  const uniqueSeriesUnits = [...new Set(seriesUnits.filter(Boolean))];
  const seriesUnit =
    uniqueSeriesUnits.length === 1 ? uniqueSeriesUnits[0] : "";
  const effectiveUnit = validPropUnit || seriesUnit;
  return effectiveUnit ? `Time (${effectiveUnit})` : "Time";
}

// Helper: Get all unique Y-units across series
function getUniqueYUnits(normalizedSeries) {
  const units = normalizedSeries
    .map((s) => s.yUnit)
    .filter((u) => u && u !== "Unknown" && u !== "Mixed units");
  return [...new Set(units)];
}

// Helper: Check if two units are compatible for conversion
function areUnitsCompatible(unit1, unit2) {
  if (!unit1 || !unit2) return false;
  try {
    const sig1 = MetricConverter.getSignature(unit1);
    const sig2 = MetricConverter.getSignature(unit2);
    return MetricConverter.areCompatible(sig1, sig2);
  } catch {
    return false;
  }
}

// Helper: Display units every source unit converts to.
//
// Built from the unit library's suggestion list for the source's quantity
// class — so "mM" offers M, µM, nM, mol/L, … — plus the source spellings
// themselves, de-duplicated by canonical form so "mM" and "mmol/L" are not
// both listed (the source spelling wins). Nothing is hard-coded here: a unit
// the library cannot classify simply offers only the source units, and every
// candidate is still checked dimensionally against *all* sources.
function getCompatibleUnits(sourceUnits) {
  if (!sourceUnits || sourceUnits.length === 0) return [];
  const candidates = [...sourceUnits];
  for (const source of sourceUnits) {
    candidates.push(...suggestUnits(source).compatible);
  }
  const seen = new Set();
  const out = [];
  for (const unit of candidates) {
    const check = describeUnitInput(unit);
    const key = check.ok && check.canonical ? check.canonical : unit;
    if (seen.has(key)) continue;
    if (!sourceUnits.every((su) => areUnitsCompatible(su, unit))) continue;
    seen.add(key);
    out.push(unit);
  }
  return out;
}

// Helper: Convert a series to a different unit
function convertSeriesYValues(series, fromUnit, toUnit) {
  if (!fromUnit || !toUnit || fromUnit === toUnit) {
    return series;
  }

  if (!areUnitsCompatible(fromUnit, toUnit)) {
    return series;
  }

  try {
    const convertedYValues = series.yValues.map((v) => {
      if (typeof v !== "number" || !Number.isFinite(v)) return v;
      return MetricConverter.convert(v, fromUnit, toUnit);
    });

    return {
      ...series,
      yValues: convertedYValues,
      yUnit: toUnit,
    };
  } catch (error) {
    console.warn(`Unit conversion failed for ${fromUnit} → ${toUnit}:`, error);
    return series;
  }
}

/**
 * An initial *concentration* has no place on an optical axis — absorbance,
 * fluorescence and transmittance are not concentrations, and a scalar peak
 * area is not a curve at all.
 */
function isOpticalDataType(rawType, yUnit, fallbackDisplayType) {
  const t = normalizePeakAnalysisDataType(rawType, yUnit, fallbackDisplayType);
  return PEAK_ANALYSIS_DATA_TYPES.has(t);
}

const EMPTY_MARKERS = Object.freeze([]);

/**
 * Resolves the reference lines for the species' declared concentrations in
 * the chart's current y unit.
 *
 * `concentrationMarkers` (from the panel) covers every species on the
 * measurement, including ones with no recorded data; a marker whose species
 * has a displayed series borrows that series' colour and converted unit,
 * any other gets a colour of its own past the series palette. Series that
 * carry an `initial` of their own but have no marker (a caller that passes
 * none) are still marked. A value whose unit is not convertible to the axis
 * unit is dropped rather than drawn on the wrong scale, and an optical axis
 * (absorbance, fluorescence, transmittance) never gets a concentration line.
 */
function resolveConcentrationMarkers({
  originalSeries,
  convertedSeries,
  concentrationMarkers,
  effectiveDataType,
  hasMultipleDataTypes,
  chartType,
  axisUnit,
}) {
  const lines = [];
  const extraColorBySpecies = new Map();
  const covered = new Set();

  const toAxis = (value, fromUnit, toUnit) => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    if (!fromUnit || !toUnit || fromUnit === toUnit) return value;
    if (!areUnitsCompatible(fromUnit, toUnit)) return null;
    try {
      const out = MetricConverter.convert(value, fromUnit, toUnit);
      return Number.isFinite(out) ? out : null;
    } catch {
      return null;
    }
  };

  const push = ({ speciesId, title, initial, prepared, fromUnit, toUnit, seriesIndex, colorIndex }) => {
    const initialValue = toAxis(initial, fromUnit, toUnit);
    const preparedValue = toAxis(prepared, fromUnit, toUnit);
    if (initialValue != null) {
      lines.push({ key: `${speciesId}-initial`, title, kind: 'initial', value: initialValue, seriesIndex, colorIndex });
    }
    // A prepared amount equal to the initial one would only double the line.
    if (preparedValue != null && preparedValue !== initialValue) {
      lines.push({ key: `${speciesId}-prepared`, title, kind: 'prepared', value: preparedValue, seriesIndex, colorIndex });
    }
  };

  for (const m of concentrationMarkers ?? []) {
    if (!m?.speciesId) continue;
    if (hasMultipleDataTypes && m.dataType && chartType && m.dataType !== chartType) continue;
    if (isOpticalDataType(m.dataType, m.unit, effectiveDataType)) continue;
    const seriesIndex = convertedSeries.findIndex(
      (s) => s.speciesId === m.speciesId && (!m.dataType || !s.dataType || s.dataType === m.dataType),
    );
    let colorIndex;
    let toUnit;
    if (seriesIndex >= 0) {
      colorIndex = seriesIndex;
      toUnit = convertedSeries[seriesIndex].yUnit;
    } else {
      if (!extraColorBySpecies.has(m.speciesId)) {
        extraColorBySpecies.set(m.speciesId, convertedSeries.length + extraColorBySpecies.size);
      }
      colorIndex = extraColorBySpecies.get(m.speciesId);
      toUnit = axisUnit;
    }
    covered.add(m.speciesId);
    push({
      speciesId: m.speciesId,
      title: m.title || m.speciesId,
      initial: m.initial,
      prepared: m.prepared,
      fromUnit: m.unit,
      toUnit,
      seriesIndex: seriesIndex >= 0 ? seriesIndex : null,
      colorIndex,
    });
  }

  convertedSeries.forEach((s, index) => {
    const speciesId = s.speciesId ?? s.title;
    if (covered.has(speciesId)) return;
    const original = originalSeries[index] ?? s;
    if (isOpticalDataType(s.dataType, original.yUnit, effectiveDataType)) return;
    covered.add(speciesId);
    push({
      speciesId,
      title: s.title,
      initial: s.initial,
      prepared: s.prepared,
      fromUnit: s.initialUnit || original.yUnit,
      toUnit: s.yUnit,
      seriesIndex: index,
      colorIndex: index,
    });
  });

  return { lines, extraColorCount: extraColorBySpecies.size };
}

const InitialLinesIcon = (props) => (
  <svg
    viewBox="0 0 16 16"
    width="16"
    height="16"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    aria-hidden
    {...props}
  >
    <path d="M2 5.5h12" strokeDasharray="1.5 2.4" />
    <path d="M2 11.5c2.5 0 3.5-4 6-4s3.5 3 6 3" />
  </svg>
);

/** @type {import("react").FC<any>} */
const MultiLineChart = React.memo(function MultiLineChart({
  series = [],
  concentrationMarkers = EMPTY_MARKERS,
  xAxisLabel = "X Axis",
  yAxisLabel = "Y Axis",
  title,
  dataType,
  readOnly = false,
  measurementKey,
  speciesMolecularMass = {},
  seriesMeasurementCounts = {},
  onApplyPeakAnalysis,
  onDeriveSeries,
  onSaveAnalysisParameter,
}) {
  const normalizedSeries = useMemo(() => normalizeSeries(series), [series]);

  // A measurement can now hold several kinds of series for the same species —
  // a measured absorbance curve and a Beer-Lambert-derived concentration curve,
  // for instance. Those share an x axis but nothing else: their y values are
  // different quantities in different units and typically orders of magnitude
  // apart, so drawing them together squashes one flat against the axis and
  // makes the shared y axis meaningless. When more than one kind is present the
  // chart shows one kind at a time, chosen here.
  const availableDataTypes = useMemo(() => {
    const seen = [];
    for (const s of normalizedSeries) {
      const t = s.dataType || 'unspecified';
      if (!seen.includes(t)) seen.push(t);
    }
    return seen;
  }, [normalizedSeries]);

  const hasMultipleDataTypes = availableDataTypes.length > 1;
  const typesKey = availableDataTypes.join('|');
  const [chartType, setChartType] = useState(availableDataTypes[0] ?? '');
  const [lastTypesKey, setLastTypesKey] = useState(typesKey);
  if (lastTypesKey !== typesKey) {
    // Adjusted during render rather than in an effect so the chart never paints
    // a frame filtered by a type this measurement no longer has.
    setLastTypesKey(typesKey);
    setChartType(availableDataTypes[0] ?? '');
  }

  const displaySeries = useMemo(() => {
    if (!hasMultipleDataTypes || !chartType) return normalizedSeries;
    return normalizedSeries.filter(
      (s) => (s.dataType || 'unspecified') === chartType,
    );
  }, [normalizedSeries, hasMultipleDataTypes, chartType]);

  // The `dataType` prop is the measurement's *aggregate* type, which the panel
  // sets to "Unknown/Inconsistent" the moment a measurement holds more than one
  // kind of series. That is the right answer for the measurement as a whole and
  // the wrong one for a chart now showing a single kind, so once filtering is
  // active the selected type takes over everywhere the type is used to label or
  // scale the y axis.
  const effectiveDataType =
    hasMultipleDataTypes && chartType ? chartType : dataType;

  const hasData = displaySeries.length > 0 && hasChartPoints(displaySeries);
  const [selectedSeriesIndex, setSelectedSeriesIndex] = useState(0);

  // Unit conversion state
  const uniqueYUnits = useMemo(
    () => getUniqueYUnits(displaySeries),
    [displaySeries],
  );

  const compatibleDisplayUnits = useMemo(
    () => getCompatibleUnits(uniqueYUnits),
    [uniqueYUnits],
  );

  // The unit the y axis is drawn in. A single-unit measurement starts in its
  // own unit and can be re-expressed in any compatible one (mM → M); mixed but
  // convertible units start in the first shared option. Derived rather than
  // synced, so a pick that stops being compatible when the measurement
  // changes falls back on its own instead of leaving a stale unit behind.
  const defaultDisplayUnit =
    uniqueYUnits.length === 1 ? uniqueYUnits[0] : (compatibleDisplayUnits[0] ?? "");
  const [chosenDisplayUnit, setDisplayUnit] = useState("");
  const displayUnit =
    chosenDisplayUnit && compatibleDisplayUnits.includes(chosenDisplayUnit)
      ? chosenDisplayUnit
      : defaultDisplayUnit;
  const canPickDisplayUnit = compatibleDisplayUnits.length > 1;

  useEffect(() => {
    setSelectedSeriesIndex((prev) =>
      prev < displaySeries.length ? prev : 0,
    );
  }, [displaySeries.length, measurementKey, chartType]);

  const originalYUnit = useMemo(() => {
    const units = [...new Set(displaySeries.map((s) => s.yUnit).filter(Boolean))];
    return units.length === 1 ? units[0] : units.length > 1 ? "Mixed units" : "";
  }, [displaySeries]);

  // Re-express every series in the display unit (a series already in it is
  // passed through untouched).
  const convertedSeries = useMemo(() => {
    if (!displayUnit) return displaySeries;

    return displaySeries.map((s) => {
      const fromUnit = s.yUnit || originalYUnit;
      if (fromUnit === displayUnit) return s;
      return convertSeriesYValues(s, fromUnit, displayUnit);
    });
  }, [displaySeries, displayUnit, originalYUnit]);

  // Reference lines at each species' declared initial / prepared
  // concentration. Off on every load — they crowd the first view of a
  // measurement — and switched on per chart; the button only appears when the
  // current view has at least one line to show.
  const [showInitialLines, setShowInitialLines] = useState(false);
  const toggleInitialLines = useCallback(() => setShowInitialLines((prev) => !prev), []);
  const { lines: concentrationLines, extraColorCount } = useMemo(
    () =>
      resolveConcentrationMarkers({
        originalSeries: displaySeries,
        convertedSeries,
        concentrationMarkers,
        effectiveDataType,
        hasMultipleDataTypes,
        chartType,
        axisUnit: displayUnit || originalYUnit,
      }),
    [displaySeries, convertedSeries, concentrationMarkers, effectiveDataType, hasMultipleDataTypes, chartType, displayUnit, originalYUnit],
  );
  const hasConcentrationLines = concentrationLines.length > 0;
  // Must keep a stable reference while hidden: it feeds the y-axis memo, and
  // a fresh array each render would reset the zoom state every render.
  const visibleConcentrationLines = showInitialLines ? concentrationLines : EMPTY_MARKERS;
  const hasPreparedLines = visibleConcentrationLines.some((l) => l.kind === 'prepared');

  const colors = useMemo(
    () => (hasData ? generateColors(displaySeries.length + extraColorCount) : []),
    [convertedSeries.length, extraColorCount, hasData],
  );

  const selectedSeries = convertedSeries[selectedSeriesIndex] ?? null;
  const peakAnalysisData = useMemo(() => {
    if (!selectedSeries) return null;
    const rawType = selectedSeries.dataType ?? effectiveDataType;
    const normalizedType = normalizePeakAnalysisDataType(
      rawType,
      selectedSeries.yUnit,
      dataType,
    );
    return {
      species_id: selectedSeries.speciesId ?? selectedSeries.title,
      data_type: normalizedType,
      // The document's own value, un-normalized. `data_type` above is
      // normalized for the analysis logic ('abs' and 'dimensionless' both
      // become 'absorbance'), which makes it the wrong key for finding these
      // series again in the document — matching on it would miss every
      // measurement whose stored type needed normalizing.
      source_data_type: selectedSeries.dataType ?? rawType,
      time: selectedSeries.xValues ?? [],
      data: selectedSeries.yValues ?? [],
      data_unit: selectedSeries.yUnitDef ?? selectedSeries.yUnit,
      initial: selectedSeries.initial,
      prepared: selectedSeries.prepared,
    };
  }, [selectedSeries, effectiveDataType]);

  const hasIntegratableSeries =
    peakAnalysisData?.data_type === 'peakarea' ||
    (peakAnalysisData?.time?.length >= 2 &&
      peakAnalysisData?.data?.length === peakAnalysisData?.time?.length);

  const canPeakIntegrate =
    peakAnalysisData &&
    isPeakAnalysisEligible(peakAnalysisData.data_type) &&
    hasIntegratableSeries;

  const canUnitConvert =
    peakAnalysisData &&
    isUnitConversionEligible(peakAnalysisData.data_type) &&
    ((peakAnalysisData.data?.length ?? 0) > 0 ||
      peakAnalysisData.initial != null ||
      peakAnalysisData.prepared != null);

  // Differentiation is not restricted to the absorbance/fluorescence/
  // transmittance set integration uses: the slope of a concentration curve is a
  // reaction rate, which is one of the most useful readings here.
  const canDifferentiate =
    peakAnalysisData &&
    peakAnalysisData.data_type !== 'peakarea' &&
    peakAnalysisData.time?.length >= 2 &&
    peakAnalysisData.data?.length === peakAnalysisData.time?.length;

  const cleanLabel = useCallback((label) => {
    if (typeof label !== 'string') return label;
    return label
      .replace(/\s*\(\s*(undefined|null|NaN)\s*\)/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
  }, []);

  const activeYUnit = displayUnit || originalYUnit;
  const seriesTimeUnits = useMemo(
    () => normalizedSeries.map((s) => s.xUnit).filter(Boolean),
    [normalizedSeries],
  );

  const xLabel = useMemo(
    () => buildTimeAxisLabel(xAxisLabel, seriesTimeUnits),
    [xAxisLabel, seriesTimeUnits],
  );

  const yLabel = useMemo(
    () => buildYAxisLabel(yAxisLabel, activeYUnit, effectiveDataType),
    [yAxisLabel, activeYUnit, effectiveDataType],
  );

  const chartConfig = useMemo(() => {
    const config = {};
    convertedSeries.forEach((s, index) => {
      config[`series${index}`] = { label: s.title, color: colors[index] };
    });
    return config;
  }, [convertedSeries, colors]);

  const transformedData = useMemo(() => {
    const dataMap = new Map();
    convertedSeries.forEach((s, seriesIndex) => {
      s.xValues.forEach((x, i) => {
        if (!dataMap.has(x)) dataMap.set(x, { x });
        dataMap.get(x)[`series${seriesIndex}`] = s.yValues[i];
      });
    });
    return Array.from(dataMap.values()).sort((a, b) => a.x - b.x);
  }, [convertedSeries]);

  const fullXAxis = useMemo(() => {
    const xValues = convertedSeries.flatMap((s) => s.xValues ?? []);
    const rawMax = xValues.length ? Math.max(...xValues) : 0;
    return niceAxis(0, rawMax * 1.02 || 1);
  }, [convertedSeries]);

  const fullYAxis = useMemo(() => {
    const yValues = convertedSeries.flatMap((s) => s.yValues ?? []);
    // A line that sits above or below every data point would otherwise be
    // clipped by the axis fitted to the data alone.
    const lineValues = visibleConcentrationLines.map((l) => l.value);
    return computeScientificYAxis([...yValues, ...lineValues], effectiveDataType);
  }, [convertedSeries, dataType, visibleConcentrationLines]);

  const fullXAxisRef = useRef(fullXAxis);
  fullXAxisRef.current = fullXAxis;
  const fullYAxisRef = useRef(fullYAxis);
  fullYAxisRef.current = fullYAxis;

  const chartContainerRef = useRef(null);
  // Latest y-axis width for the pointer handlers' plot-rect fallback.
  const yAxisWidthRef = useRef(Y_AXIS_WIDTH);
  const zoomStateRef = useRef(null);
  const panSessionRef = useRef(null);
  const isSelectingRef = useRef(false);
  const dragSessionRef = useRef(null);
  const [panSession, setPanSession] = useState(null);

  const makeDefaultZoomState = useCallback(
    () => ({
      left: 0,
      right: fullXAxis.max,
      refAreaLeft: '',
      refAreaRight: '',
      refAreaTop: '',
      refAreaBottom: '',
      top: fullYAxis.max,
      bottom: fullYAxis.min,
      xTicks: fullXAxis.ticks,
      yTicks: fullYAxis.ticks,
      xSpacing: fullXAxis.tickSpacing,
      ySpacing: fullYAxis.tickSpacing,
    }),
    [fullXAxis, fullYAxis],
  );

  const [zoomState, setZoomState] = useState(makeDefaultZoomState);
  zoomStateRef.current = zoomState;

  const getDomains = useCallback(
    () => ({
      left: zoomStateRef.current.left,
      right: zoomStateRef.current.right,
      bottom: zoomStateRef.current.bottom,
      top: zoomStateRef.current.top,
    }),
    [],
  );

  const didMountRef = useRef(false);
  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    setZoomState(makeDefaultZoomState());
    setPanSession(null);
    panSessionRef.current = null;
    isSelectingRef.current = false;
    dragSessionRef.current = null;
  }, [makeDefaultZoomState]);

  const clearSelection = useCallback(() => {
    setZoomState((prev) => ({
      ...prev,
      refAreaLeft: '',
      refAreaRight: '',
      refAreaTop: '',
      refAreaBottom: '',
    }));
  }, []);

  const applySelectionZoom = useCallback(() => {
    setZoomState((prev) => {
      const {
        refAreaLeft,
        refAreaRight,
        refAreaTop,
        refAreaBottom,
        left,
        right,
        bottom,
        top,
      } = prev;

      if (
        refAreaLeft === ''
        || refAreaRight === ''
        || refAreaTop === ''
        || refAreaBottom === ''
      ) {
        return {
          ...prev,
          refAreaLeft: '',
          refAreaRight: '',
          refAreaTop: '',
          refAreaBottom: '',
        };
      }

      const x1 = Math.min(refAreaLeft, refAreaRight);
      const x2 = Math.max(refAreaLeft, refAreaRight);
      const y1 = Math.min(refAreaTop, refAreaBottom);
      const y2 = Math.max(refAreaTop, refAreaBottom);
      const minXSpan = (right - left) * 0.005;
      const minYSpan = (top - bottom) * 0.005;

      if (x2 - x1 < minXSpan || y2 - y1 < minYSpan) {
        return {
          ...prev,
          refAreaLeft: '',
          refAreaRight: '',
          refAreaTop: '',
          refAreaBottom: '',
        };
      }

      return {
        ...buildZoomDomains(x1, x2, y1, y2, effectiveDataType),
        refAreaLeft: '',
        refAreaRight: '',
        refAreaTop: '',
        refAreaBottom: '',
      };
    });
  }, [dataType]);

  const zoomOut = useCallback(() => {
    setZoomState(makeDefaultZoomState());
    setPanSession(null);
    panSessionRef.current = null;
    isSelectingRef.current = false;
    dragSessionRef.current = null;
  }, [makeDefaultZoomState]);

  useEffect(() => {
    const el = chartContainerRef.current;
    if (!el || !hasData) return undefined;

    const DRAG_THRESHOLD_PX = 4;
    // getBoundingClientRect() forces a synchronous layout read; querying it on
    // every raw pointermove/wheel event (which fire far more often than the
    // browser can paint) is what causes the layout-thrash/low-framerate
    // pattern. Cache it for the lifetime of one gesture and refresh lazily
    // instead — the plot area doesn't resize mid-drag/mid-scroll in practice.
    let cachedPlotRect = null;
    const getCachedPlotRect = () => {
      if (!cachedPlotRect) cachedPlotRect = getPlotRect(el, yAxisWidthRef.current);
      return cachedPlotRect;
    };

    // Continuous native events (wheel deltas, pointermove while dragging) can
    // fire many times per animation frame. Batch each gesture's state update
    // through rAF, mirroring the reference chart's low update-frequency
    // model, so at most one setState (and one recharts redraw) happens per
    // painted frame instead of one per raw event.
    const wheelFrame = rafThrottle((clientX, clientY, deltaY) => {
      const plotRect = getCachedPlotRect();
      const domains = getDomains();
      const anchor = pointerToData(clientX, clientY, plotRect, domains);
      if (!anchor) return;

      const next = zoomAroundAnchor(domains, anchor, deltaY, effectiveDataType);
      if (!next) return;

      const fx = fullXAxisRef.current;
      const fy = fullYAxisRef.current;
      const minXSpan = (fx.max - fx.min) * 0.15;
      const minYSpan = (fy.max - fy.min) * 0.15;
      if (next.right - next.left < minXSpan || next.top - next.bottom < minYSpan) return;

      setZoomState((prev) => ({
        ...prev,
        ...next,
        refAreaLeft: '',
        refAreaRight: '',
        refAreaTop: '',
        refAreaBottom: '',
      }));
    });

    const onWheel = (e) => {
      if (!e.shiftKey) return;
      e.preventDefault();
      e.stopPropagation();
      wheelFrame.run(e.clientX, e.clientY, e.deltaY);
    };

    const onDoubleClick = (e) => {
      if (shouldIgnoreChartPointer(e.target)) return;
      e.preventDefault();
      zoomOut();
    };

    const onPointerDown = (e) => {
      if (e.button !== 0 || shouldIgnoreChartPointer(e.target)) return;

      cachedPlotRect = null;
      const plotRect = getCachedPlotRect();
      const coords = pointerToData(e.clientX, e.clientY, plotRect, getDomains());
      if (!coords) return;

      if (e.ctrlKey) {
        // Ctrl+drag → zoom box selection
        panSessionRef.current = null;
        setPanSession(null);
        isSelectingRef.current = false;
        dragSessionRef.current = {
          pointerId: e.pointerId,
          startClientX: e.clientX,
          startClientY: e.clientY,
          startCoords: coords,
        };
        return;
      }

      // Plain drag → pan
      const session = {
        startClientX: e.clientX,
        startClientY: e.clientY,
        startDomains: getDomains(),
      };
      panSessionRef.current = session;
      setPanSession(session);
      isSelectingRef.current = false;
      dragSessionRef.current = null;
      clearSelection();
      el.setPointerCapture(e.pointerId);
    };

    const panFrame = rafThrottle((clientX, clientY) => {
      const session = panSessionRef.current;
      if (!session) return;
      const plotRect = getCachedPlotRect();
      if (!plotRect) return;

      const xSpan = session.startDomains.right - session.startDomains.left;
      const ySpan = session.startDomains.top - session.startDomains.bottom;
      const xShift = -((clientX - session.startClientX) / plotRect.width) * xSpan;
      const yShift = ((clientY - session.startClientY) / plotRect.height) * ySpan;

      const next = buildZoomDomains(
        session.startDomains.left + xShift,
        session.startDomains.right + xShift,
        session.startDomains.bottom + yShift,
        session.startDomains.top + yShift,
        effectiveDataType,
        { snap: false },
      );
      setZoomState((prev) => ({
        ...prev,
        ...next,
        refAreaLeft: '',
        refAreaRight: '',
        refAreaTop: '',
        refAreaBottom: '',
      }));
    });

    const selectFrame = rafThrottle((clientX, clientY) => {
      const plotRect = getCachedPlotRect();
      const coords = pointerToData(clientX, clientY, plotRect, getDomains());
      if (!coords) return;

      setZoomState((prev) => ({
        ...prev,
        refAreaRight: coords.x,
        refAreaBottom: coords.y,
      }));
    });

    const onPointerMove = (e) => {
      const session = panSessionRef.current;
      const drag = dragSessionRef.current;

      if (session && el.hasPointerCapture(e.pointerId)) {
        panFrame.run(e.clientX, e.clientY);
        return;
      }

      if (!drag || drag.pointerId !== e.pointerId) return;

      if (!el.hasPointerCapture(e.pointerId)) {
        const moved = Math.hypot(
          e.clientX - drag.startClientX,
          e.clientY - drag.startClientY,
        );
        if (moved < DRAG_THRESHOLD_PX) return;
        el.setPointerCapture(e.pointerId);
        isSelectingRef.current = true;
        setZoomState((prev) => ({
          ...prev,
          refAreaLeft: drag.startCoords.x,
          refAreaRight: drag.startCoords.x,
          refAreaTop: drag.startCoords.y,
          refAreaBottom: drag.startCoords.y,
        }));
        return;
      }

      selectFrame.run(e.clientX, e.clientY);
    };

    const onPointerUp = (e) => {
      const drag = dragSessionRef.current;
      dragSessionRef.current = null;

      if (!el.hasPointerCapture(e.pointerId)) {
        return;
      }

      el.releasePointerCapture(e.pointerId);
      panFrame.cancel();
      selectFrame.cancel();

      if (panSessionRef.current) {
        panSessionRef.current = null;
        setPanSession(null);
        return;
      }

      if (isSelectingRef.current) {
        isSelectingRef.current = false;
        applySelectionZoom();
      }
    };

    const onPointerCancel = (e) => {
      if (el.hasPointerCapture(e.pointerId)) {
        el.releasePointerCapture(e.pointerId);
      }
      panFrame.cancel();
      selectFrame.cancel();
      isSelectingRef.current = false;
      panSessionRef.current = null;
      setPanSession(null);
      dragSessionRef.current = null;
      clearSelection();
    };

    el.addEventListener('wheel', onWheel, { passive: false, capture: true });
    el.addEventListener('dblclick', onDoubleClick);
    el.addEventListener('pointerdown', onPointerDown);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerup', onPointerUp);
    el.addEventListener('pointercancel', onPointerCancel);

    return () => {
      wheelFrame.cancel();
      panFrame.cancel();
      selectFrame.cancel();
      el.removeEventListener('wheel', onWheel, { capture: true });
      el.removeEventListener('dblclick', onDoubleClick);
      el.removeEventListener('pointerdown', onPointerDown);
      el.removeEventListener('pointermove', onPointerMove);
      el.removeEventListener('pointerup', onPointerUp);
      el.removeEventListener('pointercancel', onPointerCancel);
    };
  }, [hasData, effectiveDataType, getDomains, clearSelection, applySelectionZoom, zoomOut]);

  const seriesLegend = useMemo(() => {
    if (displaySeries.length <= 1) return null;
    return (
      <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1 pb-1.5 max-w-full">
        {displaySeries.map((s, index) => {
          const isSelected = index === selectedSeriesIndex;
          return (
            <button
              key={`${index}-${s.title}`}
              type="button"
              onClick={() => setSelectedSeriesIndex(index)}
              className={`inline-flex items-center gap-1.5 rounded-md px-1.5 py-0.5 text-xs transition-colors ${
                isSelected
                  ? 'bg-primary/10 text-foreground ring-1 ring-primary/30'
                  : 'text-muted-foreground hover:text-foreground hover:bg-muted/60'
              }`}
              aria-pressed={isSelected}
              aria-label={`Select series ${s.title}`}
            >
              <span
                className="h-2 w-2 shrink-0 rounded-[2px]"
                style={{ backgroundColor: colors[index] }}
              />
              {s.title}
            </button>
          );
        })}
      </div>
    );
  }, [displaySeries, selectedSeriesIndex, colors]);

  const isZoomed = useMemo(() => {
    const xEps = fullXAxis.tickSpacing * 0.01 || 1e-9;
    const yEps = fullYAxis.tickSpacing * 0.01 || 1e-9;
    return (
      zoomState.left > xEps
      || zoomState.right < fullXAxis.max - xEps
      || zoomState.top < fullYAxis.max - yEps
      || zoomState.bottom > fullYAxis.min + yEps
    );
  }, [zoomState, fullXAxis, fullYAxis]);

  const isSelecting = hasActiveSelection(zoomState);
  // While actively panning/box-selecting, zoomState updates every animation
  // frame — re-rendering every series' dots (one SVG <circle> per data point)
  // on each of those frames is the dominant CPU cost for larger datasets.
  // Drop dots and freeze recharts' own mouse-tracking for the gesture's
  // duration; both come back the instant it ends.
  const isInteracting = Boolean(panSession) || isSelecting;
  const chartCursor = panSession
    ? 'cursor-grabbing'
    : isSelecting
      ? 'cursor-crosshair'
      : 'cursor-grab';

  // Each rendered dot is one SVG <circle> node; a chart with several series of
  // a few hundred points each produces thousands of nodes that recharts must
  // lay out and the browser must paint on every re-render. Past a budget the
  // dots visually merge into the line anyway, so skip them and keep only the
  // stroke — the single hover activeDot stays for readability.
  const DOT_POINT_BUDGET = 800;
  const totalPoints = useMemo(
    () => convertedSeries.reduce((sum, s) => sum + (s.xValues?.length ?? 0), 0),
    [convertedSeries],
  );
  const shouldSkipDots = isInteracting || totalPoints > DOT_POINT_BUDGET;

  const xTickFormatter = useCallback(
    (value) => formatAxisTick(value, zoomState.xSpacing),
    [zoomState.xSpacing],
  );
  const yTickFormatter = useCallback(
    (value) => formatAxisTick(value, zoomState.ySpacing),
    [zoomState.ySpacing],
  );
  const yAxisWidth = useMemo(
    () => tickLabelWidth((zoomState.yTicks ?? []).map(yTickFormatter), 11, Y_AXIS_WIDTH - 8),
    [zoomState.yTicks, yTickFormatter],
  );
  yAxisWidthRef.current = yAxisWidth;

  if (!hasData) {
    return (
      <Card className="mt-2">
        {title && (
          <CardHeader className="pb-2">
            <CardTitle className="text-base text-center">{title}</CardTitle>
          </CardHeader>
        )}
        <CardContent>
          <Empty className="border border-dashed py-10">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <BarChart3 />
              </EmptyMedia>
              <EmptyTitle>No measurement data</EmptyTitle>
              <EmptyDescription>
                Add time-series or replicate data to this measurement to plot a chart.
              </EmptyDescription>
            </EmptyHeader>
            <EmptyContent />
          </Empty>
        </CardContent>
      </Card>
    );
  }

  const selectedMw =
    selectedSeries?.speciesId != null
      ? speciesMolecularMass[selectedSeries.speciesId]
      : undefined;

  return (
    <Card className="mt-2">
      <CardHeader className="flex flex-col gap-2 space-y-0 pb-2 pt-3 px-4">
        {/*
          CardHeader is a column flex with `items-start`, so this row is only as
          wide as its content unless asked otherwise. With a title that is what
          we want — title then controls, packed left. With no title the row has
          to span the card (`w-full`) before `justify-center` has any free space
          to centre the controls in.
        */}
        <div
          className={`flex flex-row items-center gap-2 min-w-0 ${
            title ? "" : "w-full justify-center"
          }`}
        >
          {title && (
            <CardTitle className="text-base font-medium truncate flex-1 min-w-0 text-left">
              {title}
            </CardTitle>
          )}

          <div
            className={
              title
                ? "flex items-center gap-1.5 shrink-0 ml-auto"
                : "flex flex-wrap items-center justify-center gap-1.5"
            }
          >
            {hasMultipleDataTypes && (
              <div className="flex items-center gap-1 shrink-0">
                <label
                  htmlFor="chart-type-select"
                  className="text-[10px] text-muted-foreground"
                >
                  Chart:
                </label>
                <Select value={chartType} onValueChange={setChartType}>
                  <SelectTrigger
                    id="chart-type-select"
                    className="h-7 w-[min(150px,100%)] text-xs"
                    aria-label="Select which data type to chart"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {availableDataTypes.map((t) => (
                      <SelectItem key={t} value={t} className="text-xs">
                        {t}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {canPickDisplayUnit && (
              <div className="flex items-center gap-1 shrink-0">
                <label htmlFor="display-unit-select" className="text-[10px] text-muted-foreground">
                  Display:
                </label>
                <Select value={displayUnit} onValueChange={setDisplayUnit}>
                  <SelectTrigger
                    id="display-unit-select"
                    className="h-7 w-auto px-2 text-xs"
                    aria-label="Select display unit for chart"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent side="bottom" align="end">
                    {compatibleDisplayUnits.map((unit) => (
                      <SelectItem key={unit} value={unit} className="text-xs">
                        {unit}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {/*
              One button per question, rather than one button hiding three
              tabs. `canPeakIntegrate` gates area, `canUnitConvert` gates
              conversion, and differentiation needs only a series with at least
              two points — any trace has a slope, whether or not its data type
              is one integration knows how to handle.
            */}
            <Suspense fallback={null}>
            {canUnitConvert && (
              <ConvertPopover
                measurementData={peakAnalysisData}
                molecularWeight={selectedMw}
                matchingMeasurements={
                  seriesMeasurementCounts[peakAnalysisData.species_id]?.[
                    peakAnalysisData.source_data_type
                  ] ?? 1
                }
                popoverAlign="end"
                popoverSide="bottom"
                onDeriveSeries={
                  readOnly || !onDeriveSeries ? undefined : onDeriveSeries
                }
              />
            )}
            {canPeakIntegrate && (
              <IntegratePopover
                measurementData={peakAnalysisData}
                popoverAlign="end"
                popoverSide="bottom"
                onApply={
                  readOnly || !onApplyPeakAnalysis
                    ? undefined
                    : (result) =>
                        onApplyPeakAnalysis(peakAnalysisData.species_id, result)
                }
                onSaveParameter={
                  readOnly || !onSaveAnalysisParameter
                    ? undefined
                    : onSaveAnalysisParameter
                }
              />
            )}
            {canDifferentiate && (
              <DifferentiatePopover
                measurementData={peakAnalysisData}
                timeUnit={selectedSeries?.xUnit}
                popoverAlign="end"
                popoverSide="bottom"
                onSaveParameter={
                  readOnly || !onSaveAnalysisParameter
                    ? undefined
                    : onSaveAnalysisParameter
                }
              />
            )}
            </Suspense>

            {hasConcentrationLines && (
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant={showInitialLines ? 'secondary' : 'ghost'}
                      size="icon"
                      className={`size-7 shrink-0 ${showInitialLines ? '' : 'text-muted-foreground'}`}
                      onClick={toggleInitialLines}
                      aria-pressed={showInitialLines}
                      aria-label={showInitialLines ? 'Hide initial concentrations' : 'Show initial concentrations'}
                    >
                      <InitialLinesIcon className="size-4" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="bottom">
                    {showInitialLines ? 'Hide' : 'Show'} initial concentrations
                  </TooltipContent>
                </Tooltip>
              </TooltipProvider>
            )}

            {isZoomed && (
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7 shrink-0"
                      onClick={zoomOut}
                      aria-label="Reset zoom"
                    >
                      <ZoomOut className="size-4" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="left">Reset zoom</TooltipContent>
                </Tooltip>
              </TooltipProvider>
            )}
          </div>
        </div>

        {displaySeries.length > 1 && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] text-muted-foreground shrink-0">Series</span>
            <Select
              value={String(selectedSeriesIndex)}
              onValueChange={(v) => setSelectedSeriesIndex(Number(v))}
            >
              <SelectTrigger className="h-7 w-[min(220px,100%)] text-xs" aria-label="Select series for peak analysis">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {displaySeries.map((s, index) => (
                  <SelectItem key={`${index}-${s.title}`} value={String(index)} className="text-xs">
                    {s.title}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {selectedSeries?.dataType && (
              <Badge variant="secondary" className="text-[10px] font-normal">
                {selectedSeries.dataType}
              </Badge>
            )}
          </div>
        )}
      </CardHeader>
      <CardContent className="px-3 pb-3 pt-0">
        <div className="flex min-w-0 gap-1">
          <div className="flex w-11 shrink-0 items-center justify-center self-stretch">
            <span
              className="text-muted-foreground text-[11px] leading-tight -rotate-90 whitespace-nowrap select-none font-medium"
              aria-hidden
            >
              {yLabel}
            </span>
          </div>
          <div className="min-w-0 flex-1" ref={chartContainerRef}>
            {seriesLegend}
            <ChartContainer
              config={chartConfig}
              minHeight={CHART_HEIGHT}
              className={`h-[420px] w-full min-w-0 select-none touch-none ${chartCursor} ${isInteracting ? 'pointer-events-none' : ''} [&_.recharts-cartesian-axis-tick-value]:tabular-nums [&_.recharts-cartesian-axis-tick-value]:text-[11px]`}
            >
              <ComposedChart
                data={transformedData}
                margin={CHART_MARGIN}
              >
                <CartesianGrid strokeWidth={1} />
                <XAxis
                  dataKey="x"
                  type="number"
                  domain={[zoomState.left, zoomState.right]}
                  ticks={zoomState.xTicks}
                  allowDataOverflow
                  scale="linear"
                  tick={{ className: "text-[11px] tabular-nums fill-muted-foreground" }}
                  tickFormatter={xTickFormatter}
                  tickMargin={4}
                  height={X_AXIS_HEIGHT}
                  axisLine={{ strokeWidth: 1.5 }}
                  tickLine={{ strokeWidth: 1 }}
                />
                <YAxis
                  domain={[zoomState.bottom, zoomState.top]}
                  ticks={zoomState.yTicks}
                  allowDataOverflow
                  scale="linear"
                  tick={{ className: "text-[11px] tabular-nums fill-muted-foreground" }}
                  tickFormatter={yTickFormatter}
                  width={yAxisWidth}
                  tickMargin={3}
                  axisLine={{ strokeWidth: 1.5 }}
                  tickLine={{ strokeWidth: 1 }}
                />
                {/* Zero lines stay rendered as solid axes so the origin
                    remains anchored while panning/zooming moves it away from
                    the plot edges. */}
                <ReferenceLine
                  y={0}
                  stroke="var(--muted-foreground)"
                  strokeWidth={1.5}
                  strokeOpacity={0.65}
                  ifOverflow="hidden"
                  isAnimationActive={false}
                />
                <ReferenceLine
                  x={0}
                  stroke="var(--muted-foreground)"
                  strokeWidth={1.5}
                  strokeOpacity={0.65}
                  ifOverflow="hidden"
                  isAnimationActive={false}
                />
                {visibleConcentrationLines.map((l) => {
                  const emphasised = l.seriesIndex === selectedSeriesIndex;
                  const stroke = colors[l.colorIndex];
                  return (
                    <ReferenceLine
                      key={l.key}
                      y={l.value}
                      stroke={stroke}
                      strokeWidth={1.5}
                      strokeOpacity={emphasised ? 0.9 : 0.6}
                      strokeDasharray={l.kind === 'prepared' ? '7 4' : '2 4'}
                      ifOverflow="hidden"
                      isAnimationActive={false}
                      label={{
                        value: `${l.title} ${l.kind} ${formatNumber(l.value, { sig: 4 })}`,
                        position: 'insideTopRight',
                        fill: stroke,
                        fontSize: 10,
                        opacity: emphasised ? 1 : 0.75,
                      }}
                    />
                  );
                })}
                <ChartTooltip
                  content={
                    <ChartTooltipContent
                      indicator="line"
                      // Full significant figures, not the axis rounding: the
                      // tooltip is where the exact point is read off. The x is
                      // taken from the hovered row: ChartTooltipContent only
                      // forwards recharts' `label` when it is a string, and
                      // hands a numeric axis the series' config label instead.
                      labelFormatter={(_value, payload) => {
                        const x = payload?.[0]?.payload?.x;
                        return x == null || !Number.isFinite(Number(x))
                          ? xLabel
                          : `${xLabel}: ${formatNumber(Number(x), { sig: 6 })}`;
                      }}
                    />
                  }
                />
                {displaySeries.map((s, index) => (
                  <Line
                    key={`${index}-${s.title}`}
                    type="linear"
                    dataKey={`series${index}`}
                    name={s.title}
                    stroke={`var(--color-series${index})`}
                    strokeWidth={index === selectedSeriesIndex ? 2.5 : 1.75}
                    strokeOpacity={index === selectedSeriesIndex ? 1 : 0.72}
                    dot={
                      shouldSkipDots
                        ? false
                        : { r: index === selectedSeriesIndex ? 2.5 : 2, strokeWidth: 0, fill: `var(--color-series${index})`, fillOpacity: index === selectedSeriesIndex ? 1 : 0.72 }
                    }
                    activeDot={isInteracting ? false : { r: 5, strokeWidth: 2 }}
                    connectNulls
                    isAnimationActive={false}
                  />
                ))}
                {hasActiveSelection(zoomState) && (
                  <ReferenceArea
                    x1={Math.min(zoomState.refAreaLeft, zoomState.refAreaRight)}
                    x2={Math.max(zoomState.refAreaLeft, zoomState.refAreaRight)}
                    y1={Math.min(zoomState.refAreaTop, zoomState.refAreaBottom)}
                    y2={Math.max(zoomState.refAreaTop, zoomState.refAreaBottom)}
                    stroke="var(--primary)"
                    strokeOpacity={0.5}
                    fill="var(--primary)"
                    fillOpacity={0.12}
                    isAnimationActive={false}
                  />
                )}
              </ComposedChart>
            </ChartContainer>
            <p className="text-muted-foreground text-[11px] text-center mt-2 px-1 select-none font-medium">
              {xLabel}
            </p>
            <p className="text-muted-foreground/70 text-[10px] text-center px-1 select-none leading-relaxed">
              Drag to pan · Ctrl+drag to zoom box · Shift+scroll to zoom · Double-click to reset
              {displaySeries.length > 1 ? ' · Click label above to select a series' : ''}
              {visibleConcentrationLines.length > 0 ? ' · Dotted lines mark initial concentrations' : ''}
              {hasPreparedLines ? ', dashed lines prepared' : ''}
            </p>
          </div>
        </div>
      </CardContent>
    </Card>
  );
});

export default MultiLineChart;
