// src/components/common/MetaSearchPanel.tsx
// Collapsible "search external databases" panel embedded in entity modals
// (Protein / SmallMolecule / Reaction). Runs adapters from
// utils/metadata-search.ts directly in the browser and hands the picked
// result back to the caller via onImport — the caller decides how to map
// result.fields onto its own form state.

import { Fragment, createElement, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Search, ExternalLink, Star } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Spinner } from "@/components/ui/spinner";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible";
import { Accordion, AccordionItem, AccordionTrigger, AccordionContent } from "@/components/ui/accordion";
import MolViewer from "@/components/molviewer/MolViewer";
import SilentErrorBoundary from "@/components/molviewer/SilentErrorBoundary";
import { useTheme } from "@/hooks/use-theme";
import { isDarkTheme, type Theme } from "@/contexts/theme-context";
import { InfoTooltip } from "@/components/common/InfoTooltip";
import {
    searchAdaptersFor,
    fetchChebiSmiles,
    chebiEntryUrl,
    type ChebiSynonym,
    type MetaSearchResult,
    type MetaSearchTargetType,
    type RheaParticipant,
} from "@/utils/metadata-search";

interface MetaSearchPanelProps {
    targetType: MetaSearchTargetType;
    onImport: (result: MetaSearchResult) => void;
    label?: string;
    /** Render already expanded — for modals where this is the primary/only search entry point. */
    defaultOpen?: boolean;
    /**
     * Keys (from MetaSearchResult.fields) that this modal's onImport handler
     * actually reads — used to render an accurate "Will be imported" preview
     * per caller instead of every populated field (some are only shown for
     * context, e.g. a Reactant's onImport doesn't read `references` even
     * though ChEBI/PubChem populate it). Omit to fall back to showing every
     * populated field.
     */
    importedFieldKeys?: string[];
}

// Ordered, human-readable labels for the known adapter field keys (see
// utils/metadata-search.ts `fields` shapes). Unknown keys are skipped.
const FIELD_LABELS: Array<[string, string]> = [
    ["organism", "Organism"],
    ["organism_tax_id", "Taxonomy ID"],
    ["ecnumber", "EC Number"],
    ["gene_names", "Gene names"],
    ["canonical_smiles", "SMILES"],
    ["inchi", "InChI"],
    ["inchikey", "InChIKey"],
    ["sequence", "Sequence"],
    ["references", "References"],
];

// Short, plain-language descriptions for the database source tabs — helps a
// user unfamiliar with these acronyms pick the right one for what they're
// looking up (e.g. ChEBI for a small molecule vs. UniProt for a protein).
const SOURCE_DESCRIPTIONS: Record<string, string> = {
    ChEBI: "Chemical Entities of Biological Interest — a curated database of small molecules, ions, and biologically relevant compounds.",
    PubChem: "NIH's open chemistry database — very broad coverage of small molecules, good fallback when a compound isn't in ChEBI.",
    UniProt: "The standard protein sequence/annotation database — search by protein name to pull in sequence, organism, and EC number.",
    PDB: "Protein Data Bank — search by structure name/ID to import a 3D structure alongside protein metadata.",
    RHEA: "A curated database of biochemical reactions — search by reaction name to import participants and a reaction diagram.",
};

// PDB entries always render (protein structure). Everything else — ChEBI,
// PubChem, or any future adapter — renders whenever it has a SMILES or an
// InChIKey to work with, regardless of source.
function canShow3D(result: MetaSearchResult): boolean {
    if (result.source === "pdb") return true;
    return Boolean(result.fields.canonical_smiles || result.fields.inchikey);
}

