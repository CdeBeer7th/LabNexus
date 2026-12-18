"""FastAPI dependency that enforces CAPTCHA re-verification on IP region change or rate limit."""

from datetime import UTC, datetime

from fastapi import Depends, HTTPException, Request
from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.dependencies import get_db_session
from labnexus_server.db.models.captcha_models import CaptchaVerification
from labnexus_server.db.models.users import User, current_active_user
from labnexus_server.settings import settings
from labnexus_server.web.api.pyprobe.tokens import request_has_pyprobe_session
from labnexus_server.web.middleware.geoip import get_client_ip, get_country

# Route templates the UI polls on a timer, not in response to the user. They
# still honour the reverify flag and the region check, but do not count toward
# the rate window: the canvas revision poll alone (every 5 s) is 720 requests an
# hour, so counting it tripped the default 100/h limit ~8 minutes after every
# reverify, regardless of the configured window.
_UNCOUNTED_POLL_ROUTES: frozenset[str] = frozenset(
    {
        "/api/enzymeml/{file_id}/revision",
        "/api/messages/unread",
    },
)


def _counts_toward_rate_limit(request: Request) -> bool:
    route = request.scope.get("route")
    path = getattr(route, "path", None)
    return not (request.method == "GET" and path in _UNCOUNTED_POLL_ROUTES)


async def _enforce_captcha_reverification(
    request: Request,
    user: User,
    session: AsyncSession,
) -> None:
    """Raise HTTP 403 when the user must complete CAPTCHA re-verification."""
    count_request = _counts_toward_rate_limit(request)
    client_ip = get_client_ip(request)
    country = get_country(client_ip)

    # FOR UPDATE serialises concurrent reverify checks for the same user so the
    # request_count read-modify-write below cannot race (which would undercount
    # and let the rate trigger be bypassed). The row lock is held until the
    # request-scoped session commits in get_db_session's finally.
    result = await session.execute(
        select(CaptchaVerification)
        .where(CaptchaVerification.user_id == user.id)
        .with_for_update(),
    )
    record = result.scalar_one_or_none()

    now = datetime.now(UTC)

    if record is None:
        # First time seeing this user — create record, allow through
        record = CaptchaVerification(
            user_id=user.id,
            last_verified_at=now,
            last_ip=client_ip,
            last_country=country,
            request_count=1 if count_request else 0,
            window_start=now,
            requires_reverification=False,
        )
        session.add(record)
        await session.flush()
        return

    if record.requires_reverification:
        raise HTTPException(
            status_code=403,
            detail="CAPTCHA_REVERIFICATION_REQUIRED",
        )

    # Check region change
    if country and record.last_country and country != record.last_country:
        logger.info(
            "IP region change for user {}: {} -> {}",
            user.id,
            record.last_country,
            country,
        )
        record.requires_reverification = True
        await session.flush()
        raise HTTPException(
            status_code=403,
            detail="CAPTCHA_REVERIFICATION_REQUIRED",
        )

    # Check rate limit
    elapsed = (now - record.window_start).total_seconds()
    if not count_request:
        pass
    elif elapsed > settings.cap_rate_limit_window:
        # Reset window
        record.request_count = 1
        record.window_start = now
    else:
        record.request_count += 1
        if record.request_count > settings.cap_rate_limit_max_requests:
            logger.info(
                "Rate limit exceeded for user {}: {} requests in window",
                user.id,
                record.request_count,
            )
            record.requires_reverification = True
            await session.flush()
            raise HTTPException(
                status_code=403,
                detail="CAPTCHA_REVERIFICATION_REQUIRED",
            )

    # Update tracking
    record.last_ip = client_ip
    record.last_verified_at = now
    if country:
        record.last_country = country
    await session.flush()


async def require_captcha_valid(
    request: Request,
    user: User = Depends(current_active_user),
    session: AsyncSession = Depends(get_db_session),
) -> None:
    """Enforce CAPTCHA re-verification for authenticated users.

    Raises HTTP 403 with detail ``CAPTCHA_REVERIFICATION_REQUIRED`` when
    the user's IP region changes or request rate exceeds the configured limit.
    """
    if not settings.cap_enabled or not settings.cap_region_check_enabled:
        return
    # pyProbe runs unattended at a bench: there is no browser to render a CapJS
    # challenge, so a region change or an upload burst would strand it forever.
    # Its session JWT carries a signature-verified claim marking it as such,
    # and it is already bound to a token the user minted and can revoke.
    if request_has_pyprobe_session(request):
        return
    await _enforce_captcha_reverification(request, user, session)
