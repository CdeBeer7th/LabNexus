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
    Collapsible,
    CollapsibleContent,
    CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { ChevronDown } from "lucide-react";
import { SpeciesEmptyPlaceholder } from "./SpeciesEmptyPlaceholder";

const DetailRow = ({ label, children }) => (
    <TableRow className="hover:bg-transparent">
        <TableCell className="w-1/3 font-medium text-muted-foreground align-top py-2">
            {label}
        </TableCell>
        <TableCell className="wrap-break-word whitespace-normal py-2">
            {children}
        </TableCell>
    </TableRow>
);

/** @type {import("react").FC<any>} */
const ProteinDisplay = memo(
    ({ proteins, onEditProteins, onDeleteProtein, readOnly, sourceVersion }) => {
        const entries = Array.isArray(proteins)
            ? proteins.map((p) => [p.id, p])
            : proteins && typeof proteins === "object"
              ? Object.entries(proteins)
              : [];

        if (entries.length === 0) {
            return <SpeciesEmptyPlaceholder kind="protein" />;
        }

        return (
            <Accordion type="multiple" className="min-w-0 overflow-hidden rounded-lg border">
                {entries.map(([proteinId, protein]) => (
                    <AccordionItem key={proteinId} value={proteinId}>
                        <AccordionTrigger className="bg-muted/40 border-b px-4 py-3 text-left hover:no-underline">
                            <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1 pr-2">
                                <span className="text-base font-medium break-words">
                                    {protein.name}
                                </span>
                                <Badge variant="outline" className="text-xs max-w-full break-all shrink">
                                    {protein.id}
                                </Badge>
                            </div>
                        </AccordionTrigger>
                        <AccordionContent className="bg-card px-4">
                            <Table>
                                <TableBody>
                                    {/* Required fields — always shown */}
                                    <DetailRow label="Constant">
                                        {protein.constant ? "Yes" : "No"}
                                    </DetailRow>

                                    {/* Optional fields — shown only when present */}
                                    {protein.ecnumber && (
                                        <DetailRow label="EC Number">
                                            {protein.ecnumber}
                                        </DetailRow>
                                    )}
                                    {protein.organism && (
                                        <DetailRow label="Organism">
                                            {protein.organism}
                                        </DetailRow>
                                    )}
                                    {protein.organism_tax_id && (
                                        <DetailRow label="Taxonomy ID">
                                            {protein.organism_tax_id}
                                        </DetailRow>
                                    )}
                                    {protein.sequence && (
                                        <DetailRow label="Sequence">
                                            <Collapsible>
                                                <CollapsibleTrigger className="flex items-center gap-2 text-sm text-primary hover:underline">
                                                    View Sequence{" "}
                                                    <ChevronDown className="h-4 w-4" />
                                                </CollapsibleTrigger>
                                                <CollapsibleContent className="mt-2">
                                                    <div className="bg-muted p-2 rounded-md font-mono text-xs break-all">
                                                        {protein.sequence}
                                                    </div>
                                                </CollapsibleContent>
                                            </Collapsible>
                                        </DetailRow>
                                    )}
                                    {protein.vessel_id && (
                                        <DetailRow label="Vessel ID">
                                            {protein.vessel_id}
                                        </DetailRow>
                                    )}
                                    {protein.init_conc !== undefined && (
                                        <DetailRow label="Init. Conc. (default)">
                                            {protein.init_conc} {protein.unit || ""}
                                        </DetailRow>
                                    )}
                                    {protein.uniprotid && (
                                        <DetailRow label="UniProt ID">
                                            {protein.uniprotid}
                                        </DetailRow>
                                    )}
                                    {protein.ontology && (
                                        <DetailRow label="Ontology">
                                            {protein.ontology}
                                        </DetailRow>
                                    )}
                                    {protein.meta_id && (
                                        <DetailRow label="Meta ID">
                                            {protein.meta_id}
                                        </DetailRow>
                                    )}
                                    {protein.boundary !== undefined && (
                                        <DetailRow label="Boundary">
                                            {protein.boundary ? "Yes" : "No"}
                                        </DetailRow>
                                    )}
                                    {protein.references &&
                                        protein.references.length > 0 && (
                                            <DetailRow label="References">
                                                {protein.references.join(", ")}
                                            </DetailRow>
                                        )}
                                </TableBody>
                            </Table>

                            {!readOnly && (
                                <div className="flex flex-wrap mt-6 border-t pt-6 gap-2 justify-end">
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        onClick={() => onEditProteins(proteinId)}
                                    >
                                        Edit Protein
                                    </Button>
                                    <Button
                                        variant="destructive"
                                        size="sm"
                                        onClick={() => onDeleteProtein(proteinId)}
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

export default ProteinDisplay;
