import { memo, useMemo } from 'react';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Field,
  FieldGroup,
  FieldLabel,
  FieldError,
  FieldDescription,
} from '@/components/ui/field';
import {
  TooltipProvider,
} from '@/components/ui/tooltip';
import { useModalForm } from '@/hooks/use-modal-form';
import { isNonEmptyString } from '@/utils/validators';
import MetaSearchPanel from '@/components/common/MetaSearchPanel';
import type { MetaSearchResult } from '@/utils/metadata-search';
import type { StrendaSpeciesProvenance } from '@/types/strenda';
import { StrendaProvenanceSection } from '@/components/common/StrendaProvenanceSection';
import { buildSpeciesProvenance } from '@/utils/strenda';


import { InfoTooltip } from '@/components/common/InfoTooltip';
interface SmallMoleculeData {
  id?: string;
  name?: string;
  constant?: boolean;
  canonical_smiles?: string;
  inchi?: string;
  inchikey?: string;
  synonymous_names?: string[] | string;
  references?: string[] | string;
  vessel_id?: string;
  strenda?: StrendaSpeciesProvenance;
}

interface SmallMoleculeFormState {
  id: string;
  name: string;
  constant: boolean;
  canonical_smiles: string;
  inchi: string;
  inchikey: string;
  synonymous_names: string;
  references: string;
  vessel_id: string;
  // STRENDA provenance (LabNexus only, never exported).
  strenda_purity: string;
}

export interface SmallMoleculePayload {
  id: string;
  name: string;
  constant: boolean;
  canonical_smiles: string;
  inchi: string;
  inchikey: string;
  synonymous_names: string[];
  references: string[];
  vessel_id: string;
  strenda?: StrendaSpeciesProvenance;
}

interface SmallMoleculeModalProps {
  modalid?: string;
  isOpen: boolean;
  closeModal: () => void;
  onSave: (payload: SmallMoleculePayload) => void;
  initialData?: SmallMoleculeData | null;
  vessels?: [string, any][];
}

const emptyForm: SmallMoleculeFormState = {
  id: '',
  name: '',
  constant: false,
  canonical_smiles: '',
  inchi: '',
  inchikey: '',
  synonymous_names: '',
  references: '',
  vessel_id: '',
  strenda_purity: '',
};

const mapInitial = (data: SmallMoleculeData): SmallMoleculeFormState => ({
  id: data.id ?? '',
  name: data.name ?? '',
  constant: data.constant ?? false,
  canonical_smiles: data.canonical_smiles ?? '',
  inchi: data.inchi ?? '',
  inchikey: data.inchikey ?? '',
  synonymous_names: Array.isArray(data.synonymous_names)
    ? data.synonymous_names.join(', ')
    : (data.synonymous_names as string) ?? '',
  references: Array.isArray(data.references)
    ? data.references.join(', ')
    : (data.references as string) ?? '',
  vessel_id: data.vessel_id ?? '',
  strenda_purity: data.strenda?.purity ?? '',
});

