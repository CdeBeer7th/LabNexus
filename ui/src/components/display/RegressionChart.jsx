import React, { useMemo, useState, useCallback, useEffect, useRef } from 'react';
import { rafThrottle } from '@/utils/throttle';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  ReferenceArea,
  ReferenceLine,
} from 'recharts';
import regression from 'regression';
import { formatNumber, formatTick, tickLabelWidth } from '@/lib/number-format';
import { niceAxis } from '@/utils/chart-units';
import {
  ChartContainer,
  ChartTooltip,
  ChartLegend,
  ChartLegendContent,
} from "@/components/ui/chart";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

const REGRESSION_TYPES = [
  { value: 'linear', label: 'Linear', description: 'y = mx + c' },
  { value: 'exponential', label: 'Exponential', description: 'y = ae^(bx)' },
  { value: 'logarithmic', label: 'Logarithmic', description: 'y = a + b·ln(x)' },
  { value: 'power', label: 'Power', description: 'y = ax^b' },
  { value: 'polynomial', label: 'Polynomial', description: 'y = anx^n + ... + a0' },
];

const BASE_COLORS = [
  '#570DF8', '#F000B8', '#37CDBE', '#3D4451', '#FBBD23',
  '#F87272', '#36D399', '#6419E6', '#D926A9', '#1FB2A6',
];

function generateColors(count) {
  if (count <= BASE_COLORS.length) return BASE_COLORS.slice(0, count);
  const colors = [...BASE_COLORS];
  for (let i = BASE_COLORS.length; i < count; i++) {
    const hue = (i * (360 / count)) % 360;
    colors.push(`hsl(${hue}, 80%, 55%)`);
  }
  return colors;
}

// Cap the number of synthetic inference points so a small user-set interval
// over a wide x-range can't blow up the transformedData loop below.
const MAX_INFERENCE_POINTS = 1000;

// Tight margins so the plot fills more of the container. `top`/`right` carry no
// axis label, so they're trimmed hardest; `left`/`bottom` still reserve room for
// the recharts axis titles (insideLeft / bottom) so the ticks don't overlap them.
const CHART_MARGIN = { top: 10, right: 16, left: 16, bottom: 28 };

// regression-js rounds every coefficient, prediction and R² to `precision`
// *decimal places*. Passing the user's display setting straight through (the
// old behaviour, default 4) turned a slope of 3e-7 into 0 — the equation read
// "y = 0x + 0" and the fitted line collapsed onto the axis for any µM-scale
// series stored in mol/L. Fit at full resolution; round only for display.
const FIT_PRECISION = 30;

const fmt = (value, sig) => formatNumber(value, { sig });

/** Human equation built from full-precision coefficients. */
function formatEquation(result, type, sig) {
  const eq = result?.equation ?? [];
  const n = (v) => fmt(v, sig);
  const signed = (v) => (v < 0 ? ` − ${fmt(-v, sig)}` : ` + ${n(v)}`);
  switch (type) {
    case 'linear':
      return `y = ${n(eq[0])}·x${signed(eq[1])}`;
    case 'exponential':
      return `y = ${n(eq[0])}·e^(${n(eq[1])}·x)`;
    case 'logarithmic':
      return `y = ${n(eq[0])}${signed(eq[1]).replace(/$/, '·ln(x)')}`;
    case 'power':
      return `y = ${n(eq[0])}·x^${n(eq[1])}`;
    case 'polynomial': {
      // `equation` is highest power first.
      const order = eq.length - 1;
      return eq
        .map((c, i) => {
          const p = order - i;
          const term = p === 0 ? '' : p === 1 ? '·x' : `·x^${p}`;
          return i === 0 ? `${n(c)}${term}` : `${signed(c)}${term}`;
        })
        .reduce((s, t) => s + t, 'y = ');
    }
    default:
      return result?.string ?? '—';
  }
}

/** Ticks for a numeric axis domain, with labels that stay distinct and legible. */
function axisTicks([min, max], count = 6) {
  if (!Number.isFinite(min) || !Number.isFinite(max) || min === max) return { ticks: undefined, spacing: 0 };
  const nice = niceAxis(min, max, count);
  return { ticks: nice.ticks.filter((t) => t >= min - nice.tickSpacing * 1e-9 && t <= max + nice.tickSpacing * 1e-9), spacing: nice.tickSpacing };
}

