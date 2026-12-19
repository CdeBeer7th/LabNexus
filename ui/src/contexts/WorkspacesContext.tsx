import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { useAuth } from "./auth-context";

/** Backoff between attempts when the workspace list fetch fails transiently. */
const FETCH_RETRY_DELAYS_MS = [500, 1_500, 4_000];

export interface PendingInvitation {
    email: string;
    permission_level: "edit" | "view";
    expires_at: string;
}

export interface Workspace {
    id: string;
    name: string;
    files: { id: string; file_name?: string; type?: string; last_modified?: string; is_structured?: boolean; is_enzymeml?: boolean }[];
    owned?: boolean;
    edit_access?: boolean;
    view_access?: boolean;
    last_modified?: string;
    owner?: string;
    pending_invitations?: PendingInvitation[];
    /** Optimistic row shown while the create request is in flight. */
    pending?: boolean;
}

interface WorkspacesContextValue {
    setRefresh: (v: boolean | null) => void;
    active_workspace: string | null;
    workspaces: Workspace[] | null;
    loading: boolean;
    error: Error | null;
    updateWorkspaces: (ws: Workspace[]) => void;
    setActiveWorkspace: (id: string | null) => void;
    createWorkspace: (name: string) => Promise<void>;
    deleteWorkspace: (id: string) => Promise<void>;
    shareWorkspace: (
        email: string,
        wsId: string,
        edit?: boolean,
        view?: boolean,
    ) => Promise<void>;
    setShareToken: (token: string | null) => void;
    revokeWorkspace: (
        email: string,
        wsId: string,
        revokeEdit?: boolean,
        revokeView?: boolean,
    ) => Promise<void>;
    fetchWorkspaces: () => Promise<void>;
}

// Create the context with default values
const WorkspacesContext = createContext<WorkspacesContextValue | undefined>(undefined);

