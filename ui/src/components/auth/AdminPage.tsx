import { useCallback, useEffect, useMemo, useState } from "react";
import { Link, Navigate } from "react-router-dom";
import { toast } from "sonner";
import { useLatestRequest } from "@/hooks/use-latest-request";
import {
    ArrowLeft,
    BadgeCheck,
    Bug,
    Globe,
    KeyRound,
    Loader2,
    Mail,
    MapPin,
    Search,
    ShieldCheck,
    ShieldOff,
    Trash2,
    Users,
    X,
} from "lucide-react";

import { useAuth, isAdminUser, type AuthUser } from "@/contexts/auth-context";
import { PasswordRequirements } from "@/components/common/PasswordRequirements";
import {
    isPasswordCompliant,
    passwordPolicyErrors,
} from "@/utils/password-policy";
import {
    AlertDialog,
    AlertDialogAction,
    AlertDialogCancel,
    AlertDialogContent,
    AlertDialogDescription,
    AlertDialogFooter,
    AlertDialogHeader,
    AlertDialogTitle,
    AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Field, FieldLabel } from "@/components/ui/field";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import * as Sentry from '@sentry/react';

interface AdminWorkspace {
    id: string;
    name: string | null;
    file_count: number;
    last_updated: string | null;
    owner_id: string;
}

interface AdminUser extends AuthUser {
    last_ip?: string | null;
    last_location?: string | null;
    last_seen_at?: string | null;
    /** Server-derived: the built-in anonymous attribution account. */
    is_system?: boolean;
}

interface AnonymousAccessRequest {
    id: string;
    client_ip: string;
    location: string;
    user_agent: string | null;
    status: string;
    created_at: string;
}

interface AdminSettings {
    anonymous_access_enabled: boolean;
    updated_at: string | null;
}

interface UserSessionRecord {
    id: string;
    client_ip: string;
    location: string | null;
    user_agent: string | null;
    first_seen_at: string;
    last_seen_at: string;
}

function userLabel(user: AuthUser): string {
    return user.display_name || user.email;
}

function userInitial(user: AuthUser): string {
    return (user.display_name || user.email || "?")[0]?.toUpperCase() ?? "?";
}

function isUserAdmin(user: AuthUser): boolean {
    return user.is_superuser;
}

function isSystemUser(user: AdminUser): boolean {
    return user.is_system === true;
}

