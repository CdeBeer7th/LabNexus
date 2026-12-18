// Editor for a top-level EnzymeML v2 Equation.
//
// Layout notes: the form sits in a DialogBody so the title and the Save
// button stay on screen while a long variable list scrolls — on a phone the
// old version needed a full-page scroll to reach "Save". The variables grid
// answers to the *dialog's* width (container queries on FieldGroup), not the
// viewport's, so it lays out the same whether the dialog is wide because the
// screen is or because the dialog size is.

import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import {
    Field,
    FieldGroup,
    FieldLabel,
    FieldError,
    FieldDescription,
} from "@/components/ui/field";
import { InlineMath } from "react-katex";
import "katex/dist/katex.min.css";
import type {
    Equation,
    Variable,
    Protein,
    Reactant,
    Complex,
    SmallMolecule,
    Parameter,
} from "@/types/enzymeml";
import { EQUATION_TYPES, isNonEmptyString } from "@/utils/validators";
import { useModalForm } from "@/hooks/use-modal-form";
import { Badge } from "@/components/ui/badge";
import EquationExpressionBuilder, {
    type EquationSymbolOption,
} from "@/components/common/EquationExpressionBuilder";
import {
    expressionSyntaxError,
    extractEquationSymbols,
    expressionToLatex,
} from "@/utils/equation-expression";
import { InfoTooltip } from "@/components/common/InfoTooltip";
import { cn } from "@/lib/utils";

const EQUATION_TYPE_DESCRIPTIONS: Record<Equation["equation_type"], string> = {
    rateLaw:
        "The complete rate expression for a reaction. Describes the species' rate of change (d[species]/dt) derived from reaction kinetics.",
    assignment:
        "An algebraic assignment rule evaluated at every time step to determine the target's value.",
    initialAssignment:
        "Evaluated once at t = 0 to set the initial condition for the target, then left to other equations or the simulator.",
    ode: "An Ordinary Differential Equation (ODE) — directly defines the species' rate of change (d[species]/dt) as a function of time and other variables, independent of reaction stoichiometry.",
};

/** Attributes that stop phone keyboards "helping" with symbols like `kcat`. */
const CODE_INPUT = {
    autoCapitalize: "none",
    autoCorrect: "off",
    spellCheck: false,
    autoComplete: "off",
} as const;

function EquationPreview({ equation }: { equation: string }) {
    if (!equation.trim()) return null;
    return (
        <div className="border-border bg-muted/40 overflow-x-auto rounded-md border px-3 py-2 text-sm">
            <span className="text-muted-foreground mr-2 text-xs font-medium">Preview:</span>
            <InlineMath math={expressionToLatex(equation)} />
        </div>
    );
}

interface EditEquationModalProps {
    isOpen: boolean;
    modalid?: string;
    equationData: Equation | null;
    allSpecies: Record<string, Protein | Reactant | Complex | SmallMolecule>;
    allParameters: Record<string, Parameter>;
    onEditEquation: (equation: Equation) => void;
    onCreateParameters: (parameters: Parameter[]) => void;
    closeModal: () => void;
    sourceVersion?: "v1" | "v2";
}

/**
 * A variable row as edited here. `_key` gives the row a stable React key so
 * typing in one row never jumps to another when the list is rebuilt; `_auto`
 * marks rows this session created from the equation text, which are pruned
 * again when their symbol leaves the equation. Both are stripped on save.
 */
type EditableVariable = Variable & { _key: string; _auto?: boolean };

type EquationFormState = {
    species_id: string;
    equation: string;
    equation_type: Equation["equation_type"];
    variables: EditableVariable[];
};

let keySeq = 0;
const nextKey = () => `var-${++keySeq}`;
const withKey = (v: Variable): EditableVariable => ({ ...v, _key: nextKey() });
const stripKey = ({ id, name, symbol }: EditableVariable): Variable => ({ id, name, symbol });

const emptyForm: EquationFormState = {
    species_id: "",
    equation: "",
    equation_type: "rateLaw",
    variables: [],
};

type KnownEntities = {
    allSpecies: Record<string, { name?: string }>;
    allParameters: Record<string, { name?: string }>;
};

