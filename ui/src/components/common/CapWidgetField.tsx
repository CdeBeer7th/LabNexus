import { useState } from "react";
import { CapWidget } from "@/components/CapWidget";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";

interface CapWidgetFieldProps {
    siteKey: string;
    onSolve: (token: string) => void;
    className?: string;
}

/**
 * CapWidget wrapped with the label/description/error affordances the four
 * bare `<CapWidget>` call sites (signup, login, forgot-password, reverify)
 * were missing: a plain-language explanation of what the proof-of-work
 * challenge is for, and a visible error if it fails to load/solve instead of
 * silently leaving the submit button disabled with no feedback.
 */
export function CapWidgetField({ siteKey, onSolve, className }: CapWidgetFieldProps) {
    const [error, setError] = useState<string | null>(null);

    return (
        <Field className={className}>
            <FieldLabel>Human verification</FieldLabel>
            <FieldDescription>
                Complete this quick challenge to confirm you're not a bot. It runs
                locally in your browser — no images to click, just a moment of
                computation.
            </FieldDescription>
            <CapWidget
                siteKey={siteKey}
                onSolve={(token) => {
                    setError(null);
                    onSolve(token);
                }}
                onError={(message) =>
                    setError(message || "Verification failed — please try again.")
                }
            />
            <FieldError errors={error ? [{ message: error }] : undefined} />
        </Field>
    );
}