function resolvedThemeName(theme: Theme): "light" | "dark" {
    if (isDarkTheme(theme)) return "dark";
    if (theme === "light") return "light";
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

// Rhea has no reaction-diagram image of its own — this assembles one from
// each participant's individual structure thumbnail instead, resolved via
// fetchChebiSmiles and rendered fully client-side with smiles-drawer
// (https://github.com/reymond-group/smilesDrawer) rather than fetched from
// an external rendering service. Entries with no concrete structure (e.g. a
// generic "a D-hexose") or a failed lookup/parse fall back to a text label
// rather than a broken-image icon.
function ChebiThumbnail({ participant }: { participant: RheaParticipant }) {
    const { theme } = useTheme();
    const svgRef = useRef<SVGSVGElement>(null);
    const [smiles, setSmiles] = useState<string | null | undefined>(undefined);

    useEffect(() => {
        let cancelled = false;
        fetchChebiSmiles(participant.chebiId).then((s) => {
            if (!cancelled) setSmiles(s);
        });
        return () => {
            cancelled = true;
        };
    }, [participant.chebiId]);

    useEffect(() => {
        if (!smiles || !svgRef.current) return;
        let cancelled = false;
        // Loaded here: it is as large as all the modals together.
        import("smiles-drawer").then(
            ({ default: SmilesDrawer }) => {
                if (cancelled) return;
                const drawer = new SmilesDrawer.SvgDrawer({ width: 80, height: 80, compactDrawing: false });
                SmilesDrawer.parse(
                    smiles,
                    (tree) => {
                        if (svgRef.current) drawer.draw(tree, svgRef.current, resolvedThemeName(theme));
                    },
                    () => setSmiles(null),
                );
            },
            () => {
                if (!cancelled) setSmiles(null);
            },
        );
        return () => {
            cancelled = true;
        };
    }, [smiles, theme]);

    if (smiles === undefined) {
        return (
            <span className="flex h-20 w-20 items-center justify-center rounded-sm border border-border bg-muted/30">
                <Spinner className="h-4 w-4" />
            </span>
        );
    }
    if (smiles === null) {
        return (
            <span className="max-w-24 truncate text-xs text-muted-foreground" title={participant.name}>
                {participant.name}
            </span>
        );
    }
    return (
        <span
            className="inline-block h-20 w-20 rounded-sm border border-border bg-white"
            title={participant.name}
        >
            <svg ref={svgRef} className="h-full w-full" />
        </span>
    );
}

function RheaReactionDiagram({ result }: { result: MetaSearchResult }) {
    const lhs: RheaParticipant[] = result.fields.participants_lhs ?? [];
    const rhs: RheaParticipant[] = result.fields.participants_rhs ?? [];
    if (lhs.length === 0 && rhs.length === 0) return null;

    return (
        <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">Reaction Diagram</span>
            <div className="flex flex-wrap items-center gap-2 rounded-md border border-border bg-muted/20 p-2">
                {lhs.map((p, i) => (
                    <div key={`lhs-${p.chebiId}-${i}`} className="flex items-center gap-2">
                        {i > 0 && <span className="text-sm text-muted-foreground">+</span>}
                        <ChebiThumbnail participant={p} />
                    </div>
                ))}
                <span className="mx-1 text-lg text-muted-foreground">&rarr;</span>
                {rhs.map((p, i) => (
                    <div key={`rhs-${p.chebiId}-${i}`} className="flex items-center gap-2">
                        {i > 0 && <span className="text-sm text-muted-foreground">+</span>}
                        <ChebiThumbnail participant={p} />
                    </div>
                ))}
            </div>
        </div>
    );
}

// Placeholder shown in the results area while a search is in flight. Mirrors
// the AccordionItem row shape (title line + badge/id line) so the swap from
// skeleton to real results doesn't jolt the panel's height/layout.
function MetaSearchResultsSkeleton() {
    return (
        <div className="flex flex-col gap-0 rounded-md border border-border px-3">
            {Array.from({ length: 3 }).map((_, i) => (
                <div
                    key={i}
                    className="flex flex-col gap-2 border-b border-border py-3 last:border-b-0"
                >
                    <Skeleton className="h-4 w-2/3" />
                    <div className="flex items-center gap-1.5">
                        <Skeleton className="h-4 w-14 rounded-full" />
                        <Skeleton className="h-3 w-20" />
                    </div>
                </div>
            ))}
        </div>
    );
}

// ChEBI names/definitions carry light inline HTML — stereo/config descriptors
// in <small> (e.g. β-<small>D</small>-Man), the odd <sub>/<sup>/<i>, and
// numeric entities (&#945; → α). These render the string faithfully instead of
// showing literal tags, without a sanitizer dependency and without ever
// touching dangerouslySetInnerHTML: the string is parsed to a DOM, then only
// an allowlist of formatting elements is rebuilt as React nodes (all
// attributes dropped, any other element unwrapped to its text). DOMParser
// decodes entities for us as a side effect of parsing.
const ALLOWED_MARKUP_TAGS = new Set(["SMALL", "SUB", "SUP", "I", "B", "EM", "STRONG"]);

function markupNodeToReact(node: ChildNode, key: string): ReactNode {
    if (node.nodeType === 3) return node.textContent; // text node
    if (node.nodeType !== 1) return null; // comment / other
    const el = node as Element;
    const children = Array.from(el.childNodes).map((c, i) => markupNodeToReact(c, `${key}-${i}`));
    if (ALLOWED_MARKUP_TAGS.has(el.tagName)) {
        return createElement(el.tagName.toLowerCase(), { key }, ...children);
    }
    return <Fragment key={key}>{children}</Fragment>;
}

function renderChebiMarkup(html: string): ReactNode {
    if (!html) return html;
    if (typeof window === "undefined" || typeof DOMParser === "undefined") return html;
    const doc = new DOMParser().parseFromString(html, "text/html");
    return Array.from(doc.body.childNodes).map((n, i) => markupNodeToReact(n, String(i)));
}

// ChEBI's 3-star curation quality rating (3 = fully manually annotated, down
// to 1 = preliminary). Rendered as filled/empty stars with a title spelling
// out what the rating means.
function ChebiStars({ stars }: { stars: number }) {
    if (!stars) return null;
    const title = `ChEBI curation quality: ${stars} of 3 stars${
        stars === 3 ? " (fully manually annotated)" : " (preliminary entry)"
    }`;
    return (
        <span className="inline-flex items-center gap-0.5" title={title} aria-label={title}>
            {[1, 2, 3].map((n) => (
                <Star
                    key={n}
                    className={
                        n <= stars
                            ? "h-3.5 w-3.5 fill-amber-400 text-amber-400"
                            : "h-3.5 w-3.5 text-muted-foreground/40"
                    }
                />
            ))}
        </span>
    );
}

// A ChEBI id string ("CHEBI:17234") rendered as a link to its ChEBI entry.
function ChebiIdLink({ chebiId }: { chebiId: string }) {
    return (
        <a
            href={chebiEntryUrl(chebiId)}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-primary hover:underline"
        >
            {chebiId}
        </a>
    );
}

// ChEBI-specific context shown in an expanded result: the entry's canonical
// label + id header, its definition, every synonym grouped by kind (IUPAC
// name / brand name / exact / related / …), and any secondary ChEBI ids this
// entry has absorbed. Informational only — none of this is what onImport
// reads, so it renders outside the "Will be imported" preview.
function ChebiDetails({ result }: { result: MetaSearchResult }) {
    const label: string = result.fields.label || result.name;
    const definition: string = result.fields.definition || "";
    const synonyms: ChebiSynonym[] = result.fields.synonyms ?? [];
    const secondaryIds: string[] = result.fields.secondary_chebi_ids ?? [];

    // Preserve first-seen kind order while grouping (IUPAC NAME, INN, …).
    const grouped: Array<[string, string[]]> = [];
    for (const syn of synonyms) {
        let bucket = grouped.find(([kind]) => kind === syn.kind);
        if (!bucket) {
            bucket = [syn.kind, []];
            grouped.push(bucket);
        }
        bucket[1].push(syn.name);
    }

    return (
        <div className="flex flex-col gap-3 rounded-md border border-border bg-muted/20 p-3">
            <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-sm font-semibold break-words">{renderChebiMarkup(label)}</span>
                <Badge variant="outline" className="font-mono text-xs">
                    {result.id}
                </Badge>
                <ChebiStars stars={result.fields.stars ?? 0} />
            </div>

            {definition && (
                <div className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-muted-foreground">Definition</span>
                    <p className="text-xs break-words">{renderChebiMarkup(definition)}</p>
                </div>
            )}

            {grouped.length > 0 && (
                <div className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-muted-foreground">Synonyms</span>
                    <div className="flex max-h-48 flex-col gap-1.5 overflow-y-auto pr-2.5">
                        {grouped.map(([kind, names]) => (
                            <div key={kind} className="flex flex-col gap-1">
                                <span className="text-[0.65rem] font-medium tracking-wide text-muted-foreground uppercase">
                                    {kind}
                                </span>
                                <div className="flex flex-wrap gap-1">
                                    {names.map((name, i) => (
                                        <Badge key={`${name}-${i}`} variant="secondary" className="font-normal">
                                            {renderChebiMarkup(name)}
                                        </Badge>
                                    ))}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {secondaryIds.length > 0 && (
                <div className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-muted-foreground">Secondary ChEBI IDs</span>
                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                        {secondaryIds.map((id) => (
                            <ChebiIdLink key={id} chebiId={id} />
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}

// PubChem-specific context shown in an expanded result: the compound's IUPAC
// name (the terse systematic string PubChem returns as a property — set apart
// from the friendlier synonym used as the display name), the rest of its
// synonyms, and any ChEBI cross-references embedded in its synonym list (which
// let a user hop to the curated ChEBI entry for the same compound).
function PubchemDetails({ result }: { result: MetaSearchResult }) {
    const iupacName: string = result.fields.iupac_name || "";
    const synonyms: string[] = result.fields.synonyms ?? [];
    const chebiIds: string[] = result.fields.chebi_ids ?? [];
    if (!iupacName && synonyms.length === 0 && chebiIds.length === 0) return null;

    return (
        <div className="flex flex-col gap-3 rounded-md border border-border bg-muted/20 p-3">
            {iupacName && (
                <div className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-muted-foreground">IUPAC Name</span>
                    <p className="text-xs break-words">{iupacName}</p>
                </div>
            )}

            {synonyms.length > 0 && (
                <div className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-muted-foreground">Synonyms</span>
                    <div className="flex max-h-48 flex-wrap gap-1 overflow-y-auto pr-2.5">
                        {synonyms.map((name, i) => (
                            <Badge key={`${name}-${i}`} variant="secondary" className="font-normal">
                                {name}
                            </Badge>
                        ))}
                    </div>
                </div>
            )}

            {chebiIds.length > 0 && (
                <div className="flex flex-col gap-1">
                    <span className="text-xs font-medium text-muted-foreground">ChEBI cross-references</span>
                    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
                        {chebiIds.map((id) => (
                            <ChebiIdLink key={id} chebiId={id} />
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}

function SearchResultDetails({
    result,
    onImport,
    importedFieldKeys,
}: {
    result: MetaSearchResult;
    onImport: (r: MetaSearchResult) => void;
    importedFieldKeys?: string[];
}) {
    // Name is read by every caller's onImport handler unconditionally, so it
    // always heads the preview; the rest is narrowed to exactly what this
    // caller's handler reads when it told us (importedFieldKeys), or every
    // populated field otherwise.
    const visibleFieldLabels = importedFieldKeys
        ? FIELD_LABELS.filter(([key]) => importedFieldKeys.includes(key))
        : FIELD_LABELS;

    return (
        <div className="flex min-w-0 flex-col gap-3">
            <a
                href={result.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground hover:underline"
            >
                View source entry <ExternalLink className="h-3 w-3" />
            </a>

            {result.source === "rhea" && <RheaReactionDiagram result={result} />}
            {result.source === "chebi" && <ChebiDetails result={result} />}
            {result.source === "pubchem" && <PubchemDetails result={result} />}

            <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">Will be imported</span>
                <dl className="grid grid-cols-1 gap-x-4 gap-y-2 rounded-md border border-border bg-muted/20 p-3 text-sm sm:grid-cols-[max-content_1fr]">
                    <div className="contents">
                        <dt className="text-xs font-medium text-muted-foreground sm:pt-0.5">Name</dt>
                        <dd className="text-xs break-words">{result.name}</dd>
                    </div>
                    {visibleFieldLabels.map(([key, fieldLabel]) => {
                        const value = result.fields[key];
                        if (!value || (Array.isArray(value) && value.length === 0)) return null;
                        return (
                            <div key={key} className="contents">
                                <dt className="text-xs font-medium text-muted-foreground sm:pt-0.5">{fieldLabel}</dt>
                                <dd
                                    className={
                                        key === "sequence"
                                            ? "max-h-24 overflow-y-auto rounded-sm bg-muted/50 p-1.5 font-mono text-xs break-all"
                                            : "break-all text-xs"
                                    }
                                >
                                    {Array.isArray(value) ? (
                                        <ul className="flex flex-col gap-0.5">
                                            {value.map((ref: string) => (
                                                <li key={ref}>
                                                    <a
                                                        href={ref}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                        className="text-primary hover:underline"
                                                    >
                                                        {ref}
                                                    </a>
                                                </li>
                                            ))}
                                        </ul>
                                    ) : (
                                        String(value)
                                    )}
                                </dd>
                            </div>
                        );
                    })}
                </dl>
            </div>

            {canShow3D(result) && (
                <div className="flex flex-col gap-1.5">
                    <span className="text-xs font-medium text-muted-foreground">3D Structure</span>
                    <SilentErrorBoundary>
                        <MolViewer
                            pdbId={result.source === "pdb" ? result.id : undefined}
                            smiles={result.fields.canonical_smiles || undefined}
                            inchi={result.fields.inchikey || undefined}
                        />
                    </SilentErrorBoundary>
                </div>
            )}

            <Button type="button" size="sm" className="w-fit" onClick={() => onImport(result)}>
                Import
            </Button>
        </div>
    );
}

const MetaSearchPanel = ({
    targetType,
    onImport,
    label = "Search external databases",
    defaultOpen = false,
    importedFieldKeys,
}: MetaSearchPanelProps) => {
    const adapters = useMemo(() => searchAdaptersFor(targetType), [targetType]);
    const [open, setOpen] = useState(defaultOpen);
    const [source, setSourceState] = useState(() => adapters[0]?.[0] ?? "");
    const [query, setQuery] = useState("");
    const [loading, setLoading] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);
    const [hasSearched, setHasSearched] = useState(false);
    const [results, setResults] = useState<MetaSearchResult[]>([]);
    const [nextCursor, setNextCursor] = useState<string | undefined>(undefined);

    if (adapters.length === 0) return null;

    const activeAdapter = adapters.find(([key]) => key === source)?.[1] ?? adapters[0][1];
    const activeSource = adapters.find(([key]) => key === source)?.[0] ?? adapters[0][0];

    // Switching adapters invalidates any in-progress result page/cursor —
    // the next search starts that adapter fresh.
    const setSource = (next: string) => {
        setSourceState(next);
        setResults([]);
        setNextCursor(undefined);
        setHasSearched(false);
    };

    const runSearch = async () => {
        if (!query.trim()) return;
        setLoading(true);
        setHasSearched(true);
        try {
            const page = await activeAdapter.search(query.trim());
            setResults(page.results);
            setNextCursor(page.nextCursor);
        } finally {
            setLoading(false);
        }
    };

    const loadMore = async () => {
        if (!nextCursor) return;
        setLoadingMore(true);
        try {
            const page = await activeAdapter.search(query.trim(), nextCursor);
            setResults((prev) => [...prev, ...page.results]);
            setNextCursor(page.nextCursor);
        } finally {
            setLoadingMore(false);
        }
    };

    return (
        <Collapsible open={open} onOpenChange={setOpen} className="min-w-0 rounded-md border border-border">
            <CollapsibleTrigger asChild>
                <Button type="button" variant="ghost" className="w-full justify-start gap-2 rounded-md px-3 py-2 font-medium">
                    <Search className="h-4 w-4" />
                    {label}
                </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="flex min-w-0 flex-col gap-3 border-t border-border p-3">
                <div className="flex items-center gap-1.5">
                    <Tabs value={activeSource} onValueChange={setSource}>
                        <TabsList>
                            {adapters.map(([key, adapter]) => (
                                <TabsTrigger key={key} value={key}>
                                    {adapter.label}
                                </TabsTrigger>
                            ))}
                        </TabsList>
                    </Tabs>
                    <InfoTooltip className="shrink-0">
                        <ul className="flex flex-col gap-1.5">
                            {adapters.map(([key, adapter]) => (
                                <li key={key}>
                                    <span className="font-medium">{adapter.label}:</span>{" "}
                                    {SOURCE_DESCRIPTIONS[adapter.label] ?? "External database source."}
                                </li>
                            ))}
                        </ul>
                    </InfoTooltip>
                </div>

                <div className="flex gap-2">
                    <Input
                        type="text"
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter") {
                                e.preventDefault();
                                runSearch();
                            }
                        }}
                        placeholder={`Search ${activeAdapter.label} by name...`}
                    />
                    <Button type="button" onClick={runSearch} disabled={loading || !query.trim()}>
                        {loading ? <Spinner className="h-4 w-4" /> : <Search className="h-4 w-4" />}
                        Search
                    </Button>
                </div>

                {loading && <MetaSearchResultsSkeleton />}

                {!loading && hasSearched && results.length === 0 && (
                    <p className="py-4 text-center text-sm text-muted-foreground">
                        No results found — try a different source or term.
                    </p>
                )}

                {!loading && results.length > 0 && (
                    <Accordion type="single" collapsible className="max-h-[36rem] min-w-0 overflow-y-auto overflow-x-hidden rounded-md border border-border px-3">
                        {results.map((result) => (
                            <AccordionItem key={`${result.source}-${result.id}`} value={`${result.source}-${result.id}`}>
                                <AccordionTrigger>
                                    <div className="flex min-w-0 flex-col items-start gap-1">
                                        <span className="min-w-0 break-words whitespace-normal">{result.name}</span>
                                        <span className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs font-normal text-muted-foreground">
                                            <Badge variant="outline">{result.source}</Badge>
                                            <span className="break-all">{result.id}</span>
                                            {result.organism && <span className="break-words">· {result.organism}</span>}
                                        </span>
                                    </div>
                                </AccordionTrigger>
                                <AccordionContent>
                                    <SearchResultDetails
                                        result={result}
                                        onImport={onImport}
                                        importedFieldKeys={importedFieldKeys}
                                    />
                                </AccordionContent>
                            </AccordionItem>
                        ))}
                        {nextCursor && (
                            <div className="flex justify-center py-3">
                                <Button type="button" variant="outline" size="sm" onClick={loadMore} disabled={loadingMore}>
                                    {loadingMore && <Spinner className="h-4 w-4" />}
                                    Load More
                                </Button>
                            </div>
                        )}
                    </Accordion>
                )}
            </CollapsibleContent>
        </Collapsible>
    );
};

export default MetaSearchPanel;
