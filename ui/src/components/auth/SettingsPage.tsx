import { useEffect, useState, type ReactNode } from "react";
import { Link, Navigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { LoadError } from "@/components/common/LoadError";
import {
    AlertCircle,
    ArrowLeft,
    CheckCircle,
    Flame,
    Link2,
    Moon,
    Palette,
    ShieldCheck,
    Sun,
    Unlink,
} from "lucide-react";

import { isAdminUser, useAuth, type AuthUser } from "@/contexts/auth-context";
import { PasswordRequirements } from "@/components/common/PasswordRequirements";
import { passwordPolicyErrors } from "@/utils/password-policy";
import { MFATab } from "@/components/auth/MFATab";
import { PyProbeTab } from "@/components/auth/PyProbeTab";
import { useTheme } from "@/hooks/use-theme";
import { UserMonogram, initialsFor } from "@/components/user-monogram";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
    Field,
    FieldDescription,
    FieldError,
    FieldGroup,
    FieldLabel,
} from "@/components/ui/field";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { prefetch } from "@/lib/route-prefetch";
import { cn } from "@/lib/utils";

const PROVIDERS = [
    { name: "apple", label: "Apple", icon: "/staticz/Apple.svg" },
    { name: "google", label: "Google", icon: "/staticz/Google.svg" },
    { name: "microsoft", label: "Microsoft", icon: "/staticz/ms.svg" },
    { name: "orcid", label: "ORCID iD", icon: "/staticz/orcid-icon.svg" },
] as const;

import { SETTINGS_TABS as TABS, type SettingsTab } from "@/components/auth/settings-tabs";

/**
 * One card per concern: a titled header, the fields, and a footer holding the
 * single action plus a note on what it does. The danger zone is the same card
 * with its title in danger ink — separated by ink, not by a red panel.
 */
export function SettingsCard({
    title,
    description,
    children,
    action,
    note,
    danger,
}: {
    title: string;
    description?: string;
    children: ReactNode;
    action?: ReactNode;
    note?: ReactNode;
    danger?: boolean;
}) {
    return (
        <section className="bg-card overflow-hidden rounded-xl border shadow-card">
            <div className="border-border-soft border-b px-4.5 py-3.5">
                <h2 className={cn("text-[15px] font-semibold", danger && "text-danger")}>{title}</h2>
                {description && <p className="text-muted-foreground mt-0.5 text-[13px]">{description}</p>}
            </div>
            <div className="flex flex-col gap-4 px-4.5 py-4">
                {children}
                {(action || note) && (
                    <div className="flex flex-wrap items-center gap-3">
                        {action}
                        {note && <span className="text-subtle-foreground text-xs">{note}</span>}
                    </div>
                )}
            </div>
        </section>
    );
}

function ProfileTab({
    user,
    onSaved,
}: {
    user: AuthUser;
    onSaved: (updated: AuthUser) => void;
}) {
    const [displayName, setDisplayName] = useState(user.display_name ?? "");
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        setDisplayName(user.display_name ?? "");
    }, [user.display_name]);

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();
        setSaving(true);
        try {
            const response = await fetch("/users/me", {
                method: "PATCH",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ display_name: displayName }),
            });
            if (!response.ok) throw new Error("Failed to update profile");
            const updated = (await response.json()) as AuthUser;
            onSaved(updated);
            toast.success("Profile updated");
        } catch {
            toast.error("Failed to update profile");
        } finally {
            setSaving(false);
        }
    };

    return (
        <SettingsCard
            title="Profile"
            description="How you appear to collaborators"
            action={
                <Button type="submit" form="profile-form" disabled={saving || displayName === (user.display_name ?? "")}>
                    {saving && <Spinner />}
                    Save changes
                </Button>
            }
            note="Visible to anyone you share a workspace with"
        >
            <div className="bg-raised flex items-center gap-3.5 rounded-lg border p-3.5">
                <UserMonogram initials={initialsFor(displayName || user.email)} className="size-12 text-base" />
                <div>
                    <p className="text-sm font-semibold">Profile photo</p>
                    <p className="text-subtle-foreground text-xs">Avatar uploads are not yet supported — your initials are shown instead.</p>
                </div>
            </div>
            <form id="profile-form" onSubmit={handleSave}>
                <FieldGroup>
                    <Field>
                        <FieldLabel htmlFor="display-name">Display name</FieldLabel>
                        <Input
                            id="display-name"
                            value={displayName}
                            onChange={(e) => setDisplayName(e.target.value)}
                            className="bg-raised"
                        />
                        <FieldDescription>Shown on documents you author and on shared workspaces.</FieldDescription>
                    </Field>
                </FieldGroup>
            </form>
        </SettingsCard>
    );
}

