/**
 * EnzymeML v2 data validator.
 *
 * Loads, parses, and validates the EnzymeML v2 JSON Schema, then returns
 * a compiled AJV validate function that can be used to validate user-submitted
 * JSON data against the schema.
 *
 * Shared helpers (types, logger, loader, parser) and the JSON Schema
 * meta-validator (validateSchema) are inlined below.
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
import Ajv2020Module, { type JSONSchemaType } from "ajv/dist/2020.js";
import addFormatsModule from "ajv-formats";
import yaml from "js-yaml";

// ══════════════════════════════════════════════════════════════════════════════
// Shared types & constants (from types.ts)
// ══════════════════════════════════════════════════════════════════════════════

/** Error codes used by SchemaGenError. */
type SchemaGenErrorCode =
    | "PARSE_ERROR"
    | "SCHEMA_INVALID"
    | "YAML_UNSAFE"
    | "RESOLVE_ERROR"
    | "GENERATE_ERROR";

// ══════════════════════════════════════════════════════════════════════════════
// Validation error codes (for user-facing validation results)
// ══════════════════════════════════════════════════════════════════════════════

/** Structured error codes returned by the validation pipeline. */
export type ValidationErrorCode =
    | "INVALID_JSON" // Input is not valid JSON
    | "JSONLD_EXPANSION_FAILED" // JSON-LD expansion failed (bad @context, network error, etc.)
    | "JSONLD_EMPTY_EXPANSION" // JSON-LD expanded to an empty array (no usable data)
    | "SCHEMA_VALIDATION_FAILED" // AJV schema validation failed
    | "SCHEMA_LOAD_FAILED" // Could not load/compile the EnzymeML v2 schema
    | "UPLOAD_FAILED" // Server upload failed
    | "DATA_TYPE_UNIT_MISMATCH"; // A series' unit disagrees with its data type (utils/measurement-unit-warnings.ts)

/** A single validation error with a machine-readable code and human-readable message. */
export interface ValidationError {
    code: ValidationErrorCode;
    message: string;
    /** JSON path where the error occurred (from AJV), e.g. "/vessels/0/name" */
    path?: string;
    /** AJV keyword that triggered the error, e.g. "required", "type" */
    keyword?: string;
    /** Step-by-step advice on resolving the warning, shown under the message. */
    guidance?: string[];
}

/** Structured error thrown by schema loading, validation, and generation. */
class SchemaGenError extends Error {
    readonly code: SchemaGenErrorCode;

    constructor(code: SchemaGenErrorCode, message: string) {
        super(message);
        this.name = "SchemaGenError";
        this.code = code;
    }
}

/** Timeout in milliseconds for HTTP schema fetch requests. */
const HTTP_TIMEOUT_MS = 10_000;

/** Supported input formats for schema loading. */
type InputFormat = "json" | "yaml";

/** Represents a loaded schema input, ready for format detection and parsing. */
interface LoadedInput {
    text: string;
    detectedFormat?: InputFormat;
    contentType?: string;
}

// ══════════════════════════════════════════════════════════════════════════════
// Parser (from parser.ts)
// ══════════════════════════════════════════════════════════════════════════════

const YAML_CONTENT_TYPES = ["application/yaml", "text/yaml", "application/x-yaml"];
const JSON_CONTENT_TYPES = ["application/json", "application/schema+json"];
const FORBIDDEN_YAML_TAGS = ["!!js/undefined", "!!js/regexp", "!!js/function"];

function detectFormat(input: LoadedInput): InputFormat | undefined {
    if (input.detectedFormat) {
        console.debug(`Format detection: explicit override → ${input.detectedFormat}`);
        return input.detectedFormat;
    }

    if (input.contentType) {
        const ct = input.contentType.toLowerCase().split(";")[0].trim();
        if (YAML_CONTENT_TYPES.includes(ct)) {
            console.debug(`Format detection: content-type "${ct}" → yaml`);
            return "yaml";
        }
        if (JSON_CONTENT_TYPES.includes(ct)) {
            console.debug(`Format detection: content-type "${ct}" → json`);
            return "json";
        }
        console.debug(`Format detection: unrecognised content-type "${ct}"`);
    }

    console.debug(
        "Format detection: no deterministic signal, falling back to heuristic sniff",
    );
    return undefined;
}

function tryParseJson(
    text: string,
): { value: unknown; error?: undefined } | { value?: undefined; error: string } {
    try {
        const value = JSON.parse(text);
        console.debug("JSON.parse succeeded");
        return { value };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        console.debug(`JSON.parse failed: ${msg}`);
        return { error: msg };
    }
}

function tryParseYaml(
    text: string,
): { value: unknown; error?: undefined } | { value?: undefined; error: string } {
    try {
        for (const tag of FORBIDDEN_YAML_TAGS) {
            if (text.includes(tag)) {
                console.error(`Forbidden YAML tag "${tag}" found in input`);
                throw new SchemaGenError(
                    "YAML_UNSAFE",
                    `Forbidden YAML tag "${tag}" encountered in input.`,
                );
            }
        }

        const docSeparators = text.split("\n").filter((line) => line.trim() === "---");
        if (docSeparators.length > 1) {
            console.warn(
                "Multi-document YAML detected; processing only the first document.",
            );
        }

        const value = yaml.load(text, { schema: yaml.JSON_SCHEMA });
        console.debug("YAML parse succeeded");
        return { value };
    } catch (err: unknown) {
        if (err instanceof SchemaGenError) throw err;
        const msg = err instanceof Error ? err.message : String(err);
        console.debug(`YAML parse failed: ${msg}`);
        return { error: msg };
    }
}

function checkObjectDepth(
    obj: unknown,
    maxDepth: number,
    currentDepth: number = 0,
): boolean {
    if (currentDepth > maxDepth) return false;
    if (obj === null || typeof obj !== "object") return true;
    if (Array.isArray(obj)) {
        return obj.every((item) => checkObjectDepth(item, maxDepth, currentDepth + 1));
    }
    return Object.values(obj as Record<string, unknown>).every((val) =>
        checkObjectDepth(val, maxDepth, currentDepth + 1),
    );
}

function parseInput(input: LoadedInput, yamlAnchorMaxDepth: number = 10): unknown {
    const format = detectFormat(input);
    const text = input.text.trim();

    if (format === "json") {
        console.info("Parsing as JSON (deterministic)...");
        const result = tryParseJson(text);
        if (result.error !== undefined) {
            throw new SchemaGenError(
                "PARSE_ERROR",
                `JSON parse failed: ${result.error}`,
            );
        }
        return result.value;
    }

    if (format === "yaml") {
        console.info("Parsing as YAML (deterministic)...");
        const result = tryParseYaml(text);
        if (result.error !== undefined) {
            throw new SchemaGenError(
                "PARSE_ERROR",
                `YAML parse failed: ${result.error}`,
            );
        }
        if (!checkObjectDepth(result.value, yamlAnchorMaxDepth)) {
            throw new SchemaGenError(
                "PARSE_ERROR",
                `YAML anchor nesting exceeds maximum depth of ${yamlAnchorMaxDepth}.`,
            );
        }
        return result.value;
    }

    if (text.startsWith("{") || text.startsWith("[")) {
        console.info('Heuristic: input starts with "{" or "[", trying JSON first...');
        const jsonResult = tryParseJson(text);
        if (jsonResult.error === undefined) return jsonResult.value;
        console.debug("JSON failed, trying YAML fallback...");
        const yamlResult = tryParseYaml(text);
        if (yamlResult.error === undefined) {
            if (!checkObjectDepth(yamlResult.value, yamlAnchorMaxDepth)) {
                throw new SchemaGenError(
                    "PARSE_ERROR",
                    `YAML anchor nesting exceeds maximum depth of ${yamlAnchorMaxDepth}.`,
                );
            }
            return yamlResult.value;
        }
        throw new SchemaGenError(
            "PARSE_ERROR",
            `Failed to parse input as JSON (${jsonResult.error}) or YAML (${yamlResult.error}).`,
        );
    }

    console.info(
        'Heuristic: input does not start with "{" or "[", trying YAML first...',
    );
    const yamlResult = tryParseYaml(text);
    if (yamlResult.error === undefined) {
        if (!checkObjectDepth(yamlResult.value, yamlAnchorMaxDepth)) {
            throw new SchemaGenError(
                "PARSE_ERROR",
                `YAML anchor nesting exceeds maximum depth of ${yamlAnchorMaxDepth}.`,
            );
        }
        return yamlResult.value;
    }
    console.debug("YAML failed, trying JSON fallback...");
    const jsonResult = tryParseJson(text);
    if (jsonResult.error === undefined) return jsonResult.value;

    throw new SchemaGenError(
        "PARSE_ERROR",
        `Failed to parse input as YAML (${yamlResult.error}) or JSON (${jsonResult.error}).`,
    );
}

