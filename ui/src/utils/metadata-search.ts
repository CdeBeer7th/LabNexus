// src/utils/metadata-search.ts
// Client-side metadata search adapters — TypeScript port of the SEARCH_APIS
// map in uui/src/schema.js (legacy EnzymeML v2 reference app). Each adapter
// calls a public external database directly from the browser (no backend
// proxy) and fails soft to an empty page on network/parse errors, matching
// the upstream implementation.

export type MetaSearchTargetType = "Protein" | "SmallMolecule" | "Reaction";

export interface MetaSearchResult {
    id: string;
    name: string;
    source: string;
    url: string;
    organism?: string;
    fields: Record<string, any>;
}

// Opaque, adapter-defined pagination token: an offset (chebi/pdb/rhea), a
// full next-page URL (uniprot's cursor-based API), or simply never issued
// (pubchem's name search returns everything in one page — see below).
export interface MetaSearchPage {
    results: MetaSearchResult[];
    nextCursor?: string;
}

export interface MetaSearchAdapter {
    label: string;
    color: string;
    applicableTo: MetaSearchTargetType[];
    search: (query: string, cursor?: string) => Promise<MetaSearchPage>;
}

const PAGE_SIZE = 8;

export interface RheaParticipant {
    chebiId: string;
    name: string;
}

// A ChEBI synonym paired with its kind — either its explicit synonym `type`
// (e.g. "IUPAC NAME", "INN", "BRAND NAME") when OLS4/ChEBI records one, or a
// label derived from its OBO scope ("Exact"/"Related") otherwise. Grouped by
// kind in the results panel so a user can see every alias ChEBI knows for a
// compound, not just its primary label.
export interface ChebiSynonym {
    name: string;
    kind: string;
}

// Rhea has no reaction-diagram image of its own (only machine-readable
// RXN/MDL files), so the reaction "picture" is assembled client-side from
// each participant's individual structure image instead, rendered locally
// with smiles-drawer (see MetaSearchPanel's ChebiThumbnail) rather than
// fetched from an external rendering service.
//
// The old documented BioCatalogue "ChEBI Display Images" REST service
// (`/chebi/displayImage.do?chebiId=...`) now 301-redirects to the HTML entry
// page rather than an image — dead since the 2025/2026 "ChEBI 2.0" site
// rewrite, and ChEBI 2.0's own internal image API keys off an opaque
// structure id that isn't derivable from the ChEBI id (confirmed
// empirically: most real ChEBI ids 404 against it). Rhea's own search API
// doesn't expose participant SMILES either (confirmed empirically — neither
// extra `columns=` params nor the per-reaction entry endpoint return it), so
// this resolves the ChEBI id to its canonical SMILES via ChEBI's public
// compound endpoint — the "repo listed" in Rhea's `data-molid="chebi:..."`
// participant markup. Fails soft to null so callers can fall back to a text
// label instead of a broken image.
export async function fetchChebiSmiles(chebiId: string): Promise<string | null> {
    try {
        const r = await fetch(
            `https://www.ebi.ac.uk/chebi/backend/api/public/compound/${encodeURIComponent(chebiId)}/`,
        );
        if (!r.ok) return null;
        const d = await r.json();
        return d?.default_structure?.smiles || null;
    } catch {
        return null;
    }
}

// Rhea's search API returns each hit's equation twice: a plain-text
// `equation` and an `htmlequation` with each participant wrapped as
// `<a data-molid="chebi:NNNN">Name</a>`, the two sides joined by a bare
// " = ". Parsed defensively — an unexpected shape yields two empty arrays
// rather than throwing, matching this file's fail-soft convention.
// React escapes plain text nodes rather than parsing them as HTML, so a name
// containing e.g. "&#945;" (α) would render literally unless decoded first.
function decodeHtmlEntities(text: string): string {
    if (typeof document === "undefined") return text;
    const el = document.createElement("textarea");
    el.innerHTML = text;
    return el.value;
}