/** Every symbol the equation uses: the RHS identifiers plus the LHS target. */
function symbolsOf(equation: string, speciesId: string): Set<string> {
    const set = new Set(extractEquationSymbols(equation));
    if (speciesId) set.add(speciesId);
    return set;
}

/**
 * Keep the variable rows in step with the equation text: add a row for every
 * symbol that has none (pre-filled from the matching species or parameter),
 * and drop rows *this* created whose symbol has since left the equation.
 * Pure, so it runs inside the change handlers and on prefill rather than in
 * an effect that writes the state it reads.
 */
function syncVariables(state: EquationFormState, known: KnownEntities): EquationFormState {
    const detected = symbolsOf(state.equation, state.species_id);
    const current = state.variables ?? [];
    const kept = current.filter((v) => !(v._auto && !detected.has(v.symbol)));
    const present = new Set(kept.map((v) => v.symbol));
    const additions = [...detected]
        .filter((symbol) => !present.has(symbol))
        .map((symbol) => {
            const match = known.allSpecies[symbol] ?? known.allParameters[symbol];
            return { ...withKey({ id: symbol, name: match?.name ?? symbol, symbol }), _auto: true };
        });
    if (kept.length === current.length && additions.length === 0) return state;
    return { ...state, variables: [...kept, ...additions] };
}

const VARIABLE_GRID =
    "@2xl/field-group:grid-cols-[minmax(6rem,auto)_1fr_1fr_1fr_auto] @2xl/field-group:items-center";

