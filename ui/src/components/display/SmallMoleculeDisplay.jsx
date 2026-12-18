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
const SmallMoleculeDisplay = memo(({ smallMolecules, onEditSmallMolecule, onDeleteSmallMolecule, readOnly, sourceVersion }) => {
    const entries = Array.isArray(smallMolecules)
        ? smallMolecules.map((m) => [m.id, m])
        : smallMolecules && typeof smallMolecules === "object"
          ? Object.entries(smallMolecules)
          : [];

    if (entries.length === 0) {
        return <SpeciesEmptyPlaceholder kind="small_molecule" />;
    }

    return (
        <Accordion type="multiple" className="min-w-0 overflow-hidden rounded-lg border">
            {entries.map(([moleculeId, molecule]) => (
                <AccordionItem key={moleculeId} value={moleculeId}>
                    <AccordionTrigger className="bg-muted/40 border-b px-4 py-3 text-left hover:no-underline">
                        <div className="flex flex-wrap items-center gap-2 min-w-0 flex-1 pr-2">
                            <span className="text-base font-medium break-words">{molecule.name}</span>
                            <Badge variant="outline" className="text-xs max-w-full break-all shrink">
                                {molecule.id}
                            </Badge>
                        </div>
                    </AccordionTrigger>
                    <AccordionContent className="bg-card px-4">
                        <Table>
                            <TableBody>
                                {/* Required fields — always shown */}
                                <DetailRow label="Constant">
                                    {molecule.constant ? "Yes" : "No"}
                                </DetailRow>

                                {/* Optional fields — shown only when present */}
                                {molecule.canonical_smiles && (
                                    <DetailRow label="Canonical SMILES">
                                        <span className="font-mono text-xs break-all">
                                            {molecule.canonical_smiles}
                                        </span>
                                    </DetailRow>
                                )}
                                {molecule.inchi && (
                                    <DetailRow label="InChI">
                                        <span className="font-mono text-xs break-all">
                                            {molecule.inchi.replace(/^InChI=/, "")}
                                        </span>
                                    </DetailRow>
                                )}
                                {molecule.inchikey && (
                                    <DetailRow label="InChIKey">
                                        <span className="font-mono text-xs break-all">
                                            {molecule.inchikey}
                                        </span>
                                    </DetailRow>
                                )}
                                {molecule.synonymous_names?.length > 0 && (
                                    <DetailRow label="Synonymous Names">
                                        {molecule.synonymous_names.join(", ")}
                                    </DetailRow>
                                )}
                                {molecule.vessel_id && (
                                    <DetailRow label="Vessel ID">
                                        {molecule.vessel_id}
                                    </DetailRow>
                                )}
                                {molecule.references?.length > 0 && (
                                    <DetailRow label="References">
                                        {molecule.references.join(", ")}
                                    </DetailRow>
                                )}
                            </TableBody>
                        </Table>

                        {!readOnly && (
                            <div className="flex flex-wrap mt-6 border-t pt-6 gap-2 justify-end">
                                <Button
                                    size="sm"
                                    variant="outline"
                                    onClick={() => onEditSmallMolecule(moleculeId)}
                                >
                                    Edit Small Molecule
                                </Button>
                                <Button
                                    variant="destructive"
                                    size="sm"
                                    onClick={() => onDeleteSmallMolecule(moleculeId)}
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

export default SmallMoleculeDisplay;
