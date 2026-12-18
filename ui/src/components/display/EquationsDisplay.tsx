// src/components/display/EquationsDisplay.tsx
// Lists the top-level EnzymeML v2 equations with edit/delete actions.

import { memo } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
    Accordion,
    AccordionItem,
    AccordionTrigger,
    AccordionContent,
} from "@/components/ui/accordion";
import {
    Table,
    TableBody,
    TableCell,
    TableRow,
} from "@/components/ui/table";
import { BlockMath } from "react-katex";
import "katex/dist/katex.min.css";
import type { Equation } from "@/types/enzymeml";
import { equationToLatex } from "@/utils/equation-expression";

function EquationLatexPreview({ equation }: { equation: Equation }) {
    if (!equation.equation?.trim()) return null;
    try {
        return (
            <div className="mt-4 overflow-x-auto rounded-md border border-border bg-muted/40 px-3 py-3 text-center">
                <BlockMath math={equationToLatex(equation)} />
            </div>
        );
    } catch {
        return null;
    }
}

interface EquationsDisplayProps {
    equations?: Record<string, Equation> | Equation[];
    onEditEquation: (speciesId: string) => void;
    onDeleteEquation: (speciesId: string) => void;
    readOnly?: boolean;
}

const DetailRow = ({
    label,
    children,
}: {
    label: string;
    children: React.ReactNode;
}) => (
    <TableRow className="hover:bg-transparent">
        <TableCell className="w-1/3 font-medium text-muted-foreground align-top py-2">
            {label}
        </TableCell>
        <TableCell className="break-words whitespace-normal py-2">
            {children}
        </TableCell>
    </TableRow>
);

const EquationsDisplay = memo(
    ({
        equations,
        onEditEquation,
        onDeleteEquation,
        readOnly,
    }: EquationsDisplayProps) => {
        const entries: [string, Equation][] = Array.isArray(equations)
            ? equations.map((eq) => [eq.species_id, eq])
            : Object.entries(equations ?? {});

        if (entries.length === 0) {
            return (
                <p className="text-sm text-muted-foreground">
                    No equations defined.
                </p>
            );
        }

        return (
            <Accordion type="multiple" className="min-w-0 overflow-hidden rounded-lg border">
                {entries.map(([speciesId, eq]) => (
                    <AccordionItem key={speciesId} value={speciesId}>
                        <AccordionTrigger className="bg-muted/40 border-b px-4 py-3 text-left hover:no-underline">
                            <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1 pr-2">
                                <Badge variant="outline" className="text-xs max-w-full break-all shrink">
                                    {speciesId}
                                </Badge>
                                <Badge variant="secondary" className="text-xs shrink-0">
                                    {eq.equation_type}
                                </Badge>
                                <span className="font-mono text-sm break-all min-w-0">
                                    {eq.equation}
                                </span>
                            </div>
                        </AccordionTrigger>
                        <AccordionContent className="bg-card px-4">
                            <Table>
                                <TableBody>
                                    <DetailRow label="Species ID">
                                        {eq.species_id}
                                    </DetailRow>
                                    <DetailRow label="Type">
                                        {eq.equation_type}
                                    </DetailRow>
                                    <DetailRow label="Expression">
                                        <code className="font-mono">
                                            {eq.equation}
                                        </code>
                                    </DetailRow>
                                </TableBody>
                            </Table>

                            <EquationLatexPreview equation={eq} />

                            {eq.variables && eq.variables.length > 0 && (
                                <div className="mt-4">
                                    <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                                        Variables
                                    </h4>
                                    <div className="flex flex-wrap gap-2">
                                        {eq.variables.map((v) => (
                                            <Badge
                                                key={v.id}
                                                variant="default"
                                                className="font-mono shadow-none"
                                            >
                                                {v.symbol} — {v.name} ({v.id})
                                            </Badge>
                                        ))}
                                    </div>
                                </div>
                            )}

                            {!readOnly && (
                                <div className="flex flex-wrap mt-6 border-t pt-6 gap-2 justify-end">
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() =>
                                            onEditEquation(speciesId)
                                        }
                                    >
                                        Edit Equation
                                    </Button>
                                    <Button
                                        variant="destructive"
                                        size="sm"
                                        onClick={() =>
                                            onDeleteEquation(speciesId)
                                        }
                                    >
                                        Delete
                                    </Button>
                                </div>
                            )}
                        </AccordionContent>
                    </AccordionItem>
                ))}
            </Accordion>
        );
    },
);

EquationsDisplay.displayName = "EquationsDisplay";

export default EquationsDisplay;
