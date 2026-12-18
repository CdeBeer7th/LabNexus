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
import { SpeciesEmptyPlaceholder } from "./SpeciesEmptyPlaceholder";

const DetailRow = ({ label, children }) => (
    <TableRow className="hover:bg-transparent">
        <TableCell className="w-1/3 font-medium text-muted-foreground align-top py-2">
            {label}
        </TableCell>
        <TableCell className="wrap-break-word whitespace-normal py-2">{children}</TableCell>
    </TableRow>
);

/** @type {import("react").FC<any>} */
const ReactantsDisplay = memo(({ reactants, onEditReactant, onDeleteReactant, readOnly }) => {
    const entries = Array.isArray(reactants)
        ? reactants.map((r) => [r.id, r])
        : reactants && typeof reactants === "object"
          ? Object.entries(reactants)
          : [];

    if (entries.length === 0) {
        return <SpeciesEmptyPlaceholder kind="reactant" />;
    }

    return (
        <Accordion type="multiple" className="min-w-0 overflow-hidden rounded-lg border">
            {entries.map(([reactantId, reactant]) => (
                <AccordionItem key={reactantId} value={reactantId}>
                    <AccordionTrigger className="bg-muted/40 border-b px-4 py-3 text-left hover:no-underline">
                        <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1 pr-2">
                            <span className="text-base font-medium break-words">{reactant.name}</span>
                            <Badge variant="outline" className="text-xs max-w-full break-all shrink">
                                {reactant.id}
                            </Badge>
                        </div>
                    </AccordionTrigger>
                    <AccordionContent className="bg-card px-4">
                        <Table>
                            <TableBody>
                                {/* Common / Required fields */}
                                <DetailRow label="Constant">
                                    {reactant.constant ? "Yes" : "No"}
                                </DetailRow>

                                {/* Optional fields */}
                                {reactant.vessel_id && (
                                    <DetailRow label="Vessel ID">
                                        {reactant.vessel_id}
                                    </DetailRow>
                                )}
                                {reactant.init_conc != null && (
                                    <DetailRow label="Init. Conc. (default)">
                                        {reactant.init_conc} {reactant.unit || ""}
                                    </DetailRow>
                                )}
                                {reactant.boundary != null && (
                                    <DetailRow label="Boundary">
                                        {reactant.boundary ? "Yes" : "No"}
                                    </DetailRow>
                                )}
                                {reactant.smiles && (
                                    <DetailRow label="SMILES">
                                        <span className="font-mono text-xs break-all">
                                            {reactant.smiles}
                                        </span>
                                    </DetailRow>
                                )}
                                {reactant.inchi && (
                                    <DetailRow label="InChI">
                                        <span className="font-mono text-xs break-all">
                                            {reactant.inchi.replace(/^InChI=/, "")}
                                        </span>
                                    </DetailRow>
                                )}
                                {reactant.chebi_id && (
                                    <DetailRow label="ChEBI ID">
                                        {reactant.chebi_id}
                                    </DetailRow>
                                )}
                                {reactant.molecular_mass != null && (
                                    <DetailRow label="Molecular Mass">
                                        {reactant.molecular_mass}
                                    </DetailRow>
                                )}
                                {reactant.lightPathLength != null && (
                                    <DetailRow label="Light Path Length">
                                        {reactant.lightPathLength}
                                    </DetailRow>
                                )}
                                {reactant.extinctionCoefficient != null && (
                                    <DetailRow label="Extinction Coefficient">
                                        {reactant.extinctionCoefficient}
                                    </DetailRow>
                                )}
                                {reactant.ontology && (
                                    <DetailRow label="Ontology">
                                        {reactant.ontology}
                                    </DetailRow>
                                )}
                                {reactant.uri && (
                                    <DetailRow label="URI">
                                        <a href={reactant.uri} target="_blank" rel="noopener noreferrer" className="text-blue-500 hover:underline">
                                            {reactant.uri}
                                        </a>
                                    </DetailRow>
                                )}
                            </TableBody>
                        </Table>

                        {!readOnly && (
                            <div className="flex flex-wrap mt-6 border-t pt-6 gap-2 justify-end">
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => onEditReactant?.(reactantId)}
                                >
                                    Edit Reactant
                                </Button>
                                <Button
                                    variant="destructive"
                                    size="sm"
                                    onClick={() => onDeleteReactant?.(reactantId)}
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

export default ReactantsDisplay;
