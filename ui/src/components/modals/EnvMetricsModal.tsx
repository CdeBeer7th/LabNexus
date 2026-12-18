// src/components/modals/EnvMetricsModal.tsx

import { useState } from "react";
import type { FormEvent, ChangeEvent } from "react";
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
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group";
import { Field, FieldLabel, FieldError } from "@/components/ui/field";
import { isValidPh } from "@/utils/validators";

interface EnvMetrics {
  temperature: string;
  temperatureUnit: string;
  ph: string;
}

interface EnvMetricsModalProps {
  isOpen: boolean;
  closeModal: () => void;
  onSave: (measurementKey: string, metrics: EnvMetrics) => void;
  measurementKey: string;
}

const EnvMetricsModal = ({
  isOpen,
  closeModal,
  onSave,
  measurementKey,
}: EnvMetricsModalProps) => {
  const [temperature, setTemperature] = useState("");
  const [temperatureUnit, setTemperatureUnit] = useState("°C");
  const [ph, setPh] = useState("");
  const [phError, setPhError] = useState<string | null>(null);

  const handleSubmit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (ph !== "" && !isValidPh(ph)) {
      setPhError("pH must be a number between 0 and 14.");
      return;
    }
    setPhError(null);
    onSave(measurementKey, { temperature, temperatureUnit, ph });
    closeModal();
  };

  return (
    <Dialog open={isOpen} onOpenChange={closeModal}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Environmental Metrics</DialogTitle>
          <DialogDescription>
            Set temperature and pH for the measurement.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <Field>
            <FieldLabel htmlFor="temperature">Temperature</FieldLabel>
            <InputGroup>
              <InputGroupInput
                id="temperature"
                type="number"
                value={temperature}
                onChange={(e: ChangeEvent<HTMLInputElement>) =>
                  setTemperature(e.target.value)
                }
                placeholder="Enter temperature"
              />
              <InputGroupAddon align="inline-end">
                <Select value={temperatureUnit} onValueChange={setTemperatureUnit}>
                  <SelectTrigger
                    id="temperatureUnit"
                    size="sm"
                    className="border-0 shadow-none bg-transparent"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="°C">°C</SelectItem>
                    <SelectItem value="°F">°F</SelectItem>
                    <SelectItem value="K">K</SelectItem>
                  </SelectContent>
                </Select>
              </InputGroupAddon>
            </InputGroup>
          </Field>

          <Field data-invalid={!!phError}>
            <FieldLabel htmlFor="ph">pH</FieldLabel>
            <Input
              id="ph"
              type="number"
              step="0.01"
              min="0"
              max="14"
              value={ph}
              onChange={(e: ChangeEvent<HTMLInputElement>) => {
                setPh(e.target.value);
                if (phError) setPhError(null);
              }}
              placeholder="Enter pH (0–14)"
              aria-invalid={!!phError}
            />
            <FieldError errors={phError ? [{ message: phError }] : undefined} />
          </Field>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeModal}>
              Close
            </Button>
            <Button type="submit">Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

export default EnvMetricsModal;
