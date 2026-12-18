/**
 * EnzymeML v2 JSON-LD validator using the spec-compliant `jsonld` library.
 *
 * Expands the JSON-LD document using full JSON-LD 1.1 semantics (via jsonld),
 * then flattens, maps to the EnzymeML v2 schema shape, and validates with AJV.
 *
 * Compared to the lightweight custom expander in jsonschema-enzymeml-validator,
 * this handles type-scoped contexts, property-scoped contexts, @graph, @nest,
 * and other advanced JSON-LD 1.1 features correctly.
 */

import jsonld from "jsonld";

import {
    type ValidationError,
    type ValidationErrorCode,
    type JsonLdExpansionResult,
    getEnzymeMLValidator,
    stripNulls,
    flattenExpandedNode,
    mapToSchema,
    eml_schema,
    isJsonLd,
    disambiguateIdentifierTerms,
} from "./jsonschema-enzymeml-validator";

// ── Document loader ──────────────────────────────────────────────────────────

const ENZYMEML_VOCAB = "http://www.enzymeml.org/v2/";

/**
 * Minimal inline representations of well-known contexts. Served from memory so
 * expansion never triggers network requests (CORS-safe, deterministic).
 *
 * Stored under their canonical (trailing-slash) form; the loader normalises
 * incoming URLs to match.
 */
const CACHED_CONTEXTS: Record<string, unknown> = {
    "https://schema.org/": { "@context": { "@vocab": "https://schema.org/" } },
    "http://schema.org/": { "@context": { "@vocab": "http://schema.org/" } },
    "http://www.enzymeml.org/v2/": {
        "@context": { "@vocab": "http://www.enzymeml.org/v2/" },
    },
    "https://www.enzymeml.org/v2/": {
        "@context": { "@vocab": "https://www.enzymeml.org/v2/" },
    },
    "http://purl.obolibrary.org/obo/": {
        "@context": { "@vocab": "http://purl.obolibrary.org/obo/" },
    },
};

function lookupCachedContext(url: string): unknown | undefined {
    if (CACHED_CONTEXTS[url]) return CACHED_CONTEXTS[url];
    const withSlash = url.endsWith("/") ? url : `${url}/`;
    return CACHED_CONTEXTS[withSlash];
}

const documentLoader = async (
    url: string,
): Promise<{ contextUrl: null; document: unknown; documentUrl: string }> => {
    const cached = lookupCachedContext(url);
    if (cached !== undefined) {
        return { contextUrl: null, document: cached, documentUrl: url };
    }
    throw new Error(
        `JSON-LD context fetch refused: "${url}" is not a known context. ` +
            `Add it to CACHED_CONTEXTS in jsonld-enzymeml-validator.ts or embed the context inline.`,
    );
};

// ── Vocab injection ──────────────────────────────────────────────────────────

/**
 * Inject a `@vocab` fallback so terms with no explicit IRI mapping (e.g.
 * `version`, `constant`, `sequence`) expand to the EnzymeML namespace IRI
 * instead of being silently dropped by jsonld.expand().
 *
 * If the document already declares an `@vocab` anywhere in its context, it is
 * left alone — user intent wins.
 */
function injectVocab(
    data: Record<string, unknown>,
    vocab = ENZYMEML_VOCAB,
): Record<string, unknown> {
    const ctx = data["@context"];

    const hasVocab = (c: unknown): boolean => {
        if (!c) return false;
        if (Array.isArray(c)) return c.some(hasVocab);
        if (typeof c === "object") return "@vocab" in (c as Record<string, unknown>);
        return false;
    };
    if (hasVocab(ctx)) return data;

    const vocabEntry = { "@vocab": vocab };
    if (!ctx) return { ...data, "@context": vocabEntry };
    if (Array.isArray(ctx)) return { ...data, "@context": [...ctx, vocabEntry] };
    if (typeof ctx === "object") {
        return { ...data, "@context": { ...(ctx as object), ...vocabEntry } };
    }
    // ctx is a string (remote context URL): wrap in array so both apply
    return { ...data, "@context": [ctx, vocabEntry] };
}

// ── Public expansion API ─────────────────────────────────────────────────────

/**
 * Expand a JSON-LD document using the spec-compliant `jsonld` library, then
 * flatten and map it to the EnzymeML v2 schema shape.
 *
 * @throws `{ code: ValidationErrorCode, message: string }` on failure.
 */
