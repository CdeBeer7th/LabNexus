/**
 * Client-side mirror of the server password policy.
 *
 * The authority is `labnexus_server/password_policy.py` — every path that sets
 * a password goes through `UserManager.validate_password`, so a password this
 * module accepts can still be rejected by the API. The point of duplicating the
 * rules here is feedback: before this file the UI only checked "8 characters",
 * which meant a compliant-looking password could come back from `/auth/register`
 * with a policy error the user had no way to anticipate.
 *
 * Keep the constants and `BLOCKED_ROOTS` below in sync when the Python module
 * changes; the wording of `message` deliberately matches the server's so a
 * client-side rejection and a server-side one read the same.
 */

/** Minimum accepted length (NIST SP 800-63B floor for user-chosen secrets). */
export const PASSWORD_MIN_LENGTH = 8;

/** Upper bound — hashing an unbounded string is a cheap way to burn CPU. */
export const PASSWORD_MAX_LENGTH = 128;

/** How many of {lowercase, uppercase, digit, symbol} must appear. */
export const REQUIRED_CHARACTER_CLASSES = 3;

/** "aaaaaaa1!" satisfies the class rule while having almost no entropy. */
export const MIN_DISTINCT_CHARACTERS = 5;

/**
 * Substitutions rule-based crackers undo on their first pass, so the blocklist
 * has to see through them too. `1` is ambiguous (i/l), which is why
 * `canonicalForms` returns more than one candidate.
 */
const LEET_MAP: Readonly<Record<string, string>> = {
    "0": "o",
    "3": "e",
    "4": "a",
    "5": "s",
    "6": "g",
    "7": "t",
    "8": "b",
    "9": "g",
    "@": "a",
    $: "s",
    "!": "i",
    "|": "l",
    "+": "t",
};

/**
 * Root words a password must not reduce to. Stored as roots rather than whole
 * passwords so that "P@ssw0rd2024!" is caught by the same entry as "password".
 */
const BLOCKED_ROOTS: ReadonlySet<string> = new Set([
    "abc", "abcd", "abcde", "abcdef", "abcdefg", "abcdefgh", "access",
    "admin", "administrator", "amanda", "amazon", "andrew", "apple", "asdf",
    "asdfgh", "asdfghjkl", "ashley", "autumn", "azerty", "backup", "banana",
    "baseball", "basketball", "batman", "biochem", "biology", "buster",
    "change", "changeme", "charlie", "cheese", "chemistry", "chocolate",
    "company", "computer", "cookie", "daniel", "database", "default",
    "demo", "dragon", "enzyme", "enzymeml", "example", "facebook", "flower",
    "football", "freedom", "ginger", "golden", "google", "guest", "hello",
    "helloworld", "hockey", "hunter", "iloveyou", "internet", "jennifer",
    "jordan", "joshua", "killer", "kinetics", "labnexus", "labo",
    "laboratory", "letmein", "lims", "linux", "lkjhg", "login", "logon",
    "manager", "master", "matthew", "michael", "microsoft", "minecraft",
    "monkey", "mysql", "nexus", "oracle", "orange", "pass", "passphrase",
    "passwd", "password", "poiuy", "pokemon", "postgres", "princess",
    "private", "public", "purple", "qazwsx", "qweasd", "qweqwe", "qwerasdf",
    "qwerty", "qwertyuiop", "qwertz", "ranger", "research", "root",
    "sample", "samsung", "science", "secret", "secure", "server", "service",
    "shadow", "silver", "soccer", "spring", "starwars", "summer",
    "sunshine", "superman", "system", "temp", "temporary", "test",
    "testing", "thomas", "toor", "trustno", "user", "username", "welcome",
    "whatever", "windows", "winter", "yellow", "zxcvb", "zxcvbn", "zxcvbnm",
]);

const LOWER = /[a-z]/;
const UPPER = /[A-Z]/;
const DIGIT = /[0-9]/;
const SYMBOL = /[^A-Za-z0-9]/;

/** Trailing "2024", "!", "123" and the like are decoration, not entropy. */
const EDGE_NOISE = /^[^a-z]+|[^a-z]+$/g;

const COMBINING = /\p{M}/gu;

/**
 * Reduce a password to the root words a cracking rule would try.
 *
 * Folds accents, strips the decoration crackers append ("password" ->
 * "Password1!"), un-leets, and returns every candidate the ambiguous `1`
 * produces. Edge decoration is stripped *before* un-leeting: substituting first
 * would turn a trailing "1!" into letters that can no longer be recognised as
 * decoration.
 */
