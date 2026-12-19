// src/components/opentrons/ProtocolImport.tsx
// The Opentrons tab of the Import page: drop a protocol (with any custom
// labware definitions it needs), then review what the simulator made of it.

import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Bot, Upload } from "lucide-react";
import { toast } from "sonner";

import { FileDropzone } from "@/components/common/FileUpload";
import { Button } from "@/components/ui/button";
import { useWorkspaces } from "@/contexts/WorkspacesContext";
import { uploadProtocol, type StoredProtocol } from "@/utils/opentrons-api";
import { ProtocolSummary } from "./ProtocolSummary";

const ACCEPT = { "text/x-python": [".py"], "application/json": [".json"] };

/** A JSON file is either a Protocol Designer protocol or a labware definition. */
async function isProtocol(file: File): Promise<boolean> {
    if (file.name.toLowerCase().endsWith(".py")) return true;
    try {
        const data = JSON.parse(await file.text());
        return !!data && typeof data === "object" && ("commands" in data || "designerApplication" in data);
    } catch {
        return false;
    }
}

export function ProtocolImport({ workspaceId }: { workspaceId: string }) {
    const { setRefresh } = useWorkspaces();
    const navigate = useNavigate();
    const [busy, setBusy] = useState(false);
    const [protocol, setProtocol] = useState<StoredProtocol | null>(null);

    const upload = async (files: File[], rejected: number) => {
        if (rejected > 0) {
            toast.error("Only .py and .json files are accepted here.");
            return;
        }
        const kinds = await Promise.all(files.map(isProtocol));
        const protocols = files.filter((_, i) => kinds[i]);
        if (protocols.length !== 1) {
            toast.error(
                protocols.length === 0
                    ? "None of these files is a protocol. Add the .py or Protocol Designer .json file."
                    : "Upload one protocol at a time.",
            );
            return;
        }
        setBusy(true);
        try {
            const stored = await uploadProtocol(
                workspaceId,
                protocols[0],
                files.filter((_, i) => !kinds[i]),
            );
            setProtocol(stored);
            setRefresh(true);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : "Upload failed.");
        } finally {
            setBusy(false);
        }
    };

    if (protocol) {
        return (
            <div className="flex flex-col gap-3">
                <Button type="button" variant="outline" size="sm" className="w-fit" onClick={() => setProtocol(null)}>
                    <Upload />
                    Upload another protocol
                </Button>
                <div className="bg-card rounded-xl border p-4 shadow-card">
                    <ProtocolSummary
                        protocol={protocol}
                        onUpdated={setProtocol}
                        onDocumentWritten={(result) => {
                            setRefresh(true);
                            navigate(`/dash/${result.workspace_id}/canvas/${result.file_id}`);
                        }}
                    />
                </div>
            </div>
        );
    }

    return (
        <div className="flex flex-col gap-3.5">
            <FileDropzone
                icon={Bot}
                label="Drop an Opentrons protocol"
                hint="Python (.py) or Protocol Designer (.json), with any custom labware definitions"
                accept={ACCEPT}
                multiple
                busy={busy}
                busyLabel="Simulating the protocol…"
                onFiles={(files, rejections) => upload(files, rejections.length)}
            />
            <p className="text-muted-foreground text-[13px]">
                The protocol is run in the Opentrons simulator to check that it is valid and to work out what ends up
                in every well. You can then turn those wells into measurements, in a new document or an existing one.
            </p>
        </div>
    );
}
