// src/components/display/ReplicateDisplay.jsx

import { checkDataTypeUnit } from "@/lib/units";
import { ChartLine, Trash2, AlertTriangle } from "lucide-react";
import React, { lazy, memo, Suspense, useMemo, useState } from "react";
import { formatScientific } from "./EditCreateTab";
import { useRetained } from "@/hooks/use-retained";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import {
    Tooltip,
    TooltipContent,
    TooltipProvider,
    TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

// The recharts-backed chart only mounts inside the replicate dialog, so it
// need not be in the Canvas chunk at all.
const MultiLineChart = lazy(() => import("./Chart"));

const MAX_TABLE_ROWS = 250;

/**
 * Inline trace: the replicate's data normalised into a 300×20 box. Cheap
 * enough to compute per row (a few hundred points) and it makes a run of
 * replicates readable at a glance without opening each chart.
 */
export function sparklinePath(data) {
    if (!Array.isArray(data) || data.length < 2) return "";
    const finite = data.filter((v) => Number.isFinite(v));
    if (finite.length < 2) return "";
    const min = Math.min(...finite);
    const max = Math.max(...finite);
    const range = max - min || 1;
    const step = 300 / (data.length - 1);
    let d = "";
    data.forEach((v, i) => {
        if (!Number.isFinite(v)) return;
        const x = (i * step).toFixed(1);
        const y = (18 - ((v - min) / range) * 16).toFixed(1);
        d += d ? ` L${x} ${y}` : `M${x} ${y}`;
    });
    return d;
}

export const Sparkline = memo(({ data, className, dashed }) => {
    const d = useMemo(() => sparklinePath(data), [data]);
    if (!d) return <span className={cn("block h-5", className)} />;
    return (
        <svg
            viewBox="0 0 300 20"
            preserveAspectRatio="none"
            aria-hidden
            className={cn("block h-5 w-full", className)}
        >
            <path
                d={d}
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeDasharray={dashed ? "3 3" : undefined}
                vectorEffect="non-scaling-stroke"
            />
        </svg>
    );
});

const fmt = (v) => (Number.isFinite(v) ? formatScientific(v) : "—");

/** @type {import("react").FC<any>} */
const ReplicateDisplay = memo(
    ({ replicates, measurementKey, speciesKey, onDeleteReplicate, readOnly }) => {
        const [openReplicate, setSelectedReplicate] = useState(null);
        const selectedReplicate = useRetained(openReplicate);

        const getChartSeries = (replicate) => {
            if (!replicate) return [];
            return [
                {
                    title: `Replicate ${replicate.id}`,
                    xValues: replicate.time,
                    yValues: replicate.data,
                    yUnit: replicate.data_unit,
                    yUnitDef: replicate.data_unit_def,
                    xUnit: replicate.time_unit,
                },
            ];
        };

        const tableRows = useMemo(() => {
            if (!selectedReplicate?.time) return [];
            return selectedReplicate.time.map((time, index) => ({
                time,
                data: selectedReplicate.data[index],
                index,
            }));
        }, [selectedReplicate]);

        const visibleRows = tableRows.slice(0, MAX_TABLE_ROWS);
        const truncated = tableRows.length > MAX_TABLE_ROWS;

        if (!replicates || replicates.length === 0) {
            return null;
        }

        return (
            <div className="border-border-soft mt-4 flex flex-col gap-1 border-t pt-3">
                <div className="text-subtle-foreground grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_64px_80px_64px] items-center gap-3 px-2 py-1.5 text-[11px] font-semibold tracking-wide uppercase">
                    <span>Replicate</span>
                    <span>Trace</span>
                    <span className="text-right">Points</span>
                    <span className="text-right">Final</span>
                    <span className="text-right">Actions</span>
                </div>
                {replicates.map((replicate) => {
                    const last = replicate.data?.[replicate.data.length - 1];
                    const derived = replicate.is_calculated || replicate.data_type === "peakarea";
                    return (
                        <div
                            key={replicate.id}
                            className="group hover:bg-raised grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)_64px_80px_64px] items-center gap-3 rounded-md px-2 py-1.5 text-[13px] transition-colors"
                        >
                            <span className="flex min-w-0 flex-col leading-tight">
                                <span className="font-data truncate" title={replicate.id}>
                                    {replicate.id}
                                </span>
                                <span className="text-subtle-foreground flex min-w-0 items-center gap-1 truncate text-[11px]">
                                    {(() => {
                                        const check = checkDataTypeUnit(replicate.data_type, replicate.data_unit_def ?? replicate.data_unit ?? null);
                                        return check.status === "warning" || check.status === "unknown" ? (
                                            <AlertTriangle
                                                className="text-warning size-3 shrink-0"
                                                aria-label="Unit disagrees with data type"
                                                title={check.message}
                                            />
                                        ) : null;
                                    })()}
                                    {replicate.data_type ?? "series"}
                                    {replicate.time_unit
                                        ? ` · ${Math.min(...replicate.time)}–${Math.max(...replicate.time)} ${replicate.time_unit}`
                                        : ""}
                                </span>
                            </span>
                            <span className={cn("min-w-0", derived ? "text-subtle-foreground" : "text-brand")}>
                                <Sparkline data={replicate.data} dashed={derived} />
                            </span>
                            <span className="font-data text-subtle-foreground text-right text-xs">
                                {replicate.data?.length ?? 0} pts
                            </span>
                            <span className="font-data text-right text-xs">{fmt(last)}</span>
                            <span className="flex items-center justify-end gap-0.5">
                                <TooltipProvider>
                                    <Tooltip>
                                        <TooltipTrigger asChild>
                                            <Button
                                                variant="ghost"
                                                size="icon-xs"
                                                className="text-subtle-foreground hover:text-foreground size-7"
                                                onClick={() => setSelectedReplicate(replicate)}
                                                aria-label="View chart"
                                            >
                                                <ChartLine className="size-3.5" />
                                            </Button>
                                        </TooltipTrigger>
                                        <TooltipContent>View chart and data table</TooltipContent>
                                    </Tooltip>
                                    {!readOnly && (
                                        <Tooltip>
                                            <TooltipTrigger asChild>
                                                <Button
                                                    variant="ghost"
                                                    size="icon-xs"
                                                    className="text-subtle-foreground hover:text-danger size-7"
                                                    onClick={() =>
                                                        onDeleteReplicate(measurementKey, speciesKey, replicate.id)
                                                    }
                                                    aria-label="Delete replicate"
                                                >
                                                    <Trash2 className="size-3.5" />
                                                </Button>
                                            </TooltipTrigger>
                                            <TooltipContent>Delete replicate</TooltipContent>
                                        </Tooltip>
                                    )}
                                </TooltipProvider>
                            </span>
                        </div>
                    );
                })}

                <Dialog
                    open={openReplicate !== null}
                    onOpenChange={(open) => !open && setSelectedReplicate(null)}
                >
                    <DialogContent size="lg">
                        <DialogHeader>
                            <DialogTitle>
                                {selectedReplicate ? `Replicate ${selectedReplicate.id}` : "Replicate"}
                            </DialogTitle>
                            <DialogDescription>
                                Time-series data and chart for the selected replicate.
                            </DialogDescription>
                        </DialogHeader>
                        <DialogBody>
                            {selectedReplicate && (
                                <>
                                    <dl className="grid grid-cols-3 gap-3">
                                        {[
                                            { label: "Replicate ID", value: selectedReplicate.id },
                                            { label: "Data points", value: selectedReplicate.data.length },
                                            {
                                                label: "Time range",
                                                value: `${Math.min(...selectedReplicate.time)} – ${Math.max(...selectedReplicate.time)} ${selectedReplicate.time_unit ?? ""}`,
                                            },
                                        ].map((t) => (
                                            <div key={t.label} className="bg-raised min-w-0 rounded-lg border px-3 py-2.5">
                                                <dt className="text-subtle-foreground text-xs">{t.label}</dt>
                                                <dd className="font-data mt-0.5 truncate text-sm font-medium" title={String(t.value)}>
                                                    {t.value}
                                                </dd>
                                            </div>
                                        ))}
                                    </dl>

                                    <Suspense fallback={<Skeleton className="h-64 w-full rounded-lg" />}>
                                        <MultiLineChart
                                            series={getChartSeries(selectedReplicate)}
                                            xAxisLabel={`Time (${selectedReplicate.time_unit})`}
                                            yAxisLabel={`Data (${selectedReplicate.data_unit})`}
                                            title={`Replicate ${selectedReplicate.id}`}
                                        />
                                    </Suspense>

                                    <div className="max-h-72 overflow-y-auto rounded-lg border">
                                        <Table>
                                            <TableHeader>
                                                <TableRow>
                                                    <TableHead>#</TableHead>
                                                    <TableHead>Time ({selectedReplicate.time_unit})</TableHead>
                                                    <TableHead>Data ({selectedReplicate.data_unit})</TableHead>
                                                </TableRow>
                                            </TableHeader>
                                            <TableBody className="font-data text-xs">
                                                {visibleRows.map((row) => (
                                                    <TableRow key={row.index}>
                                                        <TableCell className="text-subtle-foreground">{row.index + 1}</TableCell>
                                                        <TableCell>{row.time}</TableCell>
                                                        <TableCell>{formatScientific(row.data)}</TableCell>
                                                    </TableRow>
                                                ))}
                                            </TableBody>
                                        </Table>
                                    </div>
                                    {truncated && (
                                        <p className="text-subtle-foreground text-center text-xs">
                                            Showing first {MAX_TABLE_ROWS} of {tableRows.length} rows.
                                        </p>
                                    )}
                                </>
                            )}
                        </DialogBody>
                    </DialogContent>
                </Dialog>
            </div>
        );
    },
);

export default ReplicateDisplay;
