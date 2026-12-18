// src/utils/api.js
import { toast } from "sonner";
import { apiFetch } from "./api-fetch";

export const fetchData = async (fileId) => {
    try {
        const response = await apiFetch("/api/files/spectrometer/activewells", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            credentials: "same-origin",
            body: JSON.stringify({ file_id: fileId }),
        });

        if (!response.ok) {
            throw new Error(`HTTP error! Status: ${response.status}`);
        }

        const data = await response.json();
        return data;
    } catch (error) {
        toast.error(`Error fetching file data: ${error.message}`);
        console.error("Error fetching file data:", error);
        throw error;
    }
};

export const fetchPlateAnnotationState = async (fileId) => {
    try {
        const response = await apiFetch("/api/files/getplatedata", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
            },
            credentials: "same-origin",
            body: JSON.stringify({ file_id: fileId }),
        });

        if (!response.ok) {
            throw new Error(`HTTP error! Status: ${response.status}`);
        }

        const data = await response.json();
        localStorage.setItem("selectedfile", fileId);
        return data;
    } catch (error) {
        toast.error(`Error fetching state data: ${error.message}`);
        console.error("Error fetching state data:", error);
        throw error;
    }
};

export const fetchOmexData = async (selectedOmexId) => {
    try {
        const response = await apiFetch(
            `/api/files/omex/updated_state?selected_omex_id=${selectedOmexId}`,
            {
                method: "GET",
                headers: {
                    "Content-Type": "application/json",
                },
            }
        );
        if (!response.ok) {
            throw new Error(`HTTP error! Status: ${response.status}`);
        }
        const data = await response.json();
        return data;
    } catch (error) {
        console.error("Error fetching OMEX data:", error);
        throw error;
    }
};
export const saveDocumentState = async (fileId, state) => {
    const response = await apiFetch("/api/update_omex_state", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ file_id: fileId, ...state }),
    });
    if (!response.ok) {
        throw new Error(`Save failed: ${response.status}`);
    }
    return response.json();
};

// Create a new (empty v2) EnzymeML document in the given workspace and return
// its new file id. Used by the spectrometer link/create modal to seed a fresh
// document from plate data.
export const createOmexFile = async (fileName, workspaceId) => {
    const response = await apiFetch(
        `/api/files/omex/create?file_name=${encodeURIComponent(
            fileName,
        )}&workspace_id=${encodeURIComponent(workspaceId)}`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
        },
    );
    if (!response.ok) {
        throw new Error(`Failed to create document: ${response.status}`);
    }
    const data = await response.json();
    return data.new_id;
};

// Persist a client-side v1->v2 conversion (see utils/v1-to-v2-convert.ts) as a
// new document. The server re-validates `v2Document` (via the same
// pe.EnzymeMLDocument body-parameter pattern as /files/upload/enzymeml-json2)
// before storing it, and returns a JSON-LD serialization of the saved doc.
export const convertOmexV1ToV2 = async (workspaceId, sourceFileId, v2Document) => {
    const response = await apiFetch(
        `/api/files/convert/v1-to-v2?workspace_id=${encodeURIComponent(
            workspaceId,
        )}&source_file_id=${encodeURIComponent(sourceFileId)}`,
        {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            credentials: "same-origin",
            body: JSON.stringify(v2Document),
        },
    );
    if (!response.ok) {
        const body = await response.json().catch(() => null);
        const err = new Error(
            body?.detail
                ? typeof body.detail === "string"
                    ? body.detail
                    : JSON.stringify(body.detail)
                : `Conversion failed: ${response.status}`,
        );
        err.status = response.status;
        err.body = body;
        throw err;
    }
    return response.json();
};

export const fetchResetOmexData = async (selectedOmexId) => {
    try {
        const response = await apiFetch(
            `/api/files/omex/original_state?selected_omex_id=${selectedOmexId}`,
            {
                method: "GET",
                headers: {
                    "Content-Type": "application/json",
                },
                credentials: "include",
            }
        );
        if (!response.ok) {
            throw new Error(`HTTP error! Status: ${response.status}`);
        }
        const data = await response.json();
        return data;
    } catch (error) {
        console.error("Error resetting OMEX data:", error);
        throw error;
    }
};
