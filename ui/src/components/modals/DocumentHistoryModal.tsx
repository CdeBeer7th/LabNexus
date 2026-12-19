// src/components/modals/DocumentHistoryModal.tsx
// Edit history for the open EnzymeML document, with undo and restore-to-revision.
//
// Backed by `eml_change_log` (see labnexus_server/db/models/enzymeml_models.py).
// Restoring is recorded as a *new* revision rather than a history rewrite, so a
// restore can itself be undone — which is why the list keeps growing after one
// and why entries above the restore point are shown as superseded, not removed.

import { useCallback, useEffect, useState } from "react";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { LoadError } from "@/components/common/LoadError";

import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Empty } from "@/components/ui/empty";
import {
    type ChangeEntry,
    fetchChanges,
    restoreRevision,
    undoLastChange,
} from "@/utils/enzymeml-api";
import { useOmexData, useOmexShell } from "@/contexts/OmexContext";

interface DocumentHistoryModalProps {
    isOpen: boolean;
    modalid?: string;
    closeModal: () => void;
}

const OPERATION_LABELS: Record<string, string> = {
    create: "Added",
    update: "Edited",
    delete: "Removed",
    replace: "Replaced",
    restore: "Restored",
    import: "Imported",
};

function operationVariant(
    operation: string,
): "default" | "secondary" | "destructive" | "outline" {
    if (operation === "delete") return "destructive";
    if (operation === "create") return "default";
    if (operation === "restore" || operation === "replace") return "secondary";
    return "outline";
}

function formatEntityType(entityType: string): string {
    return entityType.replace(/_/g, " ");
}

function relativeTime(iso: string): string {
    try {
        return formatDistanceToNow(new Date(iso), { addSuffix: true });
    } catch {
        return iso;
    }
}

export default function DocumentHistoryModal({
    isOpen,
    modalid = "document-history-modal",
    closeModal,
}: DocumentHistoryModalProps) {
    const { selectedOmexId } = useOmexShell();
    const { adoptRestoredDocument, waitForPendingSave } = useOmexData();
    const fileId = selectedOmexId ?? "";
    const [entries, setEntries] = useState<ChangeEntry[]>([]);
    const [revision, setRevision] = useState(0);
    const [canUndo, setCanUndo] = useState(false);
    const [loading, setLoading] = useState(false);
    const [failed, setFailed] = useState(false);
    const [busy, setBusy] = useState(false);

    const load = useCallback(async () => {
        if (!fileId) return;
        setLoading(true);
        try {
            const response = await fetchChanges(fileId, 100);
            setEntries(response.entries);
            setRevision(response.revision);
            setCanUndo(response.can_undo);
            setFailed(false);
        } catch (error) {
            console.error("Failed to load document history:", error);
            setFailed(true);
        } finally {
            setLoading(false);
        }
    }, [fileId]);

    useEffect(() => {
        if (isOpen) void load();
    }, [isOpen, load]);

    const handleUndo = useCallback(async () => {
        setBusy(true);
        try {
            // Let a debounced or in-flight save land first, so the undo
            // targets the revision the user is actually looking at.
            await waitForPendingSave();
            const result = await undoLastChange(fileId);
            // Pass the revision along: otherwise the revision poll sees the
            // server ahead of what it knows and re-fetches the document as if
            // a collaborator had changed it.
            adoptRestoredDocument(result.document, result.revision);
            toast.success("Last change undone.");
            await load();
        } catch (error) {
            console.error("Undo failed:", error);
            toast.error(
                error instanceof Error ? error.message : "Could not undo the last change.",
            );
        } finally {
            setBusy(false);
        }
    }, [fileId, load, adoptRestoredDocument, waitForPendingSave]);

    const handleRestore = useCallback(
        async (targetRevision: number) => {
            setBusy(true);
            try {
                await waitForPendingSave();
                const result = await restoreRevision(fileId, targetRevision);
                adoptRestoredDocument(result.document, result.revision);
                toast.success(`Restored the document to revision ${targetRevision}.`);
                await load();
            } catch (error) {
                console.error("Restore failed:", error);
                toast.error(
                    error instanceof Error
                        ? error.message
                        : "Could not restore that revision.",
                );
            } finally {
                setBusy(false);
            }
        },
        [fileId, load, adoptRestoredDocument, waitForPendingSave],
    );

    return (
        <Dialog open={isOpen} onOpenChange={(open) => !open && closeModal()}>
            <DialogContent id={modalid} size="md">
                <DialogHeader>
                    <DialogTitle>Document history</DialogTitle>
                    <DialogDescription>
                        Every change to this document, newest first. Restoring rolls the
                        document back to how it looked at that point — and is recorded as
                        a new change, so you can undo the restore too.
                    </DialogDescription>
                </DialogHeader>

                <div className="flex items-center justify-between text-sm text-muted-foreground">
                    <span>
                        Currently at revision <strong>{revision}</strong>
                    </span>
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={handleUndo}
                        disabled={busy || loading || !canUndo}
                    >
                        Undo last change
                    </Button>
                </div>

                <Separator />

                <ScrollArea className="h-[24rem] pr-3">
                    {loading ? (
                        <div className="flex h-32 items-center justify-center">
                            <Spinner className="size-6 text-muted-foreground" />
                        </div>
                    ) : failed ? (
                        <LoadError message="The edit history could not be loaded." onRetry={() => void load()} />
                    ) : entries.length === 0 ? (
                        <Empty className="py-10">
                            No changes have been recorded for this document yet.
                        </Empty>
                    ) : (
                        <ul className="space-y-2">
                            {entries.map((entry) => {
                                // Everything newer than the current revision has
                                // been rolled past by a restore.
                                const superseded = entry.revision > revision;
                                return (
                                    <li
                                        key={entry.id}
                                        className={`rounded-md border p-3 ${
                                            superseded ? "opacity-60" : ""
                                        }`}
                                    >
                                        <div className="flex items-start justify-between gap-3">
                                            <div className="min-w-0 space-y-1">
                                                <div className="flex flex-wrap items-center gap-2">
                                                    <Badge
                                                        variant={operationVariant(
                                                            entry.operation,
                                                        )}
                                                    >
                                                        {OPERATION_LABELS[
                                                            entry.operation
                                                        ] ?? entry.operation}
                                                    </Badge>
                                                    <span className="text-sm font-medium">
                                                        {formatEntityType(
                                                            entry.entity_type,
                                                        )}
                                                        {entry.entity_id
                                                            ? ` ${entry.entity_id}`
                                                            : ""}
                                                    </span>
                                                    <span className="text-xs text-muted-foreground">
                                                        rev {entry.revision}
                                                    </span>
                                                </div>
                                                {entry.summary && (
                                                    <p className="truncate text-sm text-muted-foreground">
                                                        {entry.summary}
                                                    </p>
                                                )}
                                                <p className="text-xs text-muted-foreground">
                                                    {entry.user_label ?? "Unknown user"} ·{" "}
                                                    {relativeTime(entry.created_at)}
                                                </p>
                                            </div>

                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                disabled={
                                                    busy ||
                                                    entry.revision - 1 < 0 ||
                                                    entry.revision > revision ||
                                                    // Before the import there
                                                    // was no document.
                                                    entry.operation === "import"
                                                }
                                                onClick={() =>
                                                    handleRestore(entry.revision - 1)
                                                }
                                            >
                                                Restore to before
                                            </Button>
                                        </div>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                </ScrollArea>

                <DialogFooter>
                    <Button variant="outline" onClick={closeModal} disabled={busy}>
                        Close
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
