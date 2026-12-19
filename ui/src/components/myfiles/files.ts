import type { Workspace } from "@/contexts/WorkspacesContext";

export type FileRow = Workspace["files"][number] & { size?: number };

// Mirrors _ENZYMEML_SPEC_TYPES in the backend. Used as a fallback when
// is_enzymeml is absent (legacy records) or the backend hasn't restarted yet.
const ENZYMEML_SPEC_TYPES = new Set([
    "enzymeml",
    "fresh_enzymeml",
    "EnzymeML Omex",
    "EnzymeMLV1 Omex",
    "EnzymeMLV2 Definition",
    "EnzymeML Definition",
    "EnzymeMLV2 JSON",
    "EnzymeMLV1 JSON",
]);

export const isEnzymeMLFile = (file: { type?: string; is_enzymeml?: boolean }): boolean =>
    file.is_enzymeml === true || ENZYMEML_SPEC_TYPES.has(file.type ?? "");

export const downloadFile = async (file: FileRow) => {
    const response = await fetch("/api/files/download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ file_id: file.id }),
    });
    if (!response.ok) throw new Error(`Download failed: ${response.statusText}`);
    const link = document.createElement("a");
    link.download = file.file_name ?? "download";
    link.href = URL.createObjectURL(await response.blob());
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(link.href);
};

export const deleteFile = async (fileId: string) => {
    const response = await fetch("/api/files/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ id: fileId }),
    });
    if (!response.ok) throw new Error("Failed to delete file");
};
