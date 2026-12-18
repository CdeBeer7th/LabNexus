// src/components/modals/AddNewMeasurementModal.tsx

import { memo } from "react";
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
import { useModalForm } from "@/hooks/use-modal-form";
import UnitDefinitionEditor from "@/components/common/UnitDefinitionEditor";
import type { UnitDefinition } from "@/types/enzymeml";

export interface NewMeasurementFormData {
  name: string;
  temperature: string;
  temperatureUnit: string;
  temperatureUnitDef: UnitDefinition | null;
  ph: string;
}

interface AddNewMeasurementModalProps {
  modalid: string;
  isOpen: boolean;
  closeModal: () => void;
  onCreateMeasurement: (formData: NewMeasurementFormData) => void;
  defaultName?: string;
  sourceVersion?: "v1" | "v2";
}

function validateMeasurement(data: NewMeasurementFormData) {
  const errors: Record<string, string> = {};
  if (!data.name?.trim()) {
    errors.name = "Measurement name is required";
  }
  if (data.ph !== "" && (Number(data.ph) < 0 || Number(data.ph) > 14)) {
    errors.ph = "pH must be between 0 and 14";
  }
  return Object.keys(errors).length > 0 ? errors : null;
}

const AddNewMeasurementModal = memo(
  ({
    modalid,
    isOpen,
    closeModal,
    onCreateMeasurement,
    defaultName = "",
    sourceVersion,
  }: AddNewMeasurementModalProps) => {
    const emptyForm: NewMeasurementFormData = {
      name: defaultName,
      temperature: "",
      temperatureUnit: "K",
      temperatureUnitDef: null,
      ph: "",
    };

    const { formData, setFormData, errors, handleChange, handleSubmit, isV2 } =
      useModalForm<NewMeasurementFormData>({
        isOpen,
        emptyForm,
        sourceVersion,
        validate: validateMeasurement,
        onSubmit: (data) => {
          onCreateMeasurement(data);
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
        <DialogContent size="sm">
          <DialogHeader>
            <DialogTitle>New Measurement</DialogTitle>
            <DialogDescription>
              Create a new measurement. Environmental conditions are optional
              and can be edited later — species and their data are added
              afterwards from the measurement panel.
            </DialogDescription>
          </DialogHeader>

          <form
            id={modalid}
            onSubmit={handleSubmit}
            className="flex flex-col gap-4 py-2"
          >
            <FieldGroup>
              <Field data-invalid={!!errors.name}>
                <FieldLabel htmlFor="name">Measurement Name</FieldLabel>
                <Input
                  type="text"
                  id="name"
                  name="name"
                  value={formData.name}
                  onChange={handleChange}
                  placeholder="e.g. Titration 1"
                  aria-invalid={!!errors.name}
                  autoFocus
                  required
                />
                <FieldError
                  errors={errors.name ? [{ message: errors.name }] : undefined}
                />
              </Field>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <Field>
                  <FieldLabel htmlFor="temperature">
                    Temperature (optional)
                  </FieldLabel>
                  <Input
                    type="number"
                    id="temperature"
                    name="temperature"
                    value={formData.temperature}
                    onChange={handleChange}
                    placeholder="e.g. 37"
                  />
                </Field>

                <Field data-invalid={!!errors.ph}>
                  <FieldLabel htmlFor="ph">pH (optional)</FieldLabel>
                  <Input
                    type="number"
                    id="ph"
                    name="ph"
                    min="0"
                    max="14"
                    value={formData.ph}
                    onChange={handleChange}
                    placeholder="e.g. 7.4"
                    aria-invalid={!!errors.ph}
                  />
                  <FieldError
                    errors={errors.ph ? [{ message: errors.ph }] : undefined}
                  />
                </Field>
              </div>

              <Field>
                <FieldLabel>
                  Temperature Unit {isV2 ? "(EnzymeML V2 Unit Definition)" : "(V1)"}
                </FieldLabel>
                {isV2 ? (
                  <UnitDefinitionEditor
                    label=""
                    defaultKind="kelvin"
                    value={formData.temperatureUnitDef}
                    onChange={(ud: UnitDefinition) =>
                      setFormData((prev) => ({
                        ...prev,
                        temperatureUnitDef: ud,
                        temperatureUnit: ud?.name || "",
                      }))
                    }
                  />
                ) : (
                  <Select
                    value={formData.temperatureUnit}
                    onValueChange={(value) =>
                      setFormData((prev) => ({ ...prev, temperatureUnit: value }))
                    }
                  >
                    <SelectTrigger id="temperatureUnit" className="w-full">
                      <SelectValue placeholder="Select unit" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="C">°C</SelectItem>
                      <SelectItem value="K">K</SelectItem>
                    </SelectContent>
                  </Select>
                )}
                <FieldDescription>
                  Only used if a temperature is entered above.
                </FieldDescription>
              </Field>
            </FieldGroup>
          </form>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeModal}>
              Cancel
            </Button>
            <Button type="submit" form={modalid}>
              Create Measurement
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  },
);

export default AddNewMeasurementModal;
