import { useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
    Copy,
    Check,
    Terminal,
    Download,
    ExternalLink,
    MonitorDown,
    KeyRound,
    Radio,
    ShieldCheck,
} from "lucide-react";

// The latest pyProbe release. Bump PYPROBE_VERSION when a new one is published at
// https://github.com/CdeBeer7th/labnexus_pyprobe/releases — every download link
// below is derived from it. Pinned rather than fetched from the GitHub API at
// runtime: the CSP allows `connect-src 'self'` only, and pinning keeps visitors'
// browsers from calling a third party just to render this page.
const PYPROBE_VERSION = "0.3.2";
const PYPROBE_REPO = "https://github.com/CdeBeer7th/labnexus_pyprobe";
const RELEASE_TAG_URL = `${PYPROBE_REPO}/releases/tag/v${PYPROBE_VERSION}`;
const RELEASE_ASSET = (name: string) => `${PYPROBE_REPO}/releases/download/v${PYPROBE_VERSION}/${name}`;

const BUILDS: { os: string; arch: string; file: string; contents: string }[] = [
    {
        os: "Windows",
        arch: "x86-64",
        file: `pyprobe-${PYPROBE_VERSION}-windows-x86_64.zip`,
        contents: "labnexus-pyprobe.exe, labnexus-pyprobe-gui.exe",
    },
    {
        os: "macOS",
        arch: "Apple silicon",
        file: `pyprobe-${PYPROBE_VERSION}-macos-arm64.zip`,
        contents: "pyProbe.app, labnexus-pyprobe",
    },
    {
        os: "macOS",
        arch: "Intel",
        file: `pyprobe-${PYPROBE_VERSION}-macos-x86_64.zip`,
        contents: "pyProbe.app, labnexus-pyprobe",
    },
    {
        os: "Linux",
        arch: "x86-64",
        file: `pyprobe-${PYPROBE_VERSION}-linux-x86_64.tar.gz`,
        contents: "labnexus-pyprobe, labnexus-pyprobe-gui",
    },
    {
        os: "Linux",
        arch: "ARM64",
        file: `pyprobe-${PYPROBE_VERSION}-linux-arm64.tar.gz`,
        contents: "labnexus-pyprobe, labnexus-pyprobe-gui",
    },
];

const SERVER_HOST = typeof window !== "undefined" ? window.location.host : "lab.example.com";

const CLI_SNIPPET = [
    "# desktop window: sign in and pick a folder",
    "labnexus-pyprobe",
    "",
    "# stay in the terminal: watch ~/data and sync to this server",
    `labnexus-pyprobe ~/data ${SERVER_HOST}`,
    "",
    "# unattended bench, parsing a Tecan Spark's exports",
    "LABNEXUS_EMAIL=me@lab.org LABNEXUS_PYPROBE_TOKEN=lnxp_... \\",
    `    labnexus-pyprobe ~/readers/spark ${SERVER_HOST} -m tecan-spark --plain`,
];

const UV_SNIPPET = `uv tool install git+${PYPROBE_REPO}`;

function CardShell({
    icon: Icon,
    title,
    badge,
    description,
    children,
    footer,
    className,
}: {
    icon?: typeof Radio;
    title: string;
    badge?: string;
    description: React.ReactNode;
    children?: React.ReactNode;
    footer?: React.ReactNode;
    className?: string;
}) {
    return (
        <section className={`bg-card flex min-w-0 flex-col rounded-xl border shadow-card ${className ?? ""}`}>
            <div className="flex flex-col gap-2 p-4">
                <div className="flex items-center gap-2.5">
                    {Icon && <Icon className="text-subtle-foreground size-4" />}
                    <h2 className="text-[15px] font-semibold">{title}</h2>
                    {badge && (
                        <span className="bg-raised text-muted-foreground ml-auto inline-flex h-5.5 items-center rounded-sm border px-2 text-[11px] font-semibold">
                            {badge}
                        </span>
                    )}
                </div>
                <p className="text-muted-foreground max-w-3xl text-[13px] leading-relaxed">{description}</p>
            </div>
            {children && <div className="px-4 pb-4">{children}</div>}
            {footer && <div className="border-border-soft mt-auto border-t px-4 py-3.5">{footer}</div>}
        </section>
    );
}

