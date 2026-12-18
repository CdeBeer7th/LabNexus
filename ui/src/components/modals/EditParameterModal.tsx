// Editor for a top-level EnzymeML v2 Parameter (used in equations & kinetic laws).

import { memo, useMemo } from "react";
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
import { Checkbox } from "@/components/ui/checkbox";
import {
    Field,
    FieldGroup,
    FieldLabel,
    FieldError,
    FieldDescription,
} from "@/components/ui/field";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { Parameter, UnitDefinition } from "@/types/enzymeml";
import { isNonEmptyString } from "@/utils/validators";
import UnitDefinitionEditor from "@/components/common/UnitDefinitionEditor";
import { useModalForm } from "@/hooks/use-modal-form";


import { InfoTooltip } from "@/components/common/InfoTooltip";
interface EditParameterModalProps {
    isOpen: boolean;
    modalid?: string;
    parameterData: Parameter | null;
    onEditParameter: (parameter: Parameter) => void;
    closeModal: () => void;
    sourceVersion?: "v1" | "v2";
}

interface ParameterFormState {
    id: string;
    name: string;
    symbol: string;
    value: string;
    initial_value: string;
    lower_bound: string;
    upper_bound: string;
    stderr: string;
    constant: boolean;
    /** Estimate in a kinetic fit; false holds the parameter at its value. */
    fit: boolean;
    unitName: string;
    unitDef?: UnitDefinition;
}

const emptyForm: ParameterFormState = {
    id: "",
    name: "",
    symbol: "",
    value: "",
    initial_value: "",
    lower_bound: "",
    upper_bound: "",
    stderr: "",
    constant: true,
    fit: true,
    unitName: "",
};

const toNumber = (s: string): number | undefined => {
    if (s === "" || s === null || s === undefined) return undefined;
    const n = parseFloat(s);
    return Number.isFinite(n) ? n : undefined;
};

const unitToString = (u: UnitDefinition | string | null | undefined): string => {
    if (!u) return "";
    // v1 parameters store the unit as a plain string (e.g. "l / mmole min").
    if (typeof u === "string") return u;
    if (u.name) return u.name;
    if (!u.base_units?.length) return "";
    return u.base_units
        .map((bu) => {
            const exp = bu.exponent !== 1 ? `^${bu.exponent}` : "";
            return `${bu.kind}${exp}`;
        })
        .join(" * ");
};

const mapParameterToForm = (parameter: Parameter): ParameterFormState => ({
    id: parameter.id ?? "",
    name: parameter.name ?? "",
    symbol: parameter.symbol ?? "",
    value: parameter.value != null ? String(parameter.value) : "",
    initial_value:
        parameter.initial_value != null ? String(parameter.initial_value) : "",
    lower_bound:
        parameter.lower_bound != null ? String(parameter.lower_bound) : "",
    upper_bound:
        parameter.upper_bound != null ? String(parameter.upper_bound) : "",
    stderr: parameter.stderr != null ? String(parameter.stderr) : "",
    constant: parameter.constant ?? true,
    // Only an explicit false holds a parameter; absent means fit (PyEnzyme).
    fit: parameter.fit !== false,
    unitName: unitToString(parameter.unit),
    unitDef: parameter.unit ?? undefined,
});

