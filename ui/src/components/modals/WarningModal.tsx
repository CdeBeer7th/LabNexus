import { memo, useState, useEffect } from "react";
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
import {
  InputGroup,
  InputGroupInput,
  InputGroupAddon,
  InputGroupText,
} from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Field,
  FieldLabel,
  FieldError,
  FieldDescription,
} from "@/components/ui/field";

interface OptionChoice {
  value: string;
  label: string;
}

interface WarningOption {
  id: string;
  label: string;
  type: "select" | "checkbox" | "numeric";
  defaultValue?: string | boolean | number;
  required?: boolean;
  conditional?: string;
  choices?: OptionChoice[];
  description?: string;
  min?: number;
  max?: number;
  placeholder?: string;
  unit?: string;
}

interface ConfirmPayload {
  selectedOptions: Record<string, string | boolean | number>;
  applyToAll: boolean;
  additionalParams: Record<string, string | number>;
  tempData: Record<string, unknown>;
  options: WarningOption[];
}

interface WarningModalProps {
  closeModal: () => void;
  message?: string[];
  title: string;
  isOpen: boolean;
  modalid?: string;
  options?: WarningOption[];
  onConfirm?: ((payload: ConfirmPayload) => void) | null;
  confirmLabel?: string;
  showReview?: boolean;
  applyToAllOption?: boolean;
  tempData?: Record<string, unknown>;
}