// ══════════════════════════════════════════════════════════════════════════════
// JSON Schema meta-validator (from pyenzyme_validator.ts)
// ══════════════════════════════════════════════════════════════════════════════

interface AjvInstance {
    compile(schema: Record<string, unknown>): AjvValidateFunction;
    addMetaSchema(schema: Record<string, unknown>, key?: string): void;
    addSchema(schema: Record<string, unknown>, key?: string): void;
    getSchema(key: string): unknown;
}

interface AjvValidateFunction {
    (data: unknown): boolean;
    errors?: SchemaValidator["errors"];
}

function createAjvInstance(opts: Record<string, unknown>): AjvInstance {
    const mod = Ajv2020Module as any;
    if (typeof mod === "function") return new mod(opts) as AjvInstance;
    if (typeof mod.default === "function") return new mod.default(opts) as AjvInstance;
    throw new Error("Unable to resolve Ajv constructor from ajv package");
}

function validateSchema(schema: unknown, strictMode = true): void {
    if (typeof schema === "boolean") {
        console.debug(
            `Boolean schema (${schema}) — valid per §4.3.2, skipping validation.`,
        );
        return;
    }

    if (schema === null || typeof schema !== "object") {
        throw new SchemaGenError(
            "SCHEMA_INVALID",
            "Schema must be a boolean or an object.",
        );
    }

    console.info("Running basic structural validation...");

    try {
        console.debug("Creating AJV instance for basic validation...");
        const ajv = createAjvInstance({
            strict: strictMode,
            validateSchema: false,
            allErrors: true,
        });

        const { $schema: _dropped, ...rest } = schema as Record<string, unknown>;
        if (_dropped) console.debug(`Stripped $schema="${_dropped}" before compile.`);

        ajv.compile(rest);
        console.debug("Basic structural validation passed.");
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);

        if (
            message.includes("can't resolve reference") ||
            message.includes("reference")
        ) {
            console.warn(`Schema validation warning (non-fatal): ${message}`);
            return;
        }

        throw new SchemaGenError(
            "SCHEMA_INVALID",
            `JSON Schema validation failed: ${message}`,
        );
    }
}

// ══════════════════════════════════════════════════════════════════════════════
// EnzymeML v2 validator (from enzymeml-validator.ts)
// ══════════════════════════════════════════════════════════════════════════════

/** Minimal typed wrapper around an AJV validate function. */
export interface SchemaValidator {
    /** The parsed and validated JSON Schema object. */
    schema: JSONSchemaType<unknown>;
    /**
     * Validate user data against the EnzymeML v2 schema.
     * @returns `true` if valid, `false` otherwise. Check `.errors` for details.
     */
    validate: (data: unknown) => boolean;
    /** Validation errors from the most recent `.validate()` call, or `null`. */
    errors: Array<{
        instancePath: string;
        message?: string;
        keyword: string;
        params: Record<string, unknown>;
    }> | null;
}

/** Schema source configuration for getEnzymeMLValidator. */
export interface SchemaSource {
    /**
     * URL to fetch the schema from. This is the preferred source.
     * If provided, the schema will be fetched and compared against the
     * cached version — the validator is only recompiled when the schema changes.
     */
    url?: string;
    /**
     * Whether to use the hardcoded `eml_schema` object as fallback
     * when the URL is unavailable (or as primary source when no URL is given).
     * Defaults to `true`.
     */
    useHardcoded?: boolean;
    /**
     * File path to load the schema from. This is the last resort,
     * used only when both URL fetch and hardcoded are unavailable.
     * Defaults to `../enzymeml-v2.json` relative to this module.
     */
    filePath?: string;
}

// ══════════════════════════════════════════════════════════════════════════════
// JSON-LD offline expansion & schema-aware mapping
// (Ported from jsonld-to-json.mjs — zero external dependencies)
// ══════════════════════════════════════════════════════════════════════════════

/**
 * Detect whether a parsed JSON object is a JSON-LD document
 * (i.e. contains an `@context` or `@type` property).
 */
export function isJsonLd(data: unknown): boolean {
    if (data === null || typeof data !== "object" || Array.isArray(data)) return false;
    const obj = data as Record<string, unknown>;
    return "@context" in obj || "@type" in obj;
}

/**
 * Whether the document uses the schema's own field names (as everything stored
 * by the server does), as opposed to JSON-LD terms that need expanding first.
 */
export function isSchemaShaped(data: unknown): boolean {
    const doc = data as Record<string, unknown> | null;
    return typeof doc?.name === "string" && Array.isArray(doc.vessels) && Array.isArray(doc.creators);
}

/** A copy without JSON-LD keywords (`@context`, `@id`, `@type`) at any depth. */
export function withoutLdKeywords(node: unknown): unknown {
    if (Array.isArray(node)) return node.map(withoutLdKeywords);
    if (!node || typeof node !== "object") return node;
    return Object.fromEntries(
        Object.entries(node)
            .filter(([key]) => !key.startsWith("@"))
            .map(([key, value]) => [key, withoutLdKeywords(value)]),
    );
}

/** Well-known context prefixes for offline JSON-LD expansion. */
const KNOWN_CONTEXTS: Record<string, string> = {
    "https://schema.org": "https://schema.org/",
    "http://schema.org": "http://schema.org/",
    "https://schema.org/": "https://schema.org/",
    "http://schema.org/": "http://schema.org/",
    "http://www.enzymeml.org/v2/": "http://www.enzymeml.org/v2/",
    "http://www.enzymeml.org/v2": "http://www.enzymeml.org/v2/",
    "https://www.enzymeml.org/v2/": "https://www.enzymeml.org/v2/",
    "https://www.enzymeml.org/v2": "https://www.enzymeml.org/v2/",
};

/** EnzymeML v2 vocabulary IRI (trailing slash form). */
const ENZYMEML_VOCAB = "http://www.enzymeml.org/v2/";

/**
 * Context terms that the published EnzymeML v2 JSON-LD context defines as
 * `schema:identifier` even though they are distinct fields from `id`.
 *
 * Because they share the `schema:identifier` IRI with the canonical `id` term,
 * a spec-compliant JSON-LD processor treats them as the *same* RDF property:
 * expansion irreversibly merges them (e.g. a protein's `id` and `vessel_id`
 * collapse into a single `schema:identifier` list, which the schema mapper then
 * joins into `"alcohol_dehydrogenase_1a,v1"`). We rewrite these term
 * definitions to unique EnzymeML-vocab IRIs (dropping `@type: "@id"` so their
 * values stay literal) before expansion. The `id` term keeps `schema:identifier`.
 */
const AMBIGUOUS_IDENTIFIER_TERMS = ["vessel_id", "species_id"] as const;

