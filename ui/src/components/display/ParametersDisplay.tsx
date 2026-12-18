// src/components/display/ParametersDisplay.tsx
// Compact table of top-level EnzymeML v2 parameters with edit/delete actions.

import { memo } from "react";
import { Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "@/components/ui/table";
import type { Parameter, UnitDefinition } from "@/types/enzymeml";

interface ParametersDisplayProps {
    parameters?: Record<string, Parameter> | Parameter[];
    onEditParameter: (parameterId: string) => void;
    onDeleteParameter: (parameterId: string) => void;
    readOnly?: boolean;
    sourceVersion?: "v1" | "v2";
}

const unitLabel = (u: UnitDefinition | string | null | undefined): string => {
    if (!u) return "—";
    // v1 parameters store the unit as a plain string (e.g. "l / mmole min").
    if (typeof u === "string") return u || "—";
    if (u.name) return u.name;
    if (u.base_units?.length) {
        return u.base_units
            .map((bu) =>
                bu.exponent !== 1 ? `${bu.kind}^${bu.exponent}` : bu.kind,
            )
            .join(" · ");
    }
    return "—";
};

const fmtNum = (n: number | null | undefined): string =>
    n === null || n === undefined || !Number.isFinite(n) ? "—" : String(n);

const ParametersDisplay = memo(
    ({
        parameters,
        onEditParameter,
        onDeleteParameter,
        readOnly,
        sourceVersion,
    }: ParametersDisplayProps) => {
        // v1 parameters are identified by name and have no symbol, bounds, or
        // standard error — hide those version-specific columns.
        const isV1 = sourceVersion === "v1";
        const entries: [string, Parameter][] = Array.isArray(parameters)
            ? parameters.map((p) => [p.id, p])
            : Object.entries(parameters ?? {});

        if (entries.length === 0) {
            return (
                <p className="text-sm text-muted-foreground">
                    No parameters defined.
                </p>
            );
        }

        return (
            <div className="min-w-0 overflow-x-auto">
                <Table>
                    <TableHeader>
                        <TableRow>
                            {!isV1 && (
                                <TableHead className="w-[120px]">Symbol</TableHead>
                            )}
                            <TableHead>{isV1 ? "Name" : "Name / ID"}</TableHead>
                            <TableHead className="w-[80px]">Value</TableHead>
                            {!isV1 && (
                                <TableHead className="w-[130px]">Bounds</TableHead>
                            )}
                            {!isV1 && (
                                <TableHead className="w-[80px]">Std. Err.</TableHead>
                            )}
                            <TableHead className="w-[100px]">Unit</TableHead>
                            {!readOnly && (
                                <TableHead className="w-[72px] text-right" />
                            )}
                        </TableRow>
                    </TableHeader>
                    <TableBody>
                        {entries.map(([id, p]) => (
                            <TableRow key={id}>
                                {!isV1 && (
                                    <TableCell className="font-mono font-medium text-sm">
                                        {p.symbol || id}
                                        {p.constant === false ? (
                                            <Badge
                                                variant="outline"
                                                className="ml-2 text-[10px] py-0"
                                            >
                                                var
                                            </Badge>
                                        ) : null}
                                        {p.fit === false ? (
                                            <Badge
                                                variant="secondary"
                                                className="ml-2 text-[10px] py-0 font-sans"
                                                title="Held at its value by the kinetic fit, not estimated"
                                            >
                                                held
                                            </Badge>
                                        ) : null}
                                    </TableCell>
                                )}
                                <TableCell className="text-sm">
                                    {isV1 ? (
                                        <div className="flex items-center font-mono font-medium">
                                            {p.name || id}
                                            {p.constant === false ? (
                                                <Badge
                                                    variant="outline"
                                                    className="ml-2 text-[10px] py-0"
                                                >
                                                    var
                                                </Badge>
                                            ) : null}
                                        </div>
                                    ) : (
                                        <>
                                            {p.name && p.name !== p.symbol ? (
                                                <div className="font-medium">
                                                    {p.name}
                                                </div>
                                            ) : null}
                                            <div className="font-mono text-xs text-muted-foreground">
                                                {id}
                                            </div>
                                        </>
                                    )}
                                </TableCell>
                                <TableCell className="text-sm tabular-nums">
                                    {fmtNum(p.value)}
                                </TableCell>
                                {!isV1 && (
                                    <TableCell className="font-mono text-xs tabular-nums">
                                        {p.lower_bound == null && p.upper_bound == null
                                            ? <span className="text-muted-foreground">—</span>
                                            : `[${fmtNum(p.lower_bound)}, ${fmtNum(p.upper_bound)}]`}
                                    </TableCell>
                                )}
                                {!isV1 && (
                                    <TableCell className="text-sm tabular-nums">
                                        {fmtNum(p.stderr)}
                                    </TableCell>
                                )}
                                <TableCell className="font-mono text-xs">
                                    {unitLabel(p.unit)}
                                </TableCell>
                                {!readOnly && (
                                    <TableCell className="text-right">
                                        <div className="flex gap-1 justify-end">
                                            <Button
                                                size="icon"
                                                variant="ghost"
                                                className="size-7 text-muted-foreground hover:text-foreground"
                                                onClick={() => onEditParameter(id)}
                                                aria-label={`Edit ${p.symbol || id}`}
                                            >
                                                <Pencil className="size-3.5" />
                                            </Button>
                                            <Button
                                                size="icon"
                                                variant="ghost"
                                                className="size-7 text-muted-foreground hover:text-destructive"
                                                onClick={() => onDeleteParameter(id)}
                                                aria-label={`Delete ${p.symbol || id}`}
                                            >
                                                <Trash2 className="size-3.5" />
                                            </Button>
                                        </div>
                                    </TableCell>
                                )}
                            </TableRow>
                        ))}
                    </TableBody>
                </Table>
            </div>
        );
    },
);

ParametersDisplay.displayName = "ParametersDisplay";

export default ParametersDisplay;
