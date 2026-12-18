import React, { memo } from "react";
import { BlockMath } from "react-katex";
import "katex/dist/katex.min.css";

import { formatScientificLatex, formatUnit } from "./EditCreateTab";
import { expressionToLatex, textToLatex } from "@/utils/equation-expression";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";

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
        <TableCell className="wrap-break-word whitespace-normal py-2">
            {children}
        </TableCell>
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
const ReactionData = memo(
    ({
        reactions,
        proteins,
        reactants,
        smallMolecules,
        complexes,
        onEditReaction,
        onDeleteReaction,
        readOnly,
        sourceVersion,
    }) => {
        const entries = toEntries(reactions);

        if (entries.length === 0) {
            return (
                <p className="text-sm text-muted-foreground">No reactions available.</p>
            );
        }

        const proteinsMap = toMap(proteins);
        const reactantsMap = toMap(reactants);
        const complexesMap = toMap(complexes);
        const smallMolMap = toMap(smallMolecules); // reactants can be small molecules or proteins, we check reactants first and then proteins

        // The display name, exactly as the document spells it. It used to have
        // its underscores swapped for hyphens, which was really a workaround
        // for feeding it unescaped to KaTeX; escaping at the LaTeX boundary
        // (textToLatex) handles that properly, so the badges below can now
        // show the true name.
        const renderSpecies = (speciesId) =>
            reactantsMap[speciesId]?.name ||
            proteinsMap[speciesId]?.name ||
            complexesMap[speciesId]?.name ||
            smallMolMap[speciesId]?.name ||
            `${speciesId}`;

        const renderChemicalEquation = (reaction) => {
            const formatSide = (components) => {
                if (!components || components.length === 0) return "";
                return components
                    .map((c) => {
                        const name = renderSpecies(c.species_id);
                        return c.stoichiometry && c.stoichiometry !== 1
                            ? `${formatScientificLatex(c.stoichiometry)} ${textToLatex(name)}`
                            : textToLatex(name);
                    })
                    .join(" + ");
            };
            // v2: reactants / products (not educts) - we use v1 semantics for backwards compatibility, but this is a bit confusing
            const lhs = formatSide((sourceVersion == "v1") ? reaction.educts : reaction.reactants);
            const rhs = formatSide(reaction.products);
            const arrow = reaction.reversible
                ? " \\rightleftharpoons "
                : " \\rightarrow ";
            if (!lhs && !rhs) return null;

            return `${lhs}${arrow}${rhs}`;
        };

        const renderComponentList = (components, title) => {
            if (!components || components.length === 0) return null;
            return (
                <div className="mt-6">
                    <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">
                        {title}
                    </h4>
                    <div className="flex flex-col gap-2">
                        {components.map((component, index) => (
                            <div
                                key={index}
                                className="flex flex-wrap items-center gap-3 bg-muted/20 p-2.5 rounded-md border border-border/50 min-w-0"
                            >
                                <Badge
                                    variant="default"
                                    className="font-mono shadow-none max-w-full whitespace-normal wrap-break-word text-left"
                                >
                                    {renderSpecies(component.species_id)}
                                </Badge>
                                {component.stoichiometry != null && (
                                    <span className="text-sm text-muted-foreground flex-1 min-w-0 wrap-break-word">
                                        Stoichiometry:{" "}
                                        <strong className="text-foreground font-medium">
                                            {component.stoichiometry}
                                        </strong>
                                    </span>
                                )}
                            </div>
                        ))}
                    </div>
                </div>
            );
        };

        const renderModifierList = (modifiers) => {
            if (!modifiers || modifiers.length === 0) return null;
            return (
                <div className="mt-6">
                    <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">
                        Modifiers
                    </h4>
                    <div className="flex flex-col gap-2">
                        {modifiers.map((modifier, index) => (
                            <div
                                key={index}
                                className="flex flex-wrap items-center gap-3 bg-muted/20 p-2.5 rounded-md border border-border/50 min-w-0"
                            >
                                <Badge
                                    variant="secondary"
                                    className="font-mono shadow-none max-w-full whitespace-normal wrap-break-word text-left"
                                >
                                    {renderSpecies(modifier.species_id)}
                                </Badge>
                                {modifier.role && (
                                    <span className="text-sm text-muted-foreground">
                                        Role:{" "}
                                        <strong className="text-foreground font-medium">
                                            {modifier.role}
                                        </strong>
                                    </span>
                                )}
                            </div>
                        ))}
                    </div>
                </div>
            );
        };

        return (
            <Accordion type="multiple" className="min-w-0 overflow-hidden rounded-lg border">
                {entries.map(([reactionId, reaction]) => {
                    const equationLatex = renderChemicalEquation(reaction);
                    return (
                        <AccordionItem key={reactionId} value={reactionId}>
                            <AccordionTrigger className="group bg-muted/40 border-b px-4 py-3 text-left hover:no-underline">
                                <div className="flex flex-col gap-1.5 min-w-0 flex-1 pr-2">
                                    <div className="flex flex-wrap items-center gap-2 min-w-0">
                                        <span className="text-base font-medium break-words">
                                            {reaction.name}
                                        </span>
                                        <Badge variant="outline" className="text-xs max-w-full break-all shrink">
                                            {reaction.id}
                                        </Badge>
                                    </div>
                                    {equationLatex && (
                                        <div className="flex justify-center overflow-x-auto group-data-[state=open]:hidden">
                                            <BlockMath math={equationLatex} />
                                        </div>
                                    )}
                                </div>
                            </AccordionTrigger>
                            <AccordionContent className="bg-card px-4">
                                {equationLatex && (
                                    <div className="overflow-x-auto mb-4">
                                        <BlockMath math={equationLatex} />
                                    </div>
                                )}

                                <Table>
                                    <TableBody>
                                        {/* Required fields — always shown */}
                                        <DetailRow label="Reversible">
                                            {reaction.reversible ? "Yes" : "No"}
                                        </DetailRow>
                                    </TableBody>
                                </Table>

                                {/* v2: reactants / products / modifiers */}
                                {/* v1: educts / products / modifiers */}
                                {sourceVersion == "v2" ? (
                                    <>
                                        {renderComponentList(reaction.reactants, "Reactants")}
                                        {renderComponentList(reaction.products, "Products")}
                                        {renderModifierList(reaction.modifiers)}
                                    </>
                                ) : (
                                    <>
                                        {renderComponentList(reaction.educts, "Educts")}
                                        {renderComponentList(reaction.products, "Products")}
                                        {renderModifierList(reaction.modifiers)}
                                    </>
                                )}

                                {/* Kinetic model (v1) */}
                                {sourceVersion !== "v2" && reaction.model?.equation && (
                                    <div className="mt-6">
                                        <Separator className="mb-6" />
                                        <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">
                                            {reaction.model.name
                                                ? `Kinetic Model — ${reaction.model.name}`
                                                : "Kinetic Model"}
                                        </h4>
                                        <div className="overflow-x-auto mb-4 bg-muted/10 rounded-md p-4 border border-border/50">
                                            <BlockMath
                                                math={expressionToLatex(
                                                    reaction.model.equation,
                                                )}
                                            />
                                        </div>
                                        {reaction.model.parameters?.length > 0 && (
                                            <div className="mt-4">
                                                <h5 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                                                    Parameters
                                                </h5>
                                                <div className="flex flex-col gap-2">
                                                    {reaction.model.parameters.map(
                                                        (p, i) => (
                                                            <div
                                                                key={i}
                                                                className="flex flex-wrap items-center gap-3 bg-muted/20 p-2.5 rounded-md border border-border/50"
                                                            >
                                                                <Badge
                                                                    variant="outline"
                                                                    className="font-mono bg-background shadow-sm"
                                                                >
                                                                    {p.name}
                                                                </Badge>
                                                                {p.value != null && (
                                                                    <span className="text-sm text-muted-foreground">
                                                                        Value:{" "}
                                                                        <strong className="text-foreground font-medium">
                                                                            {p.value}
                                                                            {p.unit ? (
                                                                                <>
                                                                                    {" "}
                                                                                    {formatUnit(p.unit)}
                                                                                </>
                                                                            ) : null}
                                                                        </strong>
                                                                    </span>
                                                                )}
                                                            </div>
                                                        ),
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )}

                                {/* Kinetic law (v2, optional) */}
                                {reaction.kinetic_law && (
                                    <div className="mt-6">
                                        <Separator className="mb-6" />
                                        <h4 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-3">
                                            Kinetic Law
                                        </h4>
                                        {reaction.kinetic_law.equation && (
                                            <div className="overflow-x-auto mb-4 bg-muted/10 rounded-md p-4 border border-border/50">
                                                <BlockMath
                                                    math={expressionToLatex(
                                                        reaction.kinetic_law.equation,
                                                    )}
                                                />
                                            </div>
                                        )}
                                        <Table>
                                            <TableBody>
                                                {reaction.kinetic_law.equation_type && (
                                                    <DetailRow label="Equation Type">
                                                        {reaction.kinetic_law.equation_type}
                                                    </DetailRow>
                                                )}
                                                {reaction.kinetic_law.species_id && (
                                                    <DetailRow label="Species ID">
                                                        {reaction.kinetic_law.species_id}
                                                    </DetailRow>
                                                )}
                                            </TableBody>
                                        </Table>
                                        {reaction.kinetic_law.variables?.length > 0 && (
                                            <div className="mt-4">
                                                <h5 className="text-xs font-semibold text-muted-foreground uppercase tracking-wider mb-2">
                                                    Variables
                                                </h5>
                                                <div className="flex flex-col gap-2">
                                                    {reaction.kinetic_law.variables.map(
                                                        (v, i) => (
                                                            <div
                                                                key={i}
                                                                className="flex flex-wrap items-center gap-3 bg-muted/20 p-2.5 rounded-md border border-border/50"
                                                            >
                                                                <Badge
                                                                    variant="outline"
                                                                    className="font-mono bg-background shadow-sm"
                                                                >
                                                                    {v.symbol || v.id}
                                                                </Badge>
                                                                {v.name && (
                                                                    <span className="text-sm text-muted-foreground">
                                                                        {v.name}
                                                                    </span>
                                                                )}
                                                            </div>
                                                        ),
                                                    )}
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                )}

                                {!readOnly && (
                                    <div className="flex flex-wrap mt-6 border-t pt-6 gap-2 justify-end">
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            onClick={() => onEditReaction(reactionId)}
                                        >
                                            Edit Reaction
                                        </Button>
                                        <Button
                                            variant="destructive"
                                            size="sm"
                                            onClick={() => onDeleteReaction(reactionId)}
                                        >
                                            Delete
                                        </Button>
                                    </div>
                                )}
                            </AccordionContent>
                        </AccordionItem>
                    );
                })}
            </Accordion>
        );
    },
);

export default ReactionData;