function CodeBlock({ label, lines }: { label: string; lines: string[] }) {
    const [isCopied, setIsCopied] = useState(false);

    const copyToClipboard = async () => {
        try {
            await navigator.clipboard.writeText(lines.filter((l) => l && !l.startsWith("#")).join("\n"));
            setIsCopied(true);
            setTimeout(() => setIsCopied(false), 2000);
            toast.info("Copied code to clipboard.");
        } catch (err) {
            console.error("Failed to copy text: ", err);
            toast.error("Failed to copy to clipboard");
        }
    };

    return (
        <div className="overflow-hidden rounded-lg border border-[oklch(0.28_0.01_265)] bg-[oklch(0.18_0.01_265)] text-[oklch(0.96_0_0)]">
            <div className="flex items-center justify-between border-b border-[oklch(0.28_0.01_265)] px-3 py-1.5">
                <span className="font-data text-[11px] text-[oklch(0.72_0_0)] select-none">{label}</span>
                <Button
                    variant="ghost"
                    size="icon-xs"
                    onClick={copyToClipboard}
                    disabled={isCopied}
                    className="size-6 text-[oklch(0.72_0_0)] hover:bg-[oklch(0.26_0.01_265)] hover:text-white"
                    aria-label="Copy code"
                >
                    {isCopied ? <Check className="text-success" /> : <Copy />}
                </Button>
            </div>
            <pre className="font-data overflow-x-auto p-3 text-[13px] leading-[1.7]">
                <code>
                    {lines.map((line, i) => (
                        <span key={i}>
                            {line.startsWith("#") ? (
                                <span className="text-[oklch(0.62_0_0)]">{line}</span>
                            ) : line ? (
                                <>
                                    {!line.startsWith(" ") && (
                                        <span className="text-[oklch(0.62_0_0)] select-none">$ </span>
                                    )}
                                    {line}
                                </>
                            ) : null}
                            {"\n"}
                        </span>
                    ))}
                </code>
            </pre>
        </div>
    );
}

