"""pyProbe access tokens: user-facing management plus the bench-client login.

Two routers with deliberately different exposure:

``router``
    Mounted under ``/api`` with the usual active-user + CAPTCHA re-verification
    dependencies. This is what the settings UI talks to.
``auth_router``
    Mounted at the root, unauthenticated by definition — it is where a token is
    exchanged for a session. Throttled per IP instead.
"""

import uuid
from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Request
from loguru import logger

from labnexus_server.db.dao.pyprobe_token_dao import PyProbeTokenDAO
from labnexus_server.db.dao.workspace_dao import WorkSpaceDAO
from labnexus_server.db.models.pyprobe_models import PyProbeToken
from labnexus_server.db.models.users import User, current_active_user
from labnexus_server.settings import settings
from labnexus_server.web.api.pyprobe.schema import (
    PyProbeAuthRequest,
    PyProbeAuthResponse,
    PyProbeTokenCreate,
    PyProbeTokenCreated,
    PyProbeTokenRead,
)
from labnexus_server.web.api.pyprobe.tokens import mint_pyprobe_session_token
from labnexus_server.web.middleware.rate_limit import (
    SlidingWindowRateLimiter,
    rate_limit_by_ip,
)

router = APIRouter()
auth_router = APIRouter(tags=["pyprobe"])

# One live token per bench install is the normal case; this cap exists so a
# compromised session cannot quietly seed hundreds of long-lived credentials.
MAX_TOKENS_PER_USER = 20

# The exchange endpoint is unauthenticated and hits the database on every call,
# so it gets the same coarse per-IP throttle as the pre-registration email
# check. Generous enough for a bench client that authenticates once per run.
_pyprobe_auth_limiter = SlidingWindowRateLimiter(
    max_requests=settings.pyprobe_auth_rate_limit_max_requests,
    window_seconds=settings.pyprobe_auth_rate_limit_window,
)


def _serialize(record: PyProbeToken) -> dict[str, object]:
    return {
        "id": str(record.id),
        "name": record.name,
        "token_prefix": record.token_prefix,
        "created_at": record.created_at.isoformat(),
        "expires_at": record.expires_at.isoformat(),
        "last_used_at": (
            record.last_used_at.isoformat() if record.last_used_at else None
        ),
        "expired": record.expires_at <= datetime.now(UTC),
    }


@router.get("/pyprobe/tokens", response_model=list[PyProbeTokenRead])
async def list_pyprobe_tokens(
    user: User = Depends(current_active_user),
    dao: PyProbeTokenDAO = Depends(),
) -> list[dict[str, object]]:
    """List the caller's pyProbe tokens. Secrets are never included."""
    return [_serialize(record) for record in await dao.list_for_user(user.id)]


@router.post(
    "/pyprobe/tokens",
    response_model=PyProbeTokenCreated,
    status_code=201,
)
async def create_pyprobe_token(
    body: PyProbeTokenCreate,
    user: User = Depends(current_active_user),
    dao: PyProbeTokenDAO = Depends(),
) -> dict[str, object]:
    """Mint a pyProbe token, returning its raw value exactly once."""
    if await dao.count_for_user(user.id) >= MAX_TOKENS_PER_USER:
        raise HTTPException(
            status_code=409,
            detail=(
                f"You already have {MAX_TOKENS_PER_USER} pyProbe tokens. "
                "Delete one before creating another."
            ),
        )

    record, raw_token = await dao.create_token(
        user_id=user.id,
        name=body.name.strip(),
        expires_in_days=body.expires_in_days,
    )
    logger.info(
        "Created pyProbe token {} for user {} (expires {})",
        record.id,
        user.id,
        record.expires_at.isoformat(),
    )
    return {**_serialize(record), "token": raw_token}


@router.delete("/pyprobe/tokens/{token_id}", status_code=204)
async def delete_pyprobe_token(
    token_id: uuid.UUID,
    user: User = Depends(current_active_user),
    dao: PyProbeTokenDAO = Depends(),
) -> None:
    """Revoke one of the caller's pyProbe tokens."""
    if not await dao.delete_for_user(token_id, user.id):
        raise HTTPException(status_code=404, detail="Token not found")
    logger.info("Deleted pyProbe token {} for user {}", token_id, user.id)


@auth_router.post(
    "/auth/pyprobe/token",
    response_model=PyProbeAuthResponse,
    dependencies=[Depends(rate_limit_by_ip(_pyprobe_auth_limiter))],
)
async def pyprobe_authenticate(
    request: Request,
    body: PyProbeAuthRequest,
    dao: PyProbeTokenDAO = Depends(),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> dict[str, object]:
    """Exchange ``email`` + pyProbe token for a short-lived bearer session.

    Every failure returns the same 401: distinguishing "no such token" from
    "wrong account" or "expired" would turn this into an oracle for probing
    which addresses have bench clients.
    """
    invalid = HTTPException(
        status_code=401,
        detail="Invalid email or pyProbe token.",
    )

    record = await dao.find_valid(body.token)
    if record is None:
        raise invalid

    user = record.user
    # The token identifies the account on its own; the email is required so a
    # stolen token is not usable without also knowing whose it is, and is
    # compared case-insensitively because addresses are stored as entered.
    if user.email.lower() != body.email.lower():
        raise invalid
    if not user.is_active or not user.is_verified:
        raise invalid

    await dao.touch(record)

    # Never outlive the token that bought it: a session minted an hour before
    # expiry must not keep working for the rest of the day.
    remaining = int((record.expires_at - datetime.now(UTC)).total_seconds())
    lifetime = max(1, min(settings.pyprobe_session_lifetime_seconds, remaining))
    access_token = mint_pyprobe_session_token(user, lifetime)

    workspace = await workspace_dao.get_or_create_pyprobe_workspace(user)

    logger.info(
        "pyProbe session issued for user {} via token {} from {}",
        user.id,
        record.id,
        request.client.host if request.client else "unknown",
    )
    return {
        "access_token": access_token,
        "token_type": "bearer",
        "expires_in": lifetime,
        "user_id": str(user.id),
        "email": user.email,
        "display_name": user.display_name,
        "default_workspace_id": str(workspace.id),
        "default_workspace_name": workspace.name or "",
    }