function formatLastSeen(value: string | null | undefined): string {
    if (!value) return "—";
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export default function AdminPage() {
    const { user: currentUser } = useAuth();
    const [users, setUsers] = useState<AdminUser[]>([]);
    const [loading, setLoading] = useState(true);
    const [search, setSearch] = useState("");
    const [selected, setSelected] = useState<AdminUser | null>(null);
    const [workspaces, setWorkspaces] = useState<AdminWorkspace[]>([]);
    const [workspacesLoading, setWorkspacesLoading] = useState(false);
    const [actionBusy, setActionBusy] = useState(false);
    const [newPassword, setNewPassword] = useState("");
    const [anonRequests, setAnonRequests] = useState<AnonymousAccessRequest[]>([]);
    const [anonLoading, setAnonLoading] = useState(true);
    const [publicApiEnabled, setPublicApiEnabled] = useState(true);
    const [settingsLoading, setSettingsLoading] = useState(true);
    const [sessionHistory, setSessionHistory] = useState<UserSessionRecord[]>([]);
    const [sessionsLoading, setSessionsLoading] = useState(false);

    const beginWorkspaces = useLatestRequest();
    const beginSessions = useLatestRequest();
    const [workspacesVersion, setWorkspacesVersion] = useState(0);

    const fetchUsers = useCallback(async () => {
        setLoading(true);
        try {
            const response = await fetch("/api/admin/users", { credentials: "include" });
            if (!response.ok) throw new Error("Failed to load users");
            const data = (await response.json()) as AdminUser[];
            setUsers(data);
        } catch {
            toast.error("Failed to load users");
        } finally {
            setLoading(false);
        }
    }, []);

    const fetchWorkspaces = useCallback(async (userId: string) => {
        const isCurrent = beginWorkspaces();
        setWorkspacesLoading(true);
        try {
            const response = await fetch(`/api/admin/users/${userId}/workspaces`, {
                credentials: "include",
            });
            if (!response.ok) throw new Error("Failed to load workspaces");
            const data = (await response.json()) as AdminWorkspace[];
            if (isCurrent()) setWorkspaces(data);
        } catch {
            if (!isCurrent()) return;
            toast.error("Failed to load workspaces");
            setWorkspaces([]);
        } finally {
            if (isCurrent()) setWorkspacesLoading(false);
        }
    }, [beginWorkspaces]);

    const fetchSettings = useCallback(async () => {
        setSettingsLoading(true);
        try {
            const response = await fetch("/api/admin/settings", {
                credentials: "include",
            });
            if (!response.ok) throw new Error("Failed to load settings");
            const data = (await response.json()) as AdminSettings;
            setPublicApiEnabled(data.anonymous_access_enabled);
        } catch {
            toast.error("Failed to load admin settings");
        } finally {
            setSettingsLoading(false);
        }
    }, []);

    const fetchSessionHistory = useCallback(async (userId: string) => {
        const isCurrent = beginSessions();
        setSessionsLoading(true);
        try {
            const response = await fetch(`/api/admin/users/${userId}/sessions`, {
                credentials: "include",
            });
            if (!response.ok) throw new Error("Failed to load session history");
            const data = (await response.json()) as UserSessionRecord[];
            if (isCurrent()) setSessionHistory(data);
        } catch {
            if (!isCurrent()) return;
            toast.error("Failed to load session history");
            setSessionHistory([]);
        } finally {
            if (isCurrent()) setSessionsLoading(false);
        }
    }, [beginSessions]);

    const fetchAnonymousRequests = useCallback(async () => {
        setAnonLoading(true);
        try {
            const response = await fetch("/api/admin/anonymous-requests?status=pending", {
                credentials: "include",
            });
            if (!response.ok) throw new Error("Failed to load anonymous requests");
            setAnonRequests((await response.json()) as AnonymousAccessRequest[]);
        } catch {
            toast.error("Failed to load anonymous access requests");
        } finally {
            setAnonLoading(false);
        }
    }, []);

    useEffect(() => {
        if (isAdminUser(currentUser)) {
            void fetchUsers();
            void fetchAnonymousRequests();
            void fetchSettings();
        }
    }, [currentUser, fetchUsers, fetchAnonymousRequests, fetchSettings]);

    // Keyed on the id: an edit replaces the `selected` object, which must not
    // refetch or wipe a half-typed password. Cleared first, so one account's
    // details never show under another's name.
    const selectedId = selected?.id;
    useEffect(() => {
        setNewPassword("");
        setWorkspaces([]);
        setSessionHistory([]);
        if (selectedId) void fetchSessionHistory(selectedId);
    }, [selectedId, fetchSessionHistory]);
    useEffect(() => {
        if (selectedId) void fetchWorkspaces(selectedId);
    }, [selectedId, workspacesVersion, fetchWorkspaces]);

    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase();
        if (!q) return users;
        return users.filter(
            (u) =>
                u.email.toLowerCase().includes(q) ||
                (u.display_name ?? "").toLowerCase().includes(q),
        );
    }, [users, search]);

    if (currentUser && !isAdminUser(currentUser)) {
        return (
            <div className="flex flex-col items-center justify-center py-24 text-center">
                <ShieldOff className="text-danger mb-4 size-12" />
                <h1 className="text-2xl font-semibold mb-2">Access denied</h1>
                <p className="text-muted-foreground mb-6 max-w-md">
                    This page is only available to administrators.
                </p>
                <Button asChild>
                    <Link to="/dash">
                        <ArrowLeft className="mr-2 size-4" />
                        Back to dashboard
                    </Link>
                </Button>
            </div>
        );
    }

    if (!currentUser) {
        return <Navigate to="/login" replace />;
    }

    const updateUser = async (
        id: string,
        patch: Record<string, unknown>,
    ): Promise<AuthUser> => {
        setActionBusy(true);
        try {
            const response = await fetch(`/users/${id}`, {
                method: "PATCH",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(patch),
            });
            if (!response.ok) throw new Error("Update failed");
            const updated = (await response.json()) as AuthUser;
            const merged = (prev: AdminUser): AdminUser => ({ ...prev, ...updated });
            setUsers((prev) => prev.map((u) => (u.id === id ? merged(u) : u)));
            setSelected((prev) => (prev?.id === id ? merged(prev) : prev));
            return updated;
        } finally {
            setActionBusy(false);
        }
    };

    const toggleAdmin = async (target: AuthUser) => {
        const makeAdmin = !isUserAdmin(target);
        try {
            const updated = await updateUser(target.id, {
                is_superuser: makeAdmin,
            });
            toast.success(`${target.email} → ${makeAdmin ? "admin" : "user"}`);
            return updated;
        } catch {
            toast.error("Failed to update admin status");
        }
    };

    const verifyUser = async (target: AuthUser) => {
        setActionBusy(true);
        try {
            const response = await fetch(`/api/admin/users/${target.id}/verify`, {
                method: "POST",
                credentials: "include",
            });
            if (!response.ok) throw new Error("Verify failed");
            const updated = (await response.json()) as AuthUser;
            const merged = (prev: AdminUser): AdminUser => ({ ...prev, ...updated });
            setUsers((prev) => prev.map((u) => (u.id === target.id ? merged(u) : u)));
            setSelected((prev) => (prev?.id === target.id ? merged(prev) : prev));
            toast.success(`${target.email} marked as verified`);
        } catch {
            toast.error("Failed to verify user");
        } finally {
            setActionBusy(false);
        }
    };

    const sendPasswordReset = async (target: AuthUser) => {
        setActionBusy(true);
        try {
            const response = await fetch(
                `/api/admin/users/${target.id}/send-password-reset`,
                { method: "POST", credentials: "include" },
            );
            if (!response.ok) throw new Error("Failed to send reset email");
            toast.success(`Password reset email sent to ${target.email}`);
        } catch {
            toast.error("Failed to send password reset email");
        } finally {
            setActionBusy(false);
        }
    };

    const setPassword = async (target: AuthUser) => {
        // Mirrors the server policy so the admin sees the failing rule without
        // a round trip; the server re-checks it either way.
        const policyErrors = passwordPolicyErrors(newPassword, target.email);
        if (policyErrors.length > 0) {
            toast.error(policyErrors[0]);
            return;
        }
        setActionBusy(true);
        try {
            const response = await fetch(`/api/admin/users/${target.id}/set-password`, {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ password: newPassword }),
            });
            if (!response.ok) {
                const error = await response.json().catch(() => null);
                // Surface which policy rule the password missed rather than a
                // generic failure the admin cannot act on.
                const reason: string | undefined = error?.detail?.reason;
                throw new Error(reason || "Failed to set password");
            }
            setNewPassword("");
            toast.success(`Password updated for ${target.email}`);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : "Failed to set password");
        } finally {
            setActionBusy(false);
        }
    };

    const deleteUser = async (target: AuthUser) => {
        if (target.id === currentUser.id) {
            toast.error("You cannot delete your own account from here");
            return;
        }
        setActionBusy(true);
        try {
            const response = await fetch(`/users/${target.id}`, {
                method: "DELETE",
                credentials: "include",
            });
            if (!response.ok) throw new Error("Delete failed");
            setUsers((prev) => prev.filter((u) => u.id !== target.id));
            setSelected((prev) => (prev?.id === target.id ? null : prev));
            toast.success("User deleted");
        } catch {
            toast.error("Failed to delete user");
        } finally {
            setActionBusy(false);
        }
    };

    const decideAnonymousRequest = async (
        requestId: string,
        action: "approve" | "deny",
    ) => {
        setActionBusy(true);
        try {
            const response = await fetch(
                `/api/admin/anonymous-requests/${requestId}/${action}`,
                { method: "POST", credentials: "include" },
            );
            if (!response.ok) throw new Error(`Failed to ${action} request`);
            toast.success(
                action === "approve"
                    ? "Anonymous access approved"
                    : "Anonymous access denied",
            );
            await fetchAnonymousRequests();
        } catch {
            toast.error(`Failed to ${action} anonymous access request`);
        } finally {
            setActionBusy(false);
        }
    };

    const togglePublicApi = async (enabled: boolean) => {
        setActionBusy(true);
        try {
            const response = await fetch("/api/admin/settings", {
                method: "PATCH",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ anonymous_access_enabled: enabled }),
            });
            if (!response.ok) throw new Error("Failed to update settings");
            const data = (await response.json()) as AdminSettings;
            setPublicApiEnabled(data.anonymous_access_enabled);
            toast.success(
                data.anonymous_access_enabled
                    ? "Public API enabled"
                    : "Public API disabled",
            );
        } catch {
            toast.error("Failed to update public API setting");
        } finally {
            setActionBusy(false);
        }
    };

    const triggerSentryTest = () => {
        Sentry.captureException(
            new Error("LabNexus admin test error: Sentry integration check"),
        );
        toast.success("Test error sent to Sentry");
    };

    const transferWorkspace = async (workspaceId: string, newOwnerId: string) => {
        setActionBusy(true);
        try {
            const response = await fetch("/api/admin/workspaces/transfer", {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    workspace_id: workspaceId,
                    new_owner_id: newOwnerId,
                }),
            });
            if (!response.ok) throw new Error("Transfer failed");
            setWorkspacesVersion((v) => v + 1);
            toast.success("Workspace ownership transferred");
        } catch {
            toast.error("Failed to transfer workspace");
        } finally {
            setActionBusy(false);
        }
    };

    return (
        <div className="space-y-6">
            <div className="flex flex-wrap items-start gap-4">
                <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2.5">
                        <ShieldCheck className="text-brand size-6" />
                        <h1 className="text-[26px] font-semibold tracking-[-0.02em]">Admin</h1>
                    </div>
                    <p className="text-muted-foreground mt-1.5 text-sm">
                        Server-wide settings. Manage users, reset passwords, and transfer workspace ownership.
                    </p>
                </div>
                <Button variant="outline" size="sm" asChild>
                    <Link to="/settings">
                        <ArrowLeft />
                        Back to settings
                    </Link>
                </Button>
            </div>

            <Card className="gap-4 rounded-xl py-5 shadow-card">
                <CardHeader>
                    <div className="flex items-center justify-between gap-4">
                        <div>
                            <CardTitle className="text-base">Public API</CardTitle>
                            <CardDescription>
                                Allow anonymous access requests and approved public
                                search endpoints. When disabled, new requests are
                                rejected and existing anonymous tokens stop working.
                            </CardDescription>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                            {settingsLoading ? (
                                <Loader2 className="size-4 animate-spin text-muted-foreground" />
                            ) : (
                                <>
                                    <Label
                                        htmlFor="public-api-toggle"
                                        className="text-sm text-muted-foreground"
                                    >
                                        {publicApiEnabled ? "Enabled" : "Disabled"}
                                    </Label>
                                    <Switch
                                        id="public-api-toggle"
                                        checked={publicApiEnabled}
                                        disabled={actionBusy}
                                        onCheckedChange={(checked) =>
                                            void togglePublicApi(checked)
                                        }
                                    />
                                </>
                            )}
                        </div>
                    </div>
                </CardHeader>
            </Card>

            <Card className="gap-4 rounded-xl py-5 shadow-card">
                <CardHeader>
                    <div className="flex items-center justify-between gap-4">
                        <div>
                            <CardTitle className="text-base">Diagnostics</CardTitle>
                            <CardDescription>
                                Send a test error to Sentry to confirm error tracking is
                                wired up correctly.
                            </CardDescription>
                        </div>
                        <Button
                            variant="outline"
                            size="sm"
                            className="shrink-0"
                            onClick={triggerSentryTest}
                        >
                            <Bug className="mr-1.5 size-4" />
                            Test Sentry
                        </Button>
                    </div>
                </CardHeader>
            </Card>

            <div
                className={cn(
                    "grid gap-5",
                    selected ? "lg:grid-cols-[1fr_1.4fr]" : "lg:grid-cols-1",
                )}
            >
                <Card className="gap-0 overflow-hidden rounded-xl py-0 shadow-card">
                    <CardHeader className="border-b py-4">
                        <div className="flex items-center gap-2">
                            <Users className="size-4 text-muted-foreground" />
                            <CardTitle className="text-base">Users</CardTitle>
                            <Badge variant="secondary">{users.length}</Badge>
                            <div className="relative ml-auto w-full max-w-[180px]">
                                <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
                                <Input
                                    placeholder="Search..."
                                    value={search}
                                    onChange={(e) => setSearch(e.target.value)}
                                    className="h-8 pl-8 text-xs"
                                />
                            </div>
                        </div>
                    </CardHeader>
                    <CardContent className="p-0">
                        {loading ? (
                            <div className="flex justify-center py-16">
                                <Loader2 className="text-subtle-foreground size-6 animate-spin" />
                            </div>
                        ) : (
                            <div className="max-h-[560px] overflow-y-auto">
                                {filtered.map((u) => (
                                    <button
                                        key={u.id}
                                        type="button"
                                        onClick={() => setSelected(u)}
                                        className={cn(
                                            "flex w-full items-center gap-3 border-b px-4 py-3 text-left transition-colors cursor-pointer last:border-b-0",
                                            selected?.id === u.id
                                                ? "border-l-brand bg-brand-wash border-l-2"
                                                : "hover:bg-raised border-l-2 border-l-transparent",
                                        )}
                                    >
                                        <Avatar className="size-8">
                                            <AvatarFallback className="text-xs font-semibold">
                                                {userInitial(u)}
                                            </AvatarFallback>
                                        </Avatar>
                                        <div className="min-w-0 flex-1">
                                            <p className="truncate text-sm font-medium">
                                                {userLabel(u)}
                                            </p>
                                            <p className="truncate text-xs text-muted-foreground">
                                                {u.email}
                                            </p>
                                            {u.last_ip && (
                                                <p className="text-subtle-foreground flex items-center gap-1 truncate text-[11px]">
                                                    <MapPin className="size-2.5 shrink-0" />
                                                    <span className="font-data">{u.last_ip}</span>
                                                    {u.last_location ? ` · ${u.last_location}` : ""}
                                                </p>
                                            )}
                                        </div>
                                        <div className="flex shrink-0 flex-col items-end gap-1">
                                            {isSystemUser(u) && (
                                                <Badge variant="outline" className="text-[11px]">
                                                    System
                                                </Badge>
                                            )}
                                            {isUserAdmin(u) && (
                                                <Badge variant="default" className="text-[11px]">
                                                    Admin
                                                </Badge>
                                            )}
                                            {!u.is_verified && (
                                                <Badge
                                                    variant="outline"
                                                    className="text-warning text-[11px]"
                                                >
                                                    Unverified
                                                </Badge>
                                            )}
                                        </div>
                                    </button>
                                ))}
                                {filtered.length === 0 && (
                                    <p className="py-12 text-center text-sm text-muted-foreground">
                                        No users match your search.
                                    </p>
                                )}
                            </div>
                        )}
                    </CardContent>
                </Card>

                {selected && (
                    <Card className="gap-4 rounded-xl py-5 shadow-card">
                        <CardHeader className="flex flex-row items-center justify-between space-y-0">
                            <div>
                                <CardTitle>{userLabel(selected)}</CardTitle>
                                <CardDescription>{selected.email}</CardDescription>
                            </div>
                            <Button
                                variant="ghost"
                                size="icon"
                                onClick={() => setSelected(null)}
                            >
                                <X className="size-4" />
                            </Button>
                        </CardHeader>
                        <CardContent className="space-y-6">
                            <div className="grid gap-4 sm:grid-cols-2">
                                {[
                                    ["Email", selected.email],
                                    [
                                        "Role",
                                        isSystemUser(selected)
                                            ? "System (anonymous API)"
                                            : isUserAdmin(selected)
                                              ? "Admin"
                                              : "User",
                                    ],
                                    ["Verified", selected.is_verified ? "Yes" : "No"],
                                    ["Active", selected.is_active ? "Yes" : "No"],
                                    ["Display name", selected.display_name || "—"],
                                    ["Last IP", selected.last_ip || "—"],
                                    ["Last location", selected.last_location || "—"],
                                    ["Last seen", formatLastSeen(selected.last_seen_at)],
                                    ["User ID", selected.id],
                                ].map(([label, value]) => (
                                    <div key={label}>
                                        <p className="text-subtle-foreground text-[11px] font-semibold tracking-wide uppercase">
                                            {label}
                                        </p>
                                        <p className="font-data mt-0.5 text-[13px] break-all">{value}</p>
                                    </div>
                                ))}
                            </div>

                            {!selected.is_verified && (
                                <div className="space-y-3 border-t pt-4">
                                    <p className="text-subtle-foreground text-[11px] font-semibold tracking-wide uppercase">
                                        Verification
                                    </p>
                                    <p className="text-muted-foreground text-[13px]">
                                        This account has not confirmed its email address.
                                        Verifying it by override lets the user sign in
                                        without the emailed link.
                                    </p>
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        disabled={actionBusy}
                                        onClick={() => verifyUser(selected)}
                                    >
                                        <BadgeCheck className="mr-1.5 size-4" />
                                        Verify by override
                                    </Button>
                                </div>
                            )}

                            <div className="space-y-3 border-t pt-4">
                                <p className="text-subtle-foreground text-[11px] font-semibold tracking-wide uppercase">
                                    Password
                                </p>
                                <Button
                                    variant="outline"
                                    size="sm"
                                    disabled={actionBusy}
                                    onClick={() => sendPasswordReset(selected)}
                                >
                                    <Mail className="mr-1.5 size-4" />
                                    Send reset email
                                </Button>
                                <div className="flex gap-2">
                                    <Field className="flex-1">
                                        <FieldLabel htmlFor="admin-new-password" className="sr-only">
                                            New password
                                        </FieldLabel>
                                        <Input
                                            id="admin-new-password"
                                            type="password"
                                            placeholder="Set new password"
                                            value={newPassword}
                                            onChange={(e) => setNewPassword(e.target.value)}
                                            autoComplete="new-password"
                                            aria-describedby="admin-new-password-requirements"
                                        />
                                    </Field>
                                    <Button
                                        size="sm"
                                        disabled={
                                            actionBusy ||
                                            !isPasswordCompliant(newPassword, selected.email)
                                        }
                                        onClick={() => setPassword(selected)}
                                    >
                                        <KeyRound className="mr-1.5 size-4" />
                                        Set password
                                    </Button>
                                </div>
                                {newPassword.length > 0 && (
                                    <PasswordRequirements
                                        id="admin-new-password-requirements"
                                        password={newPassword}
                                        email={selected.email}
                                    />
                                )}
                            </div>

                            <div className="space-y-3 border-t pt-4">
                                <p className="text-subtle-foreground text-[11px] font-semibold tracking-wide uppercase">
                                    Session history ({sessionHistory.length})
                                </p>
                                {sessionsLoading ? (
                                    <div className="flex justify-center py-6">
                                        <Loader2 className="size-6 animate-spin text-muted-foreground" />
                                    </div>
                                ) : sessionHistory.length === 0 ? (
                                    <p className="text-sm text-muted-foreground italic">
                                        No recorded sessions yet
                                    </p>
                                ) : (
                                    <div className="max-h-56 space-y-2 overflow-y-auto">
                                        {sessionHistory.map((session) => (
                                            <div
                                                key={session.id}
                                                className="bg-raised space-y-1 rounded-lg border p-3"
                                            >
                                                <p className="font-data text-sm font-medium">
                                                    {session.client_ip}
                                                </p>
                                                {session.location && (
                                                    <p className="text-xs text-muted-foreground flex items-center gap-1">
                                                        <MapPin className="size-3" />
                                                        {session.location}
                                                    </p>
                                                )}
                                                {session.user_agent && (
                                                    <p className="text-xs text-muted-foreground break-all">
                                                        {session.user_agent}
                                                    </p>
                                                )}
                                                <p className="text-subtle-foreground text-[11px]">
                                                    First seen{" "}
                                                    {formatLastSeen(session.first_seen_at)}
                                                    {" · "}Last seen{" "}
                                                    {formatLastSeen(session.last_seen_at)}
                                                </p>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>

                            <div className="space-y-3 border-t pt-4">
                                <p className="text-subtle-foreground text-[11px] font-semibold tracking-wide uppercase">
                                    Workspaces ({workspaces.length})
                                </p>
                                {workspacesLoading ? (
                                    <div className="flex justify-center py-6">
                                        <Loader2 className="size-6 animate-spin text-muted-foreground" />
                                    </div>
                                ) : workspaces.length === 0 ? (
                                    <p className="text-sm text-muted-foreground italic">
                                        No owned workspaces
                                    </p>
                                ) : (
                                    workspaces.map((ws) => (
                                        <div
                                            key={ws.id}
                                            className="bg-raised space-y-2 rounded-lg border p-3"
                                        >
                                            <div>
                                                <p className="text-sm font-medium">
                                                    {ws.name || "Untitled"}
                                                </p>
                                                <p className="text-xs text-muted-foreground">
                                                    {ws.file_count} files
                                                    {ws.last_updated
                                                        ? ` · ${ws.last_updated}`
                                                        : ""}
                                                </p>
                                            </div>
                                            <Select
                                                onValueChange={(ownerId) =>
                                                    transferWorkspace(ws.id, ownerId)
                                                }
                                            >
                                                <SelectTrigger className="h-8 text-xs">
                                                    <SelectValue placeholder="Transfer to..." />
                                                </SelectTrigger>
                                                <SelectContent>
                                                    {users
                                                        .filter((u) => u.id !== selected.id)
                                                        .map((u) => (
                                                            <SelectItem
                                                                key={u.id}
                                                                value={u.id}
                                                            >
                                                                {userLabel(u)}
                                                            </SelectItem>
                                                        ))}
                                                </SelectContent>
                                            </Select>
                                        </div>
                                    ))
                                )}
                            </div>

                            <div className="flex flex-wrap gap-2 border-t pt-4">
                                <Button
                                    variant="outline"
                                    className="flex-1"
                                    disabled={actionBusy || selected.id === currentUser.id}
                                    onClick={() => toggleAdmin(selected)}
                                >
                                    {isUserAdmin(selected) ? "Demote" : "Promote"}
                                </Button>
                                <AlertDialog>
                                    <AlertDialogTrigger asChild>
                                        <Button
                                            variant="destructive"
                                            className="flex-1"
                                            disabled={
                                                actionBusy ||
                                                selected.id === currentUser.id
                                            }
                                        >
                                            <Trash2 className="mr-1.5 size-4" />
                                            Delete
                                        </Button>
                                    </AlertDialogTrigger>
                                    <AlertDialogContent>
                                        <AlertDialogHeader>
                                            <AlertDialogTitle>
                                                Delete {selected.email}?
                                            </AlertDialogTitle>
                                            <AlertDialogDescription>
                                                This cannot be undone. The user and their
                                                associated data may be permanently removed.
                                            </AlertDialogDescription>
                                        </AlertDialogHeader>
                                        <AlertDialogFooter>
                                            <AlertDialogCancel>Cancel</AlertDialogCancel>
                                            <AlertDialogAction
                                                variant="destructive"
                                                onClick={() => deleteUser(selected)}
                                            >
                                                Delete user
                                            </AlertDialogAction>
                                        </AlertDialogFooter>
                                    </AlertDialogContent>
                                </AlertDialog>
                            </div>
                        </CardContent>
                    </Card>
                )}
            </div>

            <Card className="gap-4 rounded-xl py-5 shadow-card">
                <CardHeader>
                    <div className="flex items-center gap-2">
                        <Globe className="size-4 text-muted-foreground" />
                        <CardTitle className="text-base">
                            Anonymous access requests
                        </CardTitle>
                        <Badge variant="secondary">{anonRequests.length}</Badge>
                    </div>
                    <CardDescription>
                        Approve or deny anonymous API access. Admins are emailed when
                        new requests arrive.
                    </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                    {anonLoading ? (
                        <div className="flex justify-center py-8">
                            <Loader2 className="size-6 animate-spin text-muted-foreground" />
                        </div>
                    ) : anonRequests.length === 0 ? (
                        <p className="text-sm text-muted-foreground italic">
                            No pending anonymous access requests.
                        </p>
                    ) : (
                        anonRequests.map((req) => (
                            <div
                                key={req.id}
                                className="bg-raised space-y-3 rounded-lg border p-4"
                            >
                                <div className="flex flex-wrap items-start justify-between gap-3">
                                    <div className="space-y-1">
                                        <p className="font-data text-sm font-medium">
                                            {req.client_ip}
                                        </p>
                                        <p className="text-xs text-muted-foreground flex items-center gap-1">
                                            <MapPin className="size-3" />
                                            {req.location}
                                        </p>
                                        {req.user_agent && (
                                            <p className="text-xs text-muted-foreground break-all">
                                                {req.user_agent}
                                            </p>
                                        )}
                                        <p className="text-subtle-foreground font-data text-[11px]">
                                            {new Date(req.created_at).toLocaleString()}
                                        </p>
                                    </div>
                                    <div className="flex gap-2">
                                        <Button
                                            size="sm"
                                            disabled={actionBusy}
                                            onClick={() =>
                                                decideAnonymousRequest(req.id, "approve")
                                            }
                                        >
                                            Approve
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="outline"
                                            disabled={actionBusy}
                                            onClick={() =>
                                                decideAnonymousRequest(req.id, "deny")
                                            }
                                        >
                                            Deny
                                        </Button>
                                    </div>
                                </div>
                            </div>
                        ))
                    )}
                </CardContent>
            </Card>
        </div>
    );
}
