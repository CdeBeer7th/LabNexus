// src/components/modals/OpentronsProtocolModal.tsx
// Canvas entry point for Opentrons protocols: pick a stored protocol, review
// it, and add its wells to the open document. The server writes the revision
// and broadcasts it, so the canvas updates like it does for a collaborator's
// edit, and "undo last change" reverts the whole import.

import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Bot } from "lucide-react";
import { toast } from "sonner";

import { ProtocolSummary } from "@/components/opentrons/ProtocolSummary";
import {
    Dialog,
    DialogBody,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { useOmexShell } from "@/contexts/OmexContext";
import { useWorkspaces } from "@/contexts/WorkspacesContext";
import { getProtocol, type StoredProtocol } from "@/utils/opentrons-api";

interface Props {
    isOpen: boolean;
    modalid?: string;
    closeModal: () => void;
    /** Protocol files in the active workspace. */
    fileOptions: { id: string; file_name?: string }[];
}

export default function OpentronsProtocolModal({
    isOpen,
    modalid = "opentrons-protocol-modal",
    closeModal,
    fileOptions,
}: Props) {
    const { selectedOmexId, sourceVersion } = useOmexShell();
    const { setRefresh } = useWorkspaces();
    const navigate = useNavigate();
    const [fileId, setFileId] = useState(fileOptions[0]?.id ?? "");
    const [loaded, setProtocol] = useState<StoredProtocol | null>(null);
    const protocol = loaded?.file_id === fileId ? loaded : null;

    useEffect(() => {
        if (!fileId) return;
        let current = true;
        getProtocol(fileId)
            .then((stored) => current && setProtocol(stored))
            .catch((err: unknown) => {
                if (current) toast.error(err instanceof Error ? err.message : "Could not load the protocol.");
            });
        return () => {
            current = false;
        };
    }, [fileId]);

    return (
        <Dialog open={isOpen} onOpenChange={(open) => !open && closeModal()}>
            <DialogContent size="lg" id={modalid}>
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <Bot className="size-4" />
                        Opentrons protocol
                    </DialogTitle>
                    <DialogDescription>
                        Add vessels, species or measurements from a protocol to this document.
                    </DialogDescription>
                </DialogHeader>
                <DialogBody>
                    {fileOptions.length === 0 ? (
                        <p className="text-subtle-foreground text-sm">
                            No protocols in this workspace yet. Upload one from Import → Opentrons.
                        </p>
                    ) : (
                        <Field>
                            <FieldLabel htmlFor="protocol-file">Protocol</FieldLabel>
                            <Select value={fileId} onValueChange={setFileId}>
                                <SelectTrigger id="protocol-file">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {fileOptions.map((f) => (
                                        <SelectItem key={f.id} value={f.id}>
                                            {f.file_name ?? f.id}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </Field>
                    )}
                    {fileId && !protocol && <Spinner className="text-muted-foreground mx-auto size-6" />}
                    {protocol && (
                        <ProtocolSummary
                            key={protocol.file_id}
                            protocol={protocol}
                            targetId={sourceVersion === "v2" ? selectedOmexId : null}
                            onUpdated={setProtocol}
                            onDocumentWritten={(result) => {
                                setRefresh(true);
                                closeModal();
                                if (result.file_id !== selectedOmexId) {
                                    navigate(`/dash/${result.workspace_id}/canvas/${result.file_id}`);
                                }
                            }}
                        />
                    )}
                </DialogBody>
            </DialogContent>
        </Dialog>
    );
}