const WarningModal = memo(({
  closeModal,
  message = [],
  title,
  isOpen,
  modalid: _modalid,
  options = [],
  onConfirm = null,
  confirmLabel,
  showReview = false,
  applyToAllOption = false,
  tempData = {},
}: WarningModalProps) => {
  const [selectedOptions, setSelectedOptions] = useState<Record<string, string | boolean | number>>({});
  const [applyToAll, setApplyToAll] = useState(false);
  const [reviewMode, setReviewMode] = useState(false);
  const [validationErrors, setValidationErrors] = useState<Record<string, string | null>>({});

  // Reset state when the modal opens with new options
  useEffect(() => {
    if (isOpen) {
      const initialValues: Record<string, string | boolean | number> = {};
      options.forEach((option) => {
        if (option.defaultValue !== undefined) {
          initialValues[option.id] = option.defaultValue;
        }
      });
      setSelectedOptions(initialValues);
      setApplyToAll(false);
      setReviewMode(false);
      setValidationErrors({});
    }
  }, [isOpen, options]);

  const handleOptionChange = (optionId: string, value: string | boolean | number) => {
    setSelectedOptions((prev) => ({
      ...prev,
      [optionId]: value,
    }));

    // Clear validation errors when field changes
    if (validationErrors[optionId]) {
      setValidationErrors((prev) => ({
        ...prev,
        [optionId]: null,
      }));
    }
  };

  const validateOptions = () => {
    const errors: Record<string, string> = {};
    let isValid = true;

    options.forEach((option) => {
      // Skip validation for options that are conditionally hidden
      if (option.conditional && !selectedOptions[option.conditional]) {
        return;
      }

      // Validate required fields
      if (
        option.required &&
        (selectedOptions[option.id] === undefined ||
          selectedOptions[option.id] === null ||
          selectedOptions[option.id] === "")
      ) {
        errors[option.id] = "This field is required";
        isValid = false;
      }

      // Validate numeric fields
      if (
        option.type === "numeric" &&
        selectedOptions[option.id] !== undefined &&
        selectedOptions[option.id] !== "" &&
        selectedOptions[option.id] !== null
      ) {
        const value = parseFloat(String(selectedOptions[option.id]));
        if (isNaN(value)) {
          errors[option.id] = "Must be a valid number";
          isValid = false;
        } else if (option.min !== undefined && value < option.min) {
          errors[option.id] = `Value must be at least ${option.min}`;
          isValid = false;
        } else if (option.max !== undefined && value > option.max) {
          errors[option.id] = `Value must be at most ${option.max}`;
          isValid = false;
        }
      }
    });

    setValidationErrors(errors);
    return isValid;
  };

  const handleConfirm = () => {
    // Move to review mode when applicable
    if (showReview && !reviewMode) {
      // Validate before showing review
      if (validateOptions()) {
        setReviewMode(true);
      }
      return;
    }

    // Validation already happened when moving to review mode
    if (onConfirm) {
      // For Beer-Lambert conversions, store the parameters in the species
      const params: Record<string, string | number> = {};
      if (selectedOptions.molarExtinctionCoefficient) {
        params.molarExtinctionCoefficient = selectedOptions.molarExtinctionCoefficient as string | number;
      }
      if (selectedOptions.lightPathLength) {
        params.lightPathLength = selectedOptions.lightPathLength as string | number;
      }

      if (selectedOptions.molecular_mass) {
        params.molecular_mass = parseFloat(String(selectedOptions.molecular_mass));
      }

      console.log({
        selectedOptions,
        applyToAll,
        additionalParams: params,
        tempData,
        options,
      });

      onConfirm({
        selectedOptions,
        applyToAll,
        additionalParams: params,
        tempData,
        options,
      });
    }

    setSelectedOptions({});
    setApplyToAll(false);
    setReviewMode(false);
    setValidationErrors({});
    closeModal();
  };

  const handleCancel = () => {
    // Reset state on cancel
    setSelectedOptions({});
    setApplyToAll(false);
    setReviewMode(false);
    setValidationErrors({});
    closeModal();
  };

  const renderMessageContent = () => (
    <div className="flex flex-col gap-4">
      {message.map((value, index) => (
        <div key={index} className="mb-2">
          <p
            className={
              value.startsWith("Error:")
                ? "text-destructive"
                : value.startsWith("Warning:")
                ? "text-amber-500"
                : "text-foreground"
            }
          >
            {value}
          </p>
        </div>
      ))}
    </div>
  );

  const renderBeerLambertFields = (massToVol: boolean) => {
    if (massToVol) {
      return (
        <div className="rounded-lg border bg-background mt-4 mb-2 outline-8 p-2 ">
          <div className="p-4">
            <h3 className="font-medium mb-2">Spectrophotometric Data Conversion</h3>
            <p className="text-sm text-muted-foreground mb-4">
              Convert all absorbance time-series for this species to Molar. All species
              with pre-existing concentration data for this species will be converted to
              Molar for current or all measurements.
            </p>
            <p className="text-sm text-muted-foreground mb-4">
              These parameters are required to convert absorbance values to
              concentration. Try one of the supported databases with the search
              functions to automatically populate these fields.
            </p>

            {/* Molecular Mass */}
            <Field className="mb-4">
              <FieldLabel htmlFor="molecular-mass">Molecular Mass</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id="molecular-mass"
                  type="number"
                  required
                  value={String(selectedOptions.molecular_mass || "")}
                  onChange={(e) => {
                    handleOptionChange("molecular_mass", e.target.value);
                  }}
                  placeholder="e.g., 128.04"
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupText>g / mol</InputGroupText>
                </InputGroupAddon>
              </InputGroup>
            </Field>

            {/* Molar Extinction Coefficient input */}
            <Field className="mb-4">
              <FieldLabel htmlFor="extinction-coefficient">
                Molar Extinction Coefficient (ε)
              </FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id="extinction-coefficient"
                  type="number"
                  value={String(selectedOptions.extinctionCoefficient || "")}
                  onChange={(e) => {
                    handleOptionChange("extinctionCoefficient", e.target.value);
                  }}
                  placeholder="e.g., 62000"
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupText>L/(mol·cm)</InputGroupText>
                </InputGroupAddon>
              </InputGroup>
            </Field>

            {/* Path Length input */}
            <Field>
              <FieldLabel htmlFor="light-path-length">Light Path Length</FieldLabel>
              <InputGroup>
                <InputGroupInput
                  id="light-path-length"
                  type="number"
                  value={String(selectedOptions.lightPathLength || "")}
                  onChange={(e) => handleOptionChange("lightPathLength", e.target.value)}
                  placeholder="e.g., 1.0"
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupText>cm</InputGroupText>
                </InputGroupAddon>
              </InputGroup>
            </Field>
          </div>
        </div>
      );
    }

    return (
      <div className="rounded-lg border bg-background mt-4 mb-2 outline-8 p-2 ">
        <div className="p-4">
          <h3 className="font-medium mb-2">Spectrophotometric Data Conversion</h3>
          <p className="text-sm text-muted-foreground mb-4">
            Convert all absorbance time-series for this species to Molar. All species
            with pre-existing concentration data for this species will be converted to
            Molar for current or all measurements.
          </p>
          <p className="text-sm text-muted-foreground mb-4">
            These parameters are required to convert absorbance values to concentration.
            Try one of the supported databases with the search functions to
            automatically populate these fields.
          </p>

          {/* Molar Extinction Coefficient input */}
          <Field className="mb-4">
            <FieldLabel htmlFor="extinction-coefficient-2">
              Molar Extinction Coefficient (ε)
            </FieldLabel>
            <InputGroup>
              <InputGroupInput
                id="extinction-coefficient-2"
                type="number"
                value={String(selectedOptions.extinctionCoefficient || "")}
                onChange={(e) => {
                  handleOptionChange("extinctionCoefficient", e.target.value);
                }}
                placeholder="e.g., 62000"
              />
              <InputGroupAddon align="inline-end">
                <InputGroupText>L/(mol·cm)</InputGroupText>
              </InputGroupAddon>
            </InputGroup>
          </Field>

          {/* Path Length input */}
          <Field>
            <FieldLabel htmlFor="light-path-length-2">Light Path Length</FieldLabel>
            <InputGroup>
              <InputGroupInput
                id="light-path-length-2"
                type="number"
                value={String(selectedOptions.lightPathLength || "")}
                onChange={(e) => handleOptionChange("lightPathLength", e.target.value)}
                placeholder="e.g., 1.0"
              />
              <InputGroupAddon align="inline-end">
                <InputGroupText>cm</InputGroupText>
              </InputGroupAddon>
            </InputGroup>
          </Field>
        </div>
      </div>
    );
  };

  const renderOptions = () => (
    <div className="flex flex-col gap-6 mt-4 bg-muted/50 p-4 rounded-lg">
      {options.map((option) => {
        // Skip rendering if this option is conditional on another option
        if (option.conditional && !selectedOptions[option.conditional]) {
          return null;
        }

        return (
          <Field key={option.id} data-invalid={!!validationErrors[option.id]}>
            {option.type !== "checkbox" && (
              <FieldLabel htmlFor={option.id}>
                {option.label}
                {option.required && <span className="text-destructive ml-1">*</span>}
              </FieldLabel>
            )}

            {option.type === "select" && (
              <>
                <Select
                  value={String(selectedOptions[option.id] || "")}
                  onValueChange={(value) => handleOptionChange(option.id, value)}
                >
                  <SelectTrigger
                    id={option.id}
                    aria-invalid={!!validationErrors[option.id]}
                    className="w-full"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {option.choices?.map((choice) => (
                      <SelectItem key={choice.value} value={choice.value}>
                        {choice.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                {/* Render Beer-Lambert fields if this is the concentrationUnitHandling option
              and "convertAllSpeciesToMolarConcentration" is selected */}
                {option.id === "concentrationUnitHandling" &&
                  selectedOptions[option.id] ===
                    "convertAllSpeciesToMolarConcentration" &&
                  renderBeerLambertFields(false)}
                {option.id === "concentrationUnitHandling" &&
                  selectedOptions[option.id] ===
                    "convertAllSpeciesToMolarConcentrationWithMolMass" &&
                  renderBeerLambertFields(true)}
              </>
            )}

            {option.type === "checkbox" && (
              <div className="flex items-center ml-1 gap-2">
                <Checkbox
                  id={option.id}
                  checked={Boolean(selectedOptions[option.id]) || false}
                  onCheckedChange={(v) => handleOptionChange(option.id, v === true)}
                />
                <FieldLabel htmlFor={option.id} className="font-normal">
                  {option.label}
                  {option.required && <span className="text-destructive ml-1">*</span>}
                </FieldLabel>
                <p className="text-sm mt-1">{option.description}</p>
              </div>
            )}

            {option.type === "numeric" && (
              <InputGroup>
                <InputGroupInput
                  id={option.id}
                  type="number"
                  aria-invalid={!!validationErrors[option.id]}
                  required={option.required}
                  value={String(selectedOptions[option.id] || "")}
                  step="any"
                  min={option.min}
                  max={option.max}
                  onChange={(e) => handleOptionChange(option.id, e.target.value)}
                  placeholder={option.placeholder || "Enter a number"}
                />
                {option.unit && (
                  <InputGroupAddon align="inline-end">
                    <InputGroupText>{option.unit}</InputGroupText>
                  </InputGroupAddon>
                )}
              </InputGroup>
            )}

            {option.description && option.type !== "checkbox" && (
              <FieldDescription>{option.description}</FieldDescription>
            )}

            <FieldError
              errors={
                validationErrors[option.id]
                  ? [{ message: validationErrors[option.id]! }]
                  : undefined
              }
            />
          </Field>
        );
      })}
      {applyToAllOption && (
        <div className="flex flex-col gap-1.5 mt-4 border-t pt-4 border-border">
          <label className="flex items-center gap-2 cursor-pointer">
            <Checkbox
              checked={applyToAll}
              onCheckedChange={(v) => setApplyToAll(v === true)}
            />
            <span className="text-sm ml-2">
              Apply unit changes changes to all measurements (exludes data assignment)
            </span>
          </label>
        </div>
      )}
    </div>
  );

  const renderReview = () => (
    <div className="mt-4 flex flex-col gap-4 bg-muted/50 p-4 rounded-lg">
      <h3 className="font-semibold">Review Changes</h3>

      {options.map((option) => {
        // Skip conditional options that aren't shown
        if (option.conditional && !selectedOptions[option.conditional]) {
          return null;
        }

        // Skip options with no value set
        if (selectedOptions[option.id] === undefined) {
          return null;
        }

        let displayValue: string = String(selectedOptions[option.id]);

        if (option.type === "select") {
          const choice = option.choices?.find((c) => c.value === displayValue);
          displayValue = choice ? choice.label : displayValue;
        } else if (option.type === "checkbox") {
          displayValue = selectedOptions[option.id] ? "Yes" : "No";
        } else if (option.type === "numeric") {
          // Add unit if provided
          displayValue = option.unit ? `${displayValue} ${option.unit}` : displayValue;
        }

        return (
          <div key={option.id} className="flex justify-between items-center">
            <span>{option.label}:</span>
            <span className="font-medium">{displayValue}</span>
          </div>
        );
      })}

      {applyToAllOption && (
        <div className="flex justify-between items-center border-t pt-2 mt-2 border-border">
          <span>Apply to all measurements:</span>
          <span className="font-medium">{applyToAll ? "Yes" : "No"}</span>
        </div>
      )}
    </div>
  );

  return (
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) handleCancel(); }}>
      <DialogContent size="lg">
        <DialogHeader>
          <DialogTitle>{reviewMode ? `Review: ${title}` : title}</DialogTitle>
          <DialogDescription>
            {reviewMode
              ? "Review the changes below before confirming."
              : message.length > 0
              ? message[0]
              : title}
          </DialogDescription>
        </DialogHeader>

        <DialogBody>
          {renderMessageContent()}

          {options.length > 0 && !reviewMode && renderOptions()}
          {reviewMode && renderReview()}
        </DialogBody>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={handleCancel}>
            {onConfirm ? "Cancel" : "Close"}
          </Button>

          {onConfirm && (
            <Button onClick={handleConfirm}>
              {reviewMode
                ? "Confirm Changes"
                : showReview
                ? "Review Changes"
                : (confirmLabel ?? "Apply")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
});

export default WarningModal;