export async function expandJsonLdProper(
    data: Record<string, unknown>,
): Promise<JsonLdExpansionResult> {
    // Disambiguate vessel_id / species_id from id before expansion: the published
    // EnzymeML context maps all three to schema:identifier, which a spec-compliant
    // processor merges into one property, mangling vessel_id / species_id.
    const disambiguated = disambiguateIdentifierTerms(data);
    const augmented = injectVocab(disambiguated);

    let expandedArray: Record<string, unknown>[];
    try {
        expandedArray = (await jsonld.expand(augmented as any, {
            documentLoader,
        })) as Record<string, unknown>[];
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        throw {
            code: "JSONLD_EXPANSION_FAILED" as ValidationErrorCode,
            message: `jsonld.expand() failed: ${msg}`,
        };
    }

    if (!expandedArray?.length) {
        throw {
            code: "JSONLD_EMPTY_EXPANSION" as ValidationErrorCode,
            message:
                "JSON-LD expansion produced an empty result. " +
                "Check that @context is correct and the document contains valid linked data.",
        };
    }

    const warnings: string[] = [
        `JSON-LD expanded via jsonld library (${expandedArray.length} top-level node(s)).`,
    ];

    // EnzymeML documents are single-root. If multiple roots came back, prefer
    // one carrying an EnzymeML @type; otherwise take the first.
    let rootNode = expandedArray[0];
    if (expandedArray.length > 1) {
        const enzymeRoot = expandedArray.find((n) => {
            const t = n["@type"];
            const types = Array.isArray(t) ? t : t ? [t] : [];
            return (types as string[]).some((x) =>
                typeof x === "string" ? x.includes("enzymeml") : false,
            );
        });
        if (enzymeRoot) rootNode = enzymeRoot;
        warnings.push(
            `Multiple root nodes — using ${enzymeRoot ? "the EnzymeML root" : "the first node"} and ignoring ${expandedArray.length - 1} other(s).`,
        );
    }

    const flattened = flattenExpandedNode(rootNode) as Record<string, unknown>;

    const {
        result: mapped,
        unmapped,
        mappingLog,
    } = mapToSchema(flattened, eml_schema, eml_schema);

    const unmappedKeys = Object.keys(unmapped);
    if (unmappedKeys.length) {
        warnings.push(`Input keys with no schema match: ${unmappedKeys.join(", ")}`);
    }

    return {
        expanded: rootNode,
        flattened,
        mapped,
        warnings,
        unmappedKeys,
        extraData: unmapped,
        keyMappings: mappingLog,
    };
}

// ── Full validation pipeline ─────────────────────────────────────────────────

export interface JsonLdValidationResult {
    valid: boolean;
    errors: ValidationError[];
    expansion?: JsonLdExpansionResult;
}

/** Normalise a bare major version (e.g. `"2"` or `2`) to dotted form (`"2.0"`). */
function normaliseVersion(data: Record<string, unknown>): Record<string, unknown> {
    const v = data.version;
    if (v === "2" || v === 2) return { ...data, version: "2.0" };
    return data;
}

/**
 * Full pipeline: guard → JSON-LD expand → strip nulls → normalise version →
 * AJV schema-validate.
 *
 * Never throws; all failures are returned as `{ valid: false, errors: [...] }`.
 */
export async function validateEnzymeMLJsonLd(
    data: unknown,
): Promise<JsonLdValidationResult> {
    if (!isJsonLd(data)) {
        return {
            valid: false,
            errors: [
                {
                    code: "INVALID_JSON",
                    message:
                        "Document is not JSON-LD: missing @context or @type fields.",
                },
            ],
        };
    }

    let expansion: JsonLdExpansionResult;
    try {
        expansion = await expandJsonLdProper(data as Record<string, unknown>);
    } catch (err: unknown) {
        const e = err as { code?: ValidationErrorCode; message?: string };
        return {
            valid: false,
            errors: [
                {
                    code: e.code ?? "JSONLD_EXPANSION_FAILED",
                    message: e.message ?? "JSON-LD expansion failed.",
                },
            ],
        };
    }

    const dataToValidate = normaliseVersion(
        stripNulls(expansion.mapped) as Record<string, unknown>,
    );

    let validator;
    try {
        validator = await getEnzymeMLValidator();
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        return {
            valid: false,
            errors: [
                {
                    code: "SCHEMA_LOAD_FAILED",
                    message: `Failed to load EnzymeML v2 schema: ${msg}`,
                },
            ],
            expansion,
        };
    }

    const valid = validator.validate(dataToValidate);
    if (!valid && validator.errors) {
        return {
            valid: false,
            errors: validator.errors.map((e) => ({
                code: "SCHEMA_VALIDATION_FAILED",
                message: `${e.instancePath || "/"} ${e.message ?? "validation failed"}`,
                path: e.instancePath || "/",
                keyword: e.keyword,
            })),
            expansion,
        };
    }

    return { valid: true, errors: [], expansion };
}