// Provider component
export const WorkspacesProvider = ({ children }: { children: React.ReactNode }) => {
    const { user, apiFetch, captchaRequired } = useAuth();
    const [workspaces, setWorkspaces] = useState<Workspace[] | null>(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<Error | null>(null);
    const [shareToken, setShareToken] = useState<string | null>(null);

    const [active_workspace, setActiveWorkspace] = useState<string | null>(null);
    const [refresh, setRefresh] = useState<boolean | null>(false);

    // Monotonic id of the latest fetch: an older request that resolves after a
    // newer one (mount + refresh racing) must not overwrite its result.
    const fetchSeq = useRef(0);
    // True while the list has never loaded or the last attempt failed — the
    // recovery effects below only refetch in that state.
    const needsReload = useRef(true);

    const fetchWorkspaces = useCallback(async () => {
        const seq = ++fetchSeq.current;
        setLoading(true);
        setError(null);

        try {
            let response: Response | null = null;
            // Transient failures (network drop, 5xx, 429 — e.g. the API
            // restarting while the dashboard mounts) used to leave the sidebar
            // empty until a hard reload. Retry those with a short backoff;
            // auth/reverify responses are final and handled elsewhere.
            for (let attempt = 0; ; attempt++) {
                try {
                    response = await apiFetch("/api/workspaces/", {
                        method: "GET",
                        headers: { "Content-Type": "application/json" },
                        credentials: "include",
                    });
                    const transient = response.status >= 500 || response.status === 429;
                    if (!transient || attempt >= FETCH_RETRY_DELAYS_MS.length) break;
                } catch (networkErr) {
                    if (attempt >= FETCH_RETRY_DELAYS_MS.length) throw networkErr;
                }
                await new Promise((r) => setTimeout(r, FETCH_RETRY_DELAYS_MS[attempt]));
                if (seq !== fetchSeq.current) return; // superseded while waiting
            }

            if (!response.ok) {
                if (response.status === 401) {
                    throw new Error("Unauthorized. Please log in again.");
                } else {
                    throw new Error(`HTTP error! Status: ${response.status}`);
                }
            }

            const data: Workspace[] = await response.json();
            if (seq !== fetchSeq.current) return;
            needsReload.current = false;
            // Keep any optimistic placeholder whose real row hasn't landed yet
            // (the create response and the refetch can race).
            setWorkspaces((prev) => {
                const pending = prev?.filter(
                    (w) => w.pending && !data.some((d) => d.name === w.name && d.owned),
                ) ?? [];
                return pending.length ? [...data, ...pending] : data;
            });
        } catch (err) {
            if (seq !== fetchSeq.current) return;
            needsReload.current = true;
            setError(err instanceof Error ? err : new Error(String(err)));
        } finally {
            if (seq === fetchSeq.current) setLoading(false);
        }
    }, [apiFetch]);

    const createWorkspace = useCallback(async (workspace_name: string) => {
        // Optimistic: the row appears in the sidebar immediately (greyed,
        // with a spinner) and is replaced by the real one on refresh.
        const placeholderId = `pending-${Date.now()}`;
        setWorkspaces((prev) => [
            ...(prev ?? []),
            { id: placeholderId, name: workspace_name, files: [], owned: true, pending: true },
        ]);
        const removePlaceholder = () =>
            setWorkspaces((prev) => prev?.filter((w) => w.id !== placeholderId) ?? prev);

        try {
            const response = await apiFetch("/api/workspace/createblank", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                credentials: "include",
                body: JSON.stringify({ name: workspace_name }),
            });
            if (!response.ok) {
                const detail = await response.json().catch(() => null);
                throw new Error(detail?.detail ?? `Status: ${response.status}`);
            }
            toast.success(`Created new workspace: ${workspace_name}`);
            setRefresh(true);
        } catch (e) {
            removePlaceholder();
            console.error(e);
            toast.error(
                `Unable to create workspace: ${e instanceof Error ? e.message : String(e)}`,
            );
        }
    }, [apiFetch]);
    const deleteWorkspace = useCallback(async (workspace_id: string) => {
        const body = JSON.stringify({ id: workspace_id });
        await apiFetch("/api/workspace/delete", {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                mode: "cors",
                credentials: "same-origin",
            },
            body: body,
        }).then(async (response) => {
            if (!response.ok) {
                const errorText = await response.text();
                toast.error(
                    `Unable to delete workspace! Status: ${response.status} - ${errorText}`,
                );
                throw new Error(
                    `HTTP error! Status: ${response.status} - ${errorText}`,
                );
            }
            if (response.ok) {
                setActiveWorkspace((prev) => (prev === workspace_id ? null : prev));

                const deleted = workspaces?.find((w: Workspace) => w.id === workspace_id);
                toast.warning(`Deleted workspace ${deleted?.name ?? workspace_id}!`);
                setRefresh(true);
            }
        });
    }, [workspaces, apiFetch]);
    const shareWorkspace = useCallback(async (
        recipient_email: string,
        workspace_id: string,
        edit_permission = false,
        view_permission = true,
    ) => {
        if (user && recipient_email.toLowerCase() === user.email.toLowerCase()) {
            toast.error("You cannot share a workspace with yourself.");
            return;
        }

        const payload = JSON.stringify({
            recipient_email: recipient_email,
            workspace_id: workspace_id,
            edit_access: edit_permission,
            view_acccess: view_permission,
        });

        const wsName = workspaces?.find((w) => w.id === workspace_id)?.name ?? workspace_id;

        await toast
            .promise(
                (async () => {
                    const response = await apiFetch("/api/workspaces/share", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        credentials: "include",
                        body: payload,
                    });

                    if (!response.ok) {
                        const body = await response.json().catch(() => null);
                        throw new Error(body?.detail ?? `Status: ${response.status}`);
                    }

                    setRefresh(true);
                })(),
                {
                    loading: `Sending invitation to ${recipient_email}...`,
                    success: `Sent ${edit_permission ? "edit" : "view"} invitation to ${recipient_email} for ${wsName}`,
                    error: (err) => `Unable to share workspace: ${err.message}`,
                },
            )
            .unwrap();
    }, [workspaces, user, apiFetch]);
    const revokeWorkspace = useCallback(async (
        recipient_email: string,
        workspace_id: string,
        revoke_edit_access = false,
        revoke_view_acccess = true,
    ) => {
        const payload = JSON.stringify({
            recipient_email: recipient_email,
            workspace_id: workspace_id,
            revoke_edit_access: revoke_edit_access,
            revoke_view_acccess: revoke_view_acccess,
        });

        const wsName = workspaces?.find((w) => w.id === workspace_id)?.name ?? workspace_id;
        const permLabel = revoke_edit_access ? "edit" : "view";

        await toast
            .promise(
                (async () => {
                    const response = await apiFetch("/api/workspaces/revoke", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        credentials: "include",
                        body: payload,
                    });

                    if (!response.ok) {
                        const body = await response.json().catch(() => null);
                        throw new Error(body?.detail ?? `Status: ${response.status}`);
                    }

                    setRefresh(true);
                })(),
                {
                    loading: `Revoking ${permLabel} access for ${recipient_email}...`,
                    success: `Revoked ${permLabel} access for ${recipient_email} on ${wsName}`,
                    error: (err) => `Failed to revoke permissions: ${err.message}`,
                },
            )
            .unwrap();
    }, [workspaces, apiFetch]);

    useEffect(() => {
        const onShareCallback = async () => {
            const response = await apiFetch(`/api/workspaces/claim/${shareToken}`, {
                credentials: "include",
            });

            if (response.ok) {
                toast.success("Added shared workspace!");
                setRefresh(true);
                setShareToken(null);
                return;
            }

            // Always clear the token so we don't retry on every re-render
            setShareToken(null);

            if (response.status === 400) {
                toast.error(
                    `This share link is invalid, expired, or not intended for ${user?.email}. Please sign into the correct account and try again.`,
                );
            } else if (response.status === 401) {
                toast.error("Your session has expired. Please log in and try again.");
            } else {
                toast.error("Something went wrong while claiming the workspace. Please try again later.");
            }
        };

        if (user && shareToken) {
            onShareCallback();
        }
    }, [shareToken, user, apiFetch]);

    const userId = user?.id ?? null;

    useEffect(() => {
        if (refresh === true && userId) {
            void fetchWorkspaces();
            setRefresh(null);
        }
    }, [refresh, userId, fetchWorkspaces]);

    // Keyed on the id, not the object: a session re-check hands back a fresh
    // `user` object for the same account, which shouldn't refetch.
    useEffect(() => {
        if (userId) {
            void fetchWorkspaces();
        } else {
            // User logged out or not yet authenticated — clear workspace state
            fetchSeq.current++;
            needsReload.current = true;
            setWorkspaces(null);
            setLoading(false);
        }
    }, [userId, fetchWorkspaces]);

    // Recovery: the mount fetch is often the request that trips the CAPTCHA
    // reverify gate (403 CAPTCHA_REVERIFICATION_REQUIRED → /reverify). Solving
    // the challenge doesn't change `user`, so nothing used to refetch and the
    // sidebar stayed empty. Refetch once the gate clears, and likewise when the
    // tab regains focus or the network comes back, while the list is missing.
    const wasCaptchaRequired = useRef(captchaRequired);
    useEffect(() => {
        const cleared = wasCaptchaRequired.current && !captchaRequired;
        wasCaptchaRequired.current = captchaRequired;
        if (cleared && userId && needsReload.current) void fetchWorkspaces();
    }, [captchaRequired, userId, fetchWorkspaces]);

    useEffect(() => {
        if (!userId) return;
        const retryIfMissing = () => {
            if (needsReload.current && document.visibilityState === "visible") {
                void fetchWorkspaces();
            }
        };
        window.addEventListener("online", retryIfMissing);
        window.addEventListener("focus", retryIfMissing);
        document.addEventListener("visibilitychange", retryIfMissing);
        return () => {
            window.removeEventListener("online", retryIfMissing);
            window.removeEventListener("focus", retryIfMissing);
            document.removeEventListener("visibilitychange", retryIfMissing);
        };
    }, [userId, fetchWorkspaces]);

    // Function to update the workspaces in state
    const updateWorkspaces = useCallback((updatedWorkspaces: Workspace[]) => {
        setWorkspaces(updatedWorkspaces);
    }, []);

    const contextValue = useMemo(() => ({
        setRefresh,
        active_workspace,
        workspaces,
        loading,
        error,
        updateWorkspaces,
        setActiveWorkspace,
        createWorkspace,
        deleteWorkspace,
        shareWorkspace,
        setShareToken,
        revokeWorkspace,
        fetchWorkspaces,
    }), [
        active_workspace,
        workspaces,
        loading,
        error,
        updateWorkspaces,
        createWorkspace,
        deleteWorkspace,
        shareWorkspace,
        revokeWorkspace,
        fetchWorkspaces,
    ]);

    return (
        <WorkspacesContext.Provider value={contextValue}>
            {children}
        </WorkspacesContext.Provider>
    );
};

// Custom hook for consuming the context
export const useWorkspaces = (): WorkspacesContextValue => {
    const context = useContext(WorkspacesContext);
    if (context === undefined) {
        throw new Error("useWorkspaces must be used within a WorkspacesProvider");
    }
    return context;
};
