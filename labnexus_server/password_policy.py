"""Server-side password policy.

``fastapi-users`` ships a no-op ``validate_password``, so before this module the
API accepted any non-empty password: the 8-character rule lived only in the
React client and was bypassed by posting straight to ``/auth/register``
(security review finding #3). ``UserManager.validate_password`` delegates here,
which puts one policy on every path that sets a password — registration,
self-service change, reset-by-token and the admin set-password endpoint.

The rules target *online and offline guessing*: enough length and variety that a
brute-force search space is large, plus rejection of the passwords an attacker
actually tries first — dictionary entries, keyboard walks, and anything derived
from the account's own email address.
"""

from __future__ import annotations

import re
import secrets
import unicodedata
from typing import Final

#: Minimum accepted length. NIST SP 800-63B treats 8 as the floor for
#: user-chosen secrets; the checks below are what make a short password at that
#: floor still costly to guess.
MIN_LENGTH: Final = 8

#: Upper bound. Argon2/bcrypt backends silently truncate very long inputs, and
#: hashing an unbounded string is a cheap way to burn server CPU, so cap it well
#: above any realistic passphrase.
MAX_LENGTH: Final = 128

#: How many of {lowercase, uppercase, digit, symbol} must appear. Three of four
#: keeps a long passphrase usable while ruling out the single-class passwords
#: (``12345678``, ``password``) that dominate cracking dictionaries.
REQUIRED_CHARACTER_CLASSES: Final = 3

#: A password made of two or three distinct characters ("aaaaaaa1!") can satisfy
#: the class rule while having almost no entropy.
MIN_DISTINCT_CHARACTERS: Final = 5

#: Substitutions attackers' rule-based crackers undo in their first pass, so the
#: blocklist has to see through them too. ``1`` is ambiguous (i/l), which is why
#: :func:`_canonical_forms` returns more than one candidate.
_LEET_MAP: Final = {
    "0": "o",
    "3": "e",
    "4": "a",
    "5": "s",
    "6": "g",
    "7": "t",
    "8": "b",
    "9": "g",
    "@": "a",
    "$": "s",
    "!": "i",
    "|": "l",
    "+": "t",
}

#: Root words a password must not reduce to. Stored as roots rather than whole
#: passwords so that "P@ssw0rd2024!" is caught by the same entry as "password".
_BLOCKED_ROOTS: Final = frozenset(
    {
        # Keyboard walks
        "qwerty",
        "qwertyuiop",
        "qwertz",
        "azerty",
        "asdf",
        "asdfgh",
        "asdfghjkl",
        "zxcvb",
        "zxcvbn",
        "zxcvbnm",
        "qazwsx",
        "qweasd",
        "qweqwe",
        "qwerasdf",
        "poiuy",
        "lkjhg",
        # Perennial top-of-the-list dictionary entries
        "password",
        "passwd",
        "pass",
        "passphrase",
        "letmein",
        "welcome",
        "iloveyou",
        "trustno",
        "monkey",
        "dragon",
        "shadow",
        "master",
        "sunshine",
        "princess",
        "football",
        "baseball",
        "basketball",
        "superman",
        "batman",
        "starwars",
        "pokemon",
        "minecraft",
        "freedom",
        "whatever",
        "hunter",
        "ranger",
        "flower",
        "cookie",
        "chocolate",
        "michael",
        "jennifer",
        "jordan",
        "charlie",
        "thomas",
        "daniel",
        "andrew",
        "matthew",
        "joshua",
        "ashley",
        "amanda",
        "buster",
        "soccer",
        "hockey",
        "killer",
        "ginger",
        "summer",
        "winter",
        "spring",
        "autumn",
        "hello",
        "helloworld",
        "cheese",
        "banana",
        "orange",
        "purple",
        "yellow",
        "silver",
        "golden",
        # Account / infrastructure defaults
        "admin",
        "administrator",
        "root",
        "toor",
        "guest",
        "user",
        "username",
        "login",
        "logon",
        "default",
        "changeme",
        "change",
        "secret",
        "secure",
        "temp",
        "temporary",
        "test",
        "testing",
        "demo",
        "example",
        "sample",
        "abc",
        "abcd",
        "abcde",
        "abcdef",
        "abcdefg",
        "abcdefgh",
        "system",
        "server",
        "database",
        "postgres",
        "mysql",
        "oracle",
        "access",
        "public",
        "private",
        "manager",
        "service",
        "backup",
        # Brand and product names — the first thing tried against any deployment
        "labnexus",
        "nexus",
        "enzymeml",
        "enzyme",
        "kinetics",
        "lims",
        "laboratory",
        "labo",
        "science",
        "chemistry",
        "biology",
        "biochem",
        "research",
        "google",
        "facebook",
        "microsoft",
        "windows",
        "linux",
        "samsung",
        "apple",
        "amazon",
        "internet",
        "computer",
        "company",
    }
)