/** True if a context term definition maps to `schema:identifier`. */
function mapsToSchemaIdentifier(def: unknown): boolean {
    const id =
        typeof def === "string"
            ? def
            : def && typeof def === "object"
              ? ((def as Record<string, unknown>)["@id"] as unknown)
              : undefined;
    if (typeof id !== "string") return false;
    return (
        id === "schema:identifier" ||
        id === "https://schema.org/identifier" ||
        id === "http://schema.org/identifier"
    );
}

/** Rewrite a single `@context` value, disambiguating identifier-mapped terms. */
function rewriteContext(ctx: unknown): unknown {
    if (Array.isArray(ctx)) return ctx.map(rewriteContext);
    if (!ctx || typeof ctx !== "object") return ctx;
    const out = { ...(ctx as Record<string, unknown>) };
    for (const term of AMBIGUOUS_IDENTIFIER_TERMS) {
        if (term in out && mapsToSchemaIdentifier(out[term])) {
            out[term] = `${ENZYMEML_VOCAB}${term}`;
        }
    }
    return out;
}

/**
 * Recursively rewrite every embedded `@context` in a JSON-LD document so that
 * `vessel_id` / `species_id` no longer collide with `id` on `schema:identifier`.
 * Returns a deep-cloned, disambiguated copy; the input is not mutated.
 */
export function disambiguateIdentifierTerms<T>(node: T): T {
    if (Array.isArray(node)) {
        return node.map(disambiguateIdentifierTerms) as unknown as T;
    }
    if (!node || typeof node !== "object") return node;
    const obj = node as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(obj)) {
        out[key] = key === "@context" ? rewriteContext(val) : disambiguateIdentifierTerms(val);
    }
    return out as T;
}

/** Build a prefix map from a JSON-LD @context value (string, object, or array). */
function buildPrefixMap(context: unknown): Record<string, string> {
    const map: Record<string, string> = {};
    if (!context) return map;

    const contexts = Array.isArray(context) ? context : [context];
    for (const ctx of contexts) {
        if (typeof ctx === "string") {
            const base = KNOWN_CONTEXTS[ctx];
            if (base) map["@vocab"] = base;
        } else if (typeof ctx === "object" && ctx !== null) {
            for (const [key, val] of Object.entries(ctx as Record<string, unknown>)) {
                if (key === "@vocab") {
                    map["@vocab"] = val as string;
                } else if (typeof val === "string") {
                    map[key] = val;
                } else if (
                    typeof val === "object" &&
                    val !== null &&
                    (val as Record<string, unknown>)["@id"]
                ) {
                    map[key] = (val as Record<string, unknown>)["@id"] as string;
                }
            }
        }
    }
    return map;
}

/** Expand a single property name using the prefix map. */
function expandTerm(term: string, prefixMap: Record<string, string>): string {
    if (term.startsWith("@")) return term;
    if (term.includes("://")) return term;

    const colonIdx = term.indexOf(":");
    if (colonIdx > 0) {
        const prefix = term.slice(0, colonIdx);
        const local = term.slice(colonIdx + 1);
        if (prefixMap[prefix]) return prefixMap[prefix] + local;
    }

    if (prefixMap["@vocab"]) return prefixMap["@vocab"] + term;
    return term;
}

/** Recursively expand a JSON-LD node (lightweight, offline). */
function expandNode(node: unknown, prefixMap: Record<string, string>): unknown {
    if (node === null || node === undefined) return node;
    if (typeof node !== "object") return { "@value": node };
    if (Array.isArray(node)) return node.map((n) => expandNode(n, prefixMap));

    const obj = node as Record<string, unknown>;
    let localMap = prefixMap;
    if (obj["@context"]) {
        localMap = { ...prefixMap, ...buildPrefixMap(obj["@context"]) };
    }

    const expanded: Record<string, unknown> = {};

    for (const [key, val] of Object.entries(obj)) {
        if (key === "@context") continue;

        if (key === "@type") {
            const types = Array.isArray(val) ? val : [val];
            expanded["@type"] = (types as string[]).map((t) => expandTerm(t, localMap));
            continue;
        }
        if (key === "@id" || key === "@value" || key === "@language") {
            expanded[key] = val;
            continue;
        }

        const expandedKey = expandTerm(key, localMap);
        const expandedVal =
            typeof val === "object" && val !== null
                ? Array.isArray(val)
                    ? (val as unknown[]).map((v) =>
                          typeof v === "object" && v !== null
                              ? expandNode(v, localMap)
                              : { "@value": v },
                      )
                    : [expandNode(val, localMap)]
                : [{ "@value": val }];

        expanded[expandedKey] = expandedVal;
    }

    return expanded;
}

// ── Flattening: expanded nodes → plain { localName: value } objects ──

/** Extract the local (fragment/path-end) name from a full IRI. */
function iriLocalName(iri: string): string {
    if (typeof iri !== "string") return String(iri);
    const h = iri.lastIndexOf("#");
    if (h !== -1) return iri.slice(h + 1);
    const s = iri.lastIndexOf("/");
    if (s !== -1) return iri.slice(s + 1);
    return iri;
}

/** Extract a plain value from an expanded JSON-LD node. */
function extractValue(node: unknown): unknown {
    if (node === null || node === undefined) return node;
    if (typeof node !== "object") return node;
    if (Array.isArray(node)) {
        const m = node.map(extractValue);
        return m.length === 1 ? m[0] : m;
    }
    const obj = node as Record<string, unknown>;
    if ("@value" in obj) return obj["@value"];
    // PyEnzyme's contexts declare every collection as `@container: @list`, which
    // expands to one wrapper node. It stays a list however many items it holds.
    const list = obj["@list"] ?? obj["@set"];
    if (Array.isArray(list)) return list.map(extractValue);
    if ("@id" in obj && Object.keys(obj).filter((k) => k !== "@type").length === 1)
        return obj["@id"];
    return flattenExpandedNode(obj);
}

/** Flatten an expanded JSON-LD node to a plain object with local-name keys. */
export function flattenExpandedNode(node: unknown): unknown {
    if (typeof node !== "object" || node === null) return node;
    if (Array.isArray(node)) return node.map(flattenExpandedNode);

    const obj = node as Record<string, unknown>;
    const result: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(obj)) {
        if (key === "@type") {
            result._type = Array.isArray(val)
                ? (val as string[]).map(iriLocalName)
                : iriLocalName(val as string);
            continue;
        }
        if (key === "@id") {
            result._id = val;
            continue;
        }
        if (key.startsWith("@")) continue;
        result[iriLocalName(key)] = extractValue(val);
    }
    return result;
}

// ── Schema-aware mapping: flat object → schema-shaped object ──

/** Resolve a JSON Schema $ref pointer. */
function resolveRef(
    ref: string | undefined,
    root: Record<string, unknown>,
): Record<string, unknown> | null {
    if (!ref?.startsWith("#/")) return null;
    let cur: unknown = root;
    for (const p of ref.slice(2).split("/")) {
        cur = (cur as Record<string, unknown>)?.[p];
        if (cur === undefined) return null;
    }
    return cur as Record<string, unknown>;
}

/** Resolve a schema through $ref, oneOf, and anyOf to its effective definition. */
function effectiveSchema(
    s: Record<string, unknown> | null | undefined,
    root: Record<string, unknown>,
): Record<string, unknown> {
    if (!s) return {};
    if (s.$ref) return resolveRef(s.$ref as string, root) ?? s;
    for (const kw of ["oneOf", "anyOf"] as const) {
        if (s[kw]) {
            const branches = s[kw] as Record<string, unknown>[];
            const branch = branches.find((b) => b.type !== "null") ?? branches[0];
            return effectiveSchema(branch, root);
        }
    }
    return s;
}

/**
 * Build a key matcher for mapping source keys to schema property names.
 * Uses the schema's `$term` annotations to build domain-specific synonyms
 * (e.g. JSON-LD expanded "dateCreated" → schema "created").
 */
