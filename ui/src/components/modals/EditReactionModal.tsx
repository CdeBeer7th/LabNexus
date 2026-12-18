// src/components/modals/EditReactionModal.tsx

import { memo, useLayoutEffect, useMemo, useRef, useState, useEffect } from "react";
import type { ChangeEvent } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { InlineMath } from "react-katex";
import "katex/dist/katex.min.css";
import type {
  Reaction,
  ReactionElement,
  KineticParameter,
  KineticModel,
  Variable,
  Protein,
  Reactant,
  Complex,
  Equation,
  Parameter,
  EnzymeMLVersion,
  UnitDefinition,
} from "@/types/enzymeml";
import {
  MODIFIER_ROLES,
  EQUATION_TYPES,
  isValidStoichiometry,
  isNonEmptyString,
} from "@/utils/validators";
import {
  Field,
  FieldLabel,
  FieldError,
  FieldDescription,
} from "@/components/ui/field";
import { Badge } from "@/components/ui/badge";
import EquationExpressionBuilder, {
  type EquationSymbolOption,
} from "@/components/common/EquationExpressionBuilder";
import { extractEquationSymbols, expressionToLatex } from "@/utils/equation-expression";
import { useModalForm } from "@/hooks/use-modal-form";
import MetaSearchPanel from "@/components/common/MetaSearchPanel";
import type { MetaSearchResult } from "@/utils/metadata-search";


import { InfoTooltip } from "@/components/common/InfoTooltip";
function EquationPreview({ equation }: { equation: string }) {
  if (!equation.trim()) return null;
  const latex = expressionToLatex(equation);
  try {
    return (
      <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
        <span className="mr-2 text-xs font-medium text-muted-foreground">Preview:</span>
        <InlineMath math={latex} />
      </div>
    );
  } catch {
    return null;
  }
}

interface ReactionFormData {
  name: string;
  reversible: boolean;
  temperature: string;
  temperature_unit: string;
  temperature_unit_def?: UnitDefinition | null;
  ph: string;
  ontology: string;
  meta_id: string;
  id: string;
  uri: string;
  creator_id: string;
  model: KineticModel;
  educts: ReactionElement[];
  products: ReactionElement[];
  modifiers: ReactionElement[];
  // v2 only: species_id of a top-level Equation this kinetic law is linked
  // to, or "" for a custom (unlinked) kinetic law.
  linkedEquationId: string;
}

interface EditReactionModalProps {
  isOpen: boolean;
  modalid?: string;
  reactionData: Reaction | any | null;
  onEditReaction: (data: any) => void;
  allSpecies: Record<string, Protein | Reactant | Complex>;
  allEquations?: Record<string, Equation>;
  allParameters?: Record<string, Parameter>;
  onCreateParameters?: (parameters: Parameter[]) => void;
  closeModal: () => void;
  sourceVersion?: EnzymeMLVersion;
}

type ComponentType = "educts" | "products" | "modifiers";

// Sentinel select value for "no link, custom kinetic law" — Radix Select
// item values cannot be an empty string, which is what linkedEquationId
// uses internally to mean "unlinked".
const CUSTOM_EQUATION_VALUE = "__custom__";

// A v2 reaction has `reactants` (array) instead of `educts`, or a `kinetic_law` field instead of `model`.
function isV2Reaction(data: any): boolean {
  if (!data) return false;
  return Array.isArray(data.reactants) || data.kinetic_law !== undefined;
}

