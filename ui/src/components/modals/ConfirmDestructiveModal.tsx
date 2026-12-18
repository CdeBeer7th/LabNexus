// src/components/modals/ConfirmDestructiveModal.tsx
//
// One destructive confirm, three severities. Replaces the former
// DeleteConfirmationModal, WarningDeleteModal and ResetModal, which asked
// the same question with different labels, gates and button colours.
//
//  - reversible — accent action, no gate; the consequence list says what is
//    *kept* (e.g. removing a species from one measurement).
//  - permanent  — ringed destructive action; names the object.
//  - cascading  — adds a typed-name gate; the action stays disabled until
//    the text matches (deleting a workspace, resetting a document).
//
// Cancel is always "Cancel".

import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, Minus, MinusCircle, Trash2, type LucideIcon } from "lucide-react";

import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";

export type DestructiveSeverity = "reversible" | "permanent" | "cascading";

export interface DestructiveConsequence {
    text: ReactNode;
    /** Render as "kept" (check, success ink) rather than "removed". */
    kept?: boolean;
}

export interface DestructiveAction {
    label: string;
    onClick: () => void | Promise<void>;
    /** Defaults to the modal's severity. Lets one dialog offer a reversible
     *  and a permanent choice side by side ("Remove from m0" / "Delete everywhere"). */
    severity?: DestructiveSeverity;
    icon?: LucideIcon;
}

export interface ConfirmDestructiveModalProps {
    isOpen: boolean;
    onClose: () => void;
    severity: DestructiveSeverity;
    title: string;
    description?: ReactNode;
    /** The thing being acted on — shown as a named row so the user can check
     *  they have the right one. */
    object?: { name: string; meta?: string; icon?: LucideIcon };
    consequences?: DestructiveConsequence[];
    actions: DestructiveAction[];
    /** Short footer note: "Reversible — re-assign at any time". */
    note?: ReactNode;
    /** cascading only: what must be typed. Defaults to `object.name`. */
    confirmText?: string;
    loading?: boolean;
}

const SEVERITY_ICON: Record<DestructiveSeverity, LucideIcon> = {
    reversible: MinusCircle,
    permanent: Trash2,
    cascading: Trash2,
};

const SEVERITY_ICON_CLASS: Record<DestructiveSeverity, string> = {
    reversible: "bg-brand-wash text-brand",
    permanent: "bg-danger-wash text-danger",
    cascading: "bg-danger-wash text-danger",
};

const DEFAULT_NOTE: Record<DestructiveSeverity, string> = {
    reversible: "Reversible",
    permanent: "This cannot be undone",
    cascading: "This cannot be undone",
};

const ConfirmDestructiveModal = memo(function ConfirmDestructiveModal({
    isOpen,
    onClose,
    severity,
    title,
    description,
    object,
    consequences,
    actions,
    note,
    confirmText,
    loading = false,
}: ConfirmDestructiveModalProps) {
    const gateText = severity === "cascading" ? (confirmText ?? object?.name ?? "") : "";
    const [typed, setTyped] = useState("");
    useEffect(() => {
        if (!isOpen) setTyped("");
    }, [isOpen]);
    const gateSatisfied = !gateText || typed.trim() === gateText;

    const Icon = SEVERITY_ICON[severity];
    const ObjectIcon = object?.icon;
    const primary = useMemo(() => actions[actions.length - 1], [actions]);

    return (
        <Dialog open={isOpen} onOpenChange={(open) => { if (!open && !loading) onClose(); }}>
            <DialogContent size="sm" className="gap-0 p-0" showCloseButton={!loading}>
                <DialogHeader className="flex-row items-start gap-3 px-6 pt-5 pb-4 text-left">
                    <span
                        className={cn(
                            "flex size-9 shrink-0 items-center justify-center rounded-lg",
                            SEVERITY_ICON_CLASS[severity],
                        )}
                    >
                        <Icon className="size-4.5" />
                    </span>
                    <div className="min-w-0 flex-1 pr-6">
                        <DialogTitle>{title}</DialogTitle>
                        {description && (
                            <DialogDescription className="mt-1">{description}</DialogDescription>
                        )}
                    </div>
                </DialogHeader>

                <div className="flex flex-col gap-3.5 px-6 pb-5">
                    {object && (
                        <div className="bg-raised flex items-center gap-2.5 rounded-lg border px-3 py-2.5">
                            {ObjectIcon && <ObjectIcon className="text-subtle-foreground size-4 shrink-0" />}
                            <span className="min-w-0 flex-1 truncate text-sm font-semibold">{object.name}</span>
                            {object.meta && (
                                <span className="font-data text-subtle-foreground shrink-0 text-xs">{object.meta}</span>
                            )}
                        </div>
                    )}

                    {consequences && consequences.length > 0 && (
                        <div className="flex flex-col gap-2">
                            <div className="text-muted-foreground text-[13px] font-semibold">
                                {severity === "reversible" ? "What this changes" : "What this removes"}
                            </div>
                            <ul className="flex flex-col gap-1.5">
                                {consequences.map((c, i) => (
                                    <li
                                        key={i}
                                        className={cn(
                                            "flex items-start gap-2 text-[13px] leading-relaxed",
                                            c.kept ? "text-success" : "text-muted-foreground",
                                        )}
                                    >
                                        {c.kept ? (
                                            <Check className="mt-0.5 size-3.5 shrink-0" />
                                        ) : (
                                            <Minus className="mt-0.5 size-3.5 shrink-0" />
                                        )}
                                        <span>{c.text}</span>
                                    </li>
                                ))}
                            </ul>
                        </div>
                    )}

                    {gateText && (
                        <label className="bg-danger-wash text-danger ring-state flex flex-col gap-2 rounded-lg p-3">
                            <span className="text-[13px] font-semibold">
                                Type <span className="font-data">{gateText}</span> to confirm
                            </span>
                            <Input
                                autoFocus
                                value={typed}
                                onChange={(e) => setTyped(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter" && gateSatisfied && !loading) {
                                        e.preventDefault();
                                        void primary.onClick();
                                    }
                                }}
                                placeholder={gateText}
                                aria-label={`Type ${gateText} to confirm`}
                                className="font-data bg-card border-danger text-foreground h-9 text-[13px]"
                                spellCheck={false}
                                autoComplete="off"
                            />
                        </label>
                    )}
                </div>

                <DialogFooter className="bg-raised border-t px-6 py-3.5 sm:items-center">
                    <span className="text-subtle-foreground text-xs sm:mr-auto">
                        {note ?? DEFAULT_NOTE[severity]}
                    </span>
                    <Button type="button" variant="outline" onClick={onClose} disabled={loading}>
                        Cancel
                    </Button>
                    {actions.map((action) => {
                        const actionSeverity = action.severity ?? severity;
                        const ActionIcon = action.icon ?? SEVERITY_ICON[actionSeverity];
                        return (
                            <Button
                                key={action.label}
                                type="button"
                                variant={actionSeverity === "reversible" ? "default" : "destructive"}
                                onClick={() => void action.onClick()}
                                disabled={loading || (action === primary && !gateSatisfied)}
                            >
                                {loading ? <Spinner /> : <ActionIcon />}
                                {action.label}
                            </Button>
                        );
                    })}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
});

export default ConfirmDestructiveModal;