function buildKeyMatcher(
    schemaProps: Record<string, unknown>,
): (srcKey: string) => string | null {
    const exact = new Map<string, string>();
    const lower = new Map<string, string>();
    const synonyms = new Map<string, string>();

    // Build synonym map from $term annotations in the schema
    for (const [propName, propSchema] of Object.entries(schemaProps)) {
        exact.set(propName, propName);
        lower.set(propName.toLowerCase(), propName);

        const ps = propSchema as Record<string, unknown>;
        if (ps.$term && typeof ps.$term === "string") {
            const termLocal = iriLocalName(ps.$term).toLowerCase();
            if (termLocal !== propName.toLowerCase()) {
                synonyms.set(termLocal, propName);
            }
        }
    }

    // Additional EnzymeML-specific synonyms
    const ENZYMEML_SYNONYMS: Record<string, string[]> = {
        name: ["title"],
        created: ["datecreated", "createdat", "creation_date"],
        modified: ["datemodified", "modifiedat", "modification_date", "updatedat"],
        creators: ["creator", "authors", "author"],
        references: ["citation", "citations"],
        given_name: ["givenname", "firstname", "first_name"],
        family_name: ["familyname", "lastname", "last_name", "surname"],
        mail: ["email", "e_mail"],
        small_molecules: ["smallmolecules", "reactants", "substrates"],
        proteins: ["enzymes"],
        vessel_id: ["vesselid"],
        species_id: ["speciesid"],
        ecnumber: ["ec_number", "ec"],
        canonical_smiles: ["canonicalsmiles", "smiles"],
        organism_tax_id: ["organismtaxid", "taxid", "tax_id"],
        synonymous_names: ["synonymousnames", "synonyms"],
        kinetic_law: ["kineticlaw"],
        species_data: ["speciesdata"],
        temperature_unit: ["temperatureunit"],
        data_type: ["datatype"],
        data_unit: ["dataunit"],
        time_unit: ["timeunit"],
        is_simulated: ["issimulated", "simulated"],
        base_units: ["baseunits"],
        initial_value: ["initialvalue"],
        lower_bound: ["lowerbound"],
        upper_bound: ["upperbound"],
        equation_type: ["equationtype"],
        group_id: ["groupid"],
        // _id comes from JSON-LD @id after flattenExpandedNode; we promote it
        // explicitly in mapToSchema when the schema level has an "id" field.
        id: ["_id"],
    };

    for (const [propName, syns] of Object.entries(ENZYMEML_SYNONYMS)) {
        if (exact.has(propName)) {
            for (const syn of syns) {
                if (!synonyms.has(syn)) synonyms.set(syn, propName);
            }
        }
    }

    // `schema:identifier` is shared by `id`, `vessel_id` and `species_id`, so the
    // $term loop above (last-wins) leaves the "identifier" synonym pointing at an
    // arbitrary one. Those terms are disambiguated to distinct IRIs before
    // expansion (see disambiguateIdentifierTerms), so the only key still expanding
    // to "identifier" is the canonical `id` — resolve the synonym to it explicitly.
    if (exact.has("id")) synonyms.set("identifier", "id");

    return (srcKey: string) => {
        if (exact.has(srcKey)) return srcKey;
        const lo = srcKey.toLowerCase();
        if (lower.has(lo)) return lower.get(lo)!;
        if (synonyms.has(lo)) return synonyms.get(lo)!;
        return null;
    };
}

/** Coerce a value to match the expected schema type. */
function coerce(
    value: unknown,
    propSchema: Record<string, unknown> | undefined,
    root: Record<string, unknown>,
): unknown {
    const eff = effectiveSchema(propSchema ?? null, root);
    if (value === null || value === undefined) return value;
    const t = eff?.type as string | undefined;

    if (t === "array") {
        const items = Array.isArray(value) ? value : [value];
        const itemSchema = eff.items as Record<string, unknown> | undefined;
        return itemSchema ? items.map((v) => coerce(v, itemSchema, root)) : items;
    }
    if (t === "object" && typeof value === "object" && !Array.isArray(value)) {
        return mapToSchema(value as Record<string, unknown>, eff, root).result;
    }
    if (t === "string") {
        const s = String(value);

        // Version coercion: if the schema expects a dotted version (e.g. "2.0")
        // and the value is a bare integer like "2", append ".0".
        if (eff?.pattern && typeof eff.pattern === "string" && /^\d+$/.test(s)) {
            const p = eff.pattern;
            const looksLikeDottedVersion = p.includes("\\d") && p.includes("\\.");
            if (looksLikeDottedVersion) return `${s}.0`;
        }

        return s;
    }
    if (t === "number" || t === "integer") {
        const n = Number(value);
        return Number.isNaN(n) ? value : n;
    }
    if (t === "boolean") {
        if (typeof value === "string") return value === "true" || value === "1";
        return Boolean(value);
    }
    return value;
}

/** Map a flattened object to a schema-shaped object, returning mapped result, unmapped keys, and a mapping log. */
export function mapToSchema(
    flat: Record<string, unknown>,
    schema: Record<string, unknown>,
    root: Record<string, unknown>,
): {
    result: Record<string, unknown>;
    unmapped: Record<string, unknown>;
    mappingLog: string[];
} {
    const eff = effectiveSchema(schema, root);
    const props = (eff.properties ?? {}) as Record<string, Record<string, unknown>>;
    const match = buildKeyMatcher(props);

    const result: Record<string, unknown> = {};
    const unmapped: Record<string, unknown> = {};
    const mappingLog: string[] = [];

    for (const [srcKey, srcVal] of Object.entries(flat)) {
        // Special case for JSON-LD: the node's @id (turned into _id by
        // flattenExpandedNode) is the canonical identifier for entities such as
        // Protein, SmallMolecule, Vessel, Reaction, etc.  The EnzymeML v2
        // schema declares "id" (with $term identifier) as required on these
        // types.  We promote it here so that V2 JSON-LD imports (and any
        // other path using the LD expand + map pipeline) do not lose IDs.
        // This only applies when the *current* schema level actually has an
        // "id" property (safe at recursion levels for array items and for the
        // root document which does not declare a top-level id).
        if (srcKey === "_id") {
            if (props && "id" in props && !("id" in result)) {
                result["id"] = coerce(srcVal, props["id"], root);
                mappingLog.push(`"_id" (from JSON-LD @id) → "id"`);
            }
            continue;
        }
        if (srcKey.startsWith("_")) continue;

        const schemaKey = match(srcKey);
        if (schemaKey) {
            result[schemaKey] = coerce(srcVal, props[schemaKey], root);
            if (srcKey !== schemaKey) {
                mappingLog.push(`"${srcKey}" → "${schemaKey}"`);
            }
        } else {
            unmapped[srcKey] = srcVal;
        }
    }

    return { result, unmapped, mappingLog };
}

// ── Public API ──

/** Result of JSON-LD expansion and schema-aware mapping. */
export interface JsonLdExpansionResult {
    /** The expanded JSON-LD object (for debugging / display). */
    expanded: Record<string, unknown>;
    /** The flattened plain object with IRI local names as keys. */
    flattened: Record<string, unknown>;
    /** The schema-mapped object, ready for validation and upload. */
    mapped: Record<string, unknown>;
    /** Human-readable warnings about the conversion. */
    warnings: string[];
    /** Source keys that could not be mapped to any schema property. */
    unmappedKeys: string[];
    /** The unmapped key-value pairs preserved separately. */
    extraData: Record<string, unknown>;
    /** Log of key renames (e.g. `"dateCreated" → "created"`). */
    keyMappings: string[];
}

/**
 * Expand a JSON-LD document offline, flatten it, and map it to the
 * EnzymeML v2 schema shape.
 *
 * Uses lightweight offline expansion (no external `jsonld` library or
 * network calls). Supports well-known contexts (schema.org, enzymeml.org).
 *
 * @throws {object} with `code` and `message` when expansion fails.
 */
