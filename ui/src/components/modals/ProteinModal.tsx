// src/components/modals/ProteinModal.tsx
// Single create/edit modal for Protein entities (v1 and v2), modeled on
// SmallMoleculeModal.tsx: initialData null/populated drives add-vs-edit,
// no measurement linking (that's the separate "Add Existing Species" flow).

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
import type { EnzymeMLVersion, Vessel } from "@/types/enzymeml";
import type { StrendaSpeciesProvenance } from "@/types/strenda";
import { StrendaProvenanceSection } from "@/components/common/StrendaProvenanceSection";
import { buildSpeciesProvenance } from "@/utils/strenda";


import { InfoTooltip } from "@/components/common/InfoTooltip";
interface ProteinData {
    id?: string;
    name?: string;
    constant?: boolean;
    vessel_id?: string;
    sequence?: string;
    ecnumber?: string;
    organism?: string;
    organism_tax_id?: string;
    references?: string[] | string;
    uniprotid?: string;
    molecular_mass?: number | null;
    reaction_role?: string;
    lightPathLength?: number | null;
    extinctionCoefficient?: number | null;
    strenda?: StrendaSpeciesProvenance;
}

interface ProteinFormState {
    id: string;
    name: string;
    constant: boolean;
    vessel_id: string;
    sequence: string;
    ecnumber: string;
    organism: string;
    organism_tax_id: string;
    references: string;
    uniprotid: string;
    molecular_mass: string;
    reaction_role: string;
    lightPathLength: string;
    extinctionCoefficient: string;
    // STRENDA provenance (LabNexus only, never exported); gene names are
    // edited as a comma-separated list.
    strenda_gene_names: string;
    strenda_preparation: string;
    strenda_purity: string;
}

export interface ProteinPayload {
    id: string;
    name: string;
    constant: boolean;
    vessel_id: string;
    sequence: string;
    ecnumber: string;
    organism: string;
    organism_tax_id: string;
    references: string[];
    uniprotid: string;
    molecular_mass: number | null;
    reaction_role: string;
    lightPathLength: number | null;
    extinctionCoefficient: number | null;
    strenda?: StrendaSpeciesProvenance;
}

interface ProteinModalProps {
    modalid?: string;
    isOpen: boolean;
    closeModal: () => void;
    onSave: (payload: ProteinPayload) => void;
    initialData?: ProteinData | null;
    vessels?: [string, Vessel][];
    sourceVersion?: EnzymeMLVersion;
}

const emptyForm: ProteinFormState = {
    id: "",
    name: "",
    constant: true,
    vessel_id: "",
    sequence: "",
    ecnumber: "",
    organism: "",
    organism_tax_id: "",
    references: "",
    uniprotid: "",
    molecular_mass: "",
    reaction_role: "",
    lightPathLength: "",
    extinctionCoefficient: "",
    strenda_gene_names: "",
    strenda_preparation: "",
    strenda_purity: "",
};

const mapInitial = (data: ProteinData): ProteinFormState => ({
    id: data.id ?? "",
    name: data.name ?? "",
    constant: data.constant ?? true,
    vessel_id: data.vessel_id ?? "",
    sequence: data.sequence ?? "",
    ecnumber: data.ecnumber ?? "",
    organism: data.organism ?? "",
    organism_tax_id: data.organism_tax_id ?? "",
    references: Array.isArray(data.references)
        ? data.references.join(", ")
        : (data.references as string) ?? "",
    uniprotid: data.uniprotid ?? "",
    molecular_mass: data.molecular_mass != null ? String(data.molecular_mass) : "",
    reaction_role: data.reaction_role ?? "",
    lightPathLength: data.lightPathLength != null ? String(data.lightPathLength) : "",
    extinctionCoefficient:
        data.extinctionCoefficient != null ? String(data.extinctionCoefficient) : "",
    strenda_gene_names: (data.strenda?.gene_names ?? []).join(", "),
    strenda_preparation: data.strenda?.preparation ?? "",
    strenda_purity: data.strenda?.purity ?? "",
});