export function parseRheaHtmlEquation(
    htmlequation: string | undefined,
): { lhs: RheaParticipant[]; rhs: RheaParticipant[] } {
    const empty = { lhs: [], rhs: [] };
    if (!htmlequation) return empty;

    const sides = htmlequation.split(/<\/span>\s*=\s*<span/);
    if (sides.length !== 2) return empty;

    const parseSide = (segment: string): RheaParticipant[] => {
        const participants: RheaParticipant[] = [];
        const re = /data-molid="chebi:(\d+)"[^>]*>([\s\S]*?)<\/a>/gi;
        let match: RegExpExecArray | null;
        while ((match = re.exec(segment))) {
            participants.push({
                chebiId: match[1],
                name: decodeHtmlEntities(match[2].replace(/<[^>]+>/g, "").trim()),
            });
        }
        return participants;
    };

    return { lhs: parseSide(sides[0]), rhs: parseSide(sides[1]) };
}

// Canonical ChEBI 2.0 entry-page URL for a ChEBI id ("CHEBI:17234"). The old
// `chebi/searchId.do?chebiId=` JSP path is defunct after the 2025/2026 ChEBI
// 2.0 rewrite; the entry now lives at `/chebi/{CHEBI:id}` with a literal colon
// (not percent-encoded — that path form is what the site serves).
export function chebiEntryUrl(chebiId: string): string {
    return `https://www.ebi.ac.uk/chebi/${chebiId}`;
}

// The schema.js reference calls the legacy `chebi/searchId.do` JSP endpoint,
// which is defunct (404, no CORS headers as of 2026). This uses EBI's OLS4
// ontology-lookup API instead — the actual supported public, CORS-enabled
// REST API for ChEBI — searching by name, then fetching each hit's term
// annotation (SMILES/InChI/InChIKey) in parallel. OLS4 paginates with a
// plain `start` offset and reports an exact `numFound` total.
const chebi: MetaSearchAdapter = {
    label: "ChEBI",
    color: "#4CAF50",
    applicableTo: ["SmallMolecule"],
    search: async (q: string, cursor?: string) => {
        const start = cursor ? parseInt(cursor, 10) : 0;
        const searchUrl = `https://www.ebi.ac.uk/ols4/api/search?q=${encodeURIComponent(q)}&ontology=chebi&rows=${PAGE_SIZE}&start=${start}`;
        const r = await fetch(searchUrl).catch(() => null);
        if (!r || !r.ok) return { results: [] };
        const d = await r.json().catch(() => null);
        const docs = d?.response?.docs ?? [];
        const numFound: number = d?.response?.numFound ?? 0;
        const results = await Promise.all(
            docs.map(async (doc: any) => {
                const chebiId: string = doc.obo_id || doc.short_form?.replace("_", ":") || "";
                const detail = await fetch(
                    `https://www.ebi.ac.uk/ols4/api/ontologies/chebi/terms?iri=${encodeURIComponent(doc.iri)}`,
                )
                    .then((res) => (res.ok ? res.json() : null))
                    .catch(() => null);
                const term = detail?._embedded?.terms?.[0] ?? {};
                const annotation = term.annotation ?? {};

                // ChEBI ships typed synonyms as `obo_synonym` ({name, scope,
                // type}); fall back to the flat `synonyms` string list when
                // that's absent so a hit always shows what aliases it has.
                const oboSynonyms: any[] = Array.isArray(term.obo_synonym) ? term.obo_synonym : [];
                let synonyms: ChebiSynonym[] = oboSynonyms
                    .filter((s) => s?.name)
                    .map((s) => ({
                        name: s.name,
                        kind:
                            s.type ||
                            (s.scope === "hasExactSynonym"
                                ? "Exact"
                                : s.scope === "hasRelatedSynonym"
                                  ? "Related"
                                  : "Synonym"),
                    }));
                if (synonyms.length === 0 && Array.isArray(term.synonyms)) {
                    synonyms = term.synonyms
                        .filter((s: any) => typeof s === "string" && s)
                        .map((s: string) => ({ name: s, kind: "Synonym" }));
                }

                const definition = Array.isArray(term.description)
                    ? term.description.filter((s: any) => typeof s === "string").join(" ")
                    : "";

                // ChEBI's curation quality is exposed as an OBO subset
                // ("3_STAR" = fully manually annotated, down to "1_STAR" for
                // preliminary entries). OLS4 surfaces it in `in_subset`.
                const subsets: string[] = Array.isArray(term.in_subset) ? term.in_subset : [];
                const stars = subsets
                    .map((s) => parseInt(s.match(/(\d)_STAR/)?.[1] ?? "", 10))
                    .filter((n) => !Number.isNaN(n))
                    .reduce((max, n) => Math.max(max, n), 0);
                const secondaryChebiIds: string[] = Array.isArray(annotation.has_alternative_id)
                    ? annotation.has_alternative_id.filter((s: any) => typeof s === "string")
                    : [];

                return {
                    id: chebiId,
                    name: doc.label,
                    source: "chebi",
                    url: chebiEntryUrl(chebiId),
                    fields: {
                        label: doc.label || "",
                        definition,
                        stars,
                        synonyms,
                        secondary_chebi_ids: secondaryChebiIds,
                        inchi: annotation.inchi_string?.[0] || "",
                        inchikey: annotation.inchi_key_string?.[0] || "",
                        canonical_smiles: annotation.smiles_string?.[0] || "",
                        references: [chebiEntryUrl(chebiId)],
                    },
                };
            }),
        );
        const nextStart = start + docs.length;
        return { results, nextCursor: nextStart < numFound ? String(nextStart) : undefined };
    },
};