function canonicalForms(password: string): Set<string> {
    const folded = password.normalize("NFKD").replace(COMBINING, "").toLowerCase();
    const core = folded.replace(EDGE_NOISE, "");

    const candidates = new Set<string>();
    for (const one of ["i", "l"]) {
        for (const base of [folded, core]) {
            const translated = [...base]
                .map((c) => LEET_MAP[c] ?? (c === "1" ? one : c))
                .join("");
            candidates.add(translated);
            // Also try with every non-letter removed, which catches
            // "p.a.s.s.w.o.r.d" and "pas5_word".
            candidates.add(translated.replace(/[^a-z]/g, ""));
        }
    }
    candidates.delete("");
    return candidates;
}

function characterClasses(password: string): number {
    return [LOWER, UPPER, DIGIT, SYMBOL].filter((pattern) => pattern.test(password))
        .length;
}

/** Return the pieces of an email a password must not be built from. */
function identifierParts(email: string | null | undefined): string[] {
    if (!email) return [];
    const lowered = email.toLowerCase();
    if (!lowered.includes("@")) {
        return lowered.length >= 4 ? [lowered] : [];
    }

    const [local, domain] = [
        lowered.slice(0, lowered.indexOf("@")),
        lowered.slice(lowered.indexOf("@") + 1),
    ];
    const parts = [lowered, local];
    // The first domain label: "labnexus" out of "user@labnexus.com".
    const firstLabel = domain.split(".")[0];
    if (firstLabel) parts.push(firstLabel);
    // Split the local part on separators so "jane.doe" also blocks "jane".
    parts.push(...local.split(/[._\-+]+/));
    return parts.filter((part) => part.length >= 4);
}

export type PasswordRuleId =
    | "length"
    | "whitespace"
    | "classes"
    | "distinct"
    | "identifier"
    | "common";

export interface PasswordRule {
    id: PasswordRuleId;
    /** Short form for a live checklist next to the field. */
    label: string;
    /** Full sentence, worded as the server words it, for error messages. */
    message: string;
    satisfied: boolean;
}

/**
 * Evaluate every policy rule against `password`.
 *
 * Returns the rules in a stable order so a checklist rendered from them does
 * not reshuffle as the user types. `email` is the identifier the password will
 * authenticate; pass `undefined` when it is not known (e.g. the admin
 * set-password form before a user is selected).
 */
export function evaluatePassword(
    password: string,
    email?: string | null,
): PasswordRule[] {
    const tooLong = password.length > PASSWORD_MAX_LENGTH;
    const lowered = password.toLowerCase();
    const forms = canonicalForms(password);

    return [
        {
            id: "length",
            label: `Between ${PASSWORD_MIN_LENGTH} and ${PASSWORD_MAX_LENGTH} characters`,
            message: tooLong
                ? `Password must be at most ${PASSWORD_MAX_LENGTH} characters long.`
                : `Password must be at least ${PASSWORD_MIN_LENGTH} characters long.`,
            satisfied: password.length >= PASSWORD_MIN_LENGTH && !tooLong,
        },
        {
            id: "classes",
            label: `At least ${REQUIRED_CHARACTER_CLASSES} of: lowercase, uppercase, digit, symbol`,
            message:
                `Password must contain at least ${REQUIRED_CHARACTER_CLASSES} of: ` +
                "lowercase letters, uppercase letters, digits, symbols.",
            satisfied: characterClasses(password) >= REQUIRED_CHARACTER_CLASSES,
        },
        {
            id: "distinct",
            label: `At least ${MIN_DISTINCT_CHARACTERS} different characters`,
            message:
                `Password must use at least ${MIN_DISTINCT_CHARACTERS} different ` +
                "characters.",
            satisfied: new Set(password).size >= MIN_DISTINCT_CHARACTERS,
        },
        {
            id: "whitespace",
            label: "No leading or trailing whitespace",
            message: "Password must not start or end with whitespace.",
            satisfied: password === password.trim(),
        },
        {
            id: "identifier",
            label: "Not based on your email address",
            message: "Password must not be based on your email address.",
            satisfied: !identifierParts(email).some((part) => lowered.includes(part)),
        },
        {
            id: "common",
            label: "Not a common word or keyboard pattern",
            message:
                "Password is too common or too easily guessed; choose something " +
                "unrelated to dictionary words or keyboard patterns.",
            satisfied: ![...forms].some((form) => BLOCKED_ROOTS.has(form)),
        },
    ];
}

/**
 * Messages for the rules `password` fails, in the server's own wording. Empty
 * when the password satisfies the policy.
 */
export function passwordPolicyErrors(
    password: string,
    email?: string | null,
): string[] {
    return evaluatePassword(password, email)
        .filter((rule) => !rule.satisfied)
        .map((rule) => rule.message);
}

/** Whether `password` satisfies every rule the client can check. */
export function isPasswordCompliant(
    password: string,
    email?: string | null,
): boolean {
    return evaluatePassword(password, email).every((rule) => rule.satisfied);
}
