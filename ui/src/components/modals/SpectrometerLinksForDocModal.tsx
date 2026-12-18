// src/components/modals/SpectrometerLinksForDocModal.tsx
//
// Companion to SpectrometerLinkModal's own "Existing links" list (which is
// scoped to a single spectrometer file). This one is scoped the other way
// round — given the EnzymeML document currently open in the Canvas, find
// every plate-reader file linked into it (across any spectrometer file) so
// the user can audit and delete stale/incorrect bookkeeping rows without
// having to know which spectrometer file created them.
//
// Deleting a link here only removes the SpectrometerMeasurementLink audit
// row — it does not touch the measurements/data already written into the
// document, matching SpectrometerLinkModal's own delete behaviour.

import { useCallback, useEffect, useState } from "react";
import { Link2, Loader2, Trash2 } from "lucide-react";
import { toast } from "sonner";

import {
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyTitle } from "@/components/ui/empty";

interface SpectrometerLink {
    id: string;
    spectrometer_file_id: string;
    omex_file_id: string;
    well_mapping: string | null;
    group_index: number | null;
    label: string | null;
    created_at: string;
}

interface FileOption {
    id: string;
    file_name?: string;
}

interface Props {
    open: boolean;
    onClose: () => void;
    /** The currently-open EnzymeML document to find links for. */
    omexId: string | null;
    /** Spectrometer files in the active workspace, for resolving names. */
    fileOptions?: FileOption[];
}

const SpectrometerLinksForDocModal: React.FC<Props> = ({
    open,
    onClose,
    omexId,
    fileOptions,
}) => {
    const [links, setLinks] = useState<SpectrometerLink[]>([]);
    const [loading, setLoading] = useState(false);
    const [deletingId, setDeletingId] = useState<string | null>(null);

    const fetchLinks = useCallback(async () => {
        if (!omexId) return;
        setLoading(true);
        try {
            const resp = await fetch(
                `/api/files/enzymeml/${omexId}/spectrometer-links`,
                { credentials: "same-origin" },
            );
            if (!resp.ok) throw new Error("Failed to load links");
            setLinks(await resp.json());
        } catch {
            toast.error("Failed to load plate-reader links for this document.");
        } finally {
            setLoading(false);
        }
    }, [omexId]);

    useEffect(() => {
        if (open) void fetchLinks();
        else setLinks([]);
    }, [open, fetchLinks]);

    const handleDelete = async (linkId: string) => {
        setDeletingId(linkId);
        try {
            const resp = await fetch(`/api/files/spectrometer-link/${linkId}`, {
                method: "DELETE",
                credentials: "same-origin",
            });
            if (!resp.ok && resp.status !== 204)
                throw new Error("Failed to delete link");
            setLinks((prev) => prev.filter((l) => l.id !== linkId));
            toast.success("Link removed.");
        } catch {
            toast.error("Failed to delete link.");
        } finally {
            setDeletingId(null);
        }
    };

    const getSpecFileName = (specId: string): string => {
        const f = fileOptions?.find((opt) => opt.id === specId);
        return f?.file_name ?? specId;
    };

    return (
        <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen) onClose(); }}>
            <DialogContent size="sm">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <Link2 className="size-4" />
                        Plate-Reader Links
                    </DialogTitle>
                    <DialogDescription>
                        Spectrometer files currently linked into this document. Deleting a
                        link only removes the bookkeeping entry — it does not remove any
                        measurement data already imported.
                    </DialogDescription>
                </DialogHeader>

                {loading && (
                    <p className="flex items-center gap-2 text-xs text-muted-foreground py-2">
                        <Loader2 className="size-3.5 animate-spin" /> Loading links…
                    </p>
                )}

                {!loading && links.length === 0 && (
                    <Empty>
                        <EmptyTitle>No links found</EmptyTitle>
                        <EmptyDescription>
                            No plate-reader file is currently linked to this document.
                        </EmptyDescription>
                    </Empty>
                )}

                {!loading && links.length > 0 && (
                    <ul className="space-y-2">
                        {links.map((lnk) => (
                            <li
                                key={lnk.id}
                                className="flex items-start justify-between gap-2 rounded-md border border-border/60 bg-muted/30 px-3 py-2"
                            >
                                <div className="min-w-0">
                                    <p className="text-xs font-medium truncate">
                                        {getSpecFileName(lnk.spectrometer_file_id)}
                                    </p>
                                    {lnk.label && (
                                        <p className="text-xs text-muted-foreground truncate">
                                            {lnk.label}
                                        </p>
                                    )}
                                </div>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="shrink-0 h-7 text-destructive hover:text-destructive hover:bg-destructive/10"
                                    onClick={() => void handleDelete(lnk.id)}
                                    disabled={deletingId === lnk.id}
                                    aria-label="Delete link"
                                >
                                    <Trash2 className="size-3.5" />
                                </Button>
                            </li>
                        ))}
                    </ul>
                )}

                <DialogFooter>
                    <Button type="button" variant="outline" onClick={onClose}>
                        Close
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
};

export default SpectrometerLinksForDocModal;
