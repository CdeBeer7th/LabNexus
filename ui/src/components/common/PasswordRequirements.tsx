import { Check, Circle, X } from "lucide-react";

import { evaluatePassword } from "@/utils/password-policy";
import { cn } from "@/lib/utils";

interface PasswordRequirementsProps {
    password: string;
    /** Set when the input references the list through `aria-describedby`. */
    id?: string;
    /** Identifier the password will authenticate — rules reject passwords built from it. */
    email?: string | null;
    className?: string;
}

/**
 * Live checklist of the server password policy (`utils/password-policy.ts`).
 *
 * Every rule is listed from the first keystroke rather than only on failure, so
 * the user can see what is expected before submitting and having the API answer
 * with a rule they had no way to anticipate. An untouched field shows the rules
 * as neutral bullets — a form that is red before it has been filled in reads as
 * broken.
 */
export function PasswordRequirements({
    password,
    id,
    email,
    className,
}: PasswordRequirementsProps) {
    const rules = evaluatePassword(password, email);
    const pristine = password.length === 0;

    return (
        <ul id={id} className={cn("flex flex-col gap-1 text-xs", className)}>
            {rules.map((rule) => {
                const Icon = pristine ? Circle : rule.satisfied ? Check : X;
                return (
                    <li
                        key={rule.id}
                        className={cn(
                            "flex items-start gap-1.5 leading-snug",
                            pristine || rule.satisfied ? "text-muted-foreground" : "text-danger",
                        )}
                    >
                        <Icon
                            aria-hidden
                            className={cn(
                                "mt-0.5 size-3 shrink-0",
                                pristine && "text-subtle-foreground",
                                !pristine && rule.satisfied && "text-success",
                            )}
                        />
                        {!pristine && (
                            <span className="sr-only">
                                {rule.satisfied ? "Requirement met:" : "Requirement not met:"}
                            </span>
                        )}
                        <span>{rule.label}</span>
                    </li>
                );
            })}
        </ul>
    );
}
