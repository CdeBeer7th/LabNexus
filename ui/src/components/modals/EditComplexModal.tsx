// src/components/modals/EditComplexModal.tsx

import { memo, useMemo, useState } from "react";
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
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Field, FieldGroup, FieldLabel, FieldError, FieldDescription } from "@/components/ui/field";
import { TooltipProvider } from "@/components/ui/tooltip";
import { useModalForm } from "@/hooks/use-modal-form";
import type { Complex, Vessel, Protein, Reactant, EnzymeMLVersion } from "@/types/enzymeml";


import { InfoTooltip } from "@/components/common/InfoTooltip";
export type ComplexFormData = {
  id?: string;
  name: string;
  constant: boolean;
  participants: string[];
  stoichiometry: Record<string, number>;
  /** V1 / internal-format only */
  init_conc: string;
  /** V1 / internal-format only */
  unit: string;
  vessel_id: string;
};

type EditComplexModalProps = {
  isOpen: boolean;
  modalid?: string;
  complexData: Complex | null;
  vessels: [string, Vessel][];
  onEditComplex: (data: ComplexFormData) => void;
  allSpecies: Record<string, Protein | Reactant | Complex>;
  closeModal: () => void;
  sourceVersion?: EnzymeMLVersion;
};

const EditComplexModal = memo(
  ({
    isOpen,
    complexData,
    vessels,
    onEditComplex,
    allSpecies,
    closeModal,
    sourceVersion,
  }: EditComplexModalProps) => {
    const emptyForm: ComplexFormData = {
      name: "",
      constant: false,
      participants: [],
      stoichiometry: {},
      init_conc: "",
      unit: "",
      vessel_id: "",
    };

    const {
      formData,
      setFormData,
      errors,
      isV1,
      handleChange,
      handleSubmit,
    } = useModalForm<ComplexFormData>({
      isOpen,
      initialData: complexData as unknown as ComplexFormData | null,
      emptyForm,
      sourceVersion,
      validate: (data) => {
        const errs: Record<string, string> = {};
        if (!data.name?.trim()) errs.name = "Name is required";
        if (!data.vessel_id) errs.vessel_id = "Vessel is required";
        if (data.participants.length === 0) errs.participants = "At least one participant is required";
        return Object.keys(errs).length > 0 ? errs : null;
      },
      onSubmit: (data) => {
        onEditComplex(data);
        closeModal();
      },
    });

    // Filters the participant picker's option list — species that already
    // match a selected participant stay visible even when filtered out, so
    // the Select's current value never goes blank.
    const [participantFilter, setParticipantFilter] = useState("");
    const filteredSpeciesEntries = useMemo(() => {
      const term = participantFilter.trim().toLowerCase();
      if (!term) return Object.entries(allSpecies);
      return Object.entries(allSpecies).filter(
        ([id, data]) => id.toLowerCase().includes(term) || (data.name ?? "").toLowerCase().includes(term),
      );
    }, [allSpecies, participantFilter]);

    const optionsFor = (selectedId: string) => {
      if (!selectedId || filteredSpeciesEntries.some(([id]) => id === selectedId)) {
        return filteredSpeciesEntries;
      }
      const selectedEntry = Object.entries(allSpecies).find(([id]) => id === selectedId);
      return selectedEntry ? [selectedEntry, ...filteredSpeciesEntries] : filteredSpeciesEntries;
    };

    // Custom participant management (uses setFormData from the hook)
    const handleComponentChange = (index: number, value: string) => {
      setFormData((prev) => {
        const newComponents = [...prev.participants];
        newComponents[index] = value;
        const newName = newComponents
          .map((component) => allSpecies[component]?.name)
          .filter(Boolean)
          .join("·");
        return { ...prev, participants: newComponents, name: newName };
      });
    };

    const addComponent = () => {
      setFormData((prev) => ({
        ...prev,
        participants: [...prev.participants, ""],
      }));
    };

    const removeComponent = (index: number) => {
      setFormData((prev) => ({
        ...prev,
        participants: prev.participants.filter((_, i) => i !== index),
      }));
    };

    return (
      <TooltipProvider>
      <Dialog open={isOpen} onOpenChange={closeModal}>
        <DialogContent size="md">
          <DialogHeader>
            <DialogTitle>Complex {formData.id}</DialogTitle>
            <DialogDescription>
              Edit the complex composition and properties.
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <FieldGroup>
              <Field data-invalid={!!errors.name}>
                <FieldLabel htmlFor="name">Name</FieldLabel>
                <Input
                  type="text"
                  id="name"
                  name="name"
                  value={formData.name}
                  onChange={handleChange}
                  aria-invalid={!!errors.name}
                  required
                />
                <FieldDescription>Auto-generated from participant names joined with '·'. You can override it manually.</FieldDescription>
                <FieldError errors={errors.name ? [{ message: errors.name }] : undefined} />
              </Field>

              <Field orientation="horizontal">
                <FieldLabel className="flex items-center gap-1">
                  Constant{" "}
                  <InfoTooltip content="When checked, this complex's concentration is held fixed and does not change during simulation." />
                </FieldLabel>
                <Checkbox
                  checked={formData.constant}
                  onCheckedChange={(v) => setFormData((prev) => ({ ...prev, constant: v === true }))}
                />
                <span className="text-sm text-muted-foreground ml-2">
                  Concentration does not change during experiment
                </span>
                <FieldDescription>Mark as constant if this complex acts as a scaffold or is not consumed.</FieldDescription>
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
                        {vesselData.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <FieldDescription>The reaction vessel in which this complex is present.</FieldDescription>
                <FieldError errors={errors.vessel_id ? [{ message: errors.vessel_id }] : undefined} />
              </Field>

              {isV1 && (
                <>
                  <Field>
                    <FieldLabel htmlFor="init_conc">Initial Concentration (V1)</FieldLabel>
                    <Input
                      type="number"
                      id="init_conc"
                      name="init_conc"
                      value={formData.init_conc}
                      onChange={handleChange}
                    />
                    <FieldDescription>Starting concentration used in simulation (V1 documents only).</FieldDescription>
                  </Field>

                  <Field>
                    <FieldLabel htmlFor="unit">Concentration Unit (V1)</FieldLabel>
                    <Select
                      value={formData.unit}
                      onValueChange={(value) => setFormData((prev) => ({ ...prev, unit: value }))}
                    >
                      <SelectTrigger id="unit">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="mg / ml">mg/ml</SelectItem>
                        <SelectItem value="µg / µl">µg/µl</SelectItem>
                        <SelectItem value="ng / nL">ng/nL</SelectItem>
                        <SelectItem value="mole / l">mole/l (M)</SelectItem>
                        <SelectItem value="mmole / l">mmole/l (mM)</SelectItem>
                      </SelectContent>
                    </Select>
                    <FieldDescription>Unit for the initial concentration above.</FieldDescription>
                  </Field>
                </>
              )}
            </FieldGroup>

            <Field data-invalid={!!errors.participants} className="flex flex-col gap-2">
              <FieldLabel className="flex items-center gap-1">
                Participants{" "}
                <InfoTooltip content="Each participant is a species that non-covalently assembles into this complex. Order does not matter." />
              </FieldLabel>
              <FieldDescription>Select all species (proteins, reactants) that form this complex. The name is auto-generated from their names.</FieldDescription>
              {Object.keys(allSpecies).length > 5 && (
                <Input
                  type="text"
                  value={participantFilter}
                  onChange={(e) => setParticipantFilter(e.target.value)}
                  placeholder="Filter species by name or ID..."
                  className="max-w-xs"
                />
              )}
              {formData.participants.map((component, index) => (
                <div key={index} className="flex gap-2">
                  <Select
                    value={allSpecies[component]?.id || ""}
                    onValueChange={(value) => handleComponentChange(index, value)}
                    required
                  >
                    <SelectTrigger id={`participant-${index}`} className="flex-1">
                      <SelectValue placeholder="Select species" />
                    </SelectTrigger>
                    <SelectContent>
                      {optionsFor(component).map(([speciesid, speciesData]) => (
                        <SelectItem key={speciesid} value={speciesid}>
                          {`${speciesData.name}  (ID: ${speciesid})`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Button
                    type="button"
                    variant="destructive"
                    size="sm"
                    onClick={() => removeComponent(index)}
                  >
                    Remove
                  </Button>
                </div>
              ))}
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={addComponent}
                className="w-fit"
              >
                Add Component
              </Button>
              <FieldError
                errors={
                  errors.participants
                    ? [{ message: errors.participants }]
                    : undefined
                }
              />
            </Field>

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

EditComplexModal.displayName = "EditComplexModal";

export default EditComplexModal;
