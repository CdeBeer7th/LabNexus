import { useState, useEffect, useCallback, useRef } from "react";
import type { EnzymeMLVersion } from "@/types/enzymeml";

export interface UseModalFormOptions<T extends Record<string, any>> {
  isOpen: boolean;
  initialData?: T | null;
  emptyForm: T;
  sourceVersion?: EnzymeMLVersion;
  /**
   * Optional validation function.
   * Return an object of field -> error message for invalid fields.
   * Return null or {} for valid.
   */
  validate?: (data: T, context: { isV1: boolean; isV2: boolean }) => Record<string, string> | null;
  onSubmit: (data: T) => void | Promise<void>;
}

export interface UseModalFormReturn<T extends Record<string, any>> {
  formData: T;
  setFormData: React.Dispatch<React.SetStateAction<T>>;
  errors: Record<string, string>;
  isV1: boolean;
  isV2: boolean;
  handleChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => void;
  handleCheckedChange: (name: keyof T, checked: boolean) => void;
  handleSubmit: (e: React.FormEvent<HTMLFormElement>) => void;
  resetForm: () => void;
  clearErrors: () => void;
}

/**
 * Centralized hook for modal forms in the LabNexus canvas.
 *
 * Handles:
 * - Reliable prefill when modal opens (better than the common isOpen !== prevIsOpen hack)
 * - V1 / V2 awareness
 * - Simple validation with visual errors (works great with shadcn/ui Field + FieldError)
 * - Consistent change handlers
 */
export function useModalForm<T extends Record<string, any>>({
  isOpen,
  initialData,
  emptyForm,
  sourceVersion,
  validate,
  onSubmit,
}: UseModalFormOptions<T>): UseModalFormReturn<T> {
  const [formData, setFormData] = useState<T>(emptyForm);
  const [errors, setErrors] = useState<Record<string, string>>({});

  // Ref used by stable change handlers so they don't depend on the errors object
  const errorsRef = useRef(errors);
  errorsRef.current = errors;

  const isV1 = sourceVersion === "v1";
  const isV2 = !isV1;

  // Use a ref to track whether we've already initialized when the modal opened.
  // This avoids the common performance problem of the effect depending on
  // `initialData`/`emptyForm` (which are new objects on every parent render)
  // and the `prevIsOpen` state hack.
  const hasInitializedRef = useRef(false);

  // Robust prefill on open (only runs the expensive setState when the modal
  // transitions from closed → open).
  useEffect(() => {
    if (isOpen) {
      if (!hasInitializedRef.current) {
        const dataToUse = initialData ?? emptyForm;
        setFormData(dataToUse);
        setErrors({});
        hasInitializedRef.current = true;
      }
    } else {
      hasInitializedRef.current = false;
    }
  }, [isOpen]); // Intentionally minimal dependency array for performance

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => {
      const { name, value, type } = e.target;
      const newValue = type === "checkbox" ? (e.target as HTMLInputElement).checked : value;

      setFormData((prev) => ({
        ...prev,
        [name]: newValue,
      }));

      // Clear error for this field on change (good UX) using ref to avoid dep
      if (errorsRef.current[name]) {
        setErrors((prev) => {
          if (!prev[name]) return prev;
          const next = { ...prev };
          delete next[name];
          return next;
        });
      }
    },
    [] // No dependencies → extremely stable
  );

  const handleCheckedChange = useCallback((name: keyof T, checked: boolean) => {
    setFormData((prev) => ({
      ...prev,
      [name]: checked,
    }));

    if (errorsRef.current[name as string]) {
      setErrors((prev) => {
        if (!prev[name as string]) return prev;
        const next = { ...prev };
        delete next[name as string];
        return next;
      });
    }
  }, []);

  const validateForm = useCallback((): boolean => {
    if (!validate) return true;

    const validationErrors = validate(formData, { isV1, isV2 }) ?? {};
    setErrors(validationErrors);
    return Object.keys(validationErrors).length === 0;
  }, [formData, validate, isV1, isV2]);

  const handleSubmit = useCallback(
    (e: React.FormEvent<HTMLFormElement>) => {
      e.preventDefault();

      if (!validateForm()) {
        return; // Errors are already set and will be shown via FieldError
      }

      onSubmit(formData);
    },
    [formData, onSubmit, validateForm]
  );

  const resetForm = useCallback(() => {
    setFormData(emptyForm);
    setErrors({});
  }, [emptyForm]);

  const clearErrors = useCallback(() => {
    setErrors({});
  }, []);

  return {
    formData,
    setFormData,
    errors,
    isV1,
    isV2,
    handleChange,
    handleCheckedChange,
    handleSubmit,
    resetForm,
    clearErrors,
  };
}