// UniProt's REST API is cursor-paginated (no arbitrary offset) — it hands
// back a `Link: <url>; rel="next"` response header pointing at the next
// page, which is used verbatim as the opaque cursor for the following call.
const uniprot: MetaSearchAdapter = {
    label: "UniProt",
    color: "#FF9800",
    applicableTo: ["Protein"],
    search: async (q: string, cursor?: string) => {
        const url =
            cursor ??
            `https://rest.uniprot.org/uniprotkb/search?query=${encodeURIComponent(q)}&format=json&size=${PAGE_SIZE}&fields=id,gene_names,organism_name,protein_name,sequence,ec`;
        const r = await fetch(url).catch(() => null);
        if (!r || !r.ok) return { results: [] };
        const d = await r.json().catch(() => null);
        if (!d || !d.results) return { results: [] };
        const results = d.results.map((e: any) => ({
            id: e.primaryAccession,
            name:
                e.proteinDescription?.recommendedName?.fullName?.value ||
                e.genes?.[0]?.geneName?.value ||
                e.primaryAccession,
            source: "uniprot",
            url: `https://www.uniprot.org/uniprot/${e.primaryAccession}`,
            organism: e.organism?.scientificName,
            fields: {
                organism: e.organism?.scientificName,
                organism_tax_id: String(e.organism?.taxonId || ""),
                ecnumber: e.proteinDescription?.recommendedName?.ecNumbers?.[0]?.value || "",
                sequence: e.sequence?.value || "",
                // Comma-joined text, not an array: the preview renders arrays
                // as links. Stored as STRENDA provenance (EnzymeML has no field).
                gene_names: (e.genes ?? [])
                    .map((g: { geneName?: { value?: string } }) => g.geneName?.value)
                    .filter(Boolean)
                    .join(", "),
                references: [`https://www.uniprot.org/uniprot/${e.primaryAccession}`],
            },
        }));
        const linkHeader = r.headers.get("link");
        const nextCursor = linkHeader?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
        return { results, nextCursor };
    },
};

// PubChem's exact-name PUG-REST lookup (`/compound/name/{name}/JSON`) isn't
// a ranked/paginated search — it resolves to the single canonical compound
// for that literal name and nothing else (confirmed empirically: raising
// MaxRecords well past 8 never returns additional hits for a common name
// like "glucose", "aspirin", "caffeine" — always exactly 1). `name_type=word`
// instead does a broader word-match against every compound name/synonym and
// returns the *full* ordered CID list in one call (verified: for "glucose"
// this returns 3360 hits with the canonical D-glucose CID already at
// position 2 — good relevance, genuine multiple results), from which each
// page's compound properties are fetched in a single batched call.
async function pubchemWordMatchCids(name: string): Promise<number[]> {
    const url = `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/${encodeURIComponent(name)}/cids/JSON?name_type=word`;
    const r = await fetch(url).catch(() => null);
    if (!r || !r.ok) return [];
    const d = await r.json().catch(() => null);
    return d?.IdentifierList?.CID ?? [];
}