function CustomTooltip({ active, payload, label, regressionResults, colors, precision, xAxisLabel, showInference }) {
  if (!active || !payload?.length) return null;
  const inferences = [];
  regressionResults.forEach((rep, idx) => {
    if (rep.result) {
      const predicted = rep.result.predict(label);
      if (predicted && predicted[1] != null)
        inferences.push({ name: `${rep.speciesName} - ${rep.replicateName}`, predicted: predicted[1], color: colors[idx] });
    }
  });
  return (
    <div className="bg-background border border-border rounded-lg shadow-lg p-3 max-w-sm text-xs">
      <p className="font-semibold mb-2">{`${xAxisLabel}: ${typeof label === 'number' ? fmt(label, Math.max(precision, 6)) : label}`}</p>
      {payload.map((entry, index) => (
        <div key={index} className="flex items-center gap-2">
          <div className="w-2.5 h-2.5 rounded-sm shrink-0" style={{ backgroundColor: entry.color }} />
          <span className="text-muted-foreground min-w-0 break-words">{entry.name}:</span>
          <span className="font-mono font-medium tabular-nums whitespace-nowrap ml-auto">
            {typeof entry.value === 'number' ? fmt(entry.value, precision) : entry.value}
          </span>
        </div>
      ))}
      {showInference && inferences.length > 0 && (
        <div className="mt-2 pt-2 border-t border-border">
          <p className="text-muted-foreground font-semibold mb-1">Predicted:</p>
          {inferences.map((inf, idx) => (
            <div key={idx} className="flex items-center gap-2">
              <div className="w-2 h-2 rounded-sm shrink-0" style={{ backgroundColor: inf.color }} />
              <span className="text-muted-foreground min-w-0 break-words">{inf.name}:</span>
              <span className="font-mono font-medium tabular-nums whitespace-nowrap ml-auto">{fmt(inf.predicted, precision)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

const RegressionControlsCard = React.memo(function RegressionControlsCard({
  regressionType,
  onRegressionTypeChange,
  polynomialOrder,
  onPolynomialOrderChange,
  precision,
  onPrecisionChange,
  showInference,
  onShowInferenceChange,
  inferenceInterval,
  onInferenceIntervalChange,
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">Regression Type</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <Select value={regressionType} onValueChange={onRegressionTypeChange}>
          <SelectTrigger className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {REGRESSION_TYPES.map(type => (
              <SelectItem key={type.value} value={type.value}>
                {type.label} — <span className="text-muted-foreground">{type.description}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {regressionType === 'polynomial' && (
          <div className="space-y-1">
            <Label htmlFor="poly-order" className="text-xs">Polynomial Order</Label>
            <Input
              id="poly-order"
              type="number"
              value={polynomialOrder}
              onChange={(e) => onPolynomialOrderChange(Math.max(1, Math.min(10, parseInt(e.target.value) || 2)))}
              min={1}
              max={10}
              className="h-8 text-sm"
            />
          </div>
        )}

        <div className="space-y-1">
          <Label htmlFor="precision" className="text-xs">Significant figures (display)</Label>
          <Input
            id="precision"
            type="number"
            value={precision}
            onChange={(e) => onPrecisionChange(Math.max(1, Math.min(10, parseInt(e.target.value) || 4)))}
            min={1}
            max={10}
            className="h-8 text-sm"
          />
          <p className="text-[11px] text-muted-foreground">Fits always use full precision; this only changes how values are shown.</p>
        </div>

        <div className="flex items-center gap-2">
          <Checkbox
            id="show-inference"
            checked={showInference}
            onCheckedChange={(checked) => onShowInferenceChange(!!checked)}
          />
          <Label htmlFor="show-inference" className="text-xs cursor-pointer">Show Inference Points</Label>
        </div>

        {showInference && (
          <div className="space-y-1">
            <Label htmlFor="inference-interval" className="text-xs">Inference Interval</Label>
            <Input
              id="inference-interval"
              type="number"
              value={inferenceInterval}
              onChange={(e) => onInferenceIntervalChange(Math.max(0.01, parseFloat(e.target.value) || 1))}
              min={0.01}
              step={0.1}
              className="h-8 text-sm"
            />
          </div>
        )}
      </CardContent>
    </Card>
  );
});

const ReplicateSelectionCard = React.memo(function ReplicateSelectionCard({
  groupedBySpecies,
  selectedReplicates,
  onToggleReplicate,
  onSelectAll,
  onDeselectAll,
}) {
  return (
    <Card>
      <CardHeader className="pb-2">
        <div className="flex justify-between items-center">
          <CardTitle className="text-sm">Select Replicates</CardTitle>
          <div className="flex gap-1">
            <Button variant="outline" size="sm" className="h-6 text-xs px-2" onClick={onSelectAll}>All</Button>
            <Button variant="ghost" size="sm" className="h-6 text-xs px-2" onClick={onDeselectAll}>None</Button>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <div className="max-h-48 overflow-y-auto space-y-2">
          {groupedBySpecies.map((group, groupIdx) => (
            <div key={groupIdx} className="bg-muted/50 rounded-lg p-2">
              <div className="flex items-center gap-2 mb-1">
                <Badge variant={group.speciesType === 'Protein' ? 'default' : 'secondary'} className="text-xs">
                  {group.speciesType}
                </Badge>
                <span className="font-medium text-sm">{group.speciesName}</span>
              </div>
              <div className="flex flex-wrap gap-3">
                {group.replicates.map((rep) => (
                  <div key={rep.id} className="flex items-center gap-1.5">
                    <Checkbox
                      id={`rep-${rep.id}`}
                      checked={selectedReplicates[rep.id] || false}
                      onCheckedChange={() => onToggleReplicate(rep.id)}
                    />
                    <Label htmlFor={`rep-${rep.id}`} className="text-xs cursor-pointer">{rep.replicateName}</Label>
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
});

const RegressionResultsTable = React.memo(function RegressionResultsTable({ regressionResults, colors, regressionType, precision }) {
  if (!regressionResults.some(r => r.result)) return null;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">Regression Results</CardTitle>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Series</TableHead>
              <TableHead>Equation</TableHead>
              <TableHead>R²</TableHead>
              <TableHead>Status</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {regressionResults.map((rep, idx) => (
              <TableRow key={rep.id}>
                <TableCell>
                  <div className="flex items-center gap-2">
                    <div className="w-3 h-3 rounded-sm shrink-0" style={{ backgroundColor: colors[idx] }} />
                    <span className="max-w-[200px] break-words text-xs">{rep.speciesName} — {rep.replicateName}</span>
                  </div>
                </TableCell>
                <TableCell className="font-mono text-xs whitespace-normal break-words">
                  {rep.result ? formatEquation(rep.result, regressionType, precision) : '—'}
                </TableCell>
                <TableCell>
                  {rep.result ? (
                    <Badge
                      variant="outline"
                      className={
                        rep.result.r2 >= 0.9
                          ? 'border-green-500 text-green-700 dark:text-green-400'
                          : rep.result.r2 >= 0.7
                          ? 'border-amber-500 text-amber-700 dark:text-amber-400'
                          : 'border-red-500 text-red-700 dark:text-red-400'
                      }
                    >
                      {Number.isFinite(rep.result.r2) ? rep.result.r2.toFixed(4) : '—'}
                    </Badge>
                  ) : '—'}
                </TableCell>
                <TableCell>
                  {rep.result ? (
                    <Badge variant="outline" className="border-green-500 text-green-700 dark:text-green-400">OK</Badge>
                  ) : (
                    <TooltipProvider>
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Badge variant="outline" className="border-red-500 text-red-700 dark:text-red-400 cursor-help">Error</Badge>
                        </TooltipTrigger>
                        <TooltipContent className="max-w-xs break-words">{rep.error}</TooltipContent>
                      </Tooltip>
                    </TooltipProvider>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
});

const InferenceCalculator = React.memo(function InferenceCalculator({
  regressionResults,
  colors,
  precision,
  xAxisLabel,
  inferenceX,
  onInferenceXChange,
}) {
  if (!regressionResults.some(r => r.result)) return null;
  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">Value Inference Calculator</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="flex items-end gap-4 flex-wrap">
          <div className="space-y-1">
            <Label htmlFor="inference-x" className="text-xs">X Value ({xAxisLabel})</Label>
            <Input
              id="inference-x"
              type="number"
              value={inferenceX ?? ''}
              onChange={(e) => onInferenceXChange(parseFloat(e.target.value) || null)}
              step="any"
              className="h-8 text-sm w-32"
            />
          </div>
          {inferenceX != null && (
            <div className="flex flex-wrap gap-2">
              {regressionResults.map((rep, idx) => {
                if (!rep.result) return null;
                const predicted = rep.result.predict(inferenceX);
                return (
                  <div
                    key={rep.id}
                    className="flex items-center gap-1 px-2 py-1 rounded-full text-xs font-medium text-white"
                    style={{ backgroundColor: colors[idx] }}
                  >
                    <span className="max-w-[160px] break-words">{rep.replicateName}:</span>
                    <span className="font-mono whitespace-nowrap">
                      {predicted && predicted[1] != null ? fmt(predicted[1], precision) : 'N/A'}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
});

/** @type {import("react").FC<any>} */
const RegressionChart = ({
  speciesBreakdown = [],
  xAxisLabel = "Time",
  yAxisLabel = "Value",
  title = "Regression Analysis",
}) => {
  const [selectedReplicates, setSelectedReplicates] = useState({});
  const [regressionType, setRegressionType] = useState('linear');
  const [polynomialOrder, setPolynomialOrder] = useState(2);
  const [precision, setPrecision] = useState(4);
  const [showInference, setShowInference] = useState(true);
  const [inferenceX, setInferenceX] = useState(null);
  const [inferenceInterval, setInferenceInterval] = useState(1);

  const availableReplicates = useMemo(() => {
    const replicates = [];
    speciesBreakdown.forEach((species) => {
      species.replicates.forEach((replicate, idx) => {
        replicates.push({
          id: `${species.type}-${species.key}-${idx}`,
          speciesType: species.type,
          speciesKey: species.key,
          speciesName: species.name,
          replicateIndex: idx,
          replicateName: replicate.name || `Replicate ${idx + 1}`,
          data: replicate.data,
          time: replicate.time,
        });
      });
    });
    return replicates;
  }, [speciesBreakdown]);

  useEffect(() => {
    if (Object.keys(selectedReplicates).length === 0 && availableReplicates.length > 0) {
      const initialSelection = {};
      availableReplicates.forEach((rep) => { initialSelection[rep.id] = true; });
      setSelectedReplicates(initialSelection);
    }
  }, [availableReplicates, selectedReplicates]);

  const colors = useMemo(() => generateColors(availableReplicates.length * 2), [availableReplicates.length]);

  const selectedReplicateData = useMemo(() => {
    return availableReplicates.filter((rep) => selectedReplicates[rep.id]);
  }, [availableReplicates, selectedReplicates]);

  const regressionResults = useMemo(() => {
    return selectedReplicateData.map((rep, idx) => {
      const data = rep.time
        .map((t, i) => [t, rep.data[i]])
        .filter(([x, y]) => x != null && y != null && !isNaN(x) && !isNaN(y));

      if (data.length < 2) return { ...rep, result: null, error: 'Insufficient data points' };

      let filteredData = data;
      if (regressionType === 'logarithmic' || regressionType === 'power') {
        filteredData = data.filter(([x]) => x > 0);
        if (filteredData.length < 2)
          return { ...rep, result: null, error: 'Insufficient positive x values for this regression type' };
      }
      if (regressionType === 'exponential') {
        filteredData = data.filter(([, y]) => y > 0);
        if (filteredData.length < 2)
          return { ...rep, result: null, error: 'Insufficient positive y values for exponential regression' };
      }

      try {
        const options = { precision: FIT_PRECISION };
        if (regressionType === 'polynomial') options.order = polynomialOrder;
        const result = regression[regressionType](filteredData, options);
        return { ...rep, result, originalData: data, colorIndex: idx };
      } catch (err) {
        return { ...rep, result: null, error: err.message };
      }
    });
  }, [selectedReplicateData, regressionType, polynomialOrder]);

  const chartConfig = useMemo(() => {
    const config = {};
    regressionResults?.forEach((rep, idx) => {
      config[`original${idx}`] = { label: `${rep.speciesName} - ${rep.replicateName}`, color: colors[idx] };
      config[`regression${idx}`] = { label: `${rep.replicateName} (${regressionType})`, color: colors[idx] };
    });
    return config;
  }, [regressionResults, colors, regressionType]);

  const { transformedData, xMin, xMax, yMin, yMax } = useMemo(() => {
    const dataMap = new Map();
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;

    regressionResults.forEach((rep, repIndex) => {
      if (!rep.result) return;
      rep.time.forEach((x, i) => {
        const y = rep.data[i];
        if (x == null || y == null || isNaN(x) || isNaN(y)) return;
        if (!dataMap.has(x)) dataMap.set(x, { x });
        dataMap.get(x)[`original${repIndex}`] = y;
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      });
      rep.result.points.forEach(([x, y]) => {
        if (!dataMap.has(x)) dataMap.set(x, { x });
        dataMap.get(x)[`regression${repIndex}`] = y;
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      });
    });

    if (showInference && regressionResults.some(r => r.result)) {
      const range = maxX - minX;
      let step = inferenceInterval > 0 ? inferenceInterval : range / 50;
      if (step > 0 && range / step > MAX_INFERENCE_POINTS) {
        step = range / MAX_INFERENCE_POINTS;
      }
      for (let x = minX; x <= maxX; x += step) {
        if (!dataMap.has(x)) dataMap.set(x, { x });
        regressionResults.forEach((rep, repIndex) => {
          if (rep.result) {
            const predicted = rep.result.predict(x);
            if (predicted && predicted[1] != null && !isNaN(predicted[1]))
              dataMap.get(x)[`regression${repIndex}`] = predicted[1];
          }
        });
      }
    }

    const sorted = Array.from(dataMap.values()).sort((a, b) => a.x - b.x);
    const yPadding = (maxY - minY) * 0.1 || 1;
    return {
      transformedData: sorted,
      xMin: minX === Infinity ? 0 : minX,
      xMax: maxX === -Infinity ? 1 : maxX,
      yMin: minY === Infinity ? 0 : minY - yPadding,
      yMax: maxY === -Infinity ? 1 : maxY + yPadding,
    };
  }, [regressionResults, showInference, inferenceInterval]);

  const [zoomState, setZoomState] = useState({
    left: xMin, right: xMax,
    refAreaLeft: '', refAreaRight: '',
    top: yMax, bottom: yMin,
  });
  // Mirrors zoomState synchronously so the high-frequency mouse handlers below
  // can read the latest value without needing zoomState as a dependency (which
  // would otherwise recreate those handlers, and force a LineChart prop churn,
  // on every mouse move).
  const zoomStateRef = useRef(zoomState);
  zoomStateRef.current = zoomState;

  useEffect(() => {
    setZoomState({ left: xMin, right: xMax, refAreaLeft: '', refAreaRight: '', top: yMax, bottom: yMin });
  }, [xMin, xMax, yMin, yMax]);

  const getAxisYDomain = useCallback((from, to) => {
    const refData = transformedData.filter(d => d.x >= from && d.x <= to);
    let min = Infinity, max = -Infinity;
    refData.forEach(d => {
      Object.keys(d).forEach(key => {
        if (key !== 'x') {
          const value = d[key];
          if (value != null && !isNaN(value)) { min = Math.min(min, value); max = Math.max(max, value); }
        }
      });
    });
    const padding = (max - min) * 0.1 || 1;
    return [min - padding, max + padding];
  }, [transformedData]);

  const handleChartMouseDown = useCallback((e) => {
    if (!e) return;
    setZoomState(prev => (prev.refAreaLeft === e.activeLabel ? prev : { ...prev, refAreaLeft: e.activeLabel }));
  }, []);

  // recharts fires onMouseMove for every raw pointer event — far more often
  // than the display can paint. Each one otherwise drives a setState, a full
  // chart re-render and (via the tooltip/inference line) a fresh predict()
  // pass over every fitted curve. Coalesce to one update per animation frame.
  const mouseMoveFrame = useMemo(
    () =>
      rafThrottle((activeLabel) => {
        if (zoomStateRef.current.refAreaLeft) {
          setZoomState(prev => (prev.refAreaRight === activeLabel ? prev : { ...prev, refAreaRight: activeLabel }));
        }
        if (showInference && activeLabel != null) {
          setInferenceX(prev => (prev === activeLabel ? prev : activeLabel));
        }
      }),
    [showInference],
  );
  useEffect(() => () => mouseMoveFrame.cancel(), [mouseMoveFrame]);

  const handleChartMouseMove = useCallback((e) => {
    if (!e) return;
    mouseMoveFrame.run(e.activeLabel);
  }, [mouseMoveFrame]);

  const zoom = useCallback(() => {
    let { refAreaLeft, refAreaRight } = zoomStateRef.current;
    if (refAreaLeft === refAreaRight || refAreaRight === '') {
      setZoomState(prev => ({ ...prev, refAreaLeft: '', refAreaRight: '' }));
      return;
    }
    if (refAreaLeft > refAreaRight) [refAreaLeft, refAreaRight] = [refAreaRight, refAreaLeft];
    const [bottom, top] = getAxisYDomain(refAreaLeft, refAreaRight);
    setZoomState({ refAreaLeft: '', refAreaRight: '', left: refAreaLeft, right: refAreaRight, bottom, top });
  }, [getAxisYDomain]);

  const zoomOut = useCallback(() => {
    setZoomState({ left: xMin, right: xMax, refAreaLeft: '', refAreaRight: '', top: yMax, bottom: yMin });
  }, [xMin, xMax, yMin, yMax]);

  const handleReplicateToggle = useCallback((replicateId) => {
    setSelectedReplicates(prev => ({ ...prev, [replicateId]: !prev[replicateId] }));
  }, []);

  const selectAllReplicates = useCallback(() => {
    setSelectedReplicates(() => {
      const all = {};
      availableReplicates.forEach(rep => { all[rep.id] = true; });
      return all;
    });
  }, [availableReplicates]);

  const deselectAllReplicates = useCallback(() => setSelectedReplicates({}), []);

  const renderTooltip = useCallback((props) => (
    <CustomTooltip
      {...props}
      regressionResults={regressionResults}
      colors={colors}
      precision={precision}
      xAxisLabel={xAxisLabel}
      showInference={showInference}
    />
  ), [regressionResults, colors, precision, xAxisLabel, showInference]);

  // Recharts' default tick labels print raw floats ("0.000012000000000000001")
  // and its default 60px Y axis clips them; format from the tick spacing and
  // size the axis to its widest label. The extra 16px leaves room for the
  // rotated axis title that sits inside the axis area.
  const xAxis = useMemo(() => {
    const { ticks, spacing } = axisTicks([zoomState.left, zoomState.right]);
    return { ticks, format: (v) => formatTick(v, spacing) };
  }, [zoomState.left, zoomState.right]);
  const yAxis = useMemo(() => {
    const { ticks, spacing } = axisTicks([zoomState.bottom, zoomState.top]);
    const format = (v) => formatTick(v, spacing);
    return { ticks, format, width: tickLabelWidth((ticks ?? []).map(format), 12, 44, 110) + 16 };
  }, [zoomState.bottom, zoomState.top]);

  const groupedBySpecies = useMemo(() => {
    const groups = {};
    availableReplicates.forEach(rep => {
      const key = `${rep.speciesType}-${rep.speciesKey}`;
      if (!groups[key]) groups[key] = { speciesType: rep.speciesType, speciesName: rep.speciesName, replicates: [] };
      groups[key].replicates.push(rep);
    });
    return Object.values(groups);
  }, [availableReplicates]);

  return (
    <div className="space-y-4">
      {/* Controls */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <RegressionControlsCard
          regressionType={regressionType}
          onRegressionTypeChange={setRegressionType}
          polynomialOrder={polynomialOrder}
          onPolynomialOrderChange={setPolynomialOrder}
          precision={precision}
          onPrecisionChange={setPrecision}
          showInference={showInference}
          onShowInferenceChange={setShowInference}
          inferenceInterval={inferenceInterval}
          onInferenceIntervalChange={setInferenceInterval}
        />

        <ReplicateSelectionCard
          groupedBySpecies={groupedBySpecies}
          selectedReplicates={selectedReplicates}
          onToggleReplicate={handleReplicateToggle}
          onSelectAll={selectAllReplicates}
          onDeselectAll={deselectAllReplicates}
        />
      </div>

      <RegressionResultsTable regressionResults={regressionResults} colors={colors} regressionType={regressionType} precision={precision} />

      {/* Chart */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base text-center">{title}</CardTitle>
        </CardHeader>
        <CardContent>
          <ChartContainer config={chartConfig} minHeight={384} className="h-96 w-full min-w-0">
            <LineChart
              data={transformedData}
              margin={CHART_MARGIN}
              onMouseDown={handleChartMouseDown}
              onMouseMove={handleChartMouseMove}
              onMouseUp={zoom}
            >
              <CartesianGrid strokeDasharray="3 3" className="opacity-60" />
              <XAxis
                dataKey="x"
                type="number"
                domain={[zoomState.left, zoomState.right]}
                ticks={xAxis.ticks}
                tickFormatter={xAxis.format}
                allowDataOverflow
                scale="linear"
                label={{ value: xAxisLabel, position: 'bottom', offset: 0, style: { textAnchor: 'middle' } }}
                tick={{ className: "text-xs tabular-nums" }}
              />
              <YAxis
                domain={[zoomState.bottom, zoomState.top]}
                ticks={yAxis.ticks}
                tickFormatter={yAxis.format}
                width={yAxis.width}
                allowDataOverflow
                scale="linear"
                label={{ value: yAxisLabel, angle: -90, offset: 0, position: 'insideLeft', style: { textAnchor: 'middle' } }}
                tick={{ className: "text-xs tabular-nums" }}
              />
              {/* Solid zero axes stay anchored to the origin while panning/zooming. */}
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
              <ChartTooltip content={renderTooltip} />
              <ChartLegend content={<ChartLegendContent />} />

              {regressionResults.map((rep, idx) => rep.result && (
                <Line
                  key={`original-${rep.id}`}
                  type="linear"
                  dataKey={`original${idx}`}
                  name={`${rep.speciesName} - ${rep.replicateName}`}
                  stroke={`var(--color-original${idx})`}
                  strokeWidth={2}
                  dot={{ r: 3, fill: `var(--color-original${idx})` }}
                  activeDot={{ r: 6 }}
                  connectNulls
                  isAnimationActive={false}
                />
              ))}

              {regressionResults.map((rep, idx) => rep.result && (
                <Line
                  key={`regression-${rep.id}`}
                  type="monotone"
                  dataKey={`regression${idx}`}
                  name={`${rep.speciesName} - ${rep.replicateName} (${regressionType})`}
                  stroke={`var(--color-regression${idx})`}
                  strokeWidth={2}
                  strokeDasharray="5 5"
                  dot={false}
                  activeDot={false}
                  connectNulls
                  isAnimationActive={false}
                />
              ))}

              {showInference && inferenceX != null && (
                <ReferenceLine x={inferenceX} stroke="var(--muted-foreground)" strokeDasharray="3 3" strokeWidth={1} />
              )}

              {zoomState.refAreaLeft && zoomState.refAreaRight && (
                <ReferenceArea
                  x1={zoomState.refAreaLeft}
                  x2={zoomState.refAreaRight}
                  strokeOpacity={0.3}
                  fill="var(--primary)"
                  fillOpacity={0.2}
                />
              )}
            </LineChart>
          </ChartContainer>
          <Button variant="outline" size="sm" onClick={zoomOut} className="mt-2">
            Zoom Out
          </Button>
        </CardContent>
      </Card>

      {showInference && (
        <InferenceCalculator
          regressionResults={regressionResults}
          colors={colors}
          precision={precision}
          xAxisLabel={xAxisLabel}
          inferenceX={inferenceX}
          onInferenceXChange={setInferenceX}
        />
      )}
    </div>
  );
};

export default RegressionChart;
