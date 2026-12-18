// src/components/auth/settings-tabs.ts
// The settings page's tab list, kept apart from the page so the command
// palette can index the tabs (with their blurbs) without pulling the whole
// settings chunk into the dashboard bundle.
import type { ElementType } from "react";
import { Link2, Lock, Palette, Radio, ShieldCheck, User, UserCircle } from "lucide-react";

export type SettingsTab =
    | "profile"
    | "account"
    | "security"
    | "mfa"
    | "pyprobe"
    | "connected"
    | "appearance";

export interface SettingsTabMeta {
    id: SettingsTab;
    label: string;
    icon: ElementType;
    title: string;
    blurb: string;
}

export const SETTINGS_TABS: SettingsTabMeta[] = [
    { id: "profile", label: "Profile", icon: User, title: "Profile", blurb: "How you appear to collaborators across shared workspaces." },
    { id: "account", label: "Account", icon: UserCircle, title: "Account", blurb: "Your email address and irreversible account actions." },
    { id: "security", label: "Security", icon: Lock, title: "Security", blurb: "Password and sign-in protection for this account." },
    { id: "mfa", label: "Two-Factor Auth", icon: ShieldCheck, title: "Two-factor authentication", blurb: "A second factor protects the account even if the password leaks." },
    { id: "pyprobe", label: "pyProbe", icon: Radio, title: "pyProbe", blurb: "Access tokens for the pyProbe bench client." },
    { id: "connected", label: "Connected", icon: Link2, title: "Connected accounts", blurb: "OAuth providers linked to this account." },
    { id: "appearance", label: "Appearance", icon: Palette, title: "Appearance", blurb: "How LabNexus looks on this device." },
];
