import { Link } from "react-router-dom";
import {
    FlaskConical,
    FileCode2,
    Share2,
    Atom,
    ArrowRight,
    ChartColumn,
    Database,
    LayoutDashboard,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import Footer from "@/components/ui/footer";
import { useAuth } from "@/contexts/auth-context";
import { LogoFull } from "@/components/brand-logo";
import { prefetch } from "@/lib/route-prefetch";

const features = [
    {
        icon: FlaskConical,
        title: "Experiment Management",
        description:
            "Organize laboratory experiments with hierarchical containers, vessels, and compound tracking. Keep your lab data structured and searchable.",
        badge: "Core",
    },
    {
        icon: FileCode2,
        title: "EnzymeML & OMEX Support",
        description:
            "Import and export COMBINE archives and EnzymeML documents natively. Full compatibility with standard scientific exchange formats.",
        badge: "Standards",
    },
    {
        icon: Share2,
        title: "Workspace Sharing",
        description:
            "Collaborate with colleagues via token-based workspace sharing. Grant view or edit access with expiring secure links.",
        badge: "Collaboration",
    },
    {
        icon: Atom,
        title: "Chemistry Integration",
        description:
            "Look up chemical compounds directly from PubChem, ChEBI, and ChemSpider. Enrich your experiment data with verified chemical metadata.",
        badge: "Integration",
    },
    {
        icon: ChartColumn,
        title: "Kinetics & Time Series",
        description:
            "Store raw spectroscopy measurements and derived concentration time series. Built for enzyme kinetics data analysis workflows.",
        badge: "Analysis",
    },
    {
        icon: Database,
        title: "File & Labware Catalog",
        description:
            "Manage uploaded files with type detection and metadata. Browse and store OpenTrons labware specifications for your lab setup.",
        badge: "Storage",
    },
];

/**
 * Hero and features in one view — the mandatory scroll-snap is gone, so the
 * feature cards are visible without a second screen and the page scrolls
 * like a page.
 */
const LandingPage = () => {
    const { user } = useAuth();

    return (
        <div className="flex flex-col">
            {/* ── Hero ── */}
            <section className="flex flex-col items-center gap-5 px-4 pt-14 pb-12 text-center sm:px-6 sm:pt-20">
                <LogoFull className="h-16 w-auto sm:h-20" />
                <span className="bg-sidebar text-muted-foreground inline-flex h-6 items-center rounded-md border px-2.5 text-[11px] font-semibold tracking-[0.12em] uppercase">
                    Laboratory Information Management
                </span>
                <h1 className="max-w-4xl text-4xl leading-[1.06] font-semibold tracking-[-0.03em] text-balance sm:text-5xl lg:text-[52px]">
                    Manage your lab data,{" "}
                    <span className="text-subtle-foreground">not your spreadsheets</span>
                </h1>
                <p className="text-muted-foreground max-w-2xl text-base leading-relaxed text-pretty sm:text-[17px]">
                    LabNexus is a modern LIMS built around EnzymeML — import OMEX archives,
                    track enzyme kinetics experiments, and collaborate with your team, all in
                    one place.
                </p>
                <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
                    {user ? (
                        <Button size="lg" asChild onPointerEnter={() => prefetch("import")}>
                            <Link to="/dash">
                                <LayoutDashboard />
                                Go to dashboard
                            </Link>
                        </Button>
                    ) : (
                        <>
                            <Button size="lg" asChild>
                                <Link to="/register">
                                    Get started free
                                    <ArrowRight />
                                </Link>
                            </Button>
                            <Button size="lg" variant="outline" asChild>
                                <Link to="/login">Sign in</Link>
                            </Button>
                        </>
                    )}
                </div>
            </section>

            {/* ── Features ── */}
            <section className="bg-sidebar border-t px-4 py-10 sm:px-6 sm:py-12">
                <div className="mx-auto flex w-full max-w-7xl flex-col gap-5">
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-baseline sm:gap-3">
                        <h2 className="text-xl font-semibold tracking-[-0.015em]">Everything your lab needs</h2>
                        <p className="text-muted-foreground text-sm">
                            From raw measurement import to structured experiment metadata, LabNexus covers the full data lifecycle.
                        </p>
                    </div>
                    <div className="grid w-full gap-4 sm:grid-cols-2 lg:grid-cols-3">
                        {features.map((feature) => (
                            <article
                                key={feature.title}
                                className="bg-card flex flex-col gap-2.5 rounded-xl border p-4 shadow-card transition-shadow hover:shadow-md"
                            >
                                <div className="flex items-center gap-2.5">
                                    <span className="bg-brand-wash text-brand flex size-8 items-center justify-center rounded-lg">
                                        <feature.icon className="size-4" />
                                    </span>
                                    <h3 className="text-[15px] font-semibold">{feature.title}</h3>
                                    <span className="text-subtle-foreground ml-auto inline-flex h-5 items-center rounded-sm border px-2 text-[11px] font-semibold">
                                        {feature.badge}
                                    </span>
                                </div>
                                <p className="text-muted-foreground text-[13px] leading-relaxed">{feature.description}</p>
                            </article>
                        ))}
                    </div>
                </div>
            </section>

            {/* ── CTA ── */}
            <section className="flex flex-col items-center gap-4 border-t px-4 py-14 text-center sm:px-6">
                <h2 className="text-2xl font-semibold tracking-[-0.02em] sm:text-3xl">
                    {user ? "Welcome back" : "Ready to organize your lab?"}
                </h2>
                <p className="text-muted-foreground max-w-xl text-pretty">
                    {user
                        ? "Pick up where you left off — your workspaces are waiting."
                        : "Create a free account and start managing your experiments in minutes. No credit card required."}
                </p>
                <Button size="lg" asChild>
                    {user ? (
                        <Link to="/dash">
                            <LayoutDashboard />
                            Open dashboard
                        </Link>
                    ) : (
                        <Link to="/register">
                            Create an account
                            <ArrowRight />
                        </Link>
                    )}
                </Button>
            </section>

            <Footer />
        </div>
    );
};

export default LandingPage;
