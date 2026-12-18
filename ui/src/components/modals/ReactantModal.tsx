// src/components/modals/ReactantModal.tsx
// Single create/edit modal for v1 Reactant entities, modeled on
// SmallMoleculeModal.tsx (the v2 equivalent): initialData null/populated
// drives add-vs-edit, no measurement linking (that's the separate
// "Add Existing Species" flow). V1 only — v2 uses SmallMoleculeModal.

import { memo, useMemo, useState } from "react";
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
import { Checkbox } from "@/components/ui/checkbox";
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
import {
  TooltipProvider,
} from "@/components/ui/tooltip";
import { useModalForm } from "@/hooks/use-modal-form";
import { isNonEmptyString } from "@/utils/validators";
import MetaSearchPanel from "@/components/common/MetaSearchPanel";
import type { MetaSearchResult } from "@/utils/metadata-search";
import type { Vessel } from "@/types/enzymeml";
import type { StrendaSpeciesProvenance } from "@/types/strenda";
import { StrendaProvenanceSection } from "@/components/common/StrendaProvenanceSection";
import { buildSpeciesProvenance } from "@/utils/strenda";


import { InfoTooltip } from "@/components/common/InfoTooltip";
interface ReactantData {
    id?: string;
    name?: string;
    constant?: boolean;
    vessel_id?: string;
    smiles?: string;
    inchi?: string;
    chebi_id?: string;
    molecular_mass?: number | null;
    reaction_role?: string;
    lightPathLength?: number | null;
    extinctionCoefficient?: number | null;
    strenda?: StrendaSpeciesProvenance;
}

interface ReactantFormState {
    id: string;
    name: string;
    constant: boolean;
    vessel_id: string;
    smiles: string;
    inchi: string;
    chebi_id: string;
    molecular_mass: string;
    reaction_role: string;
    lightPathLength: string;
    extinctionCoefficient: string;
    // STRENDA provenance (LabNexus only, never exported).
    strenda_purity: string;
}

export interface ReactantPayload {
    id: string;
    name: string;
    constant: boolean;
    vessel_id: string;
    smiles: string;
    inchi: string;
    chebi_id: string;
    molecular_mass: number | null;
    reaction_role: string;
    lightPathLength: number | null;
    extinctionCoefficient: number | null;
    strenda?: StrendaSpeciesProvenance;
}

interface ReactantModalProps {
    modalid?: string;
    isOpen: boolean;
    closeModal: () => void;
    onSave: (payload: ReactantPayload) => void;
    initialData?: ReactantData | null;
    vessels?: [string, Vessel][];
}

const emptyForm: ReactantFormState = {
    id: "",
    name: "",
    constant: false,
    vessel_id: "",
    smiles: "",
    inchi: "",
    chebi_id: "",
    molecular_mass: "",
    reaction_role: "",
    lightPathLength: "",
    extinctionCoefficient: "",
    strenda_purity: "",
};

const mapInitial = (data: ReactantData): ReactantFormState => ({
    id: data.id ?? "",
    name: data.name ?? "",
    constant: data.constant ?? false,
    vessel_id: data.vessel_id ?? "",
    smiles: data.smiles ?? "",
    inchi: data.inchi ?? "",
    chebi_id: data.chebi_id ?? "",
    molecular_mass: data.molecular_mass != null ? String(data.molecular_mass) : "",
    reaction_role: data.reaction_role ?? "",
    lightPathLength: data.lightPathLength != null ? String(data.lightPathLength) : "",
    extinctionCoefficient:
        data.extinctionCoefficient != null ? String(data.extinctionCoefficient) : "",
    strenda_purity: data.strenda?.purity ?? "",
});

