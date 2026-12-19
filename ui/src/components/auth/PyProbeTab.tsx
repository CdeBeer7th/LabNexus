import { useCallback, useEffect, useState } from "react";
import {
    Check,
    Copy,
    KeyRound,
    Loader2,
    Plus,
    Trash2,
    TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";
import { LoadError } from "@/components/common/LoadError";

import { useAuth } from "@/contexts/auth-context";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
    Card,
    CardContent,
    CardDescription,
    CardHeader,
    CardTitle,
} from "@/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select";

/** A token as listed in this tab — the secret itself is never returned here. */
interface PyProbeToken {
    id: string;
    name: string;
    token_prefix: string;
    created_at: string;
    expires_at: string;
    last_used_at: string | null;
    expired: boolean;
}

/** The creation response, which carries the raw secret exactly once. */
interface PyProbeTokenCreated extends PyProbeToken {
    token: string;
}

const EXPIRY_OPTIONS = [
    { value: "7", label: "7 days" },
    { value: "30", label: "30 days" },
    { value: "90", label: "90 days" },
    { value: "180", label: "180 days" },
    { value: "365", label: "1 year" },
];

const formatDate = (iso: string) =>
    new Date(iso).toLocaleDateString(undefined, {
        year: "numeric",
        month: "short",
        day: "numeric",
    });

function CopyButton({ value }: { value: string }) {
    const [copied, setCopied] = useState(false);

    const handleCopy = async () => {
        try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
        } catch {
            toast.error("Could not copy to clipboard — select and copy manually.");
        }
    };

    return (
        <Button type="button" variant="outline" size="sm" onClick={handleCopy}>
            {copied ? (
                <Check className="mr-1.5 size-3.5" />
            ) : (
                <Copy className="mr-1.5 size-3.5" />
            )}
            {copied ? "Copied" : "Copy"}
        </Button>
    );
}

/**
 * The one and only time the raw token is visible. Kept on screen until the
 * user explicitly dismisses it — a toast would be gone before they had pasted
 * it into a bench config, and there is no way to recover it afterwards.
 */
function NewTokenPanel({
    created,
    onDismiss,
}: {
    created: PyProbeTokenCreated;
    onDismiss: () => void;
}) {
    return (
        <div className="space-y-3 rounded-lg border border-primary/40 bg-primary/5 p-4">
            <div className="flex items-start gap-2">
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-primary" />
                <div className="space-y-1">
                    <p className="text-sm font-medium">
                        Copy “{created.name}” now
                    </p>
                    <p className="text-xs text-muted-foreground">
                        This is the only time the token is shown. Only a hash is
                        stored, so it cannot be retrieved again — if you lose it,
                        delete this token and create another.
                    </p>
                </div>
            </div>
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <code className="min-w-0 flex-1 overflow-x-auto rounded-md border bg-background px-3 py-2 font-mono text-xs">
                    {created.token}
                </code>
                <div className="flex gap-2">
                    <CopyButton value={created.token} />
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={onDismiss}
                    >
                        Done
                    </Button>
                </div>
            </div>
        </div>
    );
}