_LOWER = re.compile(r"[a-z]")
_UPPER = re.compile(r"[A-Z]")
_DIGIT = re.compile(r"[0-9]")
_SYMBOL = re.compile(r"[^A-Za-z0-9]")

#: Trailing "2024", "!", "123" and the like are decoration, not entropy.
_EDGE_NOISE = re.compile(r"^[^a-z]+|[^a-z]+$")


class PasswordPolicyError(ValueError):
    """A candidate password failed one or more policy rules.

    Framework-agnostic on purpose: ``UserManager.validate_password`` translates
    it into ``fastapi-users``' ``InvalidPasswordException``.
    """

    def __init__(self, reasons: list[str]) -> None:
        self.reasons = reasons
        super().__init__(" ".join(reasons))

    @property
    def reason(self) -> str:
        """Single message suitable for the API error body."""
        return " ".join(self.reasons)


def _canonical_forms(password: str) -> set[str]:
    """Reduce a password to the root words a cracking rule would try.

    Folds accents, strips the decoration crackers append ("password" ->
    "Password1!"), un-leets, and returns every candidate the ambiguous ``1``
    produces. Edge decoration is stripped *before* un-leeting: substituting
    first would turn a trailing "1!" into letters that can no longer be
    recognised as decoration.
    """
    folded = unicodedata.normalize("NFKD", password)
    folded = "".join(c for c in folded if not unicodedata.combining(c)).lower()
    core = _EDGE_NOISE.sub("", folded)

    candidates = set()
    for one in ("i", "l"):
        for base in (folded, core):
            translated = "".join(_LEET_MAP.get(c, one if c == "1" else c) for c in base)
            candidates.add(translated)
            # Also try with every non-letter removed, which catches
            # "p.a.s.s.w.o.r.d" and "pas5_word".
            candidates.add(re.sub(r"[^a-z]", "", translated))
    candidates.discard("")
    return candidates


def _character_classes(password: str) -> int:
    return sum(
        bool(pattern.search(password)) for pattern in (_LOWER, _UPPER, _DIGIT, _SYMBOL)
    )


def _identifier_parts(email: str | None) -> list[str]:
    """Return the pieces of an email a password must not be built from."""
    if not email or "@" not in email:
        return [email.lower()] if email else []

    local, _, domain = email.lower().partition("@")
    parts = [email.lower(), local]
    # The first domain label: "labnexus" out of "user@labnexus.com".
    parts.extend(label for label in domain.split(".")[:1])
    # Split the local part on separators so "jane.doe" also blocks "jane".
    parts.extend(re.split(r"[._\-+]+", local))
    return [part for part in parts if len(part) >= 4]


def validate_password_policy(password: str, email: str | None = None) -> None:
    """Raise :class:`PasswordPolicyError` if ``password`` is not acceptable.

    ``email`` is the identifier the password will authenticate, used to reject
    passwords derived from it. Pass ``None`` when no identifier is known.
    """
    reasons: list[str] = []

    if len(password) < MIN_LENGTH:
        reasons.append(f"Password must be at least {MIN_LENGTH} characters long.")
    if len(password) > MAX_LENGTH:
        reasons.append(f"Password must be at most {MAX_LENGTH} characters long.")
    if password != password.strip():
        reasons.append("Password must not start or end with whitespace.")

    if _character_classes(password) < REQUIRED_CHARACTER_CLASSES:
        reasons.append(
            f"Password must contain at least {REQUIRED_CHARACTER_CLASSES} of: "
            "lowercase letters, uppercase letters, digits, symbols."
        )

    if len(set(password)) < MIN_DISTINCT_CHARACTERS:
        reasons.append(
            f"Password must use at least {MIN_DISTINCT_CHARACTERS} different "
            "characters."
        )

    lowered = password.lower()
    for part in _identifier_parts(email):
        if part in lowered:
            reasons.append("Password must not be based on your email address.")
            break

    if _canonical_forms(password) & _BLOCKED_ROOTS:
        reasons.append(
            "Password is too common or too easily guessed; choose something "
            "unrelated to dictionary words or keyboard patterns."
        )

    if reasons:
        raise PasswordPolicyError(reasons)


def generate_compliant_password(length: int = 48) -> str:
    """Return a random password that is guaranteed to satisfy the policy.

    Used for accounts nobody logs into interactively (the anonymous
    attribution user), where a bare ``secrets.token_urlsafe`` could — rarely,
    but not never — come out short of the required character classes and fail
    :func:`validate_password_policy` at startup.
    """
    length = max(length, MIN_LENGTH + 4)
    alphabet = (
        "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.~!@#$%^&*"
    )
    while True:
        candidate = "".join(secrets.choice(alphabet) for _ in range(length))
        try:
            validate_password_policy(candidate, None)
        except PasswordPolicyError:
            continue
        return candidate
