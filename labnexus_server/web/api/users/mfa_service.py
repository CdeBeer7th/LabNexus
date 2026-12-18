"""Pure functions for MFA: TOTP provisioning, challenge tokens, backup codes."""

import base64
import hashlib
import io
import secrets
import string
import uuid
from datetime import UTC, datetime, timedelta

import jwt
import pyotp
import qrcode

from labnexus_server.settings import settings

_CHALLENGE_AUD = "labnexus:mfa-challenge"
_TOTP_SETUP_AUD = "labnexus:totp-setup"
_CHALLENGE_LIFETIME = 300  # 5 minutes
_SETUP_LIFETIME = 180  # 3 minutes
_BACKUP_CODE_COUNT = 8
_BACKUP_CHARS = string.ascii_uppercase + string.digits


# ---------------------------------------------------------------------------
# Challenge tokens
# ---------------------------------------------------------------------------


def create_challenge_token(user_id: uuid.UUID) -> str:
    """Short-lived JWT encoding user_id, used during the MFA gate."""
    payload = {
        "sub": str(user_id),
        "aud": _CHALLENGE_AUD,
        "purpose": "mfa_challenge",
        "exp": datetime.now(UTC) + timedelta(seconds=_CHALLENGE_LIFETIME),
    }
    return jwt.encode(payload, settings.users_secret, algorithm="HS256")


def decode_challenge_token(token: str) -> uuid.UUID:
    """Decode and validate a challenge token. Raises jwt.PyJWTError on failure."""
    data = jwt.decode(
        token,
        settings.users_secret,
        algorithms=["HS256"],
        audience=_CHALLENGE_AUD,
    )
    return uuid.UUID(data["sub"])


def create_totp_setup_token(user_id: uuid.UUID, pending_secret: str) -> str:
    """Short-lived JWT encoding the pending TOTP secret before enrollment is confirmed.

    Kept stateless: the secret is not persisted until confirmed.
    """
    payload = {
        "sub": str(user_id),
        "aud": _TOTP_SETUP_AUD,
        "pending_secret": pending_secret,
        "exp": datetime.now(UTC) + timedelta(seconds=_SETUP_LIFETIME),
    }
    return jwt.encode(payload, settings.users_secret, algorithm="HS256")


def decode_totp_setup_token(token: str) -> tuple[uuid.UUID, str]:
    """Decode a TOTP setup token. Returns (user_id, pending_secret)."""
    data = jwt.decode(
        token,
        settings.users_secret,
        algorithms=["HS256"],
        audience=_TOTP_SETUP_AUD,
    )
    return uuid.UUID(data["sub"]), data["pending_secret"]


# ---------------------------------------------------------------------------
# TOTP
# ---------------------------------------------------------------------------


def generate_totp_secret() -> str:
    """Return a new random base32 TOTP secret."""
    return pyotp.random_base32()


def verify_totp_code(secret: str, code: str) -> bool:
    """Return True if code is valid within ±2 steps (±60s, accounts for clock drift)."""
    totp = pyotp.TOTP(secret)
    return totp.verify(code, valid_window=2)


def generate_totp_qr_data_uri(secret: str, email: str) -> str:
    """Return a PNG data URI of the TOTP provisioning QR code."""
    uri = pyotp.TOTP(secret).provisioning_uri(name=email, issuer_name="LabNexus")
    img = qrcode.make(uri)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    b64 = base64.b64encode(buf.getvalue()).decode()
    return f"data:image/png;base64,{b64}"


# ---------------------------------------------------------------------------
# Backup codes
# ---------------------------------------------------------------------------


def generate_backup_codes() -> tuple[list[str], list[str]]:
    """Return (plaintext_codes, hashed_codes). Plaintext shown once, hashes stored."""
    codes = [
        "".join(secrets.choice(_BACKUP_CHARS) for _ in range(16))
        for _ in range(_BACKUP_CODE_COUNT)
    ]
    hashed = [hashlib.sha256(c.encode()).hexdigest() for c in codes]
    return codes, hashed


def verify_backup_code(code: str, stored_hashes: list[str]) -> tuple[bool, list[str]]:
    """Return (is_valid, remaining_hashes). Removes the used hash on success."""
    code_hash = hashlib.sha256(code.encode()).hexdigest()
    if code_hash in stored_hashes:
        remaining = [h for h in stored_hashes if h != code_hash]
        return True, remaining
    return False, stored_hashes
