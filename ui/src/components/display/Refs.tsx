import { ExternalLink, Quote } from "lucide-react";
import { cn } from "@/lib/utils";

interface RefLink {
    label: string;
    href: string;
}

interface RefCardProps {
    type: string;
    title: string;
    description: string;
    citation?: string;
    links: RefLink[];
    wide?: boolean;
    quote?: boolean;
}

function RefCard({ type, title, description, citation, links, wide, quote }: RefCardProps) {
    return (
        <article
            className={cn(
                "bg-card flex min-w-0 flex-col rounded-xl border shadow-card",
                wide && "md:col-span-2 xl:col-span-3",
            )}
        >
            <div className="flex flex-col gap-1.5 p-4 pb-3.5">
                <div className="flex items-start justify-between gap-2.5">
                    <h2 className="flex items-start gap-2 text-[15px] leading-snug font-semibold">
                        {quote && <Quote className="text-subtle-foreground mt-0.5 size-4 shrink-0" />}
                        {title}
                    </h2>
                    <span className="bg-raised text-muted-foreground inline-flex h-5.5 shrink-0 items-center rounded-sm border px-2 text-[11px] font-semibold">
                        {type}
                    </span>
                </div>
                <p className={cn("text-muted-foreground text-[13px] leading-relaxed", quote && "text-foreground text-[15px] italic")}>
                    {description}
                </p>
                {citation && <p className="text-subtle-foreground text-[13px] italic">{citation}</p>}
            </div>

            <div className="border-border-soft mt-auto flex flex-col items-start gap-1.5 border-t px-4 py-3">
                {links.map(({ label, href }) => (
                    <a
                        key={href}
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                        className="text-brand inline-flex items-center gap-1.5 text-[13px] font-medium hover:underline"
                    >
                        <ExternalLink className="size-3" />
                        {label}
                    </a>
                ))}
            </div>
        </article>
    );
}

const references: RefCardProps[] = [
    {
        type: "Publication",
        title: "Nicholas Rego and David Koes",
        description: "3Dmol.js: molecular visualization with WebGL",
        citation: "Bioinformatics (2015) 31 (8): 1322-1324",
        links: [
            {
                label: "doi:10.1093/bioinformatics/btu829",
                href: "http://doi.org/10.1093/bioinformatics/btu829",
            },
        ],
    },
    {
        type: "Standard",
        title: "EnzymeML",
        description:
            "A standardised data exchange format for biocatalysis and enzymology",
        links: [
            { label: "enzymeml.org", href: "https://enzymeml.org/" },
            {
                label: "GitHub: enzymeml-specifications",
                href: "https://github.com/EnzymeML/enzymeml-specifications",
            },
        ],
    },
    {
        type: "Library",
        title: "PyEnzyme",
        description:
            "Python library for EnzymeML document creation and manipulation",
        links: [
            {
                label: "GitHub: PyEnzyme",
                href: "https://github.com/EnzymeML/PyEnzyme",
            },
        ],
    },
    {
        type: "Library",
        title: "regression-js",
        description:
            "A JavaScript module containing a collection of linear least-squares fitting methods for simple data analysis",
        links: [
            {
                label: "npm: regression",
                href: "https://www.npmjs.com/package/regression",
            },
            {
                label: "GitHub: regression-js",
                href: "https://github.com/tom-alexander/regression-js",
            },
        ],
    },
    {
        type: "Publication",
        title: "Lauterbach, S., Dienhart, H., Range, J. et al.",
        description: "EnzymeML: seamless data flow and modeling of enzymatic data",
        citation: "Nature Methods 20, 400-402 (2023)",
        links: [
            {
                label: "doi:10.1038/s41592-022-01763-1",
                href: "https://doi.org/10.1038/s41592-022-01763-1",
            },
        ],
    },
    {
        type: "Quote",
        title: "Linus Torvalds",
        description:
            "“In open source, we feel strongly that to really do something well, you have to get a lot of people involved.”",
        links: [
            {
                label: "GitHub: Linux Kernel",
                href: "https://github.com/torvalds/linux",
            },
        ],
        wide: true,
        quote: true,
    },
];

const Refs = () => {
    return (
        <div className="animate-in fade-in flex flex-col gap-7 duration-300">
            <div className="flex flex-col gap-2">
                <h1 className="text-[30px] font-semibold tracking-[-0.022em]">References</h1>
                <p className="text-muted-foreground max-w-2xl text-[15px] leading-relaxed">
                    Selected citations and credits for the standards, libraries, and
                    tools LabNexus builds on.
                </p>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
                {references.map((ref) => (
                    <RefCard key={ref.title} {...ref} />
                ))}
            </div>
        </div>
    );
};

export default Refs;