const EditParameterModal = memo(
    ({
        isOpen,
        parameterData,
        onEditParameter,
        closeModal,
        sourceVersion,
    }: EditParameterModalProps) => {
        const isV1Doc = sourceVersion === "v1";

        const initialData = useMemo(
            () => (parameterData ? mapParameterToForm(parameterData) : undefined),
            [parameterData],
        );

        const {
            formData,
            setFormData,
            errors,
            isV2,
            handleChange,
            handleCheckedChange,
            handleSubmit,
        } = useModalForm<ParameterFormState>({
            isOpen,
            initialData,
            emptyForm,
            sourceVersion,
            validate: (data, { isV1 }) => {
                const errs: Record<string, string> = {};
                // v1 parameters are identified by name (no id/symbol).
                if (!isNonEmptyString(data.name)) errs.name = "Parameter name is required";
                if (!isV1) {
                    if (!isNonEmptyString(data.id)) errs.id = "Parameter id is required";
                    if (!isNonEmptyString(data.symbol)) errs.symbol = "Parameter symbol is required";
                    // A held parameter is used at its value; without one the
                    // fit would fall back to an arbitrary placeholder.
                    if (!data.fit && toNumber(data.value) === undefined && toNumber(data.initial_value) === undefined) {
                        errs.value = "A parameter held during fitting needs a value";
                    }
                }
                return Object.keys(errs).length ? errs : null;
            },
            onSubmit: (data) => {
                if (isV1Doc) {
                    // v1: name is the identity; keep unit as a simple string and
                    // preserve v1-only fields (e.g. is_global) via the original.
                    const name = data.name.trim();
                    const updated = {
                        ...(parameterData ?? {}),
                        id: name,
                        name,
                        symbol: name,
                        value: toNumber(data.value),
                        constant: data.constant,
                        unit: data.unitName.trim()
                            ? { name: data.unitName.trim() }
                            : undefined,
                    } as Parameter;
                    onEditParameter(updated);
                    closeModal();
                    return;
                }
                const updated: Parameter = {
                    id: data.id.trim(),
                    name: data.name.trim(),
                    symbol: data.symbol.trim(),
                    value: toNumber(data.value),
                    initial_value: toNumber(data.initial_value),
                    lower_bound: toNumber(data.lower_bound),
                    upper_bound: toNumber(data.upper_bound),
                    stderr: toNumber(data.stderr),
                    constant: data.constant,
                    // Written when it says something: always when held, and
                    // when the document already carried the flag. A parameter
                    // that never had one keeps the PyEnzyme default implicitly.
                    ...(!data.fit || parameterData?.fit != null ? { fit: data.fit } : {}),
                    unit:
                        data.unitDef ??
                        (data.unitName.trim()
                            ? { name: data.unitName.trim() }
                            : undefined),
                };
                onEditParameter(updated);
                closeModal();
            },
        });

        return (
            <TooltipProvider>
            <Dialog open={isOpen} onOpenChange={closeModal}>
                <DialogContent size="md">
                    <DialogHeader>
                        <DialogTitle>Parameter</DialogTitle>
                        <DialogDescription>
                            Describe a parameter used in equations or kinetic laws —
                            rate constants, binding constants, or other numerical values.
                        </DialogDescription>
                    </DialogHeader>

                    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
                        <FieldGroup>
                            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                                {isV2 && (
                                <Field data-invalid={!!errors.id}>
                                    <FieldLabel htmlFor="id" className="flex items-center gap-1">
                                        ID{" "}
                                        <InfoTooltip content="Must be unique within the document. Used as the parameter key in serialised EnzymeML." />
                                    </FieldLabel>
                                    <Input
                                        id="id"
                                        name="id"
                                        type="text"
                                        value={formData.id}
                                        onChange={handleChange}
                                        aria-invalid={!!errors.id}
                                        required
                                    />
                                    <FieldDescription>Unique machine-readable identifier used to reference this parameter in equations (e.g. 'p1', 'kcat_1').</FieldDescription>
                                    <FieldError
                                        errors={
                                            errors.id
                                                ? [{ message: errors.id }]
                                                : undefined
                                        }
                                    />
                                </Field>
                                )}

                                <Field data-invalid={!!errors.name}>
                                    <FieldLabel htmlFor="name">Name</FieldLabel>
                                    <Input
                                        id="name"
                                        name="name"
                                        type="text"
                                        value={formData.name}
                                        onChange={handleChange}
                                        aria-invalid={!!errors.name}
                                        required
                                    />
                                    <FieldDescription>Human-readable display name (e.g. 'Turnover number', 'Michaelis constant').</FieldDescription>
                                    <FieldError
                                        errors={
                                            errors.name
                                                ? [{ message: errors.name }]
                                                : undefined
                                        }
                                    />
                                </Field>

                                {isV2 && (
                                <Field data-invalid={!!errors.symbol}>
                                    <FieldLabel htmlFor="symbol" className="flex items-center gap-1">
                                        Symbol{" "}
                                        <InfoTooltip content="This exact string must appear in your equation text. Unlike ID, it can contain Greek letters or subscripts." />
                                    </FieldLabel>
                                    <Input
                                        id="symbol"
                                        name="symbol"
                                        type="text"
                                        value={formData.symbol}
                                        onChange={handleChange}
                                        aria-invalid={!!errors.symbol}
                                        required
                                    />
                                    <FieldDescription>Symbol as used inside equation expressions (e.g. 'kcat', 'Km'). Must match the symbol referenced in the equation.</FieldDescription>
                                    <FieldError
                                        errors={
                                            errors.symbol
                                                ? [{ message: errors.symbol }]
                                                : undefined
                                        }
                                    />
                                </Field>
                                )}
                            </div>

                            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                                <Field data-invalid={!!errors.value}>
                                    <FieldLabel htmlFor="value">Value</FieldLabel>
                                    <Input
                                        id="value"
                                        name="value"
                                        type="number"
                                        step="any"
                                        value={formData.value}
                                        onChange={handleChange}
                                        aria-invalid={!!errors.value}
                                    />
                                    <FieldDescription>
                                        {isV2 && !formData.fit
                                            ? "Known value, used as-is by the kinetic fit."
                                            : "Best-fit or measured value of this parameter."}
                                    </FieldDescription>
                                    <FieldError
                                        errors={errors.value ? [{ message: errors.value }] : undefined}
                                    />
                                </Field>
                                {isV2 && (
                                <>
                                <Field>
                                    <FieldLabel htmlFor="initial_value">
                                        Initial Value
                                    </FieldLabel>
                                    <Input
                                        id="initial_value"
                                        name="initial_value"
                                        type="number"
                                        step="any"
                                        value={formData.initial_value}
                                        onChange={handleChange}
                                    />
                                    <FieldDescription>Starting guess supplied to the parameter estimator before fitting.</FieldDescription>
                                </Field>
                                <Field>
                                    <FieldLabel htmlFor="stderr">Std. Error</FieldLabel>
                                    <Input
                                        id="stderr"
                                        name="stderr"
                                        type="number"
                                        step="any"
                                        value={formData.stderr}
                                        onChange={handleChange}
                                    />
                                    <FieldDescription>Standard error of the fitted value reported after parameter estimation.</FieldDescription>
                                </Field>
                                </>
                                )}
                            </div>

                            {isV2 && (
                            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                                <Field>
                                    <FieldLabel htmlFor="lower_bound">
                                        Lower Bound
                                    </FieldLabel>
                                    <Input
                                        id="lower_bound"
                                        name="lower_bound"
                                        type="number"
                                        step="any"
                                        value={formData.lower_bound}
                                        onChange={handleChange}
                                    />
                                    <FieldDescription>Minimum value allowed during parameter estimation.</FieldDescription>
                                </Field>
                                <Field>
                                    <FieldLabel htmlFor="upper_bound">
                                        Upper Bound
                                    </FieldLabel>
                                    <Input
                                        id="upper_bound"
                                        name="upper_bound"
                                        type="number"
                                        step="any"
                                        value={formData.upper_bound}
                                        onChange={handleChange}
                                    />
                                    <FieldDescription>Maximum value allowed during parameter estimation.</FieldDescription>
                                </Field>
                            </div>
                            )}

                            <Field>
                                <FieldLabel>
                                    Unit {isV2 ? "(EnzymeML V2 Unit Definition)" : ""}
                                </FieldLabel>
                                {isV2 ? (
                                    <UnitDefinitionEditor
                                        label=""
                                        value={formData.unitDef}
                                        onChange={(ud) =>
                                            setFormData((prev) => ({
                                                ...prev,
                                                unitDef: ud,
                                                unitName: ud?.name || "",
                                            }))
                                        }
                                    />
                                ) : (
                                    <Input
                                        id="unitName"
                                        name="unitName"
                                        type="text"
                                        value={formData.unitName}
                                        onChange={handleChange}
                                        placeholder="e.g. 1 / s"
                                    />
                                )}
                                <FieldDescription>
                                    {isV2
                                        ? "V2 documents support full UnitDefinition with base units."
                                        : "Legacy V1 simple unit string."}
                                </FieldDescription>
                            </Field>

                            {isV2 && (
                                <Field orientation="horizontal">
                                    <Checkbox
                                        id="fit"
                                        checked={formData.fit}
                                        onCheckedChange={(v) =>
                                            handleCheckedChange("fit", v === true)
                                        }
                                    />
                                    <FieldLabel htmlFor="fit" className="flex items-center gap-1 font-normal">
                                        Estimate in kinetic fit{" "}
                                        <InfoTooltip content="Untick for a value known independently, such as an enzyme concentration. The kinetic fit then holds it at Value instead of estimating it. Holding one parameter is also how to separate two that the data only determine together, like a rate constant and a concentration that appear only as a product." />
                                    </FieldLabel>
                                </Field>
                            )}

                            <Field orientation="horizontal">
                                <Checkbox
                                    id="constant"
                                    checked={formData.constant}
                                    onCheckedChange={(v) =>
                                        handleCheckedChange("constant", v === true)
                                    }
                                />
                                <FieldLabel htmlFor="constant" className="flex items-center gap-1 font-normal">
                                    Constant over time{" "}
                                    <InfoTooltip content={isV2
                                        ? "EnzymeML's constant flag: the value does not change during the course of a reaction. It does not stop the kinetic fit from estimating the parameter; untick Estimate in kinetic fit for that."
                                        : "EnzymeML's constant flag: the value does not change during the course of a reaction."} />
                                </FieldLabel>
                            </Field>
                        </FieldGroup>

                        <DialogFooter>
                            <Button type="button" variant="outline" onClick={closeModal}>
                                Cancel
                            </Button>
                            <Button type="submit">Save Parameter</Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>
            </TooltipProvider>
        );
    },
);

EditParameterModal.displayName = "EditParameterModal";

export default EditParameterModal;