const EditEquationModal = memo(
    ({
        isOpen,
        modalid,
        equationData,
        allSpecies,
        allParameters,
        onEditEquation,
        onCreateParameters,
        closeModal,
        sourceVersion,
    }: EditEquationModalProps) => {
        const known = useMemo<KnownEntities>(
            () => ({ allSpecies, allParameters }),
            [allSpecies, allParameters],
        );

        const initialData = useMemo(
            () =>
                equationData
                    ? syncVariables(
                          {
                              species_id: equationData.species_id ?? "",
                              equation: equationData.equation ?? "",
                              equation_type: equationData.equation_type ?? "rateLaw",
                              variables: (equationData.variables ?? []).map(withKey),
                          },
                          known,
                      )
                    : undefined,
            [equationData, known],
        );

        const { formData, setFormData, errors, handleSubmit } =
            useModalForm<EquationFormState>({
                isOpen: isOpen && sourceVersion !== "v1",
                initialData,
                emptyForm,
                sourceVersion,
                validate: (data) => {
                    const errs: Record<string, string> = {};
                    if (!isNonEmptyString(data.species_id)) {
                        errs.species_id = "Species is required";
                    }
                    if (!isNonEmptyString(data.equation)) {
                        errs.equation = "Equation expression is required";
                    } else {
                        const syntax = expressionSyntaxError(data.equation);
                        if (syntax) errs.equation = `Cannot read the expression: ${syntax}`;
                    }
                    if (!isNonEmptyString(data.equation_type)) {
                        errs.equation_type = "Equation type is required";
                    }
                    for (const [idx, v] of (data.variables ?? []).entries()) {
                        if (
                            !isNonEmptyString(v.id) ||
                            !isNonEmptyString(v.name) ||
                            !isNonEmptyString(v.symbol)
                        ) {
                            errs[`variables[${idx}]`] =
                                "id, name, and symbol are all required";
                        }
                    }
                    return Object.keys(errs).length ? errs : null;
                },
                onSubmit: (data) => {
                    const lhs = data.species_id;
                    const variables = (data.variables ?? []).map(stripKey);
                    const hasLhsVariable = variables.some((v) => v.symbol === lhs);
                    const finalVariables = [...variables];
                    if (lhs && !hasLhsVariable) {
                        finalVariables.push({
                            id: lhs,
                            name: allSpecies[lhs]?.name ?? allParameters[lhs]?.name ?? lhs,
                            symbol: lhs,
                        });
                    }

                    // Any variable that isn't a species and isn't already a
                    // document parameter needs a new parameter created for it
                    // so it's a real, referenceable entity — not just a
                    // local name used within this one equation.
                    const isKnown = (v: Variable) =>
                        Boolean(
                            allSpecies[v.id] ||
                                allSpecies[v.symbol] ||
                                allParameters[v.id] ||
                                allParameters[v.symbol],
                        );
                    const seenIds = new Set<string>();
                    const newParameters: Parameter[] = [];
                    for (const v of finalVariables) {
                        if (!v.id || isKnown(v) || seenIds.has(v.id)) continue;
                        seenIds.add(v.id);
                        newParameters.push({
                            id: v.id,
                            name: v.name,
                            symbol: v.symbol,
                            constant: true,
                        });
                    }
                    if (newParameters.length > 0) {
                        onCreateParameters(newParameters);
                    }

                    onEditEquation({
                        species_id: data.species_id,
                        equation: data.equation,
                        equation_type: data.equation_type,
                        variables: finalVariables,
                    });
                    closeModal();
                },
            });

        /** Equation text or LHS changed: re-derive the auto rows in the same update. */
        const setEquationPart = (patch: Partial<Pick<EquationFormState, "equation" | "species_id">>) =>
            setFormData((prev) => syncVariables({ ...prev, ...patch }, known));

        const handleVariableChange = (
            key: string,
            field: keyof Variable,
            value: string,
        ) => {
            setFormData((prev) => ({
                ...prev,
                variables: (prev.variables ?? []).map((v) =>
                    v._key === key
                        ? // Editing the symbol of an auto-detected row makes it
                          // the user's: it is no longer pruned when the
                          // equation changes, and it can be removed by hand.
                          { ...v, [field]: value, _auto: field === "symbol" ? false : v._auto }
                        : v,
                ),
            }));
        };

        const addVariable = () => {
            setFormData((prev) => ({
                ...prev,
                variables: [...(prev.variables ?? []), withKey({ id: "", name: "", symbol: "" })],
            }));
        };

        const removeVariable = (key: string) => {
            setFormData((prev) => ({
                ...prev,
                variables: (prev.variables ?? []).filter((v) => v._key !== key),
            }));
        };

        const equationTextareaRef = useRef<HTMLTextAreaElement>(null);

        const equationSymbols = useMemo<EquationSymbolOption[]>(() => {
            const opts: EquationSymbolOption[] = [];
            for (const v of formData.variables ?? []) {
                if (v.symbol) {
                    opts.push({
                        key: `var-${v._key}`,
                        symbol: v.symbol,
                        label: v.name || v.symbol,
                    });
                }
            }
            for (const [id, s] of Object.entries(allSpecies)) {
                opts.push({ key: `sp-${id}`, symbol: id, label: s.name ?? id });
            }
            return opts;
        }, [formData.variables, allSpecies]);

        // Symbols carried over from the equation as it was saved, so they can
        // be labelled "exists" even when they don't map to a species — e.g.
        // rate constants like kcat/Km.
        const hasResetRef = useRef(false);
        const [baselineSymbols, setBaselineSymbols] = useState<Set<string>>(new Set());

        // The LHS target can come from either the species selector or a
        // free-text field — only one at a time. `customLhs` tracks whether
        // the free-text field is the active source (non-empty), independent
        // of whether its current value happens to match a known species, so
        // typing doesn't get clobbered mid-keystroke by a derived check.
        const [customLhs, setCustomLhs] = useState("");

        useLayoutEffect(() => {
            if (isOpen) {
                if (!hasResetRef.current) {
                    setBaselineSymbols(
                        new Set((initialData?.variables ?? []).map((v) => v.symbol)),
                    );
                    const sid = initialData?.species_id ?? "";
                    setCustomLhs(sid && !allSpecies[sid] ? sid : "");
                    hasResetRef.current = true;
                }
            } else {
                hasResetRef.current = false;
            }
        }, [isOpen, initialData, allSpecies]);

        // Flags rows whose symbol has drifted out of the equation ("not found").
        const equationSymbolSet = useMemo(
            () => symbolsOf(formData.equation, formData.species_id),
            [formData.equation, formData.species_id],
        );

        if (sourceVersion === "v1") return null;

        const variables = formData.variables ?? [];

        return (
            <Dialog open={isOpen} onOpenChange={(open) => !open && closeModal()}>
                <DialogContent size="lg" id={modalid}>
                    <DialogHeader>
                        <DialogTitle>Equation</DialogTitle>
                        <DialogDescription>
                            Describe a mathematical equation. The species is the
                            left-hand side of the assignment.
                        </DialogDescription>
                    </DialogHeader>

                    <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
                        <DialogBody>
                            <FieldGroup>
                                <div className="grid grid-cols-1 gap-4 @xl/field-group:grid-cols-2">
                                    <Field data-invalid={!!errors.species_id}>
                                        <FieldLabel htmlFor="species_id" className="flex items-center gap-1.5">
                                            Species <span className="text-destructive">*</span>
                                            <InfoTooltip content="The species whose rate of change or assignment this equation describes. It becomes the left-hand side (LHS) of the equation." />
                                        </FieldLabel>
                                        <div className="flex flex-col gap-2">
                                            <Select
                                                value={customLhs ? "" : formData.species_id}
                                                onValueChange={(value) =>
                                                    setEquationPart({ species_id: value })
                                                }
                                                disabled={Boolean(customLhs)}
                                                required={!customLhs}
                                            >
                                                <SelectTrigger
                                                    id="species_id"
                                                    aria-invalid={!!errors.species_id}
                                                    className="w-full"
                                                >
                                                    <SelectValue placeholder="Select species" />
                                                </SelectTrigger>
                                                <SelectContent>
                                                    {Object.entries(allSpecies).map(([id, s]) => (
                                                        <SelectItem key={id} value={id}>
                                                            {s.name} (ID: {id})
                                                        </SelectItem>
                                                    ))}
                                                </SelectContent>
                                            </Select>
                                            {customLhs && (
                                                <p className="text-muted-foreground text-xs">
                                                    Clear the custom symbol below to pick an existing
                                                    species instead.
                                                </p>
                                            )}

                                            <div className="flex items-center gap-2">
                                                <div className="bg-border h-px flex-1" />
                                                <span className="text-muted-foreground text-xs">or</span>
                                                <div className="bg-border h-px flex-1" />
                                            </div>

                                            <Input
                                                id="species_id_custom"
                                                type="text"
                                                value={customLhs}
                                                onChange={(e) => {
                                                    const value = e.target.value;
                                                    setCustomLhs(value);
                                                    setEquationPart({ species_id: value });
                                                }}
                                                placeholder="Custom LHS symbol (e.g. s1)"
                                                aria-label="Custom LHS symbol"
                                                aria-invalid={!!errors.species_id}
                                                className="font-mono"
                                                {...CODE_INPUT}
                                            />
                                        </div>
                                        <FieldError
                                            errors={
                                                errors.species_id
                                                    ? [{ message: errors.species_id }]
                                                    : undefined
                                            }
                                        />
                                        <FieldDescription>
                                            Pick an existing species, or type a custom id/symbol if
                                            this equation's target isn't one of your defined species.
                                            Whichever you use becomes the LHS.
                                        </FieldDescription>
                                    </Field>

                                    <Field data-invalid={!!errors.equation_type}>
                                        <FieldLabel htmlFor="equation_type" className="flex items-center gap-1.5">
                                            Equation Type <span className="text-destructive">*</span>
                                            <InfoTooltip content="rateLaw — the complete rate expression for a reaction; assignment — an algebraic assignment rule evaluated at each time step; initialAssignment — evaluated once at t=0 to set the initial condition; ode — an Ordinary Differential Equation defining the rate of change directly, independent of reaction stoichiometry." />
                                        </FieldLabel>
                                        <Select
                                            value={formData.equation_type}
                                            onValueChange={(value) =>
                                                setFormData((prev) => ({
                                                    ...prev,
                                                    equation_type:
                                                        value as Equation["equation_type"],
                                                }))
                                            }
                                            required
                                        >
                                            <SelectTrigger
                                                id="equation_type"
                                                aria-invalid={!!errors.equation_type}
                                                className="w-full"
                                            >
                                                <SelectValue placeholder="Select type" />
                                            </SelectTrigger>
                                            <SelectContent>
                                                {EQUATION_TYPES.map((t) => (
                                                    <SelectItem key={t} value={t}>
                                                        {t}
                                                    </SelectItem>
                                                ))}
                                            </SelectContent>
                                        </Select>
                                        <FieldError
                                            errors={
                                                errors.equation_type
                                                    ? [{ message: errors.equation_type }]
                                                    : undefined
                                            }
                                        />
                                        <FieldDescription>
                                            {EQUATION_TYPE_DESCRIPTIONS[formData.equation_type]}
                                        </FieldDescription>
                                    </Field>
                                </div>

                                <Field data-invalid={!!errors.equation}>
                                    <FieldLabel htmlFor="equation" className="flex items-center gap-1.5">
                                        Equation (right-hand side)
                                        <InfoTooltip content="Enter the mathematical expression for the right-hand side. Use species symbols and parameter symbols as defined in the Variables section below. Supported operators: +, -, *, /, ^ and functions like exp(), ln(), sqrt()." />
                                    </FieldLabel>
                                    <EquationExpressionBuilder
                                        textareaRef={equationTextareaRef}
                                        value={formData.equation}
                                        onChange={(equation) => setEquationPart({ equation })}
                                        symbols={equationSymbols}
                                    />
                                    <Textarea
                                        id="equation"
                                        ref={equationTextareaRef}
                                        value={formData.equation}
                                        onChange={(e) => setEquationPart({ equation: e.target.value })}
                                        placeholder="e.g. kcat * E * S / (Km + S)"
                                        aria-invalid={!!errors.equation}
                                        required
                                        rows={2}
                                        className="min-h-20 font-mono text-base sm:text-sm"
                                        {...CODE_INPUT}
                                    />
                                    <FieldDescription>
                                        Right-hand side expression. Use symbolic names matching
                                        variable symbols below, or the toolbar above to insert them.
                                    </FieldDescription>
                                    <FieldError
                                        errors={
                                            errors.equation
                                                ? [{ message: errors.equation }]
                                                : undefined
                                        }
                                    />
                                    <EquationPreview equation={formData.equation} />
                                </Field>

                                <div className="relative my-2 flex items-center">
                                    <div className="border-border flex-1 border-t" />
                                    <span className="text-muted-foreground px-3 text-xs font-semibold">
                                        Variables
                                    </span>
                                    <div className="border-border flex-1 border-t" />
                                </div>

                                <div className="flex flex-col gap-2">
                                    <p className="text-muted-foreground text-sm">
                                        Map each symbol used in the equation to a species or
                                        parameter ID.
                                    </p>
                                    {/* Column headings — only where the row is one line. Same
                                        template as the rows so the labels sit over their inputs. */}
                                    <div
                                        className={cn(
                                            "text-muted-foreground hidden gap-2 px-2 text-xs font-medium @2xl/field-group:grid",
                                            VARIABLE_GRID,
                                        )}
                                    >
                                        <span>Status</span>
                                        <span className="flex items-center gap-1">
                                            ID <InfoTooltip content="Unique identifier used to reference this variable in the document." />
                                        </span>
                                        <span className="flex items-center gap-1">
                                            Name <InfoTooltip content="Human-readable display name (e.g. 'Substrate', 'Enzyme')." />
                                        </span>
                                        <span className="flex items-center gap-1">
                                            Symbol <InfoTooltip content="The symbol as it appears in the equation above (e.g. 'S', 'E', 'kcat')." />
                                        </span>
                                        <span className="invisible" aria-hidden>
                                            Remove
                                        </span>
                                    </div>

                                    {variables.map((variable, index) => {
                                        const hasContent = Boolean(
                                            variable.symbol || variable.id || variable.name,
                                        );
                                        const isAuto = Boolean(variable._auto);
                                        const isExisting =
                                            baselineSymbols.has(variable.symbol) ||
                                            Boolean(
                                                allSpecies[variable.id] ||
                                                    allSpecies[variable.symbol] ||
                                                    allParameters[variable.id] ||
                                                    allParameters[variable.symbol],
                                            );
                                        const notFound =
                                            hasContent &&
                                            !!variable.symbol &&
                                            !equationSymbolSet.has(variable.symbol);
                                        const rowError = errors[`variables[${index}]`];
                                        const cell = (label: string, field: keyof Variable, placeholder: string, mono = false) => (
                                            <label className="flex min-w-0 flex-col gap-1">
                                                <span className="text-muted-foreground text-[11px] font-medium @2xl/field-group:sr-only">
                                                    {label}
                                                </span>
                                                <Input
                                                    type="text"
                                                    value={variable[field]}
                                                    onChange={(e) =>
                                                        handleVariableChange(
                                                            variable._key,
                                                            field,
                                                            e.target.value,
                                                        )
                                                    }
                                                    placeholder={placeholder}
                                                    aria-label={`Variable ${index + 1} ${label.toLowerCase()}`}
                                                    aria-invalid={!!rowError}
                                                    required
                                                    className={cn(mono && "font-mono")}
                                                    {...(mono ? CODE_INPUT : {})}
                                                />
                                            </label>
                                        );
                                        return (
                                            <Field
                                                key={variable._key}
                                                data-invalid={!!rowError}
                                                className="bg-muted/50 rounded-lg p-2"
                                            >
                                                <div
                                                    className={cn(
                                                        "grid grid-cols-1 gap-2 @md/field-group:grid-cols-2",
                                                        VARIABLE_GRID,
                                                    )}
                                                >
                                                    <div className="flex min-h-6 flex-wrap items-center gap-1.5 @md/field-group:col-span-2 @2xl/field-group:col-span-1">
                                                        {isAuto && (
                                                            <Badge
                                                                variant="outline"
                                                                className="border-emerald-500/30 bg-emerald-500/15 font-normal text-emerald-700 dark:text-emerald-400"
                                                                title="Auto-detected from the equation above"
                                                            >
                                                                auto
                                                            </Badge>
                                                        )}
                                                        {isExisting ? (
                                                            <Badge
                                                                variant="secondary"
                                                                className="font-normal"
                                                                title="Matches an existing species or parameter, or was already defined on this equation"
                                                            >
                                                                exists
                                                            </Badge>
                                                        ) : (
                                                            hasContent && (
                                                                <Badge
                                                                    variant="outline"
                                                                    className="font-normal"
                                                                    title="New parameter — not yet saved"
                                                                >
                                                                    new
                                                                </Badge>
                                                            )
                                                        )}
                                                        {notFound && (
                                                            <Badge
                                                                variant="outline"
                                                                className="border-amber-500/30 bg-amber-500/15 font-normal text-amber-700 dark:text-amber-400"
                                                                title="This symbol doesn't appear in the equation above (or as the LHS species) — it won't be used"
                                                            >
                                                                not found
                                                            </Badge>
                                                        )}
                                                        {!hasContent && (
                                                            <span className="text-muted-foreground text-xs">
                                                                empty
                                                            </span>
                                                        )}
                                                    </div>
                                                    {cell("ID", "id", "id (e.g. s1)", true)}
                                                    {cell("Name", "name", "name (e.g. Substrate)")}
                                                    {cell("Symbol", "symbol", "symbol (e.g. S)", true)}
                                                    <div className="flex flex-col gap-1 @md/field-group:col-span-2 @2xl/field-group:col-span-1">
                                                        <Button
                                                            type="button"
                                                            variant="destructive"
                                                            className="h-9 w-full @2xl/field-group:h-8 @2xl/field-group:w-auto"
                                                            disabled={isAuto}
                                                            onClick={() => removeVariable(variable._key)}
                                                        >
                                                            Remove
                                                        </Button>
                                                        {isAuto && (
                                                            <span className="text-muted-foreground text-[11px] leading-snug @2xl/field-group:sr-only">
                                                                Auto-detected: remove the symbol from the
                                                                equation to drop it.
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                                <FieldError
                                                    errors={
                                                        rowError ? [{ message: rowError }] : undefined
                                                    }
                                                />
                                            </Field>
                                        );
                                    })}
                                    <Button
                                        type="button"
                                        variant="outline"
                                        onClick={addVariable}
                                        className="h-9 w-full sm:w-fit"
                                    >
                                        Add Variable
                                    </Button>
                                </div>
                            </FieldGroup>
                        </DialogBody>

                        <DialogFooter>
                            <Button type="button" variant="outline" onClick={closeModal}>
                                Cancel
                            </Button>
                            <Button type="submit">Save Equation</Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>
        );
    },
);

EditEquationModal.displayName = "EditEquationModal";

export default EditEquationModal;
