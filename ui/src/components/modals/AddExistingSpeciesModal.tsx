// src/components/modals/AddExistingSpeciesModal.tsx

import { memo, useMemo } from "react";
import {
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    DialogDescription,
    DialogFooter,
} from "@/components/ui/dialog";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import {
    Field,
    FieldGroup,
    FieldLabel,
    FieldError,
    FieldDescription,
} from "@/components/ui/field";
import { useModalForm } from "@/hooks/use-modal-form";
import UnitDefinitionEditor from "@/components/common/UnitDefinitionEditor";
import type {
    Vessel,
    Protein,
    Reactant,
    Measurement,
    SmallMolecule,
    Complex,
    SpeciesType,
    UnitDefinition,
    V2Protein,
    V2SmallMolecule,
    V2Complex,
} from "@/types/enzymeml";

export interface ExistingSpeciesFormData {
    vesselSelect: string;
    speciesData: string;
    initialConcentration: string;
    // V1 documents store the concentration unit as a plain string; V2 documents
    // store a structured UnitDefinition (persisted to `data_unit`).
    concentrationUnit: string;
    concentrationUnitDef: UnitDefinition | null;
    constant: boolean;
    applyToAll: boolean;
}

// Sensible V2 default: millimolar (10⁻³ mol · L⁻¹). Users can adjust the base
// units in the editor.
const DEFAULT_V2_CONC_UNIT: UnitDefinition = {
    name: "mM",
    base_units: [
        { kind: "mole", exponent: 1, scale: -3 },
        { kind: "litre", exponent: -1 },
    ],
};

interface AddExistingSpeciesModalProps {
    modalid?: string;
    isOpen: boolean;
    closeModal: () => void;
    onAddExistingSpecies: (data: ExistingSpeciesFormData) => void;
    vessels: [string, Vessel][];
    measurement_name: string;
    // Accept both the v1 dict-keyed collection and the v2 array; toEntries below
    // normalises either shape.
    proteins?: Record<string, Protein> | V2Protein[];
    reactants?: Record<string, Reactant> | Reactant[];
    small_molecules?: Record<string, SmallMolecule> | V2SmallMolecule[];
    complexes?: Record<string, Complex> | V2Complex[];
    /** When true the document uses small_molecules collection for reactants (v2) */
    small_molecule: boolean;
    itemType: SpeciesType;
    measurements?: Measurement;
    sourceVersion?: "v1" | "v2";
}

const ITEM_TYPE_LABEL: Record<SpeciesType, string> = {
    protein: "Protein",
    reactant: "Reactant",
    small_molecule: "Small Molecule",
    complex: "Complex",
};

const toEntries = (col: any): [string, any][] => {
    if (!col) return [];
    if (Array.isArray(col)) {
        return col
            .map((s: any): [string, any] => [s?.id ?? "", s])
            .filter(([id]) => id);
    }
    if (typeof col === "object") {
        return Object.entries(col as Record<string, any>);
    }
    return [];
};

const normalizeEntryId = (entry: [string, any]): string => {
    const [key, val] = entry;
    if (key) return key;
    if (val && typeof val === "object") {
        if (val.id) return String(val.id);
        if (val.species_id) return String(val.species_id);
    }
    return "";
};

// Species already assigned to this measurement (v1 species_dict or v2
// species_data), so the picker below only offers not-yet-assigned species.
const getMeasuredIds = (
    measurements: Measurement | undefined,
    itemType: SpeciesType,
): Set<string> => {
    const ids = new Set<string>();
    if (measurements?.species_dict) {
        const keys =
            itemType === "reactant"
                ? Object.keys(measurements.species_dict.reactants ?? {})
                : Object.keys(measurements.species_dict.proteins ?? {});
        for (const k of keys) ids.add(k);
    }
    const speciesData = (measurements as any)?.species_data;
    if (Array.isArray(speciesData)) {
        for (const sd of speciesData) {
            if (sd?.species_id) ids.add(sd.species_id);
        }
    }
    return ids;
};

function validateExistingSpecies(data: ExistingSpeciesFormData) {
    const errors: Record<string, string> = {};
    if (!data.vesselSelect) errors.vesselSelect = "Select a vessel";
    if (!data.speciesData) errors.speciesData = "Select a species";
    if (data.initialConcentration === "")
        errors.initialConcentration = "Initial concentration is required";
    return Object.keys(errors).length > 0 ? errors : null;
}

