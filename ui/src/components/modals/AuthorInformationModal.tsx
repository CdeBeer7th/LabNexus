// src/components/modals/AuthorInformationModal.tsx

import { memo, useMemo } from "react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Trash2, PlusCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { useModalForm } from "@/hooks/use-modal-form";
import { InfoTooltip } from "@/components/common/InfoTooltip";
import {
  Field,
  FieldLabel,
  FieldError,
  FieldDescription,
} from "@/components/ui/field";


interface AuthorData {
  id?: string | null;
  anonymity?: boolean;
  given_name?: string;
  family_name?: string;
  mail?: string;
  uri?: string[];
}

export interface AuthorFormData {
  id: string | null;
  anonymity: boolean;
  firstName: string;
  lastName: string;
  email: string;
  uri: string[];
}

interface AuthorInformationModalProps {
  modalid?: string;
  isOpen: boolean;
  closeModal: () => void;
  onSaveAuthor: (data: AuthorFormData) => void;
  authorData?: AuthorData | null;
}

const emptyForm: AuthorFormData = {
  id: null,
  anonymity: false,
  firstName: "",
  lastName: "",
  email: "",
  uri: [""],
};

function toFormData(authorData?: AuthorData | null): AuthorFormData {
  if (!authorData) return emptyForm;
  return {
    id: authorData.id ?? null,
    anonymity: authorData.anonymity ?? false,
    firstName: authorData.given_name ?? "",
    lastName: authorData.family_name ?? "",
    email: authorData.mail ?? "",
    uri: authorData.uri?.length ? authorData.uri : [""],
  };
}

const AuthorInformationModal = memo(({
  isOpen,
  closeModal,
  onSaveAuthor,
  authorData,
}: AuthorInformationModalProps) => {
  const initialData = useMemo(() => toFormData(authorData), [authorData]);

  const {
    formData,
    setFormData,
    errors,
    handleChange,
    handleCheckedChange,
    handleSubmit,
  } = useModalForm<AuthorFormData>({
    isOpen,
    initialData,
    emptyForm,
    validate: (data) => {
      if (data.anonymity) return null;
      const next: Record<string, string> = {};
      if (!data.firstName.trim()) next.firstName = "First name is required.";
      if (!data.lastName.trim()) next.lastName = "Last name is required.";
      if (!data.email.trim()) next.email = "Email is required.";
      return Object.keys(next).length ? next : null;
    },
    onSubmit: (data) => {
      onSaveAuthor(data);
      closeModal();
    },
  });

  const handleUriChange = (index: number, value: string) => {
    setFormData((prev) => {
      const newUri = [...prev.uri];
      newUri[index] = value;
      return { ...prev, uri: newUri };
    });
  };

  const addUri = () => {
    setFormData((prev) => ({ ...prev, uri: [...prev.uri, ""] }));
  };

  const removeUri = (index: number) => {
    setFormData((prev) => ({
      ...prev,
      uri: prev.uri.filter((_, i) => i !== index),
    }));
  };

  const isFormValid =
    formData.anonymity ||
    (formData.firstName.trim() && formData.lastName.trim() && formData.email.trim());

  return (
    <TooltipProvider>
    <Dialog open={isOpen} onOpenChange={(open) => { if (!open) closeModal(); }}>
      <DialogContent size="md">
        <DialogHeader>
          <DialogTitle>Author Information</DialogTitle>
          <DialogDescription>
            Add or edit author details for this document. Check anonymity to omit personal information.
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="flex flex-col gap-4" id="authorForm">
          <div className="flex items-start justify-between gap-4">
            <FieldLabel htmlFor="anonymity" className="font-medium">
              Anonymity - checking this gives your document generic details, no need to
              submit anything below.{" "}
              <InfoTooltip content="When checked, personal details are replaced with generic author information in the exported document. No name or email will appear." />
            </FieldLabel>
            <Checkbox
              id="anonymity"
              checked={formData.anonymity}
              onCheckedChange={(v) => handleCheckedChange("anonymity", v === true)}
              className="mt-0.5 flex-shrink-0"
            />
          </div>

          <Field>
            <FieldLabel htmlFor="firstName">First Name</FieldLabel>
            <Input
              type="text"
              id="firstName"
              name="firstName"
              value={formData.firstName}
              onChange={handleChange}
              placeholder="Enter first name"
              disabled={formData.anonymity}
              aria-invalid={!!errors.firstName}
              required={!formData.anonymity}
            />
            <FieldDescription>Given name as it should appear in publication metadata.</FieldDescription>
            <FieldError errors={errors.firstName ? [{ message: errors.firstName }] : undefined} />
          </Field>

          <Field>
            <FieldLabel htmlFor="lastName">Last Name</FieldLabel>
            <Input
              type="text"
              id="lastName"
              name="lastName"
              value={formData.lastName}
              onChange={handleChange}
              placeholder="Enter last name"
              disabled={formData.anonymity}
              aria-invalid={!!errors.lastName}
              required={!formData.anonymity}
            />
            <FieldDescription>Family name as it should appear in publication metadata.</FieldDescription>
            <FieldError errors={errors.lastName ? [{ message: errors.lastName }] : undefined} />
          </Field>

          <Field>
            <FieldLabel htmlFor="email">Email</FieldLabel>
            <Input
              type="email"
              id="email"
              name="email"
              value={formData.email}
              onChange={handleChange}
              placeholder="Enter email"
              disabled={formData.anonymity}
              aria-invalid={!!errors.email}
              required={!formData.anonymity}
            />
            <FieldDescription>Contact email address for correspondence about this document.</FieldDescription>
            <FieldError errors={errors.email ? [{ message: errors.email }] : undefined} />
          </Field>

          <Field>
            <FieldLabel>Sources</FieldLabel>
            <FieldDescription>Links to profiles or publications (e.g. ORCID, Google Scholar, institutional page). Used to identify the author in EnzymeML metadata.</FieldDescription>
            <div className="flex flex-col gap-2 p-4 border rounded-2xl">
              {formData.uri.map((uri, index) => (
                <div key={index} className="flex items-center gap-2">
                  <FieldLabel htmlFor={`uri-${index}`} className="text-sm flex-shrink-0">
                    Source {index + 1}{" "}
                    <InfoTooltip content="A URL identifying the author, e.g. https://orcid.org/0000-0000-0000-0000" />
                  </FieldLabel>
                  <Input
                    type="url"
                    id={`uri-${index}`}
                    value={uri}
                    onChange={(e) => handleUriChange(index, e.target.value)}
                    className="flex-grow"
                    placeholder="Enter URI"
                    disabled={formData.anonymity}
                  />
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        size="icon-xs"
                        onClick={() => addUri()}
                        disabled={formData.anonymity}
                        aria-label="Add URI"
                      >
                        <PlusCircle className="size-3" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Add URI</TooltipContent>
                  </Tooltip>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <Button
                        type="button"
                        variant="destructive"
                        size="icon-xs"
                        onClick={() => removeUri(index)}
                        disabled={formData.anonymity || formData.uri.length === 1}
                        aria-label="Delete URI"
                      >
                        <Trash2 className="size-3" />
                      </Button>
                    </TooltipTrigger>
                    <TooltipContent>Delete URI</TooltipContent>
                  </Tooltip>
                </div>
              ))}
            </div>
          </Field>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={closeModal}>Close</Button>
            <Button type="submit" disabled={!isFormValid}>
              Save changes
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
    </TooltipProvider>
  );
});

export default AuthorInformationModal;