function TokenRow({
    token,
    onDelete,
    busy,
}: {
    token: PyProbeToken;
    onDelete: (token: PyProbeToken) => void;
    busy: boolean;
}) {
    return (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border bg-muted/30 p-3">
            <KeyRound className="size-4 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2">
                    <p className="truncate text-sm font-medium">{token.name}</p>
                    {token.expired && <Badge variant="destructive">Expired</Badge>}
                </div>
                <p className="truncate font-mono text-xs text-muted-foreground">
                    {token.token_prefix}…
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                    Created {formatDate(token.created_at)} ·{" "}
                    {token.expired ? "Expired" : "Expires"}{" "}
                    {formatDate(token.expires_at)} ·{" "}
                    {token.last_used_at
                        ? `Last used ${formatDate(token.last_used_at)}`
                        : "Never used"}
                </p>
            </div>
            <AlertDialog>
                <AlertDialogTrigger asChild>
                    <Button variant="outline" size="sm" disabled={busy}>
                        <Trash2 className="mr-1.5 size-3.5" />
                        Delete
                    </Button>
                </AlertDialogTrigger>
                <AlertDialogContent>
                    <AlertDialogHeader>
                        <AlertDialogTitle>Delete “{token.name}”?</AlertDialogTitle>
                        <AlertDialogDescription>
                            Any pyProbe install still using this token will stop
                            being able to sync. This cannot be undone.
                        </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                        <AlertDialogCancel>Cancel</AlertDialogCancel>
                        <AlertDialogAction
                            variant="destructive"
                            onClick={() => onDelete(token)}
                        >
                            Delete token
                        </AlertDialogAction>
                    </AlertDialogFooter>
                </AlertDialogContent>
            </AlertDialog>
        </div>
    );
}

