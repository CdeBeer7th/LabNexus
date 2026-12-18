export interface DocsNavItem {
    title: string;
    href: string;
}

export interface DocsNavGroup {
    title: string;
    items: DocsNavItem[];
}

export const docsNav: DocsNavGroup[] = [
    {
        title: "Getting Started",
        items: [
            { title: "Introduction", href: "introduction" },
            { title: "Prerequisites", href: "prerequisites" },
            { title: "Creating an account", href: "creating-an-account" },
            { title: "Verifying your email", href: "email-verification" },
            { title: "Signing in", href: "signing-in" },
        ],
    },
    {
        title: "Core Concepts",
        items: [
            { title: "Workspaces", href: "workspaces" },
            { title: "The EnzymeML document model", href: "enzymeml-model" },
        ],
    },
    {
        title: "Working with Data",
        items: [
            { title: "Importing data", href: "importing-data" },
            { title: "The Canvas editor", href: "canvas-editor" },
            { title: "Exporting documents", href: "exporting" },
            { title: "Upgrading v1 documents to v2", href: "converting" },
            { title: "Managing your files", href: "managing-files" },
        ],
    },
    {
        title: "Account & Security",
        items: [
            { title: "Profile & settings", href: "profile-settings" },
            { title: "Two-factor authentication", href: "two-factor-auth" },
            { title: "Connected accounts", href: "connected-accounts" },
        ],
    },
    {
        title: "Administration",
        items: [
            { title: "Admin panel", href: "admin-panel" },
            { title: "Anonymous access", href: "anonymous-access" },
        ],
    },
    {
        title: "Reference",
        items: [
            { title: "Supported file formats", href: "file-formats" },
            { title: "Frequently asked questions", href: "faq" },
        ],
    },
];

export const docsNavFlat: DocsNavItem[] = docsNav.flatMap((group) => group.items);