export async function expandJsonLd(
    data: Record<string, unknown>,
): Promise<JsonLdExpansionResult> {
    const warnings: string[] = [];

    // 0. Disambiguate vessel_id / species_id from id (shared schema:identifier IRI)
    data = disambiguateIdentifierTerms(data);

    // 1. Expand JSON-LD
    const prefixMap = buildPrefixMap(data["@context"]);
    const expanded = expandNode(data, prefixMap) as Record<string, unknown>;

    if (
        !expanded ||
        (typeof expanded === "object" && Object.keys(expanded).length === 0)
    ) {
        throw {
            code: "JSONLD_EMPTY_EXPANSION" as ValidationErrorCode,
            message:
                "JSON-LD expansion produced an empty result. Check that @context is correct and the document contains valid linked data.",
        };
    }

    warnings.push(
        `JSON-LD detected — expanded with context: ${JSON.stringify(data["@context"])}`,
    );

    // 2. Flatten to plain object with local-name keys
    const flattened = flattenExpandedNode(expanded) as Record<string, unknown>;

    // 3. Schema-aware mapping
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
        expanded,
        flattened,
        mapped,
        warnings,
        unmappedKeys,
        extraData: unmapped,
        keyMappings: mappingLog,
    };
}

let cachedValidator: SchemaValidator | null = null;
let cachedSchemaHash: string | null = null;

function hashString(s: string): string {
    let h = 0;
    for (let i = 0; i < s.length; i++) {
        h = ((h << 5) - h + s.charCodeAt(i)) | 0;
    }
    return h.toString(36);
}

