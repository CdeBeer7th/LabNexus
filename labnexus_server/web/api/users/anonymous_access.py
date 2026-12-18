"""Anonymous access approval workflow helpers."""

from fastapi import Depends, HTTPException, Request
from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.communication.mail import EmailSender
from labnexus_server.db.dao.anonymous_access_dao import AnonymousAccessDAO
from labnexus_server.db.dao.system_settings_dao import SystemSettingsDAO
from labnexus_server.db.dependencies import get_db_session
from labnexus_server.db.models.anonymous_access_models import AnonymousAccessRequest
from labnexus_server.db.models.users import User, optional_current_user
from labnexus_server.settings import settings
from labnexus_server.web.middleware.geoip import (
    get_client_ip,
    get_geo_location,
)

ANONYMOUS_COOKIE_NAME = "lnx_anon_token"


async def notify_admin_of_anonymous_request(
    record: AnonymousAccessRequest,
    email_sender: EmailSender | None,
) -> None:
    """Email the configured admin about a new anonymous access request."""
    if not settings.admin_email or email_sender is None:
        logger.warning(
            "Anonymous access request {} from {} — admin email not configured",
            record.id,
            record.client_ip,
        )
        return

    location = ", ".join(
        part
        for part in [
            record.city,
            record.region,
            record.country_name or record.country_code,
        ]
        if part
    )
    admin_url = f"{settings.frontend_url}/admin"
    body = (
        f"A new anonymous access request requires your approval.\n\n"
        f"Request ID: {record.id}\n"
        f"IP address: {record.client_ip}\n"
        f"Location: {location or 'unknown'}\n"
        f"User agent: {record.user_agent or 'unknown'}\n"
        f"Requested at: {record.created_at.isoformat()}\n\n"
        f"Review in the admin panel: {admin_url}\n"
    )
    html_body = (
        f"<p>A new <strong>anonymous access request</strong> requires your approval.</p>"
        f"<ul>"
        f"<li><strong>Request ID:</strong> {record.id}</li>"
        f"<li><strong>IP address:</strong> {record.client_ip}</li>"
        f"<li><strong>Location:</strong> {location or 'unknown'}</li>"
        f"<li><strong>User agent:</strong> {record.user_agent or 'unknown'}</li>"
        f"<li><strong>Requested at:</strong> {record.created_at.isoformat()}</li>"
        f"</ul>"
        f'<p><a href="{admin_url}">Open admin panel</a></p>'
    )
    await email_sender.send_email(
        sender=settings.email,
        recipients=[settings.admin_email],
        subject=f"LabNexus: anonymous access request from {record.client_ip}",
        body=body,
        html_body=html_body,
    )


async def resolve_anonymous_grant(
    request: Request,
    session: AsyncSession,
) -> AnonymousAccessRequest | None:
    """Return a valid anonymous access grant for the request, if any."""
    raw_token = request.cookies.get(ANONYMOUS_COOKIE_NAME)
    if not raw_token:
        return None
    dao = AnonymousAccessDAO(session)
    client_ip = get_client_ip(request)
    return await dao.find_valid_grant(raw_token=raw_token, client_ip=client_ip)


async def require_authenticated_or_approved_anonymous(
    request: Request,
    session: AsyncSession = Depends(get_db_session),
    user: User | None = Depends(optional_current_user),
    settings_dao: SystemSettingsDAO = Depends(),
) -> User | None:
    """Allow authenticated users or clients with admin-approved anonymous access."""
    if user is not None:
        return user

    if not await settings_dao.is_anonymous_access_enabled():
        raise HTTPException(
            status_code=403,
            detail="ANONYMOUS_ACCESS_DISABLED",
        )

    grant = await resolve_anonymous_grant(request, session)
    if grant is None:
        raise HTTPException(
            status_code=403,
            detail="ANONYMOUS_APPROVAL_REQUIRED",
        )
    return None


def request_geo(request: Request):
    """Extract client IP and geolocation from a request."""
    client_ip = get_client_ip(request)
    geo = get_geo_location(client_ip)
    return client_ip, geo


def location_label(record: AnonymousAccessRequest) -> str:
    """Human-readable location string for a stored request."""
    parts = [
        record.city,
        record.region,
        record.country_name or record.country_code,
    ]
    return ", ".join(part for part in parts if part) or "unknown"


def serialize_request(record: AnonymousAccessRequest) -> dict:
    """Serialize an anonymous access request for API responses."""
    return {
        "id": str(record.id),
        "client_ip": record.client_ip,
        "country_code": record.country_code,
        "country_name": record.country_name,
        "city": record.city,
        "region": record.region,
        "user_agent": record.user_agent,
        "status": record.status,
        "created_at": record.created_at.isoformat(),
        "reviewed_at": record.reviewed_at.isoformat() if record.reviewed_at else None,
        "expires_at": record.expires_at.isoformat() if record.expires_at else None,
        "location": location_label(record),
    }