const ReactantModal = memo(
    ({ isOpen, closeModal, onSave, initialData, vessels = [] }: ReactantModalProps) => {
        const formInitial = useMemo(
            () => (initialData ? mapInitial(initialData) : undefined),
            [initialData],
        );

        const {
            formData,
            setFormData,
            errors,
            handleChange,
            handleCheckedChange,
            handleSubmit,
        } = useModalForm<ReactantFormState>({
            isOpen,
            initialData: formInitial,
            emptyForm,
            validate: (data) => {
                const errs: Record<string, string> = {};
                if (!isNonEmptyString(data.name)) errs.name = "Name is required";
                if (vessels.length > 0 && !data.vessel_id) {
                    errs.vessel_id = "Vessel is required";
                }
                return Object.keys(errs).length ? errs : null;
            },
            onSubmit: ({ strenda_purity, ...data }) => {
                const payload: ReactantPayload = {
                    ...data,
                    strenda: buildSpeciesProvenance({ purity: strenda_purity }),
                    molecular_mass: data.molecular_mass ? parseFloat(data.molecular_mass) : null,
                    lightPathLength: data.lightPathLength ? parseFloat(data.lightPathLength) : null,
                    extinctionCoefficient: data.extinctionCoefficient
                        ? parseFloat(data.extinctionCoefficient)
                        : null,
                };
                onSave(payload);
                closeModal();
            },
        });

        const [showBeerLambert, setShowBeerLambert] = useState(false);

        const handleImportFromSearch = (result: MetaSearchResult) => {
            setFormData((prev) => ({
                ...prev,
                name: prev.name || result.name,
                smiles: result.fields.canonical_smiles || prev.smiles,
                inchi: result.fields.inchi || prev.inchi,
                chebi_id: result.source === "chebi" ? result.id : prev.chebi_id,
            }));
        };

        const title = initialData?.id ? "Edit Reactant" : "Add Reactant";

        return (
            <TooltipProvider>
                <Dialog open={isOpen} onOpenChange={(open) => { if (!open) closeModal(); }}>
                    <DialogContent size="lg">
                        <DialogHeader>
                            <DialogTitle>{title}</DialogTitle>
                            <DialogDescription>
                                {initialData?.id
                                    ? "Update the details of this reactant."
                                    : "Search an external database or fill in the details manually."}
                            </DialogDescription>
                        </DialogHeader>

                        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
<DialogBody>
                            <MetaSearchPanel
                                targetType="SmallMolecule"
                                onImport={handleImportFromSearch}
                                defaultOpen={!initialData}
                                importedFieldKeys={["canonical_smiles", "inchi"]}
                            />

                            <FieldGroup>
                                <Field data-invalid={!!errors.name}>
                                    <FieldLabel htmlFor="name">Name</FieldLabel>
                                    <Input
                                        type="text"
                                        id="name"
                                        name="name"
                                        value={formData.name}
                                        onChange={handleChange}
                                        placeholder="Enter reactant name"
                                        aria-invalid={!!errors.name}
                                        required
                                    />
                                    <FieldError errors={errors.name ? [{ message: errors.name }] : undefined} />
                                    <FieldDescription>Unique human-readable name for this reactant.</FieldDescription>
                                </Field>

                                <Field className="rounded-md border p-3">
                                    <div className="flex items-center justify-between">
                                        <FieldLabel htmlFor="constant" className="flex items-center gap-1.5 font-medium">
                                            Constant
                                            <InfoTooltip content="When checked, this reactant's concentration is held fixed throughout the simulation (e.g. a solvent or buffer in large excess)." />
                                        </FieldLabel>
                                        <Checkbox
                                            id="constant"
                                            checked={formData.constant}
                                            onCheckedChange={(v) => handleCheckedChange("constant", v === true)}
                                        />
                                    </div>
                                    <FieldDescription>Enable for species whose amount does not change measurably during the experiment.</FieldDescription>
                                </Field>

                                <Field data-invalid={!!errors.vessel_id}>
                                    <FieldLabel htmlFor="vessel_id">
                                        Vessel <span className="text-destructive">*</span>
                                    </FieldLabel>
                                    <Select
                                        value={formData.vessel_id}
                                        onValueChange={(value) => setFormData((prev) => ({ ...prev, vessel_id: value }))}
                                        required
                                    >
                                        <SelectTrigger id="vessel_id" aria-invalid={!!errors.vessel_id}>
                                            <SelectValue placeholder="Select a vessel" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            {vessels.map(([vesselId, vesselData]) => (
                                                <SelectItem key={vesselId} value={vesselId}>
                                                    {`${vesselData?.name ?? vesselId} (ID: ${vesselId})`}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    <FieldError errors={errors.vessel_id ? [{ message: errors.vessel_id }] : undefined} />
                                    <FieldDescription>The reaction vessel this reactant is present in.</FieldDescription>
                                </Field>

                                <Field>
                                    <FieldLabel htmlFor="smiles" className="flex items-center gap-1.5">
                                        SMILES
                                        <InfoTooltip content="Simplified Molecular-Input Line-Entry System — a compact line notation encoding the molecular graph (e.g. 'CC(=O)O' for acetic acid)." />
                                    </FieldLabel>
                                    <Textarea
                                        id="smiles"
                                        name="smiles"
                                        value={formData.smiles}
                                        onChange={handleChange}
                                        placeholder="e.g. CC(=O)O"
                                    />
                                    <FieldDescription>Molecular structure in SMILES notation.</FieldDescription>
                                </Field>

                                <Field>
                                    <FieldLabel htmlFor="inchi" className="flex items-center gap-1.5">
                                        InChI
                                        <InfoTooltip content="IUPAC International Chemical Identifier — a layered string encoding atomic connectivity, charge, stereochemistry, and isotopes." />
                                    </FieldLabel>
                                    <Textarea
                                        id="inchi"
                                        name="inchi"
                                        value={formData.inchi}
                                        onChange={handleChange}
                                        placeholder="e.g. InChI=1S/C2H4O2/..."
                                    />
                                    <FieldDescription>IUPAC standard identifier encoding molecular structure.</FieldDescription>
                                </Field>

                                <Field>
                                    <FieldLabel htmlFor="chebi_id" className="flex items-center gap-1.5">
                                        ChEBI ID
                                        <InfoTooltip content="Chemical Entities of Biological Interest database identifier (e.g. CHEBI:15422 for ATP)." />
                                    </FieldLabel>
                                    <Input
                                        type="text"
                                        id="chebi_id"
                                        name="chebi_id"
                                        value={formData.chebi_id}
                                        onChange={handleChange}
                                        placeholder="e.g. CHEBI:15422"
                                    />
                                    <FieldDescription>ChEBI database accession.</FieldDescription>
                                </Field>

                                <Field>
                                    <FieldLabel htmlFor="molecular_mass">Molecular Mass</FieldLabel>
                                    <div className="flex gap-2">
                                        <Input
                                            type="number"
                                            id="molecular_mass"
                                            name="molecular_mass"
                                            value={formData.molecular_mass}
                                            onChange={handleChange}
                                            placeholder="e.g. 180.16"
                                        />
                                        <span className="self-center whitespace-nowrap">g / mol</span>
                                    </div>
                                    <FieldDescription>Molecular weight used for unit conversions.</FieldDescription>
                                </Field>

                                <Field>
                                    <FieldLabel htmlFor="reaction_role" className="flex items-center gap-1.5">
                                        Reaction Role
                                        <InfoTooltip content="Default role of this reactant across reactions: Educt, Product, Modifier, or Solvent. Individual reactions can override it." />
                                    </FieldLabel>
                                    <Select
                                        value={formData.reaction_role}
                                        onValueChange={(value) =>
                                            setFormData((prev) => ({ ...prev, reaction_role: value }))
                                        }
                                    >
                                        <SelectTrigger id="reaction_role">
                                            <SelectValue placeholder="Select a role" />
                                        </SelectTrigger>
                                        <SelectContent>
                                            <SelectItem value="Educt">Educt</SelectItem>
                                            <SelectItem value="Product">Product</SelectItem>
                                            <SelectItem value="Modifier">Modifier</SelectItem>
                                            <SelectItem value="Solvent">Solvent</SelectItem>
                                        </SelectContent>
                                    </Select>
                                    <FieldDescription>Document-level default role of this species in reactions.</FieldDescription>
                                </Field>

                                <label className="flex cursor-pointer items-center gap-2">
                                    <Checkbox
                                        checked={showBeerLambert}
                                        onCheckedChange={(v) => setShowBeerLambert(v === true)}
                                    />
                                    <span className="text-sm">Set Beer-Lambert parameters</span>
                                </label>

                                {showBeerLambert && (
                                    <div className="flex flex-col gap-4 border-t border-border pt-4">
                                        <Field>
                                            <FieldLabel htmlFor="extinctionCoefficient" className="flex items-center gap-1.5">
                                                Molar Extinction Coefficient (&epsilon;)
                                                <InfoTooltip content="Molar absorptivity — how strongly this species absorbs light at a given wavelength. Measured in L/(mol·cm)." />
                                            </FieldLabel>
                                            <div className="flex gap-2">
                                                <Input
                                                    type="number"
                                                    id="extinctionCoefficient"
                                                    name="extinctionCoefficient"
                                                    value={formData.extinctionCoefficient}
                                                    onChange={handleChange}
                                                    placeholder="e.g. 62000"
                                                />
                                                <span className="self-center whitespace-nowrap">L/(mol&middot;cm)</span>
                                            </div>
                                        </Field>

                                        <Field>
                                            <FieldLabel htmlFor="lightPathLength">Light Path Length</FieldLabel>
                                            <div className="flex gap-2">
                                                <Input
                                                    type="number"
                                                    id="lightPathLength"
                                                    name="lightPathLength"
                                                    value={formData.lightPathLength}
                                                    onChange={handleChange}
                                                    placeholder="e.g. 1.0"
                                                />
                                                <span className="self-center">cm</span>
                                            </div>
                                            <FieldDescription>Distance light travels through the sample.</FieldDescription>
                                        </Field>
                                    </div>
                                )}

                                <StrendaProvenanceSection subject="this reactant">
                                    <Field>
                                        <FieldLabel htmlFor="strenda_purity" className="flex items-center gap-1.5">
                                            Purity and source
                                            <InfoTooltip content="Purity of the compound as used, how it was determined, and the supplier or lot." />
                                        </FieldLabel>
                                        <Input
                                            type="text"
                                            id="strenda_purity"
                                            name="strenda_purity"
                                            value={formData.strenda_purity}
                                            onChange={handleChange}
                                            placeholder="e.g. ≥98 % (HPLC), Sigma-Aldrich lot SLBX1234"
                                        />
                                    </Field>
                                </StrendaProvenanceSection>
                            </FieldGroup>

                            </DialogBody>
                            <DialogFooter>
                                <Button type="button" variant="outline" onClick={closeModal}>Cancel</Button>
                                <Button type="submit">Save Reactant</Button>
                            </DialogFooter>
                        </form>
                    </DialogContent>
                </Dialog>
            </TooltipProvider>
        );
    },
);

ReactantModal.displayName = "ReactantModal";

export default ReactantModal;