const SmallMoleculeModal = memo(({
  isOpen,
  closeModal,
  onSave,
  initialData,
  vessels = [],
}: SmallMoleculeModalProps) => {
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
  } = useModalForm<SmallMoleculeFormState>({
    isOpen,
    initialData: formInitial,
    emptyForm,
    validate: (data) => {
      const errs: Record<string, string> = {};
      if (!isNonEmptyString(data.name)) errs.name = 'Name is required';
      if (vessels.length > 0 && !data.vessel_id) {
        errs.vessel_id = 'Vessel is required';
      }
      return Object.keys(errs).length ? errs : null;
    },
    onSubmit: ({ strenda_purity, ...data }) => {
      const payload: SmallMoleculePayload = {
        ...data,
        strenda: buildSpeciesProvenance({ purity: strenda_purity }),
        synonymous_names: data.synonymous_names
          ? data.synonymous_names.split(',').map((s) => s.trim()).filter(Boolean)
          : [],
        references: data.references
          ? data.references.split(',').map((s) => s.trim()).filter(Boolean)
          : [],
      };
      onSave(payload);
      closeModal();
    },
  });

  const title = initialData?.id ? 'Edit Small Molecule' : 'Add Small Molecule';

  const handleImportFromSearch = (result: MetaSearchResult) => {
    setFormData((prev) => {
      const mergedReferences = new Set(
        prev.references ? prev.references.split(',').map((s) => s.trim()).filter(Boolean) : [],
      );
      (result.fields.references ?? []).forEach((ref: string) => mergedReferences.add(ref));
      return {
        ...prev,
        name: prev.name || result.name,
        canonical_smiles: result.fields.canonical_smiles || prev.canonical_smiles,
        inchi: result.fields.inchi || prev.inchi,
        inchikey: result.fields.inchikey || prev.inchikey,
        references: Array.from(mergedReferences).join(', '),
      };
    });
  };

  return (
    <TooltipProvider>
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) closeModal(); }}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {initialData?.id
              ? 'Update the details of this small molecule.'
              : 'Fill in the details to add a new small molecule.'}
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
<DialogBody>
          <MetaSearchPanel
            targetType="SmallMolecule"
            onImport={handleImportFromSearch}
            importedFieldKeys={["canonical_smiles", "inchi", "inchikey", "references"]}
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
                placeholder="Enter small molecule name"
                aria-invalid={!!errors.name}
                required
              />
              <FieldError errors={errors.name ? [{ message: errors.name }] : undefined} />
              <FieldDescription>Common name for this molecule as it should appear in the document (e.g. &apos;ATP&apos;, &apos;NAD+&apos;).</FieldDescription>
            </Field>

            <Field className="rounded-md border p-3">
              <div className="flex items-center justify-between">
                <FieldLabel htmlFor="constant" className="flex items-center gap-1.5 font-medium">
                  Constant Concentration
                  <InfoTooltip content="When checked, this molecule's concentration is held fixed throughout the simulation (e.g. a solvent or co-factor in large excess)." />
                </FieldLabel>
                <Checkbox
                  id="constant"
                  checked={formData.constant}
                  onCheckedChange={(v) => handleCheckedChange('constant', v === true)}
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
                onValueChange={(value) =>
                  setFormData((prev) => ({ ...prev, vessel_id: value }))
                }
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
              <FieldError
                errors={errors.vessel_id ? [{ message: errors.vessel_id }] : undefined}
              />
              <FieldDescription>The reaction vessel this molecule is present in.</FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="canonical_smiles" className="flex items-center gap-1.5">
                Canonical SMILES
                <InfoTooltip content="Canonical SMILES (Simplified Molecular-Input Line-Entry System) is a line notation for describing the structure of a chemical. Canonical form ensures a single unique representation per molecule." />
              </FieldLabel>
              <Input
                type="text"
                id="canonical_smiles"
                name="canonical_smiles"
                value={formData.canonical_smiles}
                onChange={handleChange}
                placeholder="Enter Canonical SMILES"
              />
              <FieldDescription>Standard line notation encoding the molecular structure (e.g. &apos;C1CCCCC1&apos; for cyclohexane).</FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="inchi" className="flex items-center gap-1.5">
                InChI
                <InfoTooltip content="IUPAC International Chemical Identifier — a layered, machine-readable string encoding atomic connectivity, stereochemistry, and isotopes. More verbose than SMILES but unambiguous." />
              </FieldLabel>
              <Input
                type="text"
                id="inchi"
                name="inchi"
                value={formData.inchi}
                onChange={handleChange}
                placeholder="Enter InChI"
              />
              <FieldDescription>IUPAC standard identifier encoding atomic connectivity and stereochemistry (e.g. &apos;InChI=1S/...&apos;).</FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="inchikey" className="flex items-center gap-1.5">
                InChIKey
                <InfoTooltip content="A fixed-length 27-character hash of the InChI string, used for database lookups (e.g. PubChem, ChemSpider). Always derived from InChI — do not edit manually if InChI is set." />
              </FieldLabel>
              <Input
                type="text"
                id="inchikey"
                name="inchikey"
                value={formData.inchikey}
                onChange={handleChange}
                placeholder="Enter InChIKey"
              />
              <FieldDescription>27-character hash of the InChI, used for database lookups (e.g. GPRLSGONYQIRFK-MNYXATJNSA-N).</FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="synonymous_names">
                Synonymous Names
              </FieldLabel>
              <Input
                type="text"
                id="synonymous_names"
                name="synonymous_names"
                value={formData.synonymous_names}
                onChange={handleChange}
                placeholder="e.g. ATP, Adenosine triphosphate"
              />
              <FieldDescription>Comma-separated list of alternative names or trade names (e.g. &apos;Adenosine triphosphate, Atriphos&apos;).</FieldDescription>
            </Field>

            <Field>
              <FieldLabel htmlFor="references" className="flex items-center gap-1.5">
                References
                <InfoTooltip content="Comma-separated list of literature references or database identifiers linking this molecule to external resources." />
              </FieldLabel>
              <Input
                type="text"
                id="references"
                name="references"
                value={formData.references}
                onChange={handleChange}
                placeholder="e.g. pubmed:12345, doi:10.1000/xyz123"
              />
              <FieldDescription>Comma-separated database IDs or DOIs (e.g. &apos;pubmed:12345, doi:10.1000/xyz123, chebi:30616&apos;).</FieldDescription>
            </Field>

            <StrendaProvenanceSection subject="this molecule">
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
            <Button type="submit">Save Small Molecule</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    </TooltipProvider>
  );
});

export default SmallMoleculeModal;