// Hardcoded Schema Object as at 20/03/2026 (ideally keep it in the database
// and regularly update it - depends if there are breaking changes to logic)
export const eml_schema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: "http://www.enzymeml.org/v2/",
    title: "EnzymeMLDocument",
    type: "object",
    description:
        "The EnzymeMLDocument is the root object that serves as a container for all components of an enzymatic experiment. It includes essential metadata about the document itself, such as its title and creation/modification dates, as well as references to related publications and databases. Additionally, it contains comprehensive information about the experimental setup, including reaction vessels, proteins, complexes, small molecules, reactions, measurements, equations, and parameters.",
    properties: {
        complexes: {
            title: "complexes",
            type: "array",
            description:
                "Contains descriptions of all complexes that are part of the experiment that may be referenced in reactions, measurements, and equations.",
            items: {
                $ref: "#/$defs/Complex",
            },
        },
        created: {
            title: "created",
            type: "string",
            description: "Date the EnzymeML Document was created.",
            $term: "https://schema.org/dateCreated",
        },
        creators: {
            title: "creators",
            type: "array",
            description:
                "Contains descriptions of all authors that are part of the experiment.",
            $term: "https://schema.org/creator",
            items: {
                $ref: "#/$defs/Creator",
            },
        },
        description: {
            title: "description",
            type: "string",
            description: "Description of the EnzymeML Document.",
        },
        equations: {
            title: "equations",
            type: "array",
            description:
                "Contains descriptions of all equations that are part of the experiment.",
            items: {
                $ref: "#/$defs/Equation",
            },
        },
        measurements: {
            title: "measurements",
            type: "array",
            description:
                "Contains descriptions of all measurements that are part of the experiment.",
            items: {
                $ref: "#/$defs/Measurement",
            },
        },
        modified: {
            title: "modified",
            type: "string",
            description: "Date the EnzymeML Document was modified.",
            $term: "https://schema.org/dateModified",
        },
        name: {
            title: "name",
            type: "string",
            description: "Title of the EnzymeML Document.",
            $term: "https://schema.org/title",
        },
        parameters: {
            title: "parameters",
            type: "array",
            description:
                "Contains descriptions of all parameters that are part of the experiment and may be used in equations.",
            items: {
                $ref: "#/$defs/Parameter",
            },
        },
        proteins: {
            title: "proteins",
            type: "array",
            description:
                "Contains descriptions of all proteins that are part of the experiment that may be referenced in reactions, measurements, and equations.",
            items: {
                $ref: "#/$defs/Protein",
            },
        },
        reactions: {
            title: "reactions",
            type: "array",
            description:
                "Contains descriptions of all reactions that are part of the experiment.",
            items: {
                $ref: "#/$defs/Reaction",
            },
        },
        references: {
            title: "references",
            type: "array",
            description:
                "Contains references to publications, databases, and arbitrary links to the web.",
            $term: "https://schema.org/citation",
            items: {
                type: "string",
            },
        },
        small_molecules: {
            title: "small_molecules",
            type: "array",
            description:
                "Contains descriptions of all reactants that are part of the experiment that may be referenced in reactions, measurements, and equations.",
            items: {
                $ref: "#/$defs/SmallMolecule",
            },
        },
        version: {
            title: "version",
            type: "string",
            description: "The version of the EnzymeML Document.",
            pattern: "^(\\d+)\\.\\d+$",
        },
        vessels: {
            title: "vessels",
            type: "array",
            description:
                "Contains descriptions of all vessels that are part of the experiment.",
            items: {
                $ref: "#/$defs/Vessel",
            },
        },
    },
    $defs: {
        BaseUnit: {
            title: "BaseUnit",
            type: "object",
            description: "Represents a base unit in the unit definition.",
            properties: {
                exponent: {
                    title: "exponent",
                    type: "integer",
                    description: "Exponent of the base unit in the unit definition.",
                },
                kind: {
                    title: "kind",
                    description:
                        "Kind of the base unit (e.g., meter, kilogram, second).",
                    $ref: "#/$defs/UnitType",
                },
                multiplier: {
                    title: "multiplier",
                    type: "number",
                    description: "Multiplier of the base unit in the unit definition.",
                },
                scale: {
                    title: "scale",
                    type: "number",
                    description: "Scale of the base unit in the unit definition.",
                },
            },
            required: ["kind", "exponent"],
            additionalProperties: false,
        },
        Complex: {
            title: "Complex",
            type: "object",
            description:
                "The Complex object allows the grouping of multiple species using their . This enables the representation of protein-small molecule complexes (e.g., enzyme-substrate complexes) as well as buffer or solvent mixtures (combinations of SmallMolecule species).",
            properties: {
                constant: {
                    title: "constant",
                    type: "boolean",
                    default: false,
                    description:
                        "Whether the concentration of the complex is constant through the experiment or not. Default is False.",
                },
                id: {
                    title: "id",
                    type: "string",
                    description: "Unique identifier of the complex.",
                    $term: "https://schema.org/identifier",
                },
                name: {
                    title: "name",
                    type: "string",
                    description: "Name of the complex.",
                    $term: "https://schema.org/name",
                },
                participants: {
                    title: "participants",
                    type: "array",
                    description: "Array of IDs the complex contains",
                    items: {
                        type: "string",
                    },
                },
                vessel_id: {
                    title: "vessel_id",
                    type: "string",
                    description:
                        "Unique identifier of the vessel this complex has been used in.",
                    $term: "https://schema.org/identifier",
                },
            },
            required: ["id", "name", "constant"],
            additionalProperties: false,
        },
        Creator: {
            title: "Creator",
            type: "object",
            description:
                "The Creator object represents an individual author or contributor who has participated in creating or modifying the EnzymeML Document. It captures essential personal information such as their name and contact details, allowing proper attribution and enabling communication with the document's creators.",
            properties: {
                family_name: {
                    title: "family_name",
                    type: "string",
                    description: "Family name of the author or contributor.",
                    $term: "https://schema.org/familyName",
                },
                given_name: {
                    title: "given_name",
                    type: "string",
                    description: "Given name of the author or contributor.",
                    $term: "https://schema.org/givenName",
                },
                mail: {
                    title: "mail",
                    type: "string",
                    description: "Email address of the author or contributor.",
                    $term: "https://schema.org/email",
                },
            },
            required: ["given_name", "family_name", "mail"],
            additionalProperties: false,
        },
        DataTypes: {
            title: "DataTypes",
            type: "string",
            enum: [
                "absorbance",
                "amount",
                "concentration",
                "conversion",
                "fluorescence",
                "peakarea",
                "transmittance",
                "turnover",
                "yield",
            ],
        },
        Equation: {
            title: "Equation",
            type: "object",
            description:
                "The Equation object describes a mathematical equation used to model parts of a reaction system.",
            properties: {
                equation: {
                    title: "equation",
                    type: "string",
                    description:
                        "Mathematical expression of the equation. Represents the right hand side of the equation.",
                },
                equation_type: {
                    title: "equation_type",
                    description: "Type of the equation.",
                    $ref: "#/$defs/EquationType",
                },
                species_id: {
                    title: "species_id",
                    type: "string",
                    description:
                        "Identifier of a defined species (SmallMolecule, Protein, Complex). Represents the left hand side of the equation.",
                    $term: "https://schema.org/identifier",
                },
                variables: {
                    title: "variables",
                    type: "array",
                    description: "List of variables that are part of the equation",
                    items: {
                        $ref: "#/$defs/Variable",
                    },
                },
            },
            required: ["species_id", "equation", "equation_type"],
            additionalProperties: false,
        },
        EquationType: {
            title: "EquationType",
            type: "string",
            enum: ["assignment", "initialAssignment", "ode", "rateLaw"],
        },
        Measurement: {
            title: "Measurement",
            type: "object",
            description:
                "This object describes a single measurement, which includes time course data of any type defined in DataTypes. It contains initial concentrations and measurement data for all species involved in the experiment. Multiple measurements can be grouped together using the group_id field to indicate they are part of the same experimental series.",
            properties: {
                group_id: {
                    title: "group_id",
                    type: "string",
                    description:
                        "User-defined group ID to signal relationships between measurements.",
                },
                id: {
                    title: "id",
                    type: "string",
                    description: "Unique identifier of the measurement.",
                    $term: "https://schema.org/identifier",
                },
                name: {
                    title: "name",
                    type: "string",
                    description: "Name of the measurement",
                },
                ph: {
                    title: "ph",
                    type: "number",
                    description: "pH value of the measurement.",
                    minimum: 0.0,
                    maximum: 14.0,
                },
                species_data: {
                    title: "species_data",
                    type: "array",
                    description:
                        "Measurement data of all species that were part of the measurement. A species refers to a Protein, Complex, or SmallMolecule.",
                    items: {
                        $ref: "#/$defs/MeasurementData",
                    },
                },
                temperature: {
                    title: "temperature",
                    type: "number",
                    description: "Temperature of the measurement.",
                },
                temperature_unit: {
                    title: "temperature_unit",
                    type: "object",
                    description: "Unit of the temperature of the measurement.",
                    $ref: "#/$defs/UnitDefinition",
                },
            },
            required: ["id", "name"],
            additionalProperties: false,
        },
        MeasurementData: {
            title: "MeasurementData",
            type: "object",
            description:
                "This object describes a single entity of a measurement, which corresponds to one species (Protein, Complex, SmallMolecule). It contains time course data for that species, including the initial amount, prepared amount, and measured data points over time. Endpoint data is treated as a time course data point with only one data point.",
            properties: {
                data: {
                    title: "data",
                    type: "array",
                    description: "Data that was measured.",
                    items: {
                        type: "number",
                    },
                },
                data_type: {
                    title: "data_type",
                    description:
                        "Type of data that was measured (e.g. concentration, absorbance, etc.)",
                    $ref: "#/$defs/DataTypes",
                },
                data_unit: {
                    title: "data_unit",
                    type: "object",
                    description: "SI unit of the data that was measured.",
                    $ref: "#/$defs/UnitDefinition",
                },
                initial: {
                    title: "initial",
                    type: "number",
                    description:
                        "Initial amount of the measurement data. This must be the same as the first data point in the  array.",
                },
                is_simulated: {
                    title: "is_simulated",
                    type: "boolean",
                    default: false,
                    description:
                        "Whether or not the data has been generated by simulation. Default is False.",
                },
                prepared: {
                    title: "prepared",
                    type: "number",
                    description:
                        "Amount of the the species before starting the measurement. This field can be used for specifying the prepared amount of a species in the reaction mix. Not to be confused with , specifying the concentration of a species at the first data point from the  array.",
                },
                species_id: {
                    title: "species_id",
                    type: "string",
                    description: "The identifier for the described reactant.",
                },
                time: {
                    title: "time",
                    type: "array",
                    description: "Corresponding time points of the .",
                    items: {
                        type: "number",
                    },
                },
                time_unit: {
                    title: "time_unit",
                    type: "object",
                    description: "Unit of the time points of the .",
                    $ref: "#/$defs/UnitDefinition",
                },
            },
            required: ["species_id"],
            additionalProperties: false,
        },
        ModifierElement: {
            title: "ModifierElement",
            type: "object",
            description:
                "The ModifierElement object represents a species that is not part of the reaction but influences it.",
            properties: {
                role: {
                    title: "role",
                    description: "Role of the modifier in the reaction.",
                    $ref: "#/$defs/ModifierRole",
                },
                species_id: {
                    title: "species_id",
                    type: "string",
                    description:
                        "Internal identifier to either a protein or reactant defined in the EnzymeML Document.",
                    $term: "https://schema.org/identifier",
                },
            },
            required: ["species_id", "role"],
            additionalProperties: false,
        },
        ModifierRole: {
            title: "ModifierRole",
            type: "string",
            enum: [
                "activator",
                "additive",
                "biocatalyst",
                "buffer",
                "catalyst",
                "inhibitor",
                "solvent",
            ],
        },
        Parameter: {
            title: "Parameter",
            type: "object",
            description:
                "This object describes parameters used in kinetic models, including estimated values, bounds, and associated uncertainties. Parameters can represent rate constants, binding constants, or other numerical values that appear in rate equations or other mathematical expressions.",
            properties: {
                constant: {
                    title: "constant",
                    type: "boolean",
                    default: true,
                    description:
                        "Specifies if this parameter is constant. Default is True.",
                },
                fit: {
                    title: "fit",
                    type: "boolean",
                    default: true,
                    description:
                        "Whether this parameter should be varied or not in the context of an optimization.",
                },
                id: {
                    title: "id",
                    type: "string",
                    description: "Identifier of the parameter.",
                    $term: "https://schema.org/identifier",
                },
                initial_value: {
                    title: "initial_value",
                    type: "number",
                    description:
                        "Initial value that was used for the parameter estimation.",
                },
                lower_bound: {
                    title: "lower_bound",
                    type: "number",
                    description:
                        "Lower bound for the parameter value that was used for the parameter estimation",
                },
                name: {
                    title: "name",
                    type: "string",
                    description: "Name of the parameter.",
                },
                stderr: {
                    title: "stderr",
                    type: "number",
                    description: "Standard error of the estimated parameter.",
                },
                symbol: {
                    title: "symbol",
                    type: "string",
                    description: "Equation symbol of the parameter.",
                },
                unit: {
                    title: "unit",
                    type: "object",
                    description: "Unit of the estimated parameter.",
                    $ref: "#/$defs/UnitDefinition",
                },
                upper_bound: {
                    title: "upper_bound",
                    type: "number",
                    description:
                        "Upper bound for the parameter value that was used for the parameter estimation",
                },
                value: {
                    title: "value",
                    type: "number",
                    description: "Numerical value of the estimated parameter.",
                },
            },
            required: ["id", "name", "symbol"],
            additionalProperties: false,
        },
        Protein: {
            title: "Protein",
            type: "object",
            description:
                "The Protein object represents enzymes and other proteins involved in the experiment.",
            properties: {
                constant: {
                    title: "constant",
                    type: "boolean",
                    default: true,
                    description:
                        "Whether the concentration of the protein is constant through the experiment or not. Default is True.",
                },
                ecnumber: {
                    title: "ecnumber",
                    type: "string",
                    description: "EC number of the protein.",
                },
                id: {
                    title: "id",
                    type: "string",
                    description:
                        "Identifier of the protein, such as a UniProt ID, or a custom identifier.",
                    $term: "https://schema.org/identifier",
                },
                name: {
                    title: "name",
                    type: "string",
                    description: "Name of the protein.",
                    $term: "https://schema.org/name",
                },
                organism: {
                    title: "organism",
                    type: "string",
                    description: "Expression host organism of the protein.",
                    $term: "http://purl.obolibrary.org/obo/OBI_0100026",
                },
                organism_tax_id: {
                    title: "organism_tax_id",
                    type: "string",
                    description: "Taxonomy identifier of the expression host.",
                },
                references: {
                    title: "references",
                    type: "array",
                    description:
                        "List of references to publications, database entries, etc. that describe or reference the protein.",
                    $term: "https://schema.org/citation",
                    items: {
                        type: "string",
                    },
                },
                sequence: {
                    title: "sequence",
                    type: "string",
                    description: "Amino acid sequence of the protein",
                    $term: "http://purl.obolibrary.org/obo/GSSO_007262",
                },
                vessel_id: {
                    title: "vessel_id",
                    type: "string",
                    description:
                        "Identifier of the vessel this protein has been applied to.",
                    $term: "https://schema.org/identifier",
                },
            },
            required: ["id", "name", "constant"],
            additionalProperties: false,
        },
        Reaction: {
            title: "Reaction",
            type: "object",
            description:
                "The Reaction object represents a chemical or enzymatic reaction and holds the different species and modifiers that are part of the reaction.",
            properties: {
                id: {
                    title: "id",
                    type: "string",
                    description: "Unique identifier of the reaction.",
                    $term: "https://schema.org/identifier",
                },
                kinetic_law: {
                    title: "kinetic_law",
                    type: "object",
                    description: "Mathematical expression of the reaction.",
                    $ref: "#/$defs/Equation",
                },
                modifiers: {
                    title: "modifiers",
                    type: "array",
                    description:
                        "List of reaction elements that are not part of the reaction but influence it.",
                    items: {
                        $ref: "#/$defs/ModifierElement",
                    },
                },
                name: {
                    title: "name",
                    type: "string",
                    description: "Name of the reaction.",
                },
                products: {
                    title: "products",
                    type: "array",
                    description: "List of products that are part of the reaction.",
                    items: {
                        $ref: "#/$defs/ReactionElement",
                    },
                },
                reactants: {
                    title: "reactants",
                    type: "array",
                    description: "List of reactants that are part of the reaction.",
                    items: {
                        $ref: "#/$defs/ReactionElement",
                    },
                },
                reversible: {
                    title: "reversible",
                    type: "boolean",
                    default: false,
                    description:
                        "Whether the reaction is reversible or irreversible. Default is False.",
                },
            },
            required: ["id", "name", "reversible"],
            additionalProperties: false,
        },
        ReactionElement: {
            title: "ReactionElement",
            type: "object",
            description:
                "This object is part of the  object and describes a species (SmallMolecule, Protein, Complex) participating in the reaction. The stochiometry is of the species is specified in the  field, whereas negative values indicate that the species is a reactant and positive values indicate that the species is a product of the reaction.",
            properties: {
                species_id: {
                    title: "species_id",
                    type: "string",
                    description:
                        "Internal identifier to either a protein or reactant defined in the EnzymeML Document.",
                    $term: "https://schema.org/identifier",
                },
                stoichiometry: {
                    title: "stoichiometry",
                    type: "number",
                    default: 1.0,
                    description:
                        "Float number representing the associated stoichiometry.",
                    exclusiveMinimum: 0.0,
                },
            },
            required: ["species_id", "stoichiometry"],
            additionalProperties: false,
        },
        SmallMolecule: {
            title: "SmallMolecule",
            type: "object",
            description:
                "The SmallMolecule object represents small chemical compounds that participate in the experiment as substrates, products, or modifiers. It captures key molecular identifiers like SMILES and InChI.",
            properties: {
                canonical_smiles: {
                    title: "canonical_smiles",
                    type: "string",
                    description:
                        "Canonical Simplified Molecular-Input Line-Entry System (SMILES) encoding of the small molecule.",
                },
                constant: {
                    title: "constant",
                    type: "boolean",
                    default: false,
                    description:
                        "Whether the concentration of the small molecule is constant through the experiment or not. Default is False.",
                },
                id: {
                    title: "id",
                    type: "string",
                    description:
                        "Identifier of the small molecule, such as a Pubchem ID, ChEBI ID, or a custom identifier.",
                    $term: "https://schema.org/identifier",
                },
                inchi: {
                    title: "inchi",
                    type: "string",
                    description:
                        "International Chemical Identifier (InChI) encoding of the small molecule.",
                },
                inchikey: {
                    title: "inchikey",
                    type: "string",
                    description:
                        "Hashed International Chemical Identifier (InChIKey) encoding of the small molecule.",
                },
                name: {
                    title: "name",
                    type: "string",
                    description: "Name of the small molecule.",
                    $term: "https://schema.org/name",
                },
                references: {
                    title: "references",
                    type: "array",
                    description:
                        "List of references to publications, database entries, etc. that describe or reference the small molecule.",
                    $term: "https://schema.org/citation",
                    items: {
                        type: "string",
                    },
                },
                synonymous_names: {
                    title: "synonymous_names",
                    type: "array",
                    description: "List of synonymous names for the small molecule.",
                    items: {
                        type: "string",
                    },
                },
                vessel_id: {
                    title: "vessel_id",
                    type: "string",
                    description:
                        "Identifier of the vessel this small molecule has been used in.",
                    $term: "https://schema.org/identifier",
                },
            },
            required: ["id", "name", "constant"],
            additionalProperties: false,
        },
        UnitDefinition: {
            title: "UnitDefinition",
            type: "object",
            description:
                "Represents a unit definition that is based on the SI unit system.",
            properties: {
                base_units: {
                    title: "base_units",
                    type: "array",
                    description: "Base units that define the unit.",
                    items: {
                        $ref: "#/$defs/BaseUnit",
                    },
                },
                id: {
                    title: "id",
                    type: "string",
                    description: "Unique identifier of the unit definition.",
                },
                name: {
                    title: "name",
                    type: "string",
                    description: "Common name of the unit definition.",
                },
            },
            required: [],
            additionalProperties: false,
        },
        UnitType: {
            title: "UnitType",
            type: "string",
            enum: [
                "ampere",
                "avogadro",
                "becquerel",
                "candela",
                "celsius",
                "coulomb",
                "dimensionless",
                "farad",
                "gram",
                "gray",
                "henry",
                "hertz",
                "item",
                "joule",
                "katal",
                "kelvin",
                "kilogram",
                "litre",
                "lumen",
                "lux",
                "metre",
                "mole",
                "newton",
                "ohm",
                "pascal",
                "radian",
                "second",
                "siemens",
                "sievert",
                "steradian",
                "tesla",
                "volt",
                "watt",
                "weber",
            ],
        },
        Variable: {
            title: "Variable",
            type: "object",
            description:
                "This object describes a variable that is part of an equation. Variables can represent species concentrations, time, or other quantities that appear in mathematical expressions. Each variable must have a unique identifier, name, and symbol that is used in equations.",
            properties: {
                id: {
                    title: "id",
                    type: "string",
                    description: "Identifier of the variable.",
                    $term: "https://schema.org/identifier",
                },
                name: {
                    title: "name",
                    type: "string",
                    description: "Name of the variable.",
                },
                symbol: {
                    title: "symbol",
                    type: "string",
                    description: "Equation symbol of the variable.",
                },
            },
            required: ["id", "name", "symbol"],
            additionalProperties: false,
        },
        Vessel: {
            title: "Vessel",
            type: "object",
            description:
                "The Vessel object represents containers used to conduct experiments, such as reaction vessels, microplates, or bioreactors. It captures key properties like volume and whether the volume remains constant during the experiment.",
            properties: {
                constant: {
                    title: "constant",
                    type: "boolean",
                    default: true,
                    description:
                        "Whether the volume of the vessel is constant or not. Default is True.",
                },
                id: {
                    title: "id",
                    type: "string",
                    description: "Unique identifier of the vessel.",
                    $term: "https://schema.org/identifier",
                },
                name: {
                    title: "name",
                    type: "string",
                    description: "Name of the used vessel.",
                    $term: "https://schema.org/name",
                },
                unit: {
                    title: "unit",
                    type: "object",
                    description: "Volumetric unit of the vessel.",
                    $ref: "#/$defs/UnitDefinition",
                },
                volume: {
                    title: "volume",
                    type: "number",
                    description: "Volumetric value of the vessel.",
                    $term: "http://purl.obolibrary.org/obo/OBI_0002139",
                },
            },
            required: ["id", "name", "volume", "unit", "constant"],
            additionalProperties: false,
        },
    },
    required: ["name", "version", "creators", "vessels"],
    additionalProperties: false,
};

