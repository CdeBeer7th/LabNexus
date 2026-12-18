"""DAO for pyProbe personal access tokens."""

import hashlib
import hmac
import secrets
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import Depends
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import joinedload

from labnexus_server.db.dependencies import get_db_session
from labnexus_server.db.models.pyprobe_models import PyProbeToken
from labnexus_server.settings import settings

# Prefixed so a leaked token is greppable and recognisable in a config file or
# a log, the way GitHub's ``ghp_`` tokens are.
TOKEN_PREFIX = "lnxp_"  # noqa: S105 — a public prefix, not a secret
TOKEN_PREFIX_DISPLAY_LEN = 12

# Bounds on the user-chosen lifetime. A token is a password substitute for a
# machine, so it must expire; a day is the shortest useful bench session and a
# year the longest we are willing to let one sit in a config file.
MIN_TOKEN_TTL_DAYS = 1
MAX_TOKEN_TTL_DAYS = 365


def hash_pyprobe_token(raw_token: str) -> str:
    """Return the HMAC-SHA256 hex digest for a pyProbe access token.

    Keyed rather than a bare digest so a database dump alone cannot be brute
    forced offline without also holding the application secret.
    """
    secret = (settings.users_secret or "pyprobe-fallback-secret").encode()
    return hmac.new(secret, raw_token.encode(), hashlib.sha256).hexdigest()


def generate_pyprobe_token() -> str:
    """Mint a fresh raw token. Returned to the user exactly once."""
    return f"{TOKEN_PREFIX}{secrets.token_urlsafe(32)}"


class PyProbeTokenDAO:
    """Persistence layer for pyProbe access tokens."""

    def __init__(self, session: AsyncSession = Depends(get_db_session)) -> None:
        self.session = session

    async def create_token(
        self,
        *,
        user_id: uuid.UUID,
        name: str,
        expires_in_days: int,
    ) -> tuple[PyProbeToken, str]:
        """Create a token, returning the row and the raw secret.

        The raw value is never stored and never recoverable — the caller is
        responsible for handing it to the user in this one response.
        """
        raw_token = generate_pyprobe_token()
        record = PyProbeToken(
            user_id=user_id,
            name=name,
            token_hash=hash_pyprobe_token(raw_token),
            token_prefix=raw_token[:TOKEN_PREFIX_DISPLAY_LEN],
            expires_at=datetime.now(UTC) + timedelta(days=expires_in_days),
        )
        self.session.add(record)
        await self.session.flush()
        return record, raw_token

    async def list_for_user(self, user_id: uuid.UUID) -> list[PyProbeToken]:
        """Return a user's tokens, newest first (expired ones included)."""
        result = await self.session.execute(
            select(PyProbeToken)
            .where(PyProbeToken.user_id == user_id)
            .order_by(PyProbeToken.created_at.desc()),
        )
        return list(result.scalars().all())

    async def get_for_user(
        self,
        token_id: uuid.UUID,
        user_id: uuid.UUID,
    ) -> PyProbeToken | None:
        """Fetch one token, scoped to its owner so ids are not enumerable."""
        result = await self.session.execute(
            select(PyProbeToken).where(
                PyProbeToken.id == token_id,
                PyProbeToken.user_id == user_id,
            ),
        )
        return result.scalar_one_or_none()

    async def delete_for_user(
        self,
        token_id: uuid.UUID,
        user_id: uuid.UUID,
    ) -> bool:
        """Delete one of the user's own tokens. True when a row was removed."""
        result = await self.session.execute(
            delete(PyProbeToken).where(
                PyProbeToken.id == token_id,
                PyProbeToken.user_id == user_id,
            ),
        )
        # CursorResult, but session.execute is annotated as returning Result.
        return bool(result.rowcount)  # type: ignore[attr-defined]

    async def count_for_user(self, user_id: uuid.UUID) -> int:
        """How many tokens the user currently holds, expired ones included."""
        result = await self.session.execute(
            select(func.count())
            .select_from(PyProbeToken)
            .where(PyProbeToken.user_id == user_id),
        )
        return int(result.scalar_one() or 0)

    async def find_valid(self, raw_token: str) -> PyProbeToken | None:
        """Look up an unexpired token by its raw value.

        The owner is joined in because the caller authenticating with this
        token needs it, and a lazy load would blow up under async.
        """
        result = await self.session.execute(
            select(PyProbeToken)
            .options(joinedload(PyProbeToken.user))
            .where(
                PyProbeToken.token_hash == hash_pyprobe_token(raw_token),
                PyProbeToken.expires_at > datetime.now(UTC),
            ),
        )
        return result.unique().scalar_one_or_none()

    async def touch(self, record: PyProbeToken) -> None:
        """Record that a token was just exchanged for a session."""
        record.last_used_at = datetime.now(UTC)
        await self.session.flush()
