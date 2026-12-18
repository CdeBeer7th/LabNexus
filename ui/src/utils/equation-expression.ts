// Helpers for parsing plain-text EnzymeML equation expressions
// (e.g. "kcat * E * S / (Km + S)") and unit strings (e.g. "mmol / l / s")
// into the LaTeX that the KaTeX previews render.
import type { Equation } from "@/types/enzymeml";

// Function names offered by the equation builder toolbar — these appear in
// expressions as call targets (e.g. "sqrt(x)"), not as variables, so symbol
// detection skips them.
const RESERVED_NAMES = new Set(["sqrt", "exp", "ln", "log", "abs"]);

// Pulls out candidate variable/species symbols from a plain-text equation —
// identifier-like tokens, deduplicated in order of first appearance,
// excluding known function names.
export function extractEquationSymbols(equation: string): string[] {
    const matches = equation.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
    const seen = new Set<string>();
    const symbols: string[] = [];
    for (const m of matches) {
        if (RESERVED_NAMES.has(m) || seen.has(m)) continue;
        seen.add(m);
        symbols.push(m);
    }
    return symbols;
}

// ---------------------------------------------------------------------------
// Symbol rendering
// ---------------------------------------------------------------------------

// Characters that are LaTeX syntax rather than content. "%" in particular has
// to be escaped: unescaped it opens a comment that swallows the rest of the
// expression, so the preview silently truncates.
const LATEX_SPECIALS = /[\\{}_^$&%#~]/g;

function escapeLatex(text: string): string {
    return text.replace(LATEX_SPECIALS, "\\$&");
}

const GREEK_NAMES = new Set([
    "alpha", "beta", "gamma", "delta", "epsilon", "zeta", "eta", "theta",
    "iota", "kappa", "lambda", "mu", "nu", "xi", "pi", "rho", "sigma", "tau",
    "upsilon", "phi", "chi", "psi", "omega",
    "Gamma", "Delta", "Theta", "Lambda", "Xi", "Pi", "Sigma", "Upsilon",
    "Phi", "Psi", "Omega",
]);

// One piece of an identifier (the base, or the part after an underscore).
// Single letters stay italic — that is the maths convention for a variable —
// but a multi-letter name like "kcat" or "max" must be upright, otherwise
// KaTeX renders it as the product k·c·a·t with inter-letter spacing.
function symbolPart(part: string): string {
    if (!part) return "";
    if (GREEK_NAMES.has(part)) return `\\${part}`;
    if (/^\d+$/.test(part)) return part;
    if (part.length === 1) return escapeLatex(part);
    return `\\mathrm{${escapeLatex(part)}}`;
}

// "v_max" -> "v_{\mathrm{max}}", "K_m" -> "K_{m}", "kcat" -> "\mathrm{kcat}".
// Underscores past the first are folded into the one subscript, since LaTeX
// has no second-level subscript operator.
function identToLatex(id: string): string {
    const [base, ...rest] = id.split("_");
    const head = symbolPart(base);
    if (rest.length === 0) return head;
    const sub = rest.filter(Boolean).join("");
    if (!sub) return head;
    return `${head}_{${symbolPart(sub)}}`;
}

// "1e-3" -> "1 \times 10^{-3}"; plain numbers pass through untouched.
function numberToLatex(literal: string): string {
    const sci = /^(\d+(?:\.\d+)?)[eE]([+-]?\d+)$/.exec(literal);
    if (!sci) return literal;
    const exponent = parseInt(sci[2], 10);
    return `${sci[1]} \\times 10^{${exponent}}`;
}

// ---------------------------------------------------------------------------
// Expression parser
//
// The equation textarea accepts a small arithmetic grammar (+, -, *, /, ^,
// parentheses and the functions in RESERVED_NAMES). Rendering it by
// search-and-replace cannot produce fractions, upright function names or
// braced exponents, so it is parsed properly and re-emitted as LaTeX.
// ---------------------------------------------------------------------------

type Token =
    | { type: "num" | "ident" | "op"; value: string }
    | { type: "lparen" | "rparen" | "comma"; value: string };

function tokenize(input: string): Token[] {
    const tokens: Token[] = [];
    let i = 0;
    while (i < input.length) {
        const ch = input[i];
        if (/\s/.test(ch)) {
            i++;
            continue;
        }
        if (/[0-9]/.test(ch) || (ch === "." && /[0-9]/.test(input[i + 1] ?? ""))) {
            const m = /^\d*\.?\d+(?:[eE][+-]?\d+)?/.exec(input.slice(i));
            if (!m) throw new Error(`bad number at ${i}`);
            tokens.push({ type: "num", value: m[0] });
            i += m[0].length;
            continue;
        }
        if (/[A-Za-z_]/.test(ch)) {
            const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(input.slice(i))!;
            tokens.push({ type: "ident", value: m[0] });
            i += m[0].length;
            continue;
        }
        if ("+-*/^".includes(ch)) {
            tokens.push({ type: "op", value: ch });
            i++;
            continue;
        }
        if (ch === "(") {
            tokens.push({ type: "lparen", value: ch });
            i++;
            continue;
        }
        if (ch === ")") {
            tokens.push({ type: "rparen", value: ch });
            i++;
            continue;
        }
        if (ch === ",") {
            tokens.push({ type: "comma", value: ch });
            i++;
            continue;
        }
        throw new Error(`unexpected character ${ch} at ${i}`);
    }
    return tokens;
}

type Node =
    | { k: "num"; value: string }
    | { k: "ident"; value: string }
    | { k: "call"; name: string; args: Node[] }
    | { k: "paren"; body: Node }
    | { k: "binary"; op: string; left: Node; right: Node }
    | { k: "unary"; op: string; operand: Node }
    | { k: "power"; base: Node; exponent: Node };

function parse(tokens: Token[]): Node {
    let pos = 0;
    const peek = () => tokens[pos];
    const eat = (type: Token["type"], value?: string) => {
        const t = tokens[pos];
        if (!t || t.type !== type || (value !== undefined && t.value !== value)) {
            throw new Error(`expected ${value ?? type} at token ${pos}`);
        }
        pos++;
        return t;
    };

    // expression := term (('+' | '-') term)*
    function expression(): Node {
        let left = term();
        for (;;) {
            const t = peek();
            if (t?.type === "op" && (t.value === "+" || t.value === "-")) {
                pos++;
                left = { k: "binary", op: t.value, left, right: term() };
                continue;
            }
            return left;
        }
    }

    // term := unary (('*' | '/' | <implicit>) unary)*
    function term(): Node {
        let left = unary();
        for (;;) {
            const t = peek();
            if (t?.type === "op" && (t.value === "*" || t.value === "/")) {
                pos++;
                left = { k: "binary", op: t.value, left, right: unary() };
                continue;
            }
            // Implicit multiplication, e.g. "2S" or "k(a + b)".
            if (t && (t.type === "num" || t.type === "ident" || t.type === "lparen")) {
                left = { k: "binary", op: "implicit", left, right: unary() };
                continue;
            }
            return left;
        }
    }

    // unary := ('+' | '-')* power
    function unary(): Node {
        const t = peek();
        if (t?.type === "op" && (t.value === "+" || t.value === "-")) {
            pos++;
            return { k: "unary", op: t.value, operand: unary() };
        }
        return power();
    }

    // power := atom ('^' unary)?   — right associative, so 2^3^2 nests right.
    function power(): Node {
        const base = atom();
        const t = peek();
        if (t?.type === "op" && t.value === "^") {
            pos++;
            return { k: "power", base, exponent: unary() };
        }
        return base;
    }

    function atom(): Node {
        const t = peek();
        if (!t) throw new Error("unexpected end of expression");
        if (t.type === "num") {
            pos++;
            return { k: "num", value: t.value };
        }
        if (t.type === "ident") {
            pos++;
            if (peek()?.type === "lparen") {
                eat("lparen");
                const args: Node[] = [];
                if (peek()?.type !== "rparen") {
                    args.push(expression());
                    while (peek()?.type === "comma") {
                        pos++;
                        args.push(expression());
                    }
                }
                eat("rparen");
                return { k: "call", name: t.value, args };
            }
            return { k: "ident", value: t.value };
        }
        if (t.type === "lparen") {
            eat("lparen");
            const body = expression();
            eat("rparen");
            return { k: "paren", body };
        }
        throw new Error(`unexpected token ${t.value}`);
    }

    const node = expression();
    if (pos !== tokens.length) throw new Error(`trailing input at token ${pos}`);
    return node;
}

// A fraction's numerator and denominator are already visually grouped by the
// rule, so source parentheses around them are dropped: "a / (b + c)" should
// render as a stacked fraction, not as a/(b + c) with redundant brackets.
function unwrapParens(node: Node): Node {
    return node.k === "paren" ? unwrapParens(node.body) : node;
}

function emit(node: Node): string {
    switch (node.k) {
        case "num":
            return numberToLatex(node.value);
        case "ident":
            return identToLatex(node.value);
        case "paren":
            return `\\left(${emit(node.body)}\\right)`;
        case "unary":
            return `${node.op}${emit(node.operand)}`;
        case "power":
            // Braces are mandatory: without them "s^-1" renders as s⁻ followed
            // by a full-size 1, and "x^10" as x¹0.
            return `${emit(node.base)}^{${emit(unwrapParens(node.exponent))}}`;
        case "call":
            return emitCall(node);
        case "binary":
            if (node.op === "/") {
                return `\\frac{${emit(unwrapParens(node.left))}}{${emit(
                    unwrapParens(node.right),
                )}}`;
            }
            if (node.op === "implicit") {
                return `${emit(node.left)} ${emit(node.right)}`;
            }
            if (node.op === "*") {
                return `${emit(node.left)} \\cdot ${emit(node.right)}`;
            }
            return `${emit(node.left)} ${node.op} ${emit(node.right)}`;
    }
}

function emitCall(node: Extract<Node, { k: "call" }>): string {
    const args = node.args.map((a) => emit(unwrapParens(a)));
    const joined = args.join(", ");
    switch (node.name) {
        case "sqrt":
            return args.length === 1 ? `\\sqrt{${args[0]}}` : `\\sqrt{${joined}}`;
        case "abs":
            return `\\left|${joined}\\right|`;
        case "exp":
            return `e^{${joined}}`;
        case "ln":
            return `\\ln\\left(${joined}\\right)`;
        case "log":
            return `\\log\\left(${joined}\\right)`;
        default:
            return `\\mathrm{${escapeLatex(node.name)}}\\left(${joined}\\right)`;
    }
}

// Last-resort rendering for expressions the grammar cannot parse (a stray
// operator while the user is mid-edit, an unsupported symbol): show something
// readable rather than a KaTeX error, with every LaTeX metacharacter escaped.
function fallbackLatex(expression: string): string {
    return `\\text{${escapeLatex(expression)}}`;
}

/**
 * Syntax check against the same grammar the preview uses. Returns `null` when
 * the expression parses, otherwise a short reason — so a form can refuse to
 * save `kcat * / S (` instead of storing it and rendering the preview as plain
 * text. An empty expression is not a syntax error (required-ness is separate).
 */
export function expressionSyntaxError(expression: string): string | null {
    const trimmed = expression?.trim() ?? "";
    if (!trimmed) return null;
    try {
        parse(tokenize(trimmed));
        return null;
    } catch (error) {
        return error instanceof Error ? error.message : String(error);
    }
}

// Plain-text expression -> LaTeX, for preview rendering only.
export function expressionToLatex(expression: string): string {
    const trimmed = expression?.trim() ?? "";
    if (!trimmed) return "";
    try {
        return emit(parse(tokenize(trimmed)));
    } catch {
        return fallbackLatex(trimmed);
    }
}

// Free text — a species name, say — as one upright run, with every LaTeX
// metacharacter escaped. Names come straight from the document and routinely
// contain "%", "_" or "&"; unescaped, any one of them aborts the parse, and
// KaTeX's error fallback then prints the raw LaTeX source in place of the
// equation ("\text{abts}\rightarrow..." instead of "abts → ...").
export function textToLatex(text: string): string {
    return `\\text{${escapeLatex(text ?? "")}}`;
}

// Renders a species/symbol id as a single unit of upright text rather than
// handing it to KaTeX's math-mode parser — a raw id like "s_12" would
// otherwise be read as "_1" (a one-character subscript) followed by a
// literal "2", since LaTeX subscripts only grab the next single token
// unless it's braced.
function idToLatexText(id: string): string {
    return `\\mathrm{${escapeLatex(id)}}`;
}

// Full equation LaTeX (LHS = RHS). The LHS notation depends on the equation
// type: a reaction rate (rateLaw) is written v_{species}; an ODE is written
// as the derivative of the species over time; assignments just equate the
// species/symbol directly.
export function equationToLatex(
    eq: Pick<Equation, "species_id" | "equation" | "equation_type">,
): string {
    const species = idToLatexText(eq.species_id ?? "");
    const rhs = expressionToLatex(eq.equation ?? "");
    let lhs: string;
    switch (eq.equation_type) {
        case "rateLaw":
            lhs = `v_{${species}}`;
            break;
        case "ode":
            lhs = `\\frac{\\mathrm{d}\\,${species}}{\\mathrm{d}t}`;
            break;
        default:
            lhs = species;
    }
    return `${lhs} = ${rhs}`;
}

// ---------------------------------------------------------------------------
// Unit rendering
// ---------------------------------------------------------------------------

// Unit symbols are never variables, so every one of them is set upright. The
// only substitutions are the micro prefix (written "u" in most EnzymeML
// documents) and the degree sign.
const MICRO_PREFIXES = ["u", "µ", "μ"];

function unitSymbolToLatex(symbol: string): string {
    if (symbol === "%") return "\\%";

    // "degC" / "°C" / "degreeC"
    const degree = /^(?:°|deg(?:ree)?)(.*)$/.exec(symbol);
    if (degree) {
        return `^{\\circ}${degree[1] ? `\\mathrm{${escapeLatex(degree[1])}}` : ""}`;
    }

    // "umol" -> μmol, but a bare "u" or "U" (enzyme unit) is left alone.
    for (const prefix of MICRO_PREFIXES) {
        if (symbol.length > 1 && symbol.startsWith(prefix)) {
            return `\\mu\\mathrm{${escapeLatex(symbol.slice(prefix.length))}}`;
        }
    }

    return `\\mathrm{${escapeLatex(symbol)}}`;
}

// One "symbol" or "symbol^exponent" factor, with `invert` flipping the sign of
// the exponent for factors that came from a denominator.
function unitFactorToLatex(factor: string, invert: boolean): string | null {
    const trimmed = factor.trim();
    if (!trimmed || trimmed === "1") return null;

    const m = /^(.+?)\s*\^\s*\{?\(?\s*([+-]?\d+)\s*\)?\}?$/.exec(trimmed);
    const symbol = m ? m[1] : trimmed;
    let exponent = m ? parseInt(m[2], 10) : 1;
    if (invert) exponent = -exponent;

    const base = unitSymbolToLatex(symbol);
    if (exponent === 1) return base;
    // Braces matter here too: "s^-1" without them renders as s⁻ then a
    // full-size 1.
    return `${base}^{${exponent}}`;
}

// "mmol / (l * s)" -> "\mathrm{mmol} \cdot \mathrm{l}^{-1} \cdot \mathrm{s}^{-1}".
// Every "/" after the first starts another inverted group, matching how
// EnzymeML unit strings are written ("mmol / l / s").
export function unitToLatex(unit: string): string {
    const groups = unit.split("/");
    const factors: string[] = [];
    groups.forEach((group, index) => {
        const cleaned = group.replace(/[()]/g, " ");
        for (const factor of cleaned.split(/[*\s]+/)) {
            const latex = unitFactorToLatex(factor, index > 0);
            if (latex) factors.push(latex);
        }
    });
    return factors.join(" \\cdot ");
}