type SchemaDef = {
    type?: string;
    properties?: Record<string, SchemaDef>;
    required?: string[];
    items?: SchemaDef & { $ref?: string };
    default?: unknown;
    $ref?: string;
    $defs?: Record<string, SchemaDef>;
};

function resolveDef(ref: string): SchemaDef | undefined {
    const m = ref.match(/^#\/\$defs\/(.+)$/);
    return m ? (eml_schema.$defs as Record<string, SchemaDef>)[m[1]] : undefined;
}

export function stripNulls(
    value: unknown,
    schema: SchemaDef = eml_schema as SchemaDef,
): unknown {
    if (value === null || value === undefined) {
        return schema?.default !== undefined ? schema.default : undefined;
    }

    if (Array.isArray(value)) {
        const itemSchema = schema?.items?.$ref
            ? resolveDef(schema.items.$ref)
            : schema?.items;
        return value
            .filter((v) => v !== null && v !== undefined)
            .map((v) => stripNulls(v, itemSchema));
    }

    if (typeof value === "object") {
        const props = schema?.properties;
        const required = new Set(schema?.required ?? []);
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
            let fieldSchema = props?.[k];
            if (fieldSchema?.$ref) fieldSchema = resolveDef(fieldSchema.$ref);
            const stripped = stripNulls(v, fieldSchema);
            if (stripped !== undefined) {
                out[k] = stripped;
            } else if (required.has(k) && fieldSchema?.default !== undefined) {
                out[k] = fieldSchema.default;
            }
        }
        if (props) {
            for (const rk of required) {
                if (!(rk in out) && props[rk]?.default !== undefined) {
                    out[rk] = props[rk].default;
                }
            }
        }
        return out;
    }

    return value;
}