function AccountTab({
    user,
    onSaved,
}: {
    user: AuthUser;
    onSaved: (updated: AuthUser) => void;
}) {
    const [email, setEmail] = useState(user.email);
    const [currentPassword, setCurrentPassword] = useState("");
    const [saving, setSaving] = useState(false);
    const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

    useEffect(() => {
        setEmail(user.email);
    }, [user.email]);

    const emailChanged = email !== user.email;

    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!emailChanged) return;
        if (!currentPassword) {
            setFieldErrors({ currentPassword: "Enter your current password to confirm this change" });
            return;
        }
        setFieldErrors({});
        setSaving(true);
        try {
            const response = await fetch("/users/me", {
                method: "PATCH",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email, current_password: currentPassword }),
            });
            if (!response.ok) {
                const error = await response.json().catch(() => null);
                if (error?.detail?.code === "UPDATE_USER_INVALID_PASSWORD") {
                    setFieldErrors({ currentPassword: "Incorrect password" });
                    return;
                }
                if (error?.detail === "UPDATE_USER_EMAIL_ALREADY_EXISTS") {
                    setFieldErrors({ email: "That email is already in use" });
                    return;
                }
                throw new Error("Failed to update email");
            }
            const updated = (await response.json()) as AuthUser;
            onSaved(updated);
            setCurrentPassword("");
            toast.success("Email updated. Check your inbox to verify the new address.");
        } catch {
            toast.error("Failed to update email");
        } finally {
            setSaving(false);
        }
    };

    return (
        <>
            <SettingsCard
                title="Email address"
                description="Primary address for account notifications"
                action={
                    <Button type="submit" form="account-form" disabled={saving || !emailChanged}>
                        {saving && <Spinner />}
                        Update email
                    </Button>
                }
                note="Requires re-verification"
            >
                <form id="account-form" onSubmit={handleSave}>
                    <FieldGroup>
                        <Field data-invalid={!!fieldErrors.email}>
                            <FieldLabel htmlFor="email">Email</FieldLabel>
                            <Input
                                id="email"
                                type="email"
                                value={email}
                                onChange={(e) => setEmail(e.target.value)}
                                aria-invalid={!!fieldErrors.email}
                                className="bg-raised"
                            />
                            <FieldDescription>
                                {user.is_verified ? (
                                    <span className="text-success flex items-center gap-1.5">
                                        <CheckCircle className="size-3.5" />
                                        Verified
                                    </span>
                                ) : (
                                    <span className="text-warning flex items-center gap-1.5">
                                        <AlertCircle className="size-3.5" />
                                        Unverified
                                    </span>
                                )}
                            </FieldDescription>
                            <FieldError errors={fieldErrors.email ? [{ message: fieldErrors.email }] : undefined} />
                        </Field>
                        {emailChanged && (
                            <Field data-invalid={!!fieldErrors.currentPassword}>
                                <FieldLabel htmlFor="account-current-password">Current password</FieldLabel>
                                <Input
                                    id="account-current-password"
                                    type="password"
                                    value={currentPassword}
                                    onChange={(e) => setCurrentPassword(e.target.value)}
                                    autoComplete="current-password"
                                    aria-invalid={!!fieldErrors.currentPassword}
                                    className="bg-raised"
                                />
                                <FieldDescription>Required to confirm changing your email address.</FieldDescription>
                                <FieldError
                                    errors={fieldErrors.currentPassword ? [{ message: fieldErrors.currentPassword }] : undefined}
                                />
                            </Field>
                        )}
                    </FieldGroup>
                </form>
            </SettingsCard>
            <SettingsCard
                title="Danger zone"
                description="Irreversible account actions"
                danger
                action={
                    <Button variant="destructive" disabled>
                        Delete account
                    </Button>
                }
                note="Contact an administrator to delete your account. Workspaces you own are deleted with it."
            >
                <p className="text-muted-foreground text-[13px]">
                    Self-service deletion is not available yet.
                </p>
            </SettingsCard>
        </>
    );
}