// The exact-name lookup resolves the literal query to its single canonical
// compound (e.g. "acetaldehyde" → CID 177). Word-match ordering doesn't put
// that compound first — it can bury it dozens of hits down behind derivatives
// and labelled variants whose synonyms merely contain the word — so we resolve
// the exact CID(s) separately and hoist them to the front (see mergedCids in
// the adapter). Fails soft to [] so a word-match-only result set still renders.
async function pubchemExactCids(name: string): Promise<number[]> {
    const url = `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/${encodeURIComponent(name)}/cids/JSON`;
    const r = await fetch(url).catch(() => null);
    if (!r || !r.ok) return [];
    const d = await r.json().catch(() => null);
    return d?.IdentifierList?.CID ?? [];
}

// PubChem's per-compound synonym list is the source for three things: the
// human-friendly display name (its first entry — PubChem orders synonyms by
// relevance, so the head is the common/preferred name rather than the terse
// IUPAC string returned as a property), the full alias list shown in an
// expanded result, and its embedded ChEBI cross-references (plain "CHEBI:NNNN"
// entries — PubChem exposes no first-class ChEBI field). One batched call per
// page (all page CIDs at once), keyed by CID. Fails soft to an empty map so a
// PubChem search still renders its compounds when this lookup is unavailable.
async function pubchemSynonyms(cids: number[]): Promise<Map<number, string[]>> {
    const map = new Map<number, string[]>();
    if (cids.length === 0) return map;
    const url = `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/${cids.join(",")}/synonyms/JSON`;
    const r = await fetch(url).catch(() => null);
    if (!r || !r.ok) return map;
    const d = await r.json().catch(() => null);
    for (const info of d?.InformationList?.Information ?? []) {
        const synonyms = (info.Synonym ?? []).filter((s: any) => typeof s === "string" && s);
        map.set(info.CID, synonyms);
    }
    return map;
}

const pubchem: MetaSearchAdapter = {
    label: "PubChem",
    color: "#2196F3",
    applicableTo: ["SmallMolecule", "Protein"],
    search: async (q: string, cursor?: string) => {
        const offset = cursor ? parseInt(cursor, 10) : 0;
        // Exact-name hits lead, then the broader word-match list with those
        // exact CIDs de-duplicated out. Both lookups are deterministic, so this
        // merged order is identical across pages and stays consistent with the
        // offset-based cursor.
        const [exactCids, wordCids] = await Promise.all([
            pubchemExactCids(q),
            pubchemWordMatchCids(q),
        ]);
        const exactSet = new Set(exactCids);
        const cids = [...exactCids, ...wordCids.filter((c) => !exactSet.has(c))];
        if (cids.length === 0) return { results: [] };
        const pageCids = cids.slice(offset, offset + PAGE_SIZE);
        if (pageCids.length === 0) return { results: [] };

        const propUrl = `https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/cid/${pageCids.join(",")}/property/IUPACName,ConnectivitySMILES,InChI,InChIKey/JSON`;
        const r = await fetch(propUrl).catch(() => null);
        if (!r || !r.ok) return { results: [] };
        const d = await r.json().catch(() => null);
        const props = d?.PropertyTable?.Properties ?? [];

        const synonymsByCid = await pubchemSynonyms(pageCids);

        const results = props.map((p: any) => {
            const allSynonyms = synonymsByCid.get(p.CID) ?? [];
            // Registry ids (ChEBI here) are surfaced separately, not as names.
            const chebiIds = allSynonyms.filter((s: string) => s.startsWith("CHEBI:"));
            const nameSynonyms = allSynonyms.filter((s: string) => !s.startsWith("CHEBI:"));
            // Prefer the leading synonym as the display name; the IUPAC string
            // and CID are only fallbacks when a compound has no synonyms.
            const displayName = nameSynonyms[0] || p.IUPACName || `CID ${p.CID}`;
            const otherSynonyms = nameSynonyms.filter((s: string) => s !== displayName);

            return {
                id: `CID:${p.CID}`,
                name: displayName,
                source: "pubchem",
                url: `https://pubchem.ncbi.nlm.nih.gov/compound/${p.CID}`,
                fields: {
                    iupac_name: p.IUPACName || "",
                    synonyms: otherSynonyms,
                    chebi_ids: chebiIds,
                    canonical_smiles: p.ConnectivitySMILES || "",
                    inchi: p.InChI || "",
                    inchikey: p.InChIKey || "",
                    references: [`https://pubchem.ncbi.nlm.nih.gov/compound/${p.CID}`],
                },
            };
        });
        const nextOffset = offset + pageCids.length;
        return { results, nextCursor: nextOffset < cids.length ? String(nextOffset) : undefined };
    },
};

