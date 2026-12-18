"""DAO for per-user session history."""

import uuid
from datetime import UTC, datetime

from fastapi import Depends, Request
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.dependencies import get_db_session
from labnexus_server.db.models.user_session_models import UserSessionRecord
from labnexus_server.web.middleware.geoip import (
    GeoLocation,
    get_client_ip,
    get_geo_location,
)


def _location_label(
    *,
    city: str | None,
    region: str | None,
    country_name: str | None,
    country_code: str | None,
) -> str | None:
    parts = [city, region, country_name or country_code]
    label = ", ".join(part for part in parts if part)
    return label or None


def serialize_session_record(record: UserSessionRecord) -> dict:
    """Serialize a session record for API responses."""
    return {
        "id": str(record.id),
        "client_ip": record.client_ip,
        "country_code": record.country_code,
        "country_name": record.country_name,
        "city": record.city,
        "region": record.region,
        "user_agent": record.user_agent,
        "location": _location_label(
            city=record.city,
            region=record.region,
            country_name=record.country_name,
            country_code=record.country_code,
        ),
        "first_seen_at": record.first_seen_at.isoformat(),
        "last_seen_at": record.last_seen_at.isoformat(),
    }


class UserSessionDAO:
    """Persistence layer for user session fingerprints."""

    def __init__(self, session: AsyncSession = Depends(get_db_session)) -> None:
        self.session = session

    async def get_latest_for_user(
        self,
        user_id: uuid.UUID,
    ) -> UserSessionRecord | None:
        result = await self.session.execute(
            select(UserSessionRecord)
            .where(UserSessionRecord.user_id == user_id)
            .order_by(UserSessionRecord.last_seen_at.desc())
            .limit(1),
        )
        return result.scalar_one_or_none()

    async def list_for_user(
        self,
        user_id: uuid.UUID,
        *,
        limit: int = 100,
    ) -> list[UserSessionRecord]:
        result = await self.session.execute(
            select(UserSessionRecord)
            .where(UserSessionRecord.user_id == user_id)
            .order_by(UserSessionRecord.last_seen_at.desc())
            .limit(limit),
        )
        return list(result.scalars().all())

    async def record_visit(
        self,
        user_id: uuid.UUID,
        request: Request,
    ) -> UserSessionRecord:
        """Record or refresh a session row for the authenticated user."""
        client_ip = get_client_ip(request)
        geo = get_geo_location(client_ip)
        user_agent = request.headers.get("user-agent")
        now = datetime.now(UTC)

        latest = await self.get_latest_for_user(user_id)
        if (
            latest is not None
            and latest.client_ip == client_ip
            and (latest.user_agent or "") == (user_agent or "")
        ):
            latest.last_seen_at = now
            latest.country_code = geo.country_code or latest.country_code
            latest.country_name = geo.country_name or latest.country_name
            latest.city = geo.city or latest.city
            latest.region = geo.region or latest.region
            await self.session.flush()
            return latest

        record = UserSessionRecord(
            user_id=user_id,
            client_ip=client_ip,
            country_code=geo.country_code,
            country_name=geo.country_name,
            city=geo.city,
            region=geo.region,
            user_agent=user_agent,
            first_seen_at=now,
            last_seen_at=now,
        )
        self.session.add(record)
        await self.session.flush()
        return record

    @staticmethod
    def summary_from_record(record: UserSessionRecord | None) -> dict[str, str | None]:
        if record is None:
            return {
                "last_ip": None,
                "last_location": None,
                "last_seen_at": None,
            }
        return {
            "last_ip": record.client_ip,
            "last_location": _location_label(
                city=record.city,
                region=record.region,
                country_name=record.country_name,
                country_code=record.country_code,
            ),
            "last_seen_at": record.last_seen_at.isoformat(),
        }

    @staticmethod
    def summary_from_geo(
        client_ip: str,
        geo: GeoLocation,
        seen_at: datetime,
    ) -> dict[str, str | None]:
        return {
            "last_ip": client_ip,
            "last_location": _location_label(
                city=geo.city,
                region=geo.region,
                country_name=geo.country_name,
                country_code=geo.country_code,
            ),
            "last_seen_at": seen_at.isoformat(),
        }