export function PyProbeTab() {
    const { user, apiFetch } = useAuth();

    const [tokens, setTokens] = useState<PyProbeToken[]>([]);
    const [failed, setFailed] = useState(false);
    const [loading, setLoading] = useState(true);
    const [name, setName] = useState("");
    const [expiresInDays, setExpiresInDays] = useState("90");
    const [creating, setCreating] = useState(false);
    const [deletingId, setDeletingId] = useState<string | null>(null);
    const [created, setCreated] = useState<PyProbeTokenCreated | null>(null);

    const loadTokens = useCallback(async () => {
        try {
            const response = await apiFetch("/api/pyprobe/tokens", {
                credentials: "include",
            });
            if (!response.ok) throw new Error("Failed to load tokens");
            setTokens((await response.json()) as PyProbeToken[]);
            setFailed(false);
        } catch {
            setFailed(true);
            toast.error("Failed to load pyProbe tokens");
        } finally {
            setLoading(false);
        }
    }, [apiFetch]);

    useEffect(() => {
        void loadTokens();
    }, [loadTokens]);

    const handleCreate = async (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = name.trim();
        if (!trimmed) {
            toast.error("Give the token a name so you can recognise it later.");
            return;
        }

        setCreating(true);
        try {
            const response = await apiFetch("/api/pyprobe/tokens", {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    name: trimmed,
                    expires_in_days: Number(expiresInDays),
                }),
            });
            if (!response.ok) {
                const detail = await response
                    .json()
                    .then((d) => (typeof d?.detail === "string" ? d.detail : null))
                    .catch(() => null);
                throw new Error(detail ?? "Failed to create token");
            }
            const body = (await response.json()) as PyProbeTokenCreated;
            setCreated(body);
            setName("");
            await loadTokens();
            toast.success("pyProbe token created");
        } catch (err) {
            toast.error(
                err instanceof Error ? err.message : "Failed to create token",
            );
        } finally {
            setCreating(false);
        }
    };

    const handleDelete = async (token: PyProbeToken) => {
        setDeletingId(token.id);
        try {
            const response = await apiFetch(`/api/pyprobe/tokens/${token.id}`, {
                method: "DELETE",
                credentials: "include",
            });
            if (!response.ok) throw new Error("Failed to delete token");
            // If the freshly-minted secret is still on screen, it now refers to
            // a token that no longer exists — clear it rather than leave a dead
            // value the user might paste into a config.
            setCreated((prev) => (prev?.id === token.id ? null : prev));
            setTokens((prev) => prev.filter((t) => t.id !== token.id));
            toast.success(`Deleted “${token.name}”`);
        } catch {
            toast.error("Failed to delete token");
        } finally {
            setDeletingId(null);
        }
    };

    return (
        <>
            <Card>
                <CardHeader>
                    <CardTitle>pyProbe access tokens</CardTitle>
                    <CardDescription>
                        pyProbe runs unattended next to an instrument, so it cannot
                        complete the browser sign-in. Give it a token instead — it
                        authenticates with your email address and the token, and you
                        can revoke it here at any time.
                    </CardDescription>
                </CardHeader>
                <CardContent className="space-y-6">
                    <form
                        onSubmit={handleCreate}
                        className="flex flex-col gap-3 sm:flex-row sm:items-end"
                    >
                        <Field className="flex-1">
                            <FieldLabel htmlFor="pyprobe-token-name">
                                Token name
                            </FieldLabel>
                            <Input
                                id="pyprobe-token-name"
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                placeholder="Bench 3 — SpectraMax"
                                maxLength={100}
                                disabled={creating}
                            />
                            <FieldDescription>
                                Names the machine this token belongs to.
                            </FieldDescription>
                        </Field>
                        <Field className="sm:w-40">
                            <FieldLabel htmlFor="pyprobe-token-expiry">
                                Expires after
                            </FieldLabel>
                            <Select
                                value={expiresInDays}
                                onValueChange={setExpiresInDays}
                                disabled={creating}
                            >
                                <SelectTrigger id="pyprobe-token-expiry">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {EXPIRY_OPTIONS.map((opt) => (
                                        <SelectItem key={opt.value} value={opt.value}>
                                            {opt.label}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </Field>
                        <Button
                            type="submit"
                            disabled={creating}
                            className="sm:mb-[1.375rem]"
                        >
                            {creating ? (
                                <Loader2 className="mr-1.5 size-4 animate-spin" />
                            ) : (
                                <Plus className="mr-1.5 size-4" />
                            )}
                            Create token
                        </Button>
                    </form>

                    {created && (
                        <NewTokenPanel
                            created={created}
                            onDismiss={() => setCreated(null)}
                        />
                    )}

                    <div className="space-y-3">
                        <p className="text-sm font-medium">Your tokens</p>
                        {loading ? (
                            <div className="flex justify-center py-8">
                                <Loader2 className="size-8 animate-spin text-muted-foreground" />
                            </div>
                        ) : failed && tokens.length === 0 ? (
                            <LoadError message="Your tokens could not be loaded." onRetry={() => void loadTokens()} />
                        ) : tokens.length === 0 ? (
                            <p className="rounded-lg border border-dashed p-6 text-center text-sm text-muted-foreground">
                                No pyProbe tokens yet. Create one above to connect a
                                bench client.
                            </p>
                        ) : (
                            tokens.map((token) => (
                                <TokenRow
                                    key={token.id}
                                    token={token}
                                    busy={deletingId === token.id}
                                    onDelete={handleDelete}
                                />
                            ))
                        )}
                    </div>
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle>Connecting pyProbe</CardTitle>
                    <CardDescription>
                        Point the bench client at this server and give it the two
                        values below.
                    </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                    <div className="space-y-1.5">
                        <p className="text-sm font-medium">Account email</p>
                        <code className="block overflow-x-auto rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs">
                            {user?.email}
                        </code>
                    </div>
                    <div className="space-y-1.5">
                        <p className="text-sm font-medium">Token exchange endpoint</p>
                        <code className="block overflow-x-auto rounded-md border bg-muted/40 px-3 py-2 font-mono text-xs">
                            POST {window.location.origin}/auth/pyprobe/token
                        </code>
                        <p className="text-xs text-muted-foreground">
                            Send{" "}
                            <code className="font-mono">
                                {'{"email": "…", "token": "…"}'}
                            </code>
                            . The reply is a bearer session that expires with the
                            token, whichever comes first.
                        </p>
                    </div>
                    <div className="space-y-1.5">
                        <p className="text-sm font-medium">Where uploads land</p>
                        <p className="text-xs text-muted-foreground">
                            Spectrometer files synced without a workspace go to your{" "}
                            <span className="font-medium text-foreground">Pyprobe</span>{" "}
                            workspace, which is created the first time it is needed.
                        </p>
                    </div>
                </CardContent>
            </Card>
        </>
    );
}
