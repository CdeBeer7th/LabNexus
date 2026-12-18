"""CAPTCHA re-verification endpoint."""

from datetime import UTC, datetime

from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.dependencies import get_db_session
from labnexus_server.db.models.captcha_models import CaptchaVerification
from labnexus_server.db.models.users import User, current_active_user
from labnexus_server.settings import settings
from labnexus_server.web.api.captcha.schema import ReverifyRequest
from labnexus_server.web.middleware.captcha import verify_cap_token
from labnexus_server.web.middleware.geoip import get_client_ip, get_country

router = APIRouter()


@router.get("/config")
async def get_captcha_config() -> dict:
    """Return public CAPTCHA configuration for the frontend."""
    return {
        "enabled": settings.cap_enabled,
        "site_key": settings.cap_site_key if settings.cap_enabled else "",
    }


@router.post("/reverify")
async def reverify_captcha(
    request: Request,
    body: ReverifyRequest,
    user: User = Depends(current_active_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict:
    """Verify a CAPTCHA token and clear the re-verification flag for the user."""
    if not settings.cap_enabled:
        raise HTTPException(status_code=400, detail="CAPTCHA is not enabled.")

    verified = await verify_cap_token(body.cap_token)
    if not verified:
        raise HTTPException(status_code=403, detail="CAPTCHA verification failed.")

    now = datetime.now(UTC)
    client_ip = get_client_ip(request)
    country = get_country(client_ip)

    # FOR UPDATE, matching require_captcha_valid: without it a guarded request
    # in flight can flag the row after we read it unflagged. Setting False over
    # a loaded False is no change to the ORM, so the column is left out of our
    # UPDATE, the concurrent True survives, and the user is bounced straight
    # back to /reverify despite solving the challenge.
    result = await session.execute(
        select(CaptchaVerification)
        .where(CaptchaVerification.user_id == user.id)
        .with_for_update(),
    )
    record = result.scalar_one_or_none()

    if record:
        record.requires_reverification = False
        record.last_verified_at = now
        record.request_count = 0
        record.window_start = now
        record.last_ip = client_ip
        if country:
            record.last_country = country
    else:
        record = CaptchaVerification(
            user_id=user.id,
            last_verified_at=now,
            last_ip=client_ip,
            last_country=country,
            request_count=0,
            window_start=now,
            requires_reverification=False,
        )
        session.add(record)

    await session.flush()

    return {"status": "verified"}