function SecurityTab() {
    const { user } = useAuth();
    const [currentPassword, setCurrentPassword] = useState("");
    const [password, setPassword] = useState("");
    const [confirmPassword, setConfirmPassword] = useState("");
    const [saving, setSaving] = useState(false);
    const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

    const clearError = (key: string) =>
        setFieldErrors((prev) => {
            if (!(key in prev)) return prev;
            const next = { ...prev };
            delete next[key];
            return next;
        });

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        const errs: Record<string, string> = {};
        if (!currentPassword) {
            errs.currentPassword = "Enter your current password";
        }
        const policyErrors = passwordPolicyErrors(password, user?.email);
        if (policyErrors.length > 0) {
            // Same rules the server applies, so the request that would come
            // back with this exact wording is never made.
            errs.password = policyErrors[0];
        }
        if (password !== confirmPassword) {
            errs.confirmPassword = "Passwords do not match";
        }
        if (Object.keys(errs).length > 0) {
            setFieldErrors(errs);
            return;
        }
        setFieldErrors({});
        setSaving(true);
        try {
            const response = await fetch("/users/me", {
                method: "PATCH",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ password, current_password: currentPassword }),
            });
            if (!response.ok) {
                const error = await response.json().catch(() => null);
                if (error?.detail?.code === "UPDATE_USER_INVALID_PASSWORD") {
                    // One code covers two different failures: the current
                    // password being wrong, and the *new* one being rejected by
                    // the server-side policy. Split on the reason so the user
                    // is sent to the right field.
                    const reason: string = error.detail.reason ?? "";
                    if (reason.toLowerCase().includes("current password")) {
                        setFieldErrors({ currentPassword: "Incorrect password" });
                    } else {
                        setFieldErrors({ password: reason || "Password does not meet the requirements" });
                    }
                    return;
                }
                throw new Error("Failed to update password");
            }
            setCurrentPassword("");
            setPassword("");
            setConfirmPassword("");
            toast.success("Password updated");
        } catch {
            toast.error("Failed to update password");
        } finally {
            setSaving(false);
        }
    };

    return (
        <SettingsCard
            title="Password"
            description="Change your account password"
            action={
                <Button type="submit" form="security-form" disabled={saving}>
                    {saving && <Spinner />}
                    Change password
                </Button>
            }
            note="The checklist under the new password shows every rule the server applies"
        >
            <form id="security-form" onSubmit={handleSubmit}>
                <FieldGroup>
                    <Field data-invalid={!!fieldErrors.currentPassword}>
                        <FieldLabel htmlFor="current-password">Current password</FieldLabel>
                        <Input
                            id="current-password"
                            type="password"
                            value={currentPassword}
                            onChange={(e) => {
                                setCurrentPassword(e.target.value);
                                clearError("currentPassword");
                            }}
                            autoComplete="current-password"
                            aria-invalid={!!fieldErrors.currentPassword}
                            className="bg-raised"
                        />
                        <FieldError
                            errors={fieldErrors.currentPassword ? [{ message: fieldErrors.currentPassword }] : undefined}
                        />
                    </Field>
                    <Field data-invalid={!!fieldErrors.password}>
                        <FieldLabel htmlFor="new-password">New password</FieldLabel>
                        <Input
                            id="new-password"
                            type="password"
                            value={password}
                            onChange={(e) => {
                                setPassword(e.target.value);
                                clearError("password");
                            }}
                            autoComplete="new-password"
                            aria-invalid={!!fieldErrors.password}
                            aria-describedby="new-password-requirements"
                            className="bg-raised"
                        />
                        <PasswordRequirements id="new-password-requirements" password={password} email={user?.email} />
                        <FieldError errors={fieldErrors.password ? [{ message: fieldErrors.password }] : undefined} />
                    </Field>
                    <Field data-invalid={!!fieldErrors.confirmPassword}>
                        <FieldLabel htmlFor="confirm-password">Confirm new password</FieldLabel>
                        <Input
                            id="confirm-password"
                            type="password"
                            value={confirmPassword}
                            onChange={(e) => {
                                setConfirmPassword(e.target.value);
                                clearError("confirmPassword");
                            }}
                            autoComplete="new-password"
                            aria-invalid={!!fieldErrors.confirmPassword}
                            className="bg-raised"
                        />
                        <FieldError
                            errors={fieldErrors.confirmPassword ? [{ message: fieldErrors.confirmPassword }] : undefined}
                        />
                    </Field>
                </FieldGroup>
            </form>
        </SettingsCard>
    );
}