const ProteinModal = memo(
    ({ isOpen, closeModal, onSave, initialData, vessels = [], sourceVersion }: ProteinModalProps) => {
        const isV1 = sourceVersion === "v1";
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
        } = useModalForm<ProteinFormState>({
            isOpen,
            initialData: formInitial,
            emptyForm,
            sourceVersion,
            validate: (data) => {
                const errs: Record<string, string> = {};
                if (!isNonEmptyString(data.name)) errs.name = "Name is required";
                if (vessels.length > 0 && !data.vessel_id) {
                    errs.vessel_id = "Vessel is required";
                }
                return Object.keys(errs).length ? errs : null;
            },
            onSubmit: ({ strenda_gene_names, strenda_preparation, strenda_purity, ...data }) => {
                const payload: ProteinPayload = {
                    ...data,
                    strenda: buildSpeciesProvenance({
                        gene_names: strenda_gene_names,
                        preparation: strenda_preparation,
                        purity: strenda_purity,
                    }),
                    references: data.references
                        ? data.references.split(",").map((s) => s.trim()).filter(Boolean)
                        : [],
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
            setFormData((prev) => {
                const mergedReferences = new Set(
                    prev.references ? prev.references.split(",").map((s) => s.trim()).filter(Boolean) : [],
                );
                (result.fields.references ?? []).forEach((ref: string) => mergedReferences.add(ref));
                return {
                    ...prev,
                    name: prev.name || result.name,
                    sequence: result.fields.sequence || prev.sequence,
                    ecnumber: result.fields.ecnumber || prev.ecnumber,
                    organism: result.fields.organism || prev.organism,
                    organism_tax_id: result.fields.organism_tax_id || prev.organism_tax_id,
                    uniprotid: result.source === "uniprot" ? result.id : prev.uniprotid,
                    strenda_gene_names: prev.strenda_gene_names || result.fields.gene_names || "",
                    references: Array.from(mergedReferences).join(", "),
                };
            });
        };

        const title = initialData?.id ? "Edit Protein" : "Add Protein";

        return (
            <TooltipProvider>
                <Dialog open={isOpen} onOpenChange={(open) => { if (!open) closeModal(); }}>
                    <DialogContent size="lg">
                        <DialogHeader>
                            <DialogTitle>{title}</DialogTitle>
                            <DialogDescription>
                                {initialData?.id
                                    ? "Update the details of this protein."
                                    : "Search an external database or fill in the details manually."}
                            </DialogDescription>
                        </DialogHeader>

                        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
<DialogBody>
                            <MetaSearchPanel
                                targetType="Protein"
                                onImport={handleImportFromSearch}
                                defaultOpen={!initialData}
                                importedFieldKeys={["sequence", "ecnumber", "gene_names", "organism", "organism_tax_id", "references"]}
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
                                        placeholder="Enter protein name"
                                        aria-invalid={!!errors.name}
                                        required
                                    />
                                    <FieldError errors={errors.name ? [{ message: errors.name }] : undefined} />
                                    <FieldDescription>Unique human-readable name for this protein.</FieldDescription>
                                </Field>

                                <Field className="rounded-md border p-3">
                                    <div className="flex items-center justify-between">
                                        <FieldLabel htmlFor="constant" className="flex items-center gap-1.5 font-medium">
                                            Constant
                                            <InfoTooltip content="When checked, this protein's concentration is treated as fixed throughout the simulation. Use for catalysts/enzymes at saturating concentrations." />
                                        </FieldLabel>
                                        <Checkbox
                                            id="constant"
                                            checked={formData.constant}
                                            onCheckedChange={(v) => handleCheckedChange("constant", v === true)}
                                        />
                                    </div>
                                    <FieldDescription>Enable for enzymes whose concentration does not change during the experiment.</FieldDescription>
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
                                    <FieldDescription>The vessel this protein is present in.</FieldDescription>
                                </Field>

                                <Field>
                                    <FieldLabel htmlFor="sequence">Sequence</FieldLabel>
                                    <Textarea
                                        id="sequence"
                                        name="sequence"
                                        value={formData.sequence}
                                        onChange={handleChange}
                                        placeholder="Enter protein sequence"
                                    />
                                    <FieldDescription>One-letter amino acid sequence.</FieldDescription>
                                </Field>

                                <Field>
                                    <FieldLabel htmlFor="ecnumber" className="flex items-center gap-1.5">
                                        EC Number
                                        <InfoTooltip content="Enzyme Commission number in the hierarchical format X.X.X.X (e.g. 1.1.1.1 for alcohol dehydrogenase)." />
                                    </FieldLabel>
                                    <Input
                                        type="text"
                                        id="ecnumber"
                                        name="ecnumber"
                                        value={formData.ecnumber}
                                        onChange={handleChange}
                                        placeholder="e.g. 1.1.1.1"
                                    />
                                    <FieldDescription>Enzyme Commission classification number.</FieldDescription>
                                </Field>

                                <Field>
                                    <FieldLabel htmlFor="organism">Organism</FieldLabel>
                                    <Input
                                        type="text"
                                        id="organism"
                                        name="organism"
                                        value={formData.organism}
                                        onChange={handleChange}
                                        placeholder="e.g. Homo sapiens"
                                    />
                                    <FieldDescription>Source organism of this protein.</FieldDescription>
                                </Field>

                                <Field>
                                    <FieldLabel htmlFor="organism_tax_id" className="flex items-center gap-1.5">
                                        NCBI Taxonomy ID
                                        <InfoTooltip content="Numeric identifier from the NCBI Taxonomy database (e.g. 9606 for Homo sapiens)." />
                                    </FieldLabel>
                                    <Input
                                        type="text"
                                        id="organism_tax_id"
                                        name="organism_tax_id"
                                        value={formData.organism_tax_id}
                                        onChange={handleChange}
                                        placeholder="e.g. 9606"
                                    />
                                    <FieldDescription>NCBI Taxonomy numeric ID for the source organism.</FieldDescription>
                                </Field>

                                <Field>
                                    <FieldLabel htmlFor="references" className="flex items-center gap-1.5">
                                        References
                                        <InfoTooltip content="Comma-separated list of literature references or database identifiers." />
                                    </FieldLabel>
                                    <Input
                                        type="text"
                                        id="references"
                                        name="references"
                                        value={formData.references}
                                        onChange={handleChange}
                                        placeholder="e.g. https://www.uniprot.org/uniprot/P00533, doi:10.1000/xyz123"
                                    />
                                    <FieldDescription>Comma-separated database IDs, DOIs, or URLs.</FieldDescription>
                                </Field>

                                {isV1 && (
                                    <>
                                        <Field>
                                            <FieldLabel htmlFor="uniprotid" className="flex items-center gap-1.5">
                                                UniProt ID
                                                <InfoTooltip content="Accession number from the UniProt database (e.g. P00533 for human EGFR)." />
                                            </FieldLabel>
                                            <Input
                                                type="text"
                                                id="uniprotid"
                                                name="uniprotid"
                                                value={formData.uniprotid}
                                                onChange={handleChange}
                                                placeholder="e.g. P00533"
                                            />
                                            <FieldDescription>UniProt accession number for this protein.</FieldDescription>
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
                                                    placeholder="e.g. 128.04"
                                                />
                                                <span className="self-center whitespace-nowrap">g / mol</span>
                                            </div>
                                            <FieldDescription>Molecular weight used for unit conversions.</FieldDescription>
                                        </Field>

                                        <Field>
                                            <FieldLabel htmlFor="reaction_role" className="flex items-center gap-1.5">
                                                Reaction Role
                                                <InfoTooltip content="Default role of this protein across reactions: Educt, Product, Modifier, or Solvent. Individual reactions can override it." />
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
                                    </>
                                )}

                                <StrendaProvenanceSection subject="this protein">
                                    <Field>
                                        <FieldLabel htmlFor="strenda_gene_names" className="flex items-center gap-1.5">
                                            Gene names
                                            <InfoTooltip content="Gene name(s) encoding this enzyme. Filled from UniProt when you import a UniProt entry; neither EnzymeML version has a gene-name field." />
                                        </FieldLabel>
                                        <Input
                                            type="text"
                                            id="strenda_gene_names"
                                            name="strenda_gene_names"
                                            value={formData.strenda_gene_names}
                                            onChange={handleChange}
                                            placeholder="e.g. ADH1, ADC"
                                        />
                                        <FieldDescription>Comma-separated.</FieldDescription>
                                    </Field>

                                    <Field>
                                        <FieldLabel htmlFor="strenda_preparation" className="flex items-center gap-1.5">
                                            Preparation and purification
                                            <InfoTooltip content="How the enzyme was obtained: expression system and construct (tags, mutations), purification steps, storage buffer and conditions." />
                                        </FieldLabel>
                                        <Textarea
                                            id="strenda_preparation"
                                            name="strenda_preparation"
                                            value={formData.strenda_preparation}
                                            onChange={handleChange}
                                            placeholder="e.g. Recombinant in E. coli BL21(DE3), N-terminal His6 tag; Ni-NTA then size exclusion; stored at −80 °C in 50 mM HEPES pH 7.5, 10 % glycerol"
                                            rows={3}
                                        />
                                    </Field>

                                    <Field>
                                        <FieldLabel htmlFor="strenda_purity" className="flex items-center gap-1.5">
                                            Purity
                                            <InfoTooltip content="Purity of the enzyme preparation and how it was determined." />
                                        </FieldLabel>
                                        <Input
                                            type="text"
                                            id="strenda_purity"
                                            name="strenda_purity"
                                            value={formData.strenda_purity}
                                            onChange={handleChange}
                                            placeholder="e.g. >95 % by SDS-PAGE"
                                        />
                                    </Field>
                                </StrendaProvenanceSection>
                            </FieldGroup>

                            </DialogBody>
                            <DialogFooter>
                                <Button type="button" variant="outline" onClick={closeModal}>Cancel</Button>
                                <Button type="submit">Save Protein</Button>
                            </DialogFooter>
                        </form>
                    </DialogContent>
                </Dialog>
            </TooltipProvider>
        );
    },
);

ProteinModal.displayName = "ProteinModal";

export default ProteinModal;
