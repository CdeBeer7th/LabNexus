"""DAO for singleton runtime system settings."""

from datetime import UTC, datetime

from fastapi import Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.db.dependencies import get_db_session
from labnexus_server.db.models.system_settings_models import (
    SYSTEM_SETTINGS_ID,
    SystemSettings,
)
from labnexus_server.settings import settings


class SystemSettingsDAO:
    """Read and update administrator-controlled runtime settings."""

    def __init__(self, session: AsyncSession = Depends(get_db_session)) -> None:
        self.session = session

    async def get_settings(self) -> SystemSettings:
        result = await self.session.execute(
            select(SystemSettings).where(SystemSettings.id == SYSTEM_SETTINGS_ID),
        )
        row = result.scalar_one_or_none()
        if row is None:
            row = SystemSettings(
                id=SYSTEM_SETTINGS_ID,
                anonymous_access_enabled=settings.anonymous_access_enabled,
                anonymous_access_set_by_admin=False,
            )
            self.session.add(row)
            await self.session.flush()
        return row

    async def sync_anonymous_access_from_env(self) -> SystemSettings:
        """Apply env default when an admin has not overridden the setting."""
        row = await self.get_settings()
        if row.anonymous_access_set_by_admin:
            return row
        if row.anonymous_access_enabled == settings.anonymous_access_enabled:
            return row
        row.anonymous_access_enabled = settings.anonymous_access_enabled
        row.updated_at = datetime.now(UTC)
        await self.session.flush()
        return row

    async def is_anonymous_access_enabled(self) -> bool:
        return (await self.get_settings()).anonymous_access_enabled

    async def set_anonymous_access_enabled(
        self,
        enabled: bool,
        *,
        by_admin: bool = False,
    ) -> SystemSettings:
        row = await self.get_settings()
        row.anonymous_access_enabled = enabled
        if by_admin:
            row.anonymous_access_set_by_admin = True
        row.updated_at = datetime.now(UTC)
        await self.session.flush()
        return row