/**
 * Load the EnzymeML v2 JSON Schema, validate it, and return a compiled
 * AJV validator for user data.
 *
 * Schema resolution order (first success wins):
 * 1. **URL** — fetch from `opts.url`; if the fetched schema hasn't changed
 *    since the last call, the cached validator is returned as-is.
 * 2. **Hardcoded** — use the `eml_schema` constant embedded in this module
 *    (snapshot from 2026-03-20). Enabled by default unless `opts.useHardcoded`
 *    is explicitly `false`.
 * 3. **File** — read from `opts.filePath` (defaults to `../enzymeml-v2.json`).
 */
export async function getEnzymeMLValidator(
    opts: SchemaSource = {},
): Promise<SchemaValidator> {
    const { url, useHardcoded = true, filePath } = opts;

    // ── Strategy 1: Fetch from URL ──
    if (url) {
        const fetched = await tryFetchSchema(url);
        if (fetched !== null) {
            const hash = hashString(fetched);
            if (cachedValidator && cachedSchemaHash === hash) {
                console.debug("Fetched schema unchanged — returning cached validator.");
                return cachedValidator;
            }
            console.info("Schema fetched from URL (new or changed). Compiling...");
            const parsed = parseInput({ text: fetched, detectedFormat: "json" });
            return await compileAndCache(parsed, hash);
        }
        console.warn(`URL fetch failed for "${url}"; falling back...`);
    }

    // ── Strategy 2: Hardcoded schema object ──
    if (useHardcoded) {
        const hardcodedJson = JSON.stringify(eml_schema);
        const hash = hashString(hardcodedJson);
        if (cachedValidator && cachedSchemaHash === hash) {
            console.debug("Hardcoded schema unchanged — returning cached validator.");
            return cachedValidator;
        }
        console.info("Using hardcoded EnzymeML v2 schema. Compiling...");
        return await compileAndCache(eml_schema, hash);
    }

    // ── Strategy 3: Load from file path ──
    const resolvedPath = filePath ?? "../enzymeml-v2.json";
    console.info(`Loading schema from file: "${resolvedPath}"...`);
    const text = await (await fetch(resolvedPath)).text();
    const hash = hashString(text);
    if (cachedValidator && cachedSchemaHash === hash) {
        console.debug("File schema unchanged — returning cached validator.");
        return cachedValidator;
    }
    const parsed = parseInput({ text, detectedFormat: "json" });
    return await compileAndCache(parsed, hash);
}

async function tryFetchSchema(url: string): Promise<string | null> {
    try {
        console.debug(`Fetching schema from URL: "${url}"...`);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
        const response = await fetch(url, {
            signal: controller.signal,
            headers: { Accept: "application/json" },
            redirect: "follow",
        });
        clearTimeout(timer);

        if (!response.ok) {
            console.warn(`Schema fetch HTTP ${response.status} ${response.statusText}`);
            return null;
        }

        const text = await response.text();
        console.debug(`Schema fetched OK (${text.length} chars).`);
        return text;
    } catch (err: unknown) {
        const message = err instanceof Error ? err.message : String(err);
        console.warn(`Schema fetch failed: ${message}`);
        return null;
    }
}

async function compileAndCache(
    parsed: unknown,
    hash: string,
): Promise<SchemaValidator> {
    if (parsed === null || typeof parsed !== "object" || typeof parsed === "boolean") {
        throw new SchemaGenError(
            "PARSE_ERROR",
            "EnzymeML v2 schema must be a JSON object.",
        );
    }

    const schema = parsed as JSONSchemaType<unknown>;

    console.info("Validating EnzymeML v2 schema against JSON Schema 2020-12...");
    validateSchema(schema, false);
    console.info("EnzymeML v2 schema is valid.");

    console.info("Compiling AJV validator for EnzymeML v2 data validation...");
    const ajv = createAjvInstance({
        strict: false,
        allErrors: true,
        validateFormats: true,
    });
    const addFormats =
        typeof addFormatsModule === "function"
            ? addFormatsModule
            : (addFormatsModule as any).default;
    addFormats(ajv);

    const validateFn = ajv.compile(schema as Record<string, unknown>);

    const validator: SchemaValidator = {
        schema,
        validate(data: unknown): boolean {
            const valid = validateFn(data);
            this.errors = valid ? null : (validateFn.errors ?? null);
            return valid;
        },
        errors: null,
    };

    cachedValidator = validator;
    cachedSchemaHash = hash;
    console.info("EnzymeML v2 validator ready.");
    return validator;
}
