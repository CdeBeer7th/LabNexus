// src/components/modals/AddNewVesselModal.tsx

import { memo } from 'react';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Field, FieldGroup, FieldLabel, FieldError, FieldDescription } from '@/components/ui/field';
import {
  TooltipProvider,
} from '@/components/ui/tooltip';
import { useModalForm } from '@/hooks/use-modal-form';
import UnitDefinitionEditor from '@/components/common/UnitDefinitionEditor';
import { InfoTooltip } from '@/components/common/InfoTooltip';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

export interface VesselData {
  id: string | number | null;
  name: string;
  volume: number;
  unit: string | import("@/types/enzymeml").UnitDefinition;
  unitDef?: import("@/types/enzymeml").UnitDefinition;
  constant: boolean;
  uri: string;
}

interface AddNewVesselModalProps {
  modalid: string;
  isOpen: boolean;
  closeModal: () => void;
  onSaveVessel: (formData: VesselData) => void;
  vesselData?: VesselData | null;
  sourceVersion?: "v1" | "v2";
}


// Simple validator for vessels (can be extended for V2 UnitDefinition rules later)
function validateVessel(data: VesselData, { isV2 }: { isV1: boolean; isV2: boolean }) {
  const errors: Record<string, string> = {};

  if (!data.name?.trim()) {
    errors.name = "Vessel name is required";
  }
  if (data.volume <= 0 || Number(data.volume) <= 0) {
    errors.volume = "Volume must be greater than 0";
  }
  // Example of V2-specific future validation hook
  if (isV2 && !data.unit) {
    errors.unit = "Unit is required for V2 documents";
  }

  return Object.keys(errors).length > 0 ? errors : null;
}

const AddNewVesselModal = memo(({
  modalid,
  isOpen,
  closeModal,
  onSaveVessel,
  vesselData,
  sourceVersion,
}: AddNewVesselModalProps) => {
  const emptyForm: VesselData = { id: null, name: '', volume: 1, unit: 'ml', unitDef: undefined, constant: true, uri: '' };

  const {
    formData,
    setFormData,
    errors,
    handleChange,
    handleCheckedChange,
    handleSubmit,
    isV2,
  } = useModalForm<VesselData>({
    isOpen,
    initialData: vesselData,
    emptyForm,
    sourceVersion,
    validate: validateVessel,
    onSubmit: (data) => {
      // `volume` comes from a number <Input>, whose onChange always delivers
      // a string (see useModalForm.handleChange) — cast back before it's
      // written into the document, or it gets persisted as a string.
      onSaveVessel({ ...data, volume: Number(data.volume) || 0 });
      closeModal();
    },
  });

  return (
    <TooltipProvider>
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) closeModal(); }}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Vessel Information</DialogTitle>
          <DialogDescription>
            Add or edit the details for a vessel used in this experiment.
          </DialogDescription>
        </DialogHeader>

        <form id={modalid} onSubmit={handleSubmit} className="flex flex-col gap-4 py-2">
          <FieldGroup>
            <Field data-invalid={!!errors.name}>
              <FieldLabel htmlFor="name">Vessel Name</FieldLabel>
              <Input
                type="text"
                id="name"
                name="name"
                value={formData.name}
                onChange={handleChange}
                placeholder="Enter vessel name"
                aria-invalid={!!errors.name}
                required
              />
              <FieldDescription>A unique, human-readable label for this reaction vessel (e.g. 'Reaction tube A', 'Well plate B2').</FieldDescription>
              <FieldError errors={errors.name ? [{ message: errors.name }] : undefined} />
            </Field>

            <Field data-invalid={!!errors.volume}>
              <FieldLabel htmlFor="volume">Volume</FieldLabel>
              <Input
                type="number"
                id="volume"
                name="volume"
                value={formData.volume}
                onChange={handleChange}
                aria-invalid={!!errors.volume}
                required
              />
              <FieldDescription>Total volume of the vessel in the selected unit. Must be greater than 0.</FieldDescription>
              <FieldError errors={errors.volume ? [{ message: errors.volume }] : undefined} />
            </Field>

            <Field>
              <FieldLabel>Unit {isV2 ? "(EnzymeML V2 Unit Definition)" : "(V1)"}</FieldLabel>
              {isV2 ? (
                <UnitDefinitionEditor
                  label=""
                  defaultKind="litre"
                  // V2Vessel only stores `.unit` (the UnitDefinition itself) — there's
                  // no separate `.unitDef` on the document, so an existing vessel's
                  // unit only ever arrives via `formData.unit`. Fall back to it or
                  // editing an existing vessel would always show a blank editor.
                  value={formData.unitDef ?? (typeof formData.unit === "object" ? formData.unit : null)}
                  onChange={(ud) => {
                    setFormData((prev) => ({
                      ...prev,
                      unitDef: ud,
                      unit: ud,  // for V2 handler: pass full UnitDefinition as .unit
                    }));
                  }}
                />
              ) : (
                <Select
                  value={
                    typeof formData.unit === "string"
                      ? formData.unit
                      : (formData.unit?.name ?? "")
                  }
                  onValueChange={(value) =>
                    setFormData((prev) => ({ ...prev, unit: value }))
                  }
                >
                  <SelectTrigger id="unit" className="w-full">
                    <SelectValue placeholder="Select unit" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ml">ml</SelectItem>
                    <SelectItem value="L">L</SelectItem>
                    <SelectItem value="µl">µl</SelectItem>
                    <SelectItem value="µL">µL</SelectItem>
                  </SelectContent>
                </Select>
              )}
              <FieldDescription>
                {isV2
                  ? "V2 documents support full UnitDefinition with base units for standards compliance."
                  : "Legacy V1 simple unit string."}
              </FieldDescription>
            </Field>

            <Field orientation="horizontal">
              <FieldLabel htmlFor="constant" className="font-medium">
                Constant Volume{" "}
                <InfoTooltip content="When checked, the vessel volume is treated as fixed throughout the simulation. Uncheck for fed-batch or variable-volume setups." />
              </FieldLabel>
              <Checkbox
                id="constant"
                checked={formData.constant}
                onCheckedChange={(v) => handleCheckedChange("constant", v === true)}
              />
            </Field>

            <Field>
              <FieldLabel htmlFor="uri">URI (optional)</FieldLabel>
              <Input
                type="url"
                id="uri"
                name="uri"
                value={formData.uri}
                onChange={handleChange}
                placeholder="https://..."
              />
              <FieldDescription>Optional link to an external resource describing this vessel type (e.g. a manufacturer page or labware registry entry).</FieldDescription>
            </Field>
          </FieldGroup>
        </form>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={closeModal}>Close</Button>
          <Button type="submit" form={modalid}>Save Vessel</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
    </TooltipProvider>
  );
});

export default AddNewVesselModal;