const AddExistingSpeciesModal = memo(
    ({
        isOpen,
        closeModal,
        onAddExistingSpecies,
        vessels,
        measurement_name,
        proteins,
        reactants,
        small_molecules,
        complexes,
        small_molecule,
        itemType,
        measurements,
        sourceVersion,
    }: AddExistingSpeciesModalProps) => {
        const itemTypeLabel = ITEM_TYPE_LABEL[itemType];
        const isV2 = sourceVersion === "v2";

        const speciesEntries = useMemo(() => {
            if (itemType === "reactant") {
                return toEntries(reactants ?? (small_molecule ? small_molecules : null));
            }
            if (itemType === "small_molecule") {
                return toEntries(small_molecules ?? reactants ?? {});
            }
            if (itemType === "complex") {
                return toEntries(complexes ?? {});
            }
            return toEntries(proteins ?? {});
        }, [itemType, proteins, reactants, small_molecules, complexes, small_molecule]);

        const measuredIds = useMemo(
            () => getMeasuredIds(measurements, itemType),
            [measurements, itemType],
        );

        const availableEntries = useMemo(
            () =>
                speciesEntries.filter((entry) => {
                    const sid = normalizeEntryId(entry);
                    return sid && !measuredIds.has(sid);
                }),
            [speciesEntries, measuredIds],
        );

        const emptyForm = useMemo<ExistingSpeciesFormData>(() => {
            const defaultVessel = vessels?.[0]?.[0] ?? "";
            const defaultSpecies = availableEntries?.[0]?.[0] ?? "";

            let initConc = "";
            let unit = "mg / ml";
            let unitDef: UnitDefinition | null = isV2 ? DEFAULT_V2_CONC_UNIT : null;
            let constantFlag = false;

            if (defaultSpecies) {
                // V2 measurements keep species data (and their UnitDefinition) in
                // the `species_data` array; V1 keeps it in `species_dict`.
                const v2Sd = (measurements as any)?.species_data;
                const v2Entry = Array.isArray(v2Sd)
                    ? v2Sd.find((d: any) => d?.species_id === defaultSpecies)
                    : undefined;
                if (isV2 && v2Entry) {
                    if (v2Entry.initial !== undefined && v2Entry.initial !== null)
                        initConc = String(v2Entry.initial);
                    if (v2Entry.data_unit && typeof v2Entry.data_unit === "object") {
                        unitDef = v2Entry.data_unit;
                        unit = v2Entry.data_unit.name || unit;
                    }
                } else {
                    const msd =
                        itemType === "reactant"
                            ? measurements?.species_dict?.reactants?.[defaultSpecies]
                            : measurements?.species_dict?.proteins?.[defaultSpecies];
                    if (msd) {
                        if (msd.init_conc !== undefined && msd.init_conc !== null)
                            initConc = String(msd.init_conc);
                        if (msd.unit) unit = msd.unit;
                        if ((msd as { constant?: boolean }).constant) constantFlag = true;
                    }
                }
            }

            return {
                vesselSelect: defaultVessel,
                speciesData: defaultSpecies,
                initialConcentration: initConc,
                concentrationUnit: unit,
                concentrationUnitDef: unitDef,
                constant: constantFlag,
                applyToAll: false,
            };
        }, [vessels, availableEntries, itemType, measurements, isV2]);

        const { formData, setFormData, errors, handleChange, handleSubmit } =
            useModalForm<ExistingSpeciesFormData>({
                isOpen,
                emptyForm,
                validate: validateExistingSpecies,
                onSubmit: (data) => {
                    onAddExistingSpecies(data);
                    closeModal();
                },
            });

        return (
            <Dialog
                open={isOpen}
                onOpenChange={(open) => {
                    if (!open) closeModal();
                }}
            >
                <DialogContent size="md">
                    <DialogHeader>
                        <DialogTitle>Add Existing {itemTypeLabel}</DialogTitle>
                        <DialogDescription>
                            {formData.applyToAll
                                ? `Assign an existing ${itemTypeLabel.toLowerCase()} to every measurement in this document.`
                                : `Assign an existing ${itemTypeLabel.toLowerCase()} to "${measurement_name}".`}
                        </DialogDescription>
                    </DialogHeader>

                    <form onSubmit={handleSubmit} className="flex flex-col gap-4">
                        <FieldGroup>
                            <Field data-invalid={!!errors.vesselSelect}>
                                <FieldLabel htmlFor="vesselSelect">
                                    Vessel <span className="text-destructive">*</span>
                                </FieldLabel>
                                <Select
                                    value={formData.vesselSelect}
                                    onValueChange={(value) =>
                                        setFormData((prev) => ({
                                            ...prev,
                                            vesselSelect: value,
                                        }))
                                    }
                                    required
                                >
                                    <SelectTrigger
                                        id="vesselSelect"
                                        aria-invalid={!!errors.vesselSelect}
                                    >
                                        <SelectValue placeholder="Select a vessel" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {vessels.map(([vesselId, vesselData]) => (
                                            <SelectItem key={vesselId} value={vesselId}>
                                                {`${vesselData.name} (ID: ${vesselId})`}
                                            </SelectItem>
                                        ))}
                                    </SelectContent>
                                </Select>
                                <FieldError
                                    errors={
                                        errors.vesselSelect
                                            ? [{ message: errors.vesselSelect }]
                                            : undefined
                                    }
                                />
                            </Field>

                            <Field data-invalid={!!errors.speciesData}>
                                <FieldLabel htmlFor="speciesData">
                                    {itemTypeLabel} <span className="text-destructive">*</span>
                                </FieldLabel>
                                <Select
                                    value={formData.speciesData}
                                    onValueChange={(value) =>
                                        setFormData((prev) => ({
                                            ...prev,
                                            speciesData: value,
                                        }))
                                    }
                                    required
                                >
                                    <SelectTrigger
                                        id="speciesData"
                                        aria-invalid={!!errors.speciesData}
                                    >
                                        <SelectValue placeholder="Select species" />
                                    </SelectTrigger>
                                    <SelectContent>
                                        {availableEntries.map((entry) => {
                                            const speciesid = normalizeEntryId(entry);
                                            const data = entry[1];
                                            return (
                                                <SelectItem key={speciesid} value={speciesid}>
                                                    {`${data?.name || speciesid}  (ID: ${speciesid})`}
                                                </SelectItem>
                                            );
                                        })}
                                    </SelectContent>
                                </Select>
                                {availableEntries.length === 0 ? (
                                    <FieldDescription>
                                        Every {itemTypeLabel.toLowerCase()} is already assigned
                                        to this measurement.
                                    </FieldDescription>
                                ) : (
                                    <FieldError
                                        errors={
                                            errors.speciesData
                                                ? [{ message: errors.speciesData }]
                                                : undefined
                                        }
                                    />
                                )}
                            </Field>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                                <Field data-invalid={!!errors.initialConcentration}>
                                    <FieldLabel htmlFor="initialConcentration">
                                        Initial Concentration
                                    </FieldLabel>
                                    <Input
                                        type="number"
                                        id="initialConcentration"
                                        name="initialConcentration"
                                        value={formData.initialConcentration}
                                        onChange={handleChange}
                                        placeholder="e.g., 10"
                                        aria-invalid={!!errors.initialConcentration}
                                    />
                                    <FieldError
                                        errors={
                                            errors.initialConcentration
                                                ? [{ message: errors.initialConcentration }]
                                                : undefined
                                        }
                                    />
                                </Field>

                                <Field className={isV2 ? "sm:col-span-2" : ""}>
                                    <FieldLabel htmlFor="concentrationUnit">
                                        Concentration Unit{" "}
                                        {isV2 ? "(EnzymeML V2 Unit Definition)" : ""}
                                    </FieldLabel>
                                    {isV2 ? (
                                        <UnitDefinitionEditor
                                            value={formData.concentrationUnitDef}
                                            onChange={(ud: UnitDefinition) =>
                                                setFormData((prev) => ({
                                                    ...prev,
                                                    concentrationUnitDef: ud,
                                                    concentrationUnit: ud?.name || "",
                                                }))
                                            }
                                            label=""
                                            dense
                                        />
                                    ) : (
                                        <Select
                                            value={formData.concentrationUnit}
                                            onValueChange={(value) =>
                                                setFormData((prev) => ({
                                                    ...prev,
                                                    concentrationUnit: value,
                                                }))
                                            }
                                        >
                                            <SelectTrigger id="concentrationUnit">
                                                <SelectValue />
                                            </SelectTrigger>
                                            <SelectContent>
                                                <SelectItem value="mg / ml">mg/ml</SelectItem>
                                                <SelectItem value="µg / µl">µg/µl</SelectItem>
                                                <SelectItem value="ng / nL">ng/nL</SelectItem>
                                                <SelectItem value="mM">mM</SelectItem>
                                                <SelectItem value="µM">µM</SelectItem>
                                            </SelectContent>
                                        </Select>
                                    )}
                                </Field>
                            </div>

                            <Field orientation="horizontal">
                                <FieldLabel htmlFor="constant" className="font-medium">
                                    Constant concentration?
                                </FieldLabel>
                                <Checkbox
                                    id="constant"
                                    checked={formData.constant}
                                    onCheckedChange={(v) =>
                                        setFormData((prev) => ({
                                            ...prev,
                                            constant: v === true,
                                        }))
                                    }
                                />
                            </Field>

                            <Field>
                                <FieldLabel>Apply to</FieldLabel>
                                <RadioGroup
                                    value={formData.applyToAll ? "all" : "current"}
                                    onValueChange={(value) =>
                                        setFormData((prev) => ({
                                            ...prev,
                                            applyToAll: value === "all",
                                        }))
                                    }
                                    className="gap-2"
                                >
                                    <div className="flex items-center gap-2">
                                        <RadioGroupItem value="current" id="apply-current" />
                                        <Label htmlFor="apply-current" className="font-normal">
                                            Only &ldquo;{measurement_name}&rdquo;
                                        </Label>
                                    </div>
                                    <div className="flex items-center gap-2">
                                        <RadioGroupItem value="all" id="apply-all" />
                                        <Label htmlFor="apply-all" className="font-normal">
                                            All measurements in this document
                                        </Label>
                                    </div>
                                </RadioGroup>
                                <FieldDescription>
                                    Measurements that already have this species assigned are
                                    skipped.
                                </FieldDescription>
                            </Field>
                        </FieldGroup>

                        <DialogFooter>
                            <Button type="button" variant="outline" onClick={closeModal}>
                                Close
                            </Button>
                            <Button type="submit" disabled={availableEntries.length === 0}>
                                Add Species
                            </Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>
        );
    },
);

AddExistingSpeciesModal.displayName = "AddExistingSpeciesModal";

export default AddExistingSpeciesModal;