// RCSB's search API paginates with a plain `start` offset and reports an
// exact `total_count`.
const pdb: MetaSearchAdapter = {
    label: "PDB",
    color: "#9C27B0",
    applicableTo: ["Protein"],
    search: async (q: string, cursor?: string) => {
        const start = cursor ? parseInt(cursor, 10) : 0;
        const body = JSON.stringify({
            query: { type: "terminal", service: "full_text", parameters: { value: q } },
            return_type: "entry",
            request_options: { paginate: { start, rows: PAGE_SIZE } },
        });
        const r = await fetch("https://search.rcsb.org/rcsbsearch/v2/query", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
        }).catch(() => null);
        if (!r || !r.ok) return { results: [] };
        const d = await r.json().catch(() => null);
        const resultSet = d?.result_set || [];
        const totalCount: number = d?.total_count ?? 0;
        const results = resultSet.map((e: any) => ({
            id: e.identifier,
            name: e.identifier,
            source: "pdb",
            url: `https://www.rcsb.org/structure/${e.identifier}`,
            fields: { references: [`https://www.rcsb.org/structure/${e.identifier}`] },
        }));
        const nextStart = start + resultSet.length;
        return { results, nextCursor: nextStart < totalCount ? String(nextStart) : undefined };
    },
};

// Rhea's search API paginates with a plain `offset` param (confirmed
// empirically), but its response has no total-count field — only `count`,
// which is just the size of the returned page. So "more available" is
// inferred heuristically: a full page might mean there's another one.
const rhea: MetaSearchAdapter = {
    label: "RHEA",
    color: "#E91E63",
    applicableTo: ["Reaction", "SmallMolecule", "Protein"],
    search: async (q: string, cursor?: string) => {
        const offset = cursor ? parseInt(cursor, 10) : 0;
        const url = `https://www.rhea-db.org/rhea?query=${encodeURIComponent(q)}&format=json&limit=${PAGE_SIZE}&offset=${offset}`;
        const r = await fetch(url).catch(() => null);
        if (!r || !r.ok) return { results: [] };
        const d = await r.json().catch(() => null);
        const raw = d?.results || [];
        // The Rhea search API returns each hit's numeric ID as `id`, not `rheaId`.
        const results = raw.map((e: any) => {
            const { lhs, rhs } = parseRheaHtmlEquation(e.htmlequation);
            return {
                id: `RHEA:${e.id}`,
                name: e.equation || `RHEA ${e.id}`,
                source: "rhea",
                url: `https://www.rhea-db.org/rhea/${e.id}`,
                fields: {
                    references: [`https://www.rhea-db.org/rhea/${e.id}`],
                    participants_lhs: lhs,
                    participants_rhs: rhs,
                },
            };
        });
        const nextOffset = offset + raw.length;
        return { results, nextCursor: raw.length >= PAGE_SIZE ? String(nextOffset) : undefined };
    },
};

// Order determines the tab order (and default/first tab) per target type in
// MetaSearchPanel. uniprot/pdb lead so Protein still defaults to UniProt;
// pubchem precedes chebi so SmallMolecule defaults to PubChem's broader
// coverage, with ChEBI as the curated second option.
export const SEARCH_APIS: Record<string, MetaSearchAdapter> = {
    uniprot,
    pdb,
    pubchem,
    chebi,
    rhea,
};

export function searchAdaptersFor(targetType: MetaSearchTargetType): Array<[string, MetaSearchAdapter]> {
    return Object.entries(SEARCH_APIS).filter(([, adapter]) => adapter.applicableTo.includes(targetType));
}