function ConnectedTab() {
    const { associateWithOAuth } = useAuth();
    const [linkedAccounts, setLinkedAccounts] = useState<Record<string, boolean> | null>(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        void fetchLinkedAccounts();
    }, []);

    const fetchLinkedAccounts = async () => {
        try {
            const response = await fetch("/auth/user/linked-accounts", {
                credentials: "include",
            });
            if (!response.ok) throw new Error("Failed to fetch linked accounts");
            setLinkedAccounts(await response.json());
        } catch {
            toast.error("Failed to fetch linked accounts");
        } finally {
            setLoading(false);
        }
    };

    const handleOAuthLink = (provider: string) => {
        localStorage.setItem("returnTo", window.location.pathname);
        void associateWithOAuth(provider);
    };

    const handleUnlinkAccount = async (provider: string) => {
        try {
            const response = await fetch(`/auth/user/unlink/${provider}`, {
                method: "POST",
                credentials: "include",
            });
            if (!response.ok) throw new Error("Failed to unlink");
            setLinkedAccounts((prev) => ({ ...prev, [provider]: false }));
            toast.success(`Successfully unlinked ${provider} account`);
        } catch {
            toast.error(`Failed to unlink ${provider} account`);
        }
    };

    return (
        <SettingsCard
            title="Connected accounts"
            description="Link OAuth providers to sign in with a single click"
            note="You can always sign in with your password"
        >
            {loading ? (
                <div className="flex flex-col gap-2" aria-busy="true">
                    <Skeleton className="h-14 rounded-lg" />
                    <Skeleton className="h-14 rounded-lg" />
                    <Skeleton className="h-14 rounded-lg" />
                </div>
            ) : linkedAccounts === null ? (
                <LoadError
                    message="Your connected accounts could not be loaded."
                    onRetry={() => {
                        setLoading(true);
                        void fetchLinkedAccounts();
                    }}
                />
            ) : (
                <div className="flex flex-col gap-2">
                    {PROVIDERS.filter((p) => p.name in linkedAccounts).map((p) => {
                        const linked = linkedAccounts[p.name];
                        return (
                            <div key={p.name} className="bg-raised flex items-center gap-3 rounded-lg border p-3">
                                <img src={p.icon} alt="" className="size-7 rounded-full" />
                                <div className="min-w-0 flex-1">
                                    <p className="text-sm font-semibold">{p.label}</p>
                                    <p className={cn("text-xs", linked ? "text-success" : "text-subtle-foreground")}>
                                        {linked ? "Connected" : "Not connected"}
                                    </p>
                                </div>
                                {linked ? (
                                    <Button variant="outline" size="sm" onClick={() => handleUnlinkAccount(p.name)}>
                                        <Unlink />
                                        Unlink
                                    </Button>
                                ) : (
                                    <Button size="sm" variant="outline" onClick={() => handleOAuthLink(p.name)}>
                                        <Link2 />
                                        Connect
                                    </Button>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}
        </SettingsCard>
    );
}

function AppearanceTab() {
    const { theme, setTheme } = useTheme();

    const options = [
        { value: "light" as const, label: "Light", icon: Sun },
        { value: "dark" as const, label: "Dark", icon: Moon },
        { value: "gruvbox" as const, label: "Gruvbox", icon: Flame },
        { value: "system" as const, label: "Follow system", icon: Palette },
    ];

    return (
        <SettingsCard
            title="Theme"
            description="Light, true dark, the warm Gruvbox dark, or follow the system preference"
            note="Applies to this browser. The header toggle cycles light → dark → gruvbox."
        >
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" role="radiogroup" aria-label="Theme">
                {options.map((opt) => {
                    const Icon = opt.icon;
                    const active = theme === opt.value;
                    return (
                        <button
                            key={opt.value}
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() => setTheme(opt.value)}
                            className={cn(
                                "flex cursor-pointer flex-col items-center gap-2 rounded-lg border p-4 text-sm font-semibold transition-colors",
                                active
                                    ? "border-brand bg-brand-wash text-brand ring-brand ring-1"
                                    : "bg-raised text-muted-foreground hover:text-foreground",
                            )}
                        >
                            <Icon className="size-5" />
                            {opt.label}
                        </button>
                    );
                })}
            </div>
        </SettingsCard>
    );
}

export default function SettingsPage() {
    const { user, setUser } = useAuth();
    const { tab: tabParam } = useParams<{ tab?: string }>();

    if (!user) return null;

    // /settings alone (no :tab segment) has no canonical content of its own,
    // and an unrecognized :tab segment isn't a real tab either — redirect to
    // the first tab so the URL always reflects what's actually shown.
    if (!tabParam || !TABS.some((t) => t.id === tabParam)) {
        return <Navigate to={`/settings/${TABS[0].id}`} replace />;
    }

    const tab = tabParam as SettingsTab;
    const meta = TABS.find((t) => t.id === tab)!;

    return (
        <div className="flex flex-col gap-6">
            <div className="flex flex-wrap items-center gap-3">
                <h1 className="text-[22px] font-semibold tracking-[-0.02em]">Settings</h1>
                <Button variant="outline" size="sm" asChild className="ml-auto" onPointerEnter={() => prefetch("import")}>
                    <Link to="/dash">
                        <ArrowLeft />
                        Back to dashboard
                    </Link>
                </Button>
            </div>

            <div className="grid gap-6 lg:grid-cols-[224px_1fr] lg:gap-8">
                <aside className="bg-sidebar flex flex-col gap-0.5 self-start rounded-xl border p-2.5 lg:sticky lg:top-20">
                    <div className="text-subtle-foreground px-2.5 pt-1 pb-2 text-xs font-semibold">Account</div>
                    {TABS.map((t) => {
                        const Icon = t.icon;
                        const active = tab === t.id;
                        return (
                            <Link
                                key={t.id}
                                to={`/settings/${t.id}`}
                                aria-current={active ? "page" : undefined}
                                className={cn(
                                    "flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors",
                                    active
                                        ? "bg-brand-wash text-brand font-semibold"
                                        : "text-muted-foreground hover:bg-accent hover:text-foreground",
                                )}
                            >
                                <Icon className="size-4 shrink-0" />
                                {t.label}
                            </Link>
                        );
                    })}
                    {isAdminUser(user) && (
                        <>
                            <div className="bg-border-soft mx-2.5 my-2 h-px" />
                            <Link
                                to="/admin"
                                onPointerEnter={() => prefetch("admin")}
                                className="text-muted-foreground hover:bg-accent hover:text-foreground flex h-9 items-center gap-2.5 rounded-md px-2.5 text-sm transition-colors"
                            >
                                <ShieldCheck className="size-4 shrink-0" />
                                Admin
                            </Link>
                        </>
                    )}
                </aside>

                <div className="flex min-w-0 max-w-3xl flex-col gap-5">
                    <div>
                        <h2 className="text-[26px] font-semibold tracking-[-0.02em]">{meta.title}</h2>
                        <p className="text-muted-foreground mt-1.5 text-sm">{meta.blurb}</p>
                    </div>
                    {tab === "profile" && <ProfileTab user={user} onSaved={setUser} />}
                    {tab === "account" && <AccountTab user={user} onSaved={setUser} />}
                    {tab === "security" && <SecurityTab />}
                    {tab === "mfa" && <MFATab />}
                    {tab === "pyprobe" && <PyProbeTab />}
                    {tab === "connected" && <ConnectedTab />}
                    {tab === "appearance" && <AppearanceTab />}
                </div>
            </div>
        </div>
    );
}
