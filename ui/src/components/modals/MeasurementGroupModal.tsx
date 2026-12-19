// src/components/modals/MeasurementGroupModal.tsx
// Create a measurement group, or rename one and change its members.

import { memo, useId, useState, type FormEvent } from "react";
import { Ungroup } from "lucide-react";
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
    MAX_GROUP_NAME_LENGTH,
    groupIdOf,
    groupNameError,
    nextGroupName,
    type GroupChange,
} from "@/utils/measurement-groups";
import type { V2Measurement } from "@/types/enzymeml";

interface MeasurementGroupModalProps {
    isOpen: boolean;
    closeModal: () => void;
    /** The open document's measurements. */
    measurements: V2Measurement[];
    /** The group to edit; null creates one. */
    groupId: string | null;
    onSave: (change: GroupChange) => void;
    onUngroup: (groupId: string) => void;
}

const MeasurementGroupModal = memo(
    ({ isOpen, closeModal, measurements, groupId, onSave, onUngroup }: MeasurementGroupModalProps) => {
        const formId = useId();
        const [name, setName] = useState(() => groupId ?? nextGroupName(measurements));
        // What was ticked or unticked here. Everything else follows the live
        // document, which a collaborator may be editing too.
        const [changed, setChanged] = useState<ReadonlyMap<string, boolean>>(new Map());
        const [filter, setFilter] = useState("");
        const [submitted, setSubmitted] = useState(false);

        const isMember = (m: V2Measurement) => groupId !== null && groupIdOf(m) === groupId;
        const isChecked = (m: V2Measurement) => changed.get(m.id) ?? isMember(m);

        const query = filter.trim().toLowerCase();
        const shown = query
            ? measurements.filter((m) =>
                  [m.name, m.id, groupIdOf(m)].some((text) => text?.toLowerCase().includes(query)),
              )
            : measurements;
        const checkedCount = measurements.filter(isChecked).length;
        const shownChecked = shown.filter(isChecked).length;

        const setMany = (targets: V2Measurement[], checked: boolean) =>
            setChanged((prev) => {
                const next = new Map(prev);
                for (const m of targets) next.set(m.id, checked);
                return next;
            });

        const nameError = groupNameError(name, measurements, groupId);
        const membersError = checkedCount === 0 ? "Select at least one measurement" : null;

        const handleSubmit = (event: FormEvent) => {
            event.preventDefault();
            setSubmitted(true);
            if (nameError || membersError) return;
            onSave({
                current: groupId,
                name,
                add: measurements.filter((m) => isChecked(m) && !isMember(m)).map((m) => m.id),
                remove: measurements.filter((m) => !isChecked(m) && isMember(m)).map((m) => m.id),
            });
        };

        return (
            <Dialog open={isOpen} onOpenChange={(open) => !open && closeModal()}>
                <DialogContent size="sm">
                    <DialogHeader>
                        <DialogTitle>{groupId === null ? "New measurement group" : "Edit measurement group"}</DialogTitle>
                        <DialogDescription>
                            Measurements in a group are treated as replicates: their series are shown together, and
                            analyses can weight or select them as one set.
                        </DialogDescription>
                    </DialogHeader>

                    <DialogBody>
                        <form id={formId} onSubmit={handleSubmit} className="flex flex-col gap-5">
                            <Field data-invalid={submitted && !!nameError}>
                                <FieldLabel htmlFor={`${formId}-name`}>Group name</FieldLabel>
                                <Input
                                    id={`${formId}-name`}
                                    value={name}
                                    onChange={(e) => setName(e.target.value)}
                                    maxLength={MAX_GROUP_NAME_LENGTH}
                                    placeholder="e.g. 50 µM substrate"
                                    aria-invalid={submitted && !!nameError}
                                    autoFocus
                                />
                                <FieldDescription>
                                    Stored as the measurements&apos; group_id. A name starting with “blank” marks them
                                    as blanks for initial rates.
                                </FieldDescription>
                                {submitted && nameError && <FieldError>{nameError}</FieldError>}
                            </Field>

                            <Field data-invalid={submitted && !!membersError}>
                                <div className="flex items-center justify-between gap-2">
                                    <FieldLabel htmlFor={`${formId}-filter`}>Measurements</FieldLabel>
                                    <span className="text-subtle-foreground font-data text-xs">
                                        {checkedCount} of {measurements.length}
                                    </span>
                                </div>
                                <Input
                                    id={`${formId}-filter`}
                                    value={filter}
                                    onChange={(e) => setFilter(e.target.value)}
                                    // Enter in the filter would otherwise save the group.
                                    onKeyDown={(e) => e.key === "Enter" && e.preventDefault()}
                                    placeholder="Filter by name, id or group"
                                />
                                <div className="content-scroll max-h-64 overflow-y-auto rounded-lg border">
                                    {shown.length === 0 ? (
                                        <p className="text-muted-foreground px-3 py-4 text-center text-sm">
                                            No measurement matches.
                                        </p>
                                    ) : (
                                        <>
                                            <label className="bg-raised sticky top-0 z-10 flex cursor-pointer items-center gap-2.5 border-b px-3 py-2 text-xs font-medium">
                                                <Checkbox
                                                    checked={shownChecked === shown.length}
                                                    onCheckedChange={(checked) => setMany(shown, checked === true)}
                                                />
                                                {query ? `Select ${shown.length} shown` : "Select all"}
                                            </label>
                                            {shown.map((m) => {
                                                const other = isMember(m) ? null : groupIdOf(m);
                                                return (
                                                    <label
                                                        key={m.id}
                                                        className="hover:bg-accent flex cursor-pointer items-center gap-2.5 px-3 py-1.5 text-sm"
                                                    >
                                                        <Checkbox
                                                            checked={isChecked(m)}
                                                            onCheckedChange={(checked) => setMany([m], checked === true)}
                                                        />
                                                        <span className="min-w-0 flex-1 truncate" title={m.name || m.id}>
                                                            {m.name || m.id}
                                                        </span>
                                                        {other !== null && (
                                                            <span
                                                                className="text-subtle-foreground max-w-[45%] truncate text-xs"
                                                                title={other}
                                                            >
                                                                {isChecked(m) ? "moves from" : "in"} {other}
                                                            </span>
                                                        )}
                                                    </label>
                                                );
                                            })}
                                        </>
                                    )}
                                </div>
                                {submitted && membersError && <FieldError>{membersError}</FieldError>}
                            </Field>
                        </form>
                    </DialogBody>

                    <DialogFooter>
                        {groupId !== null && (
                            <Button
                                type="button"
                                variant="ghost"
                                className="sm:mr-auto"
                                onClick={() => onUngroup(groupId)}
                                title="End this group and keep its measurements"
                            >
                                <Ungroup />
                                Ungroup
                            </Button>
                        )}
                        <Button type="button" variant="outline" onClick={closeModal}>
                            Cancel
                        </Button>
                        <Button type="submit" form={formId}>
                            {groupId === null ? "Create group" : "Save group"}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        );
    },
);

export default MeasurementGroupModal;