const PyProbe = () => {
    return (
        <div className="animate-in fade-in flex max-w-5xl flex-col gap-7 duration-300">
            <div className="flex flex-col gap-2">
                <div className="flex items-center gap-2.5">
                    <Radio className="text-brand size-6" />
                    <h1 className="text-[30px] font-semibold tracking-[-0.022em]">pyProbe</h1>
                    <a
                        href={RELEASE_TAG_URL}
                        target="_blank"
                        rel="noreferrer"
                        className="bg-raised text-muted-foreground hover:text-foreground inline-flex h-5.5 items-center rounded-sm border px-2 text-[11px] font-semibold"
                    >
                        v{PYPROBE_VERSION}
                    </a>
                </div>
                <p className="text-muted-foreground max-w-2xl text-[15px] leading-relaxed">
                    The LabNexus bench client. Point it at an instrument&apos;s export folder and it
                    uploads new files as they appear — from a desktop window, a live terminal
                    dashboard, or silently in the background. Give a folder a spectrometer and each
                    plate-reader export is parsed at the bench and uploaded as structured data.
                </p>
            </div>

            <CardShell
                icon={Download}
                title="Download"
                badge="Latest release"
                description="Standalone builds that need no Python. Download the archive for your machine and unpack it. Each archive holds both the command-line tool and the desktop app."
                footer={
                    <p className="text-muted-foreground text-[13px] leading-relaxed">
                        <ShieldCheck className="text-subtle-foreground mr-1 inline size-3.5 align-[-2px]" />
                        The builds are not code-signed yet, so the OS warns on first launch (Windows:{" "}
                        <em>More info → Run anyway</em>; macOS: right-click <code>pyProbe.app</code> →{" "}
                        <em>Open</em>). Linux builds need glibc 2.35 or newer. Verify downloads against{" "}
                        <a href={RELEASE_ASSET("SHA256SUMS.txt")} className="text-brand font-semibold hover:underline">
                            SHA256SUMS.txt
                        </a>
                        , or see{" "}
                        <a
                            href={RELEASE_TAG_URL}
                            target="_blank"
                            rel="noreferrer"
                            className="text-brand font-semibold hover:underline"
                        >
                            the release notes
                        </a>
                        .
                    </p>
                }
            >
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {BUILDS.map((b) => (
                        <Button
                            key={b.file}
                            variant="outline"
                            className="h-auto w-full justify-start py-2.5 text-left"
                            asChild
                        >
                            <a href={RELEASE_ASSET(b.file)} title={b.file}>
                                <MonitorDown />
                                <span className="flex min-w-0 flex-col">
                                    <span className="text-[13px] font-semibold">
                                        {b.os} · {b.arch}
                                    </span>
                                    <span className="text-muted-foreground truncate text-[11px] font-normal">
                                        {b.contents}
                                    </span>
                                </span>
                            </a>
                        </Button>
                    ))}
                </div>
            </CardShell>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <CardShell
                    icon={Terminal}
                    title="Command line or desktop"
                    badge="CLI · GUI"
                    description={
                        <>
                            Run <code>labnexus-pyprobe</code> with no arguments, or launch{" "}
                            <code>labnexus-pyprobe-gui</code> / <code>pyProbe.app</code>, for the desktop
                            window. Give it a folder and a server to stay in the terminal.
                        </>
                    }
                >
                    <CodeBlock label="shell" lines={CLI_SNIPPET} />
                </CardShell>

                <CardShell
                    icon={KeyRound}
                    title="Signing in unattended"
                    badge="Token"
                    description={
                        <>
                            An instrument PC can&apos;t answer a CAPTCHA or a second factor overnight. Mint a
                            revocable, expiring <span className="text-foreground font-semibold">pyProbe access token</span>{" "}
                            under{" "}
                            <Link to="/settings/pyprobe" className="text-brand font-semibold hover:underline">
                                Settings → pyProbe
                            </Link>{" "}
                            and pass it with your account email instead of a password.
                        </>
                    }
                    footer={
                        <div className="flex flex-col gap-2">
                            <p className="text-muted-foreground text-[13px]">
                                Prefer Python? Install it with{" "}
                                <a
                                    href="https://docs.astral.sh/uv/"
                                    target="_blank"
                                    rel="noreferrer"
                                    className="text-brand font-semibold hover:underline"
                                >
                                    uv
                                </a>
                                :
                            </p>
                            <CodeBlock label="uv" lines={[UV_SNIPPET]} />
                        </div>
                    }
                />

                <CardShell
                    title="How it works"
                    className="md:col-span-2"
                    description={
                        <>
                            Sign in, choose a target workspace and, optionally, the spectrometer that writes
                            into the folder. pyProbe scans the folder, uploads each new or changed file once,
                            and remembers what it has sent across restarts. A spectrometer export that
                            doesn&apos;t parse is never uploaded — it is reported and retried on the next scan.
                        </>
                    }
                    footer={
                        <p className="text-muted-foreground text-[13px]">
                            <a
                                href={PYPROBE_REPO}
                                target="_blank"
                                rel="noreferrer"
                                className="text-brand inline-flex items-center gap-1 font-semibold hover:underline"
                            >
                                <ExternalLink className="size-3" />
                                pyProbe on GitHub
                            </a>{" "}
                            — full option reference, supported instruments and source.
                        </p>
                    }
                />
            </div>
        </div>
    );
};

export default PyProbe;
