import React, { memo } from "react";
import { formatScientific, formatUnit } from "./EditCreateTab";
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
        <TableCell className="wrap-break-word whitespace-normal py-2">{children}</TableCell>
    </TableRow>
);

/** @type {import("react").FC<any>} */
const VesselsDisplay = memo(({ vessels, onEditVessel, onDeleteVessel, readOnly, sourceVersion }) => {
    const entries = Array.isArray(vessels)
        ? vessels.map((v) => [v.id, v])
        : vessels && typeof vessels === "object"
          ? Object.entries(vessels)
          : [];

    if (entries.length === 0) {
        return <p className="text-sm text-muted-foreground">No vessels available.</p>;
    }

    return (
        <Accordion type="multiple" className="min-w-0 overflow-hidden rounded-lg border">
            {entries.map(([vesselId, vessel]) => (
                <AccordionItem key={vesselId} value={vesselId}>
                    <AccordionTrigger className="bg-muted/40 border-b px-4 py-3 text-left hover:no-underline">
                        <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1 pr-2">
                            <span className="text-base font-medium break-words">{vessel.name}</span>
                            <Badge variant="outline" className="text-xs max-w-full break-all shrink">
                                {vessel.id}
                            </Badge>
                        </div>
                    </AccordionTrigger>
                    <AccordionContent className="bg-card px-4">
                        <Table>
                            <TableBody>
                                {/* Required fields — always shown */}
                                <DetailRow label="Constant">
                                    {vessel.constant ? "Yes" : "No"}
                                </DetailRow>

                                {/* Optional fields — shown only when present */}
                                {vessel.volume != null && (
                                    <DetailRow label="Volume">
                                        <span className="inline-flex items-center gap-1.5">
                                            {formatScientific(vessel.volume)}
                                            {vessel.unit && (
                                                <span className="text-muted-foreground ml-0.5">
                                                    {sourceVersion === "v1" ? formatUnit(vessel.unit) : formatUnit(vessel.unit.name)}
                                                </span>
                                            )}
                                        </span>
                                    </DetailRow>
                                )}
                            </TableBody>
                        </Table>

                        {!readOnly && (
                            <div className="flex flex-wrap mt-6 border-t pt-6 gap-2 justify-end">
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => onEditVessel(vesselId)}
                                >
                                    Edit Vessel
                                </Button>
                                <Button
                                    variant="destructive"
                                    size="sm"
                                    onClick={() => onDeleteVessel(vesselId)}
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
});

export default VesselsDisplay;
