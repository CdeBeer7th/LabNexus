import React, { memo } from "react";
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

const DetailRow = ({ label, children }) => (
    <TableRow className="hover:bg-transparent">
        <TableCell className="w-1/3 font-medium text-muted-foreground align-top py-2">
            {label}
        </TableCell>
        <TableCell className="break-words whitespace-normal py-2">{children}</TableCell>
    </TableRow>
);

/** Normalise an array or object into [id, item] pairs. */
const toEntries = (data) =>
    Array.isArray(data)
        ? data.map((item) => [item.id, item])
        : data && typeof data === "object"
          ? Object.entries(data)
          : [];

/** Build an id→item lookup map from an array or plain object. */
const toMap = (data) =>
    Array.isArray(data)
        ? Object.fromEntries(data.map((item) => [item.id, item]))
        : data && typeof data === "object"
          ? data
          : {};

/** @type {import("react").FC<any>} */
const ChemicalcomplexDisplay = memo(
    ({
        complexData,
        proteins,
        reactants,
        small_molecules,
        onDeleteComplex,
        onEditComplex,
        readOnly,
        sourceVersion,
    }) => {
        const entries = toEntries(complexData);

        if (entries.length === 0) {
            return (
                <p className="text-sm text-muted-foreground">
                    No chemical complex available.
                </p>
            );
        }

        const proteinsMap = toMap(proteins);
        const compoundsMap = toMap(sourceVersion === "v1" ? reactants : sourceVersion === "v2" ? small_molecules : {});

        return (
            <Accordion type="multiple" className="min-w-0 overflow-hidden rounded-lg border">
                {entries.map(([complexId, complex]) => (
                    <AccordionItem key={complexId} value={complexId}>
                        <AccordionTrigger className="bg-muted/40 border-b px-4 py-3 text-left hover:no-underline">
                            <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1 pr-2">
                                <span className="text-base font-medium break-words">
                                    {complex.name}
                                </span>
                                <Badge variant="outline" className="text-xs max-w-full break-all shrink">
                                    {complexId}
                                </Badge>
                            </div>
                        </AccordionTrigger>
                        <AccordionContent className="bg-card px-4">
                            <Table>
                                <TableBody>
                                    {/* Required fields — always shown */}
                                    <DetailRow label="Constant">
                                        {complex.constant ? "Yes" : "No"}
                                    </DetailRow>

                                    {/* Optional fields — shown only when present */}
                                    {complex.vessel_id && (
                                        <DetailRow label="Vessel ID">
                                            {complex.vessel_id}
                                        </DetailRow>
                                    )}
                                </TableBody>
                            </Table>

                            {/* Participants — required */}
                            {complex.participants?.length > 0 && (
                                <div className="mt-6">
                                    <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">
                                        Participants
                                    </h4>
                                    <div className="flex flex-wrap gap-2">
                                        {complex.participants.map((element, index) => (
                                            <Badge
                                                key={index}
                                                variant="default"
                                                className="font-mono shadow-none max-w-full whitespace-normal break-words text-left"
                                            >
                                                {compoundsMap[element]?.name ||
                                                    proteinsMap[element]?.name ||
                                                    element}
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
                                        onClick={() => onEditComplex(complexId)}
                                    >
                                        Edit Complex
                                    </Button>
                                    <Button
                                        variant="destructive"
                                        size="sm"
                                        onClick={() => onDeleteComplex(complexId)}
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

export default ChemicalcomplexDisplay;
