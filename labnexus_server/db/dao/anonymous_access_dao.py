"""DAO for anonymous access approval workflow."""

import hashlib
import hmac
import secrets
import uuid
from datetime import UTC, datetime, timedelta

from fastapi import Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.dependencies import get_db_session
from labnexus_server.db.models.anonymous_access_models import AnonymousAccessRequest
from labnexus_server.settings import settings
from labnexus_server.web.middleware.geoip import GeoLocation


def hash_anonymous_token(raw_token: str) -> str:
    """Return the HMAC-SHA256 hex digest for an anonymous access token."""
    secret = (settings.users_secret or "anonymous-fallback-secret").encode()
    return hmac.new(secret, raw_token.encode(), hashlib.sha256).hexdigest()


class AnonymousAccessDAO:
    """Persistence layer for anonymous access requests."""

    def __init__(self, session: AsyncSession = Depends(get_db_session)) -> None:
        self.session = session

    async def get_by_id(self, request_id: uuid.UUID) -> AnonymousAccessRequest | None:
        query = select(AnonymousAccessRequest).where(
            AnonymousAccessRequest.id == request_id,
        )
        result = await self.session.execute(query)
        return result.scalar_one_or_none()

    async def get_pending_for_ip(
        self,
        client_ip: str,
    ) -> AnonymousAccessRequest | None:
        result = await self.session.execute(
            select(AnonymousAccessRequest)
            .where(
                AnonymousAccessRequest.client_ip == client_ip,
                AnonymousAccessRequest.status == "pending",
            )
            .order_by(AnonymousAccessRequest.created_at.desc())
            .limit(1),
        )
        return result.scalar_one_or_none()

    async def create_request(
        self,
        *,
        client_ip: str,
        geo: GeoLocation,
        user_agent: str | None,
    ) -> AnonymousAccessRequest:
        record = AnonymousAccessRequest(
            client_ip=client_ip,
            country_code=geo.country_code,
            country_name=geo.country_name,
            city=geo.city,
            region=geo.region,
            user_agent=user_agent,
            status="pending",
        )
        self.session.add(record)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def list_requests(
        self,
        *,
        status: str | None = None,
    ) -> list[AnonymousAccessRequest]:
        query = select(AnonymousAccessRequest).order_by(
            AnonymousAccessRequest.created_at.desc(),
        )
        if status:
            query = query.where(AnonymousAccessRequest.status == status)
        result = await self.session.execute(query)
        return list(result.scalars().all())

    async def approve(
        self,
        request_id: uuid.UUID,
        admin_user_id: uuid.UUID,
    ) -> AnonymousAccessRequest:
        """Mark a request as approved; client must activate to receive a token."""
        record = await self.get_by_id(request_id)
        if record is None:
            msg = "Anonymous access request not found"
            raise ValueError(msg)
        if record.status != "pending":
            msg = "Request is not pending"
            raise ValueError(msg)

        now = datetime.now(UTC)
        record.status = "approved"
        record.reviewed_at = now
        record.reviewed_by_id = admin_user_id
        ttl_hours = settings.anonymous_access_grant_ttl_hours
        record.expires_at = now + timedelta(hours=ttl_hours)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def activate(
        self,
        request_id: uuid.UUID,
        client_ip: str,
    ) -> tuple[AnonymousAccessRequest, str]:
        """Issue an access token for an approved request from the original IP."""
        record = await self.get_by_id(request_id)
        if record is None:
            msg = "Anonymous access request not found"
            raise ValueError(msg)
        if record.status != "approved":
            msg = "Request is not approved"
            raise ValueError(msg)
        if record.client_ip != client_ip:
            msg = "Request IP mismatch"
            raise ValueError(msg)
        if record.access_token_hash is not None:
            msg = "Request already activated"
            raise ValueError(msg)

        raw_token = secrets.token_urlsafe(32)
        record.access_token_hash = hash_anonymous_token(raw_token)
        await self.session.commit()
        await self.session.refresh(record)
        return record, raw_token

    async def deny(
        self,
        request_id: uuid.UUID,
        admin_user_id: uuid.UUID,
    ) -> AnonymousAccessRequest:
        record = await self.get_by_id(request_id)
        if record is None:
            msg = "Anonymous access request not found"
            raise ValueError(msg)
        if record.status != "pending":
            msg = "Request is not pending"
            raise ValueError(msg)

        record.status = "denied"
        record.reviewed_at = datetime.now(UTC)
        record.reviewed_by_id = admin_user_id
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def find_valid_grant(
        self,
        *,
        raw_token: str,
        client_ip: str,
    ) -> AnonymousAccessRequest | None:
        token_hash = hash_anonymous_token(raw_token)
        now = datetime.now(UTC)
        result = await self.session.execute(
            select(AnonymousAccessRequest).where(
                AnonymousAccessRequest.access_token_hash == token_hash,
                AnonymousAccessRequest.client_ip == client_ip,
                AnonymousAccessRequest.status == "approved",
                AnonymousAccessRequest.expires_at > now,
            ),
        )
        return result.scalar_one_or_none()