const EditReactionModal = memo(
  ({
    isOpen,
    reactionData,
    onEditReaction,
    allSpecies,
    allEquations = {},
    allParameters = {},
    onCreateParameters,
    closeModal,
    sourceVersion,
  }: EditReactionModalProps) => {
    const emptyForm: ReactionFormData = {
      name: "",
      reversible: false,
      temperature: "",
      temperature_unit: "",
      temperature_unit_def: undefined,
      ph: "",
      ontology: "",
      meta_id: "",
      id: "",
      uri: "",
      creator_id: "",
      model: {
        name: "",
        equation: "",
        parameters: [],
        equation_type: "rateLaw",
        variables: [],
      },
      educts: [],
      products: [],
      modifiers: [],
      linkedEquationId: "",
    };

    // Normalize raw reaction (v1 shape with educts+model or v2 with reactants+kinetic_law)
    // to the canonical ReactionFormData shape expected by the form inputs and hook prefill.
    const getNormalizedInitial = (raw: any | null): ReactionFormData | null => {
      if (!raw) return null;
      const v2 = isV2Reaction(raw);
      if (v2) {
        const kl = raw.kinetic_law;
        // Only treat it as "linked" if the id still resolves to a real
        // top-level equation — otherwise fall back to custom/unlinked so a
        // stale or deleted reference doesn't lock the fields read-only.
        const linkedEquationId =
          kl?.species_id && allEquations[kl.species_id] ? kl.species_id : "";
        return {
          name: raw.name || "",
          reversible: raw.reversible || false,
          temperature: "",
          temperature_unit: "",
          temperature_unit_def: undefined,
          ph: "",
          ontology: "",
          meta_id: "",
          id: raw.id || "",
          uri: "",
          creator_id: "",
          model: {
            name: "",
            equation: kl?.equation ?? "",
            parameters: [],
            equation_type: kl?.equation_type ?? "rateLaw",
            variables: kl?.variables ?? [],
          },
          educts: raw.reactants || [],
          products: raw.products || [],
          modifiers: raw.modifiers || [],
          linkedEquationId,
        };
      }
      return {
        name: raw.name || "",
        reversible: raw.reversible || false,
        temperature: String(raw.temperature ?? ""),
        temperature_unit: raw.temperature_unit || "",
        temperature_unit_def: raw.temperature_unit_def ?? undefined,
        ph: String(raw.ph ?? ""),
        ontology: raw.ontology || "",
        meta_id: raw.meta_id || "",
        id: raw.id || "",
        uri: raw.uri || "",
        creator_id: raw.creator_id || "",
        model: {
          name: raw.model?.name ?? "",
          equation: raw.model?.equation ?? "",
          parameters: raw.model?.parameters ?? [],
          equation_type: raw.model?.equation_type ?? "rateLaw",
          variables: raw.model?.variables ?? [],
        },
        educts: raw.educts || [],
        products: raw.products || [],
        modifiers: raw.modifiers || [],
        linkedEquationId: "",
      };
    };

    // Memoized so the "reset auto-detect state on open" effect below can
    // depend on it without re-running every render (getNormalizedInitial
    // itself is redefined each render since it closes over allEquations).
    const initialFormData = useMemo(
      () => getNormalizedInitial(reactionData),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [reactionData, allEquations],
    );

    const {
      formData,
      setFormData,
      errors,
      isV2,
      handleChange,
      handleCheckedChange,
      handleSubmit,
    } = useModalForm<ReactionFormData>({
      isOpen,
      initialData: initialFormData ?? undefined,
      emptyForm,
      sourceVersion,
      validate: (data) => {
        const errs: Record<string, string> = {};
        if (!isNonEmptyString(data.name)) errs.name = "Name is required";

        // Extra V2 validations (moved from old local handleSubmit)
        for (const type of ["educts", "products"] as const) {
          for (const [idx, el] of data[type].entries()) {
            if (!isValidStoichiometry(el.stoichiometry)) {
              errs[`${type}[${idx}].stoichiometry`] = "Stoichiometry must be > 0";
            }
          }
        }
        for (const [idx, m] of data.modifiers.entries()) {
          if (!isNonEmptyString(m.species_id)) errs[`modifiers[${idx}].species_id`] = "Species required";
          if (!isNonEmptyString(m.role)) errs[`modifiers[${idx}].role`] = "Role required";
        }
        for (const [idx, v] of (data.model.variables ?? []).entries()) {
          if (!isNonEmptyString(v.id) || !isNonEmptyString(v.name) || !isNonEmptyString(v.symbol)) {
            errs[`model.variables[${idx}]`] = "id, name, symbol required";
          }
        }
        return Object.keys(errs).length ? errs : null;
      },
      onSubmit: (data) => {
        // Payload transformation logic (moved from old local handleSubmit)
        if (isV2) {
          const orig = originalReactionRef.current ?? {};
          const origKl = orig.kinetic_law ?? {};
          const hasEquation = isNonEmptyString(data.model.equation);
          const v2Reaction: any = {
            ...orig,
            id: data.id,
            name: data.name,
            reversible: data.reversible,
            reactants: data.educts.map((e) => ({
              ...(orig.reactants?.find?.((x: any) => x.species_id === e.species_id) ?? {}),
              species_id: e.species_id,
              stoichiometry: Number(e.stoichiometry ?? 1),
            })),
            products: data.products.map((p) => ({
              ...(orig.products?.find?.((x: any) => x.species_id === p.species_id) ?? {}),
              species_id: p.species_id,
              stoichiometry: Number(p.stoichiometry ?? 1),
            })),
            modifiers: data.modifiers.map((m) => ({
              ...(orig.modifiers?.find?.((x: any) => x.species_id === m.species_id) ?? {}),
              species_id: m.species_id,
              role: m.role ?? "",
            })),
          };
          if (hasEquation) {
            v2Reaction.kinetic_law = {
              ...origKl,
              species_id: data.linkedEquationId || (origKl.species_id ?? ""),
              equation: data.model.equation,
              equation_type: data.model.equation_type ?? "rateLaw",
              variables: data.model.variables ?? [],
            };
          } else {
            // orig may still carry a stale kinetic_law from before the
            // equation was cleared (via "Remove Equation") — drop it so the
            // reaction actually ends up with no kinetic law.
            delete v2Reaction.kinetic_law;
          }

          // Any variable on a custom (unlinked) kinetic law that isn't a
          // known species/parameter needs a real Parameter created for it,
          // same as EditEquationModal does for top-level equations. Linked
          // equations already went through this when the source equation
          // itself was saved, so skip re-running it here.
          if (hasEquation && !data.linkedEquationId) {
            const isKnown = (v: Variable) =>
              Boolean(
                allSpecies[v.id] ||
                  allSpecies[v.symbol] ||
                  allParameters[v.id] ||
                  allParameters[v.symbol],
              );
            const seenIds = new Set<string>();
            const newParameters: Parameter[] = [];
            for (const v of data.model.variables ?? []) {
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
              onCreateParameters?.(newParameters);
            }
          }

          onEditReaction(v2Reaction);
        } else {
          onEditReaction({
            ...originalReactionRef.current,
            ...data,
            model: data.model.equation
              ? {
                  ...data.model,
                  parameters: data.model.parameters?.map((p: any) => ({
                    ...p,
                    value: p.value != null ? Number(p.value) : undefined,
                  })),
                }
              : undefined,
          });
        }
        closeModal();
      },
    });

    // Rhea is the only adapter applicable to Reaction (see utils/metadata-search.ts).
    // V2Reaction/ReactionFormData has no field to hold a reference/URI, so only
    // the name is prefilled on import.
    const handleImportFromSearch = (result: MetaSearchResult) => {
      setFormData((prev) => ({
        ...prev,
        name: result.name || prev.name,
      }));
    };

    // Preserve fields from v2 reactions that the form doesn't edit (extra keys in orig)
    const originalReactionRef = useRef<any>(null);

    // Capture original on open for the onSubmit payload merger. Hook handles form prefill via normalized initialData.
    useEffect(() => {
      if (isOpen && reactionData) {
        originalReactionRef.current = reactionData;
      }
    }, [isOpen, reactionData]);

    // ── Equation builder (v2 custom kinetic law) ──────────────────────
    // Mirrors EditEquationModal: auto-detect symbols typed into the
    // equation and auto-create matching Variable rows, badged so the user
    // can tell which entries are auto-detected vs pre-existing vs new.
    // Only meaningful for a v2 reaction's own (unlinked) kinetic law — a
    // linked equation's fields are read-only copies of the source equation.
    const isCustomEquation = isV2 && !formData.linkedEquationId;

    const hasResetAutoRef = useRef(false);
    const [baselineSymbols, setBaselineSymbols] = useState<Set<string>>(new Set());
    const [autoSymbols, setAutoSymbols] = useState<Set<string>>(new Set());

    // Remembers the last custom (unlinked) kinetic law so switching the
    // "Linked Equation" select away and back to "Custom" restores it
    // instead of leaving whatever equation was linked in the meantime.
    const customModelRef = useRef<KineticModel | null>(null);

    useLayoutEffect(() => {
      if (isOpen) {
        if (!hasResetAutoRef.current) {
          setBaselineSymbols(
            new Set((initialFormData?.model.variables ?? []).map((v) => v.symbol)),
          );
          setAutoSymbols(new Set());
          customModelRef.current =
            initialFormData && !initialFormData.linkedEquationId
              ? initialFormData.model
              : null;
          hasResetAutoRef.current = true;
        }
      } else {
        hasResetAutoRef.current = false;
      }
    }, [isOpen, initialFormData]);

    const equationSymbolSet = useMemo(
      () => new Set(extractEquationSymbols(formData.model.equation)),
      [formData.model.equation],
    );

    // Auto-detect symbols typed into the equation and create a variable row
    // for each below, pre-filled from the matching species/parameter when
    // one exists. Auto-created rows are pruned again once their symbol is
    // no longer used in the equation.
    useEffect(() => {
      if (!isOpen || !isCustomEquation) return;
      const detected = equationSymbolSet;
      const currentVariables = formData.model.variables ?? [];
      const existingSymbols = new Set(currentVariables.map((v) => v.symbol));
      const additions = [...detected].filter((s) => !existingSymbols.has(s));
      const stale = currentVariables
        .filter((v) => autoSymbols.has(v.symbol) && !detected.has(v.symbol))
        .map((v) => v.symbol);

      if (additions.length === 0 && stale.length === 0) return;

      setFormData((prev) => {
        const kept = (prev.model.variables ?? []).filter(
          (v) => !(autoSymbols.has(v.symbol) && !detected.has(v.symbol)),
        );
        const newVariables: Variable[] = additions.map((symbol) => {
          const known = allSpecies[symbol] ?? allParameters[symbol];
          return { id: symbol, name: known?.name ?? symbol, symbol };
        });
        return {
          ...prev,
          model: { ...prev.model, variables: [...kept, ...newVariables] },
        };
      });

      setAutoSymbols((prev) => {
        const next = new Set(prev);
        for (const s of stale) next.delete(s);
        for (const s of additions) next.add(s);
        return next;
      });
    }, [
      equationSymbolSet,
      formData.model.variables,
      isCustomEquation,
      allSpecies,
      allParameters,
      isOpen,
      autoSymbols,
      setFormData,
    ]);

    const equationTextareaRef = useRef<HTMLTextAreaElement>(null);

    const equationSymbols = useMemo<EquationSymbolOption[]>(() => {
      const opts: EquationSymbolOption[] = [];
      for (const v of formData.model.variables ?? []) {
        if (v.symbol) {
          opts.push({
            key: `var-${v.id || v.symbol}`,
            symbol: v.symbol,
            label: v.name || v.symbol,
          });
        }
      }
      for (const [id, s] of Object.entries(allSpecies)) {
        opts.push({ key: `sp-${id}`, symbol: id, label: s.name ?? id });
      }
      return opts;
    }, [formData.model.variables, allSpecies]);

    // Clears the reaction's own kinetic law back to empty/custom so it can
    // be removed entirely (v1) or re-entered from scratch (v2 custom).
    const clearEquation = () => {
      setFormData((prev) => ({
        ...prev,
        model: {
          name: "",
          equation: "",
          parameters: [],
          equation_type: "rateLaw",
          variables: [],
        },
      }));
      setBaselineSymbols(new Set());
      setAutoSymbols(new Set());
    };

    const hasCustomEquationContent =
      !formData.linkedEquationId &&
      (isNonEmptyString(formData.model.equation) ||
        (formData.model.variables?.length ?? 0) > 0 ||
        (formData.model.parameters?.length ?? 0) > 0);

    const handleModelChange = (e: ChangeEvent<HTMLInputElement>) => {
      const { id, value } = e.target;
      setFormData((prev) => ({
        ...prev,
        model: {
          ...prev.model,
          [id]: value,
        },
      }));
    };

    const handleParameterChange = (
      index: number,
      field: keyof KineticParameter,
      value: string | boolean | null
    ) => {
      setFormData((prev) => {
        const newParameters = [...prev.model.parameters];
        newParameters[index] = { ...newParameters[index], [field]: value };
        return { ...prev, model: { ...prev.model, parameters: newParameters } };
      });
    };

    const addParameter = () => {
      setFormData((prev) => ({
        ...prev,
        model: {
          ...prev.model,
          parameters: [
            ...prev.model.parameters,
            {
              name: "",
              value: null,
              unit: "",
              initial_value: null,
              upper: null,
              lower: null,
              is_global: false,
              stdev: null,
              constant: false,
              ontology: null,
            },
          ],
        },
      }));
    };

    const removeParameter = (index: number) => {
      setFormData((prev) => ({
        ...prev,
        model: {
          ...prev.model,
          parameters: prev.model.parameters.filter((_, i) => i !== index),
        },
      }));
    };

    const handleComponentChange = (
      index: number,
      type: ComponentType,
      field: keyof ReactionElement,
      value: string | boolean | number | null
    ) => {
      setFormData((prev) => {
        const newComponents = [...prev[type]];
        newComponents[index] = { ...newComponents[index], [field]: value };
        return { ...prev, [type]: newComponents };
      });
    };

    const addComponent = (type: ComponentType) => {
      setFormData((prev) => ({
        ...prev,
        [type]: [
          ...prev[type],
          type === "modifiers"
            ? {
                species_id: "",
                role: "",
              }
            : {
                species_id: "",
                ontology: undefined,
                constant: false,
                stoichiometry: 1,
              },
        ],
      }));
    };

    const removeComponent = (index: number, type: ComponentType) => {
      setFormData((prev) => ({
        ...prev,
        [type]: prev[type].filter((_, i) => i !== index),
      }));
    };

    const handleVariableChange = (
      index: number,
      field: keyof Variable,
      value: string,
    ) => {
      setFormData((prev) => {
        const vars = [...(prev.model.variables ?? [])];
        vars[index] = { ...vars[index], [field]: value } as Variable;
        return { ...prev, model: { ...prev.model, variables: vars } };
      });
    };

    const addVariable = () => {
      setFormData((prev) => ({
        ...prev,
        model: {
          ...prev.model,
          variables: [
            ...(prev.model.variables ?? []),
            { id: "", name: "", symbol: "" },
          ],
        },
      }));
    };

    const removeVariable = (index: number) => {
      setFormData((prev) => ({
        ...prev,
        model: {
          ...prev.model,
          variables: (prev.model.variables ?? []).filter((_, i) => i !== index),
        },
      }));
    };

    // The detailed validation + payload construction that used to live in a local handleSubmit
    // has been consolidated into the useModalForm `validate` + `onSubmit` callbacks (see top of component).
    // This removes the duplicate identifier while preserving all previous behavior.

    return (
      <TooltipProvider>
      <Dialog open={isOpen} onOpenChange={closeModal}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>Reaction {formData.id}</DialogTitle>
            <DialogDescription>
              Edit the reaction properties, kinetic model, and components.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSubmit} className="flex flex-col gap-6">
            <MetaSearchPanel
              targetType="Reaction"
              onImport={handleImportFromSearch}
              importedFieldKeys={[]}
            />

            {/* ── Basic Properties ─────────────────────────────────── */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <Field data-invalid={!!errors.name}>
                <FieldLabel htmlFor="name">Name</FieldLabel>
                <Input
                  type="text"
                  id="name"
                  name="name"
                  value={formData.name}
                  onChange={handleChange}
                  aria-invalid={!!errors.name}
                  placeholder="e.g. Glucose phosphorylation"
                  required
                />
                <FieldDescription>A unique, human-readable label for this reaction.</FieldDescription>
                <FieldError errors={errors.name ? [{ message: errors.name }] : undefined} />
              </Field>

              <Field>
                <FieldLabel className="flex items-center gap-1.5">
                  Reversible{" "}
                  <InfoTooltip content="When checked, the reaction can proceed in both the forward and reverse direction. This affects how the rate law is interpreted by simulation tools." />
                </FieldLabel>
                <div className="flex items-center gap-2 pt-1">
                  <Checkbox
                    id="reversible"
                    checked={formData.reversible}
                    onCheckedChange={(v) => handleCheckedChange("reversible", v === true)}
                  />
                  <Label htmlFor="reversible" className="cursor-pointer font-normal text-sm">
                    {formData.reversible ? "Yes — reaction is reversible" : "No — reaction is irreversible"}
                  </Label>
                </div>
              </Field>

              {!isV2 && (
                <>
                  <Field>
                    <FieldLabel htmlFor="temperature">Temperature</FieldLabel>
                    <Input
                      type="number"
                      id="temperature"
                      value={formData.temperature}
                      onChange={handleChange}
                      placeholder="e.g. 25"
                    />
                    <FieldDescription>Reaction temperature in the unit specified below.</FieldDescription>
                  </Field>

                  <Field>
                    <FieldLabel className="flex items-center gap-1.5">
                      Temperature Unit
                    </FieldLabel>
                    <Input
                      type="text"
                      id="temperature_unit"
                      name="temperature_unit"
                      value={formData.temperature_unit}
                      onChange={handleChange}
                      placeholder="e.g. K, °C"
                    />
                    <FieldDescription>SI unit symbol for the temperature value (e.g. K, °C).</FieldDescription>
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="ph" className="flex items-center gap-1.5">
                      pH{" "}
                      <InfoTooltip content="Measure of hydrogen ion activity in the reaction medium. Must be between 0 and 14. Acidic reactions typically run at pH 4–6; enzymatic reactions often at pH 7–8." />
                    </FieldLabel>
                    <Input
                      type="number"
                      id="ph"
                      value={formData.ph}
                      onChange={handleChange}
                      placeholder="e.g. 7.4"
                      min={0}
                      max={14}
                      step="any"
                    />
                    <FieldDescription>Reaction medium pH (0–14).</FieldDescription>
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="ontology" className="flex items-center gap-1.5">
                      Ontology{" "}
                      <InfoTooltip content="A controlled vocabulary term (e.g. SBO:0000176 for 'biochemical reaction'). SBO terms allow interoperability with SBML-compatible tools." />
                    </FieldLabel>
                    <Input
                      type="text"
                      id="ontology"
                      value={formData.ontology}
                      onChange={handleChange}
                      placeholder="e.g. SBO:0000176"
                    />
                    <FieldDescription>Systems Biology Ontology (SBO) term for semantic annotation.</FieldDescription>
                  </Field>
                </>
              )}
            </div>

            {/* ── Model ────────────────────────────────────────────── */}
            <div className="relative my-2 flex items-center">
              <div className="flex-1 border-t border-border"></div>
              <span className="px-3 text-xs font-semibold text-muted-foreground">
                                {isV2 && "Kinetic "}Model
              </span>
              <div className="flex-1 border-t border-border"></div>
            </div>

            {!isV2 && hasCustomEquationContent && (
              <div className="flex justify-end">
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button type="button" variant="destructive" size="sm" onClick={clearEquation}>
                      Remove Equation
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs text-xs">
                    Clears this reaction's kinetic law — expression, equation type, variables, and
                    parameters — back to empty.
                  </TooltipContent>
                </Tooltip>
              </div>
            )}

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {!isV2 && (
                <Field>
                  <FieldLabel htmlFor="model-name">Model Name</FieldLabel>
                  <Input
                    type="text"
                    id="name"
                    value={formData.model.name}
                    onChange={handleModelChange}
                    placeholder="e.g. Michaelis-Menten"
                  />
                  <FieldDescription>Descriptive name for the kinetic model (e.g. Michaelis-Menten, Hill equation).</FieldDescription>
                </Field>
              )}

              {isV2 && (
                <Field className="md:col-span-2">
                  <div className="flex items-center justify-between gap-2">
                    <FieldLabel htmlFor="linked_equation" className="flex items-center gap-1.5">
                      Linked Equation{" "}
                      <InfoTooltip content="Link this kinetic law to an existing top-level equation instead of writing a custom one. Linking copies in that equation's type, expression, and variables, and keeps the fields below read-only — edit the equation itself from the Equations section, and this reaction stays pointed at it even if its id changes." />
                    </FieldLabel>
                    {hasCustomEquationContent && (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <Button
                            type="button"
                            variant="destructive"
                            size="sm"
                            onClick={clearEquation}
                          >
                            Remove Equation
                          </Button>
                        </TooltipTrigger>
                        <TooltipContent className="max-w-xs text-xs">
                          Clears this reaction's kinetic law — expression, equation type, and
                          variables — back to empty.
                        </TooltipContent>
                      </Tooltip>
                    )}
                  </div>
                  {Object.keys(allEquations).length === 0 ? (
                    <FieldDescription>
                      No equations have been defined yet. Create one first in the{" "}
                      <span className="font-medium text-foreground">Equations</span> section, then
                      come back here to link it — or fill in a custom kinetic law below.
                    </FieldDescription>
                  ) : (
                    <>
                      <Select
                        value={formData.linkedEquationId || CUSTOM_EQUATION_VALUE}
                        onValueChange={(value) => {
                          if (value === CUSTOM_EQUATION_VALUE) {
                            // Restore whatever custom kinetic law was in
                            // place before a link was selected, if any.
                            const restored = customModelRef.current ?? {
                              name: "",
                              equation: "",
                              parameters: [],
                              equation_type: "rateLaw" as const,
                              variables: [],
                            };
                            setFormData((prev) => ({
                              ...prev,
                              linkedEquationId: "",
                              model: restored,
                            }));
                            setBaselineSymbols(
                              new Set((restored.variables ?? []).map((v) => v.symbol)),
                            );
                            setAutoSymbols(new Set());
                            return;
                          }
                          const eq = allEquations[value];
                          setFormData((prev) => {
                            // Leaving custom mode (or switching from one
                            // link to another) — stash the current custom
                            // kinetic law so "Custom" can restore it later.
                            if (!prev.linkedEquationId) {
                              customModelRef.current = prev.model;
                            }
                            return {
                              ...prev,
                              linkedEquationId: value,
                              model: {
                                ...prev.model,
                                equation: eq?.equation ?? "",
                                equation_type: eq?.equation_type ?? "rateLaw",
                                variables: eq?.variables ?? [],
                              },
                            };
                          });
                        }}
                      >
                        <SelectTrigger id="linked_equation">
                          <SelectValue placeholder="Custom (not linked)">
                            {formData.linkedEquationId
                              ? `${formData.linkedEquationId}: ${allEquations[formData.linkedEquationId]?.equation ?? ""}`
                              : "Custom (not linked)"}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={CUSTOM_EQUATION_VALUE}>
                            Custom (not linked)
                          </SelectItem>
                          {Object.entries(allEquations).map(([speciesId, eq]) => (
                            <SelectItem key={speciesId} value={speciesId}>
                              {`${speciesId}: ${eq.equation}`}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FieldDescription>
                        {formData.linkedEquationId
                          ? `Linked to equation "${formData.linkedEquationId}" — edit its type, expression, and variables from the Equations section. Choose "Custom" to detach and edit a kinetic law specific to this reaction instead.`
                          : "Pick an equation to link, or leave as Custom to enter a kinetic law specific to this reaction below. It is suggested to link to a top-level equation when possible, so that multiple reactions can share the same kinetic law and stay in sync if it is updated."}
                      </FieldDescription>
                    </>
                  )}
                </Field>
              )}

              <Field>
                <FieldLabel htmlFor="equation_type" className="flex items-center gap-1.5">
                  Equation Type{" "}
                  <InfoTooltip content="rateLaw — the complete rate expression; assignment — an algebraic assignment rule; initialAssignment — sets an initial condition only." />
                </FieldLabel>
                <Select
                  value={formData.model.equation_type ?? "rateLaw"}
                  disabled={!!formData.linkedEquationId}
                  onValueChange={(value) =>
                    setFormData((prev) => ({
                      ...prev,
                      model: {
                        ...prev.model,
                        equation_type: value as KineticModel["equation_type"],
                      },
                    }))
                  }
                >
                  <SelectTrigger id="equation_type">
                    <SelectValue placeholder="Select equation type" />
                  </SelectTrigger>
                  <SelectContent>
                    {EQUATION_TYPES.map((t) => (
                      <SelectItem key={t} value={t}>
                        {t}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldDescription>Determines how the equation expression is interpreted.</FieldDescription>
              </Field>

              <Field className="md:col-span-2">
                <FieldLabel htmlFor="equation" className="flex items-center gap-1.5">
                  Equation{" "}
                  <InfoTooltip content="Enter the right-hand side of the rate law using symbolic variable names (as defined in the Variables section). Arithmetic operators (+, -, *, /, ^) and functions (exp, ln, sqrt) are supported." />
                </FieldLabel>
                {isCustomEquation && (
                  <EquationExpressionBuilder
                    textareaRef={equationTextareaRef}
                    value={formData.model.equation}
                    onChange={(equation) =>
                      setFormData((prev) => ({
                        ...prev,
                        model: { ...prev.model, equation },
                      }))
                    }
                    symbols={equationSymbols}
                  />
                )}
                <Textarea
                  id="equation"
                  ref={equationTextareaRef}
                  value={formData.model.equation}
                  disabled={!!formData.linkedEquationId}
                  onChange={(e) =>
                    setFormData((prev) => ({
                      ...prev,
                      model: { ...prev.model, equation: e.target.value },
                    }))
                  }
                  placeholder="e.g. kcat * E * S / (Km + S)"
                  rows={2}
                />
                <FieldDescription>
                  Right-hand side of the rate expression. Use symbolic names matching variable symbols below, or the toolbar above to insert them.
                </FieldDescription>
                <EquationPreview equation={formData.model.equation} />
              </Field>
            </div>

            {/* ── Variables ────────────────────────────────────────── */}
            <div className="relative my-2 flex items-center">
              <div className="flex-1 border-t border-border"></div>
              <span className="px-3 text-xs font-semibold text-muted-foreground">
                Variables
              </span>
              <div className="flex-1 border-t border-border"></div>
            </div>

            <div className="flex flex-col gap-2">
              <p className="text-sm text-muted-foreground">
                Map symbols used in the equation to species or parameters.{" "}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="cursor-help underline decoration-dotted">What are variables?</span>
                  </TooltipTrigger>
                  <TooltipContent className="max-w-xs text-xs">
                    Variables link the symbolic names in your equation (e.g. <em>S</em>, <em>E</em>) to actual species or parameter IDs in the document. Each entry needs a unique ID, a display name, and the symbol used in the equation.
                  </TooltipContent>
                </Tooltip>
              </p>
              {(formData.model.variables ?? []).length > 0 && (
                isCustomEquation ? (
                  <div className="hidden items-center gap-2 px-2 text-xs font-medium text-muted-foreground sm:grid sm:grid-cols-[5.5rem_1fr_1fr_1fr]">
                    <span>Status</span>
                    <span className="flex items-center gap-1">
                      ID <InfoTooltip content="Unique identifier used to reference this variable in the document (e.g. 's1', 'e0')." />
                    </span>
                    <span className="flex items-center gap-1">
                      Name <InfoTooltip content="Human-readable display name for the variable (e.g. 'Substrate', 'Enzyme')." />
                    </span>
                    <span className="flex items-center gap-1">
                      Symbol <InfoTooltip content="The symbol as it appears in the equation above (e.g. 'S', 'E', 'kcat')." />
                    </span>
                  </div>
                ) : (
                  <div className="grid grid-cols-3 gap-2 px-2 text-xs font-medium text-muted-foreground sm:grid-cols-3">
                    <span className="flex items-center gap-1">
                      ID <InfoTooltip content="Unique identifier used to reference this variable in the document (e.g. 's1', 'e0')." />
                    </span>
                    <span className="flex items-center gap-1">
                      Name <InfoTooltip content="Human-readable display name for the variable (e.g. 'Substrate', 'Enzyme')." />
                    </span>
                    <span className="flex items-center gap-1">
                      Symbol <InfoTooltip content="The symbol as it appears in the equation above (e.g. 'S', 'E', 'kcat')." />
                    </span>
                  </div>
                )
              )}
              {(formData.model.variables ?? []).map((variable, index) => {
                const hasContent = Boolean(
                  variable.symbol || variable.id || variable.name,
                );
                const isAuto = isCustomEquation && autoSymbols.has(variable.symbol);
                const isExisting =
                  isCustomEquation &&
                  (baselineSymbols.has(variable.symbol) ||
                    Boolean(
                      allSpecies[variable.id] ||
                        allSpecies[variable.symbol] ||
                        allParameters[variable.id] ||
                        allParameters[variable.symbol],
                    ));
                const notFound =
                  isCustomEquation &&
                  hasContent &&
                  !!variable.symbol &&
                  !equationSymbolSet.has(variable.symbol);
                return (
                <Field
                  key={index}
                  data-invalid={!!errors[`model.variables[${index}]`]}
                  className="rounded-lg bg-muted/50 p-2"
                >
                  <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                    <div
                      className={
                        isCustomEquation
                          ? "grid flex-grow grid-cols-1 items-center gap-2 sm:grid-cols-[5.5rem_1fr_1fr_1fr]"
                          : "grid flex-grow grid-cols-1 gap-2 sm:grid-cols-3"
                      }
                    >
                      {isCustomEquation && (
                        <div className="flex flex-wrap items-center gap-1.5">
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
                              title="Matches an existing species or parameter, or was already defined on this kinetic law"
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
                              title="This symbol doesn't appear in the equation above — it won't be used"
                            >
                              not found
                            </Badge>
                          )}
                        </div>
                      )}
                      <Input
                        type="text"
                        value={variable.id}
                        onChange={(e) =>
                          handleVariableChange(index, "id", e.target.value)
                        }
                        placeholder="id (e.g. s1)"
                        aria-invalid={!!errors[`model.variables[${index}]`]}
                        disabled={!!formData.linkedEquationId}
                        required
                      />
                      <Input
                        type="text"
                        value={variable.name}
                        onChange={(e) =>
                          handleVariableChange(index, "name", e.target.value)
                        }
                        placeholder="name (e.g. Substrate)"
                        aria-invalid={!!errors[`model.variables[${index}]`]}
                        disabled={!!formData.linkedEquationId}
                        required
                      />
                      <Input
                        type="text"
                        value={variable.symbol}
                        onChange={(e) =>
                          handleVariableChange(index, "symbol", e.target.value)
                        }
                        placeholder="symbol (e.g. S)"
                        aria-invalid={!!errors[`model.variables[${index}]`]}
                        disabled={!!formData.linkedEquationId}
                        required
                      />
                    </div>
                    {isAuto ? (
                      <Tooltip>
                        <TooltipTrigger asChild>
                          <span className="inline-block shrink-0" tabIndex={0}>
                            <Button
                              type="button"
                              variant="destructive"
                              size="sm"
                              className="w-full"
                              disabled
                            >
                              Remove
                            </Button>
                          </span>
                        </TooltipTrigger>
                        <TooltipContent className="max-w-xs text-xs">
                          Auto-detected — remove the symbol from the equation
                          above to remove this variable.
                        </TooltipContent>
                      </Tooltip>
                    ) : (
                      <Button
                        type="button"
                        variant="destructive"
                        size="sm"
                        className="shrink-0"
                        disabled={!!formData.linkedEquationId}
                        onClick={() => removeVariable(index)}
                      >
                        Remove
                      </Button>
                    )}
                  </div>
                  <FieldError
                    errors={
                      errors[`model.variables[${index}]`]
                        ? [{ message: errors[`model.variables[${index}]`] }]
                        : undefined
                    }
                  />
                </Field>
                );
              })}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={addVariable}
                disabled={!!formData.linkedEquationId}
                className="w-fit"
              >
                Add Variable
              </Button>
            </div>

            {/* ── Parameters ───────────────────────────────────────── */}
            {!isV2 && (
              <div className="relative my-2 flex items-center">
                <div className="flex-1 border-t border-border"></div>
                <span className="px-3 text-xs font-semibold text-muted-foreground">
                  Parameters
                </span>
                <div className="flex-1 border-t border-border"></div>
              </div>
            )}

            {!isV2 && (
            <div className="flex flex-col gap-4">
              <p className="text-sm text-muted-foreground">
                Kinetic constants and fitted values referenced in the equation.
              </p>
              {formData.model.parameters.map((parameter, index) => (
                <div
                  key={index}
                  className="flex items-start gap-2 rounded-lg bg-muted/50 p-3"
                >
                  <div className="grid flex-grow grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                    <Field>
                      <FieldLabel className="text-xs flex items-center gap-1">
                        Name <InfoTooltip content="Parameter name as used in the equation (e.g. kcat, Km, Vmax)." />
                      </FieldLabel>
                      <Input
                        type="text"
                        value={parameter.name}
                        onChange={(e) =>
                          handleParameterChange(index, "name", e.target.value)
                        }
                        placeholder="e.g. kcat"
                      />
                    </Field>
                    <Field>
                      <FieldLabel className="text-xs">Value</FieldLabel>
                      <Input
                        type="number"
                        value={parameter.value ?? ""}
                        onChange={(e) =>
                          handleParameterChange(index, "value", e.target.value)
                        }
                        placeholder="e.g. 1.5"
                      />
                    </Field>
                    <Field>
                      <FieldLabel className="text-xs">Unit</FieldLabel>
                      <Input
                        type="text"
                        value={parameter.unit ?? ""}
                        onChange={(e) =>
                          handleParameterChange(index, "unit", e.target.value)
                        }
                        placeholder="e.g. 1/s"
                      />
                    </Field>
                    <Field>
                      <FieldLabel className="text-xs flex items-center gap-1">
                        Initial Value <InfoTooltip content="Starting guess used by parameter estimation algorithms before fitting." />
                      </FieldLabel>
                      <Input
                        type="number"
                        value={parameter.initial_value ?? ""}
                        onChange={(e) =>
                          handleParameterChange(
                            index,
                            "initial_value",
                            e.target.value
                          )
                        }
                        placeholder="e.g. 1.0"
                      />
                    </Field>
                    <Field>
                      <FieldLabel className="text-xs flex items-center gap-1">
                        Upper Bound <InfoTooltip content="Maximum allowed value during parameter estimation." />
                      </FieldLabel>
                      <Input
                        type="number"
                        value={parameter.upper ?? ""}
                        onChange={(e) =>
                          handleParameterChange(index, "upper", e.target.value)
                        }
                        placeholder="e.g. 100"
                      />
                    </Field>
                    <Field>
                      <FieldLabel className="text-xs flex items-center gap-1">
                        Lower Bound <InfoTooltip content="Minimum allowed value during parameter estimation." />
                      </FieldLabel>
                      <Input
                        type="number"
                        value={parameter.lower ?? ""}
                        onChange={(e) =>
                          handleParameterChange(index, "lower", e.target.value)
                        }
                        placeholder="e.g. 0"
                      />
                    </Field>
                    <Field>
                      <FieldLabel className="text-xs flex items-center gap-1">
                        Std. Deviation <InfoTooltip content="Standard deviation of the fitted parameter value, reported after parameter estimation." />
                      </FieldLabel>
                      <Input
                        type="number"
                        value={parameter.stdev ?? ""}
                        onChange={(e) =>
                          handleParameterChange(index, "stdev", e.target.value)
                        }
                        placeholder="e.g. 0.05"
                      />
                    </Field>
                    <Field>
                      <FieldLabel className="text-xs flex items-center gap-1">
                        Ontology <InfoTooltip content="SBO term annotating the role of this parameter (e.g. SBO:0000025 for 'catalytic rate constant')." />
                      </FieldLabel>
                      <Input
                        type="text"
                        value={parameter.ontology ?? ""}
                        onChange={(e) =>
                          handleParameterChange(index, "ontology", e.target.value)
                        }
                        placeholder="e.g. SBO:0000025"
                      />
                    </Field>
                    <div className="col-span-2 flex items-center gap-4 pt-1">
                      <label className="flex cursor-pointer items-center gap-2">
                        <Checkbox
                          checked={parameter.is_global}
                          onCheckedChange={(v) =>
                            handleParameterChange(index, "is_global", v === true)
                          }
                        />
                        <span className="text-sm flex items-center gap-1">
                          Global <InfoTooltip content="Global parameters are shared across all reactions in the model; local parameters apply only to this reaction." />
                        </span>
                      </label>
                      <label className="flex cursor-pointer items-center gap-2">
                        <Checkbox
                          checked={parameter.constant}
                          onCheckedChange={(v) =>
                            handleParameterChange(index, "constant", v === true)
                          }
                        />
                        <span className="text-sm flex items-center gap-1">
                          Constant <InfoTooltip content="When checked, this parameter is treated as a fixed constant and will not be adjusted during simulation or fitting." />
                        </span>
                      </label>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    onClick={() => removeParameter(index)}
                  >
                    Remove
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={addParameter}
                className="w-fit"
              >
                Add Parameter
              </Button>
            </div>
            )}

            {/* ── Components ───────────────────────────────────────── */}
            <div className="relative my-2 flex items-center">
              <div className="flex-1 border-t border-border"></div>
              <span className="px-3 text-xs font-semibold text-muted-foreground">
                Components
              </span>
              <div className="flex-1 border-t border-border"></div>
            </div>

            <div className="flex flex-col gap-6">
              {(["educts", "products", "modifiers"] as const).map(
                (componentType) => (
                  <div key={componentType} className="flex flex-col gap-2">
                    <div className="flex items-center gap-1.5">
                      <Label className="font-bold">
                        {componentType === "educts" && isV2
                          ? "Reactants"
                          : componentType.charAt(0).toUpperCase() +
                            componentType.slice(1)}
                        :
                      </Label>
                      {componentType === "educts" && (
                        <InfoTooltip content="Substrates consumed by this reaction. Each educt requires a species and a stoichiometric coefficient (moles consumed per reaction event)." />
                      )}
                      {componentType === "products" && (
                        <InfoTooltip content="Species produced by this reaction. Each product requires a species and a stoichiometric coefficient (moles produced per reaction event)." />
                      )}
                      {componentType === "modifiers" && (
                        <InfoTooltip content="Species that influence the reaction rate but are not consumed or produced (e.g. enzymes, inhibitors, activators). Select the species and its role." />
                      )}
                    </div>
                    {formData[componentType].map((component, index) => {
                      const speciesErr =
                        errors[`${componentType}[${index}].species_id`] ??
                        (componentType === "modifiers"
                          ? errors[`modifiers[${index}].species_id`]
                          : undefined);
                      const stoichErr = errors[`${componentType}[${index}].stoichiometry`];
                      const roleErr = errors[`modifiers[${index}].role`];
                      const rowErr = speciesErr || stoichErr || roleErr;
                      return (
                      <Field
                        key={index}
                        data-invalid={!!rowErr}
                        className="flex flex-col gap-1 rounded-lg bg-muted/50 p-2"
                      >
                      <div className="flex items-center gap-2">
                        <div className="flex flex-grow flex-wrap items-center gap-2">
                          <Select
                            value={component.species_id || ""}
                            onValueChange={(value) =>
                              handleComponentChange(
                                index,
                                componentType,
                                "species_id",
                                value
                              )
                            }
                            required
                          >
                            <SelectTrigger
                              className="min-w-[200px] flex-grow"
                              aria-invalid={!!speciesErr}
                            >
                              <SelectValue placeholder="Select species">
                                {component.species_id
                                  ? allSpecies[component.species_id]?.name
                                    ? `${allSpecies[component.species_id].name} (${component.species_id})`
                                    : component.species_id
                                  : null}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectContent>
                              {Object.entries(allSpecies).map(
                                ([speciesid, speciesData]) => (
                                  <SelectItem key={speciesid} value={speciesid}>
                                    {`${speciesData.name} (ID: ${speciesid})`}
                                  </SelectItem>
                                )
                              )}
                            </SelectContent>
                          </Select>
                          {componentType !== "modifiers" && (
                            <div className="flex items-center gap-1">
                              <Input
                                type="number"
                                value={component.stoichiometry ?? ""}
                                onChange={(e) =>
                                  handleComponentChange(
                                    index,
                                    componentType,
                                    "stoichiometry",
                                    e.target.value
                                  )
                                }
                                className="w-24"
                                placeholder="Stoich."
                                step="any"
                                min={0}
                                aria-invalid={!!stoichErr}
                                required
                              />
                              <InfoTooltip content="Stoichiometric coefficient — number of moles of this species involved per reaction event. Must be greater than 0." />
                            </div>
                          )}
                          {componentType === "modifiers" && (
                            <Select
                              value={component.role ?? ""}
                              onValueChange={(value) =>
                                handleComponentChange(
                                  index,
                                  componentType,
                                  "role",
                                  value
                                )
                              }
                            >
                              <SelectTrigger
                                className="min-w-[160px]"
                                aria-invalid={!!roleErr}
                              >
                                <SelectValue placeholder="Select role" />
                              </SelectTrigger>
                              <SelectContent>
                                {MODIFIER_ROLES.map((r) => (
                                  <SelectItem key={r} value={r}>
                                    {r}
                                  </SelectItem>
                                ))}
                              </SelectContent>
                            </Select>
                          )}
                          {componentType !== "modifiers" && !isV2 && (
                            <label className="flex cursor-pointer items-center gap-2">
                              <Checkbox
                                checked={component.constant}
                                onCheckedChange={(v) =>
                                  handleComponentChange(
                                    index,
                                    componentType,
                                    "constant",
                                    v === true
                                  )
                                }
                              />
                              <span className="text-sm flex items-center gap-1">
                                Constant <InfoTooltip content="When checked, the concentration of this species is held fixed and does not change during simulation." />
                              </span>
                            </label>
                          )}
                        </div>
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          onClick={() => removeComponent(index, componentType)}
                        >
                          Remove
                        </Button>
                      </div>
                      {rowErr && (
                        <FieldError errors={[{ message: rowErr }]} />
                      )}
                      </Field>
                    );
                    })}
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => addComponent(componentType)}
                      className="w-fit"
                    >
                      Add {componentType === "educts" && isV2 ? "Reactant" : componentType.slice(0, -1)}
                    </Button>
                  </div>
                )
              )}
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={closeModal}>
                Cancel
              </Button>
              <Button type="submit">Save Changes</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      </TooltipProvider>
    );
  }
);

EditReactionModal.displayName = "EditReactionModal";

export default EditReactionModal;
