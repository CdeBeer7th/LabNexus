// src/components/analysis/models.ts
// Client-side helpers for rate-law model specs: which symbols of an expression
// are concentrations (bound to species of the rate table) and which are
// parameters to estimate. The server is the authority; this only drives the form.

import type { ParameterGuess, RateModelSpec } from "@/utils/analysis-api";

const FUNCTIONS = new Set(["exp", "log", "ln", "sqrt", "abs", "sin", "cos", "tan", "pi", "E", "Max", "Min", "max", "min"]);

export function symbolsOf(expression: string): string[] {
    const found = expression.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
    return [...new Set(found.filter((s) => !FUNCTIONS.has(s)))];
}

export interface ModelDraft {
    key: number;
    name: string;
    template: string | null;
    expression: string;
    /** Symbol → species id. */
    variables: Record<string, string>;
    guesses: Record<string, ParameterGuess>;
}

let draftKey = 0;

export function newDraft(partial: Partial<ModelDraft> = {}): ModelDraft {
    return {
        key: ++draftKey,
        name: "",
        template: null,
        expression: "",
        variables: {},
        guesses: {},
        ...partial,
    };
}

/** Symbols that stand for concentrations: mapped ones, and ones that are species ids. */
export function variableSymbols(draft: ModelDraft, species: string[]): string[] {
    return symbolsOf(draft.expression).filter((s) => s in draft.variables || species.includes(s));
}

export function parameterSymbols(draft: ModelDraft, species: string[]): string[] {
    const vars = new Set(variableSymbols(draft, species));
    return symbolsOf(draft.expression).filter((s) => !vars.has(s));
}

/** Single upper-case letters in a template are substrate placeholders. */
export function placeholdersOf(expression: string): string[] {
    return symbolsOf(expression).filter((s) => /^[A-Z]$/.test(s));
}

export function toSpec(draft: ModelDraft, species: string[]): RateModelSpec {
    const params = parameterSymbols(draft, species);
    const guesses = params
        .map((p) => draft.guesses[p])
        .filter((g): g is ParameterGuess => !!g && (g.initial != null || g.lower != null || g.upper != null || g.vary === false));
    return {
        name: draft.name.trim() || draft.template || "model",
        expression: draft.expression,
        variables: Object.fromEntries(Object.entries(draft.variables).filter(([k, v]) => v && symbolsOf(draft.expression).includes(k))),
        parameters: guesses,
    };
}

export function describeMissing(draft: ModelDraft, species: string[]): string | null {
    if (!draft.expression.trim()) return "no expression";
    const unbound = placeholdersOf(draft.expression).filter((p) => !draft.variables[p] && !species.includes(p));
    if (unbound.length) return `bind ${unbound.join(", ")} to a species`;
    if (variableSymbols(draft, species).length === 0) return "no symbol is a concentration in the rate table";
    return null;
}
