"""Database bootstrap: admin user, anonymous user, background maintenance."""

import asyncio

from fastapi_users.exceptions import InvalidPasswordException, UserNotExists
from loguru import logger
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from labnexus_server.db.dao.system_settings_dao import SystemSettingsDAO
from labnexus_server.db.dao.workspace_dao import WorkSpaceDAO
from labnexus_server.db.models.users import User, UserCreate, UserManager, UserUpdate
from labnexus_server.password_policy import generate_compliant_password
from labnexus_server.settings import settings


async def ensure_admin_user(
    session: AsyncSession,
    user_manager: UserManager,
) -> None:
    """Create or promote the configured admin account."""
    if not settings.admin_email or not settings.admin_password:
        logger.info(
            "Admin bootstrap skipped: LABNEXUS_SERVER_ADMIN_EMAIL/PASSWORD not set",
        )
        return

    try:
        user = await user_manager.get_by_email(settings.admin_email)
    except UserNotExists:
        count_result = await session.execute(select(func.count()).select_from(User))
        if count_result.scalar_one() > 0:
            logger.warning(
                "Admin user {} does not exist but other users are present; skipping auto-create",
                settings.admin_email,
            )
            return

        try:
            await user_manager.create(
                UserCreate(
                    email=settings.admin_email,
                    password=settings.admin_password,
                    is_active=True,
                    is_superuser=True,
                    is_verified=True,
                    display_name="Admin",
                ),
            )
        except InvalidPasswordException as exc:
            # Fail closed but stay up: creating the admin with a password the
            # policy rejects would hand the most privileged account the weakest
            # credential on the system. Skipping is recoverable — the operator
            # fixes the env var and restarts — whereas propagating kills boot.
            logger.error(
                "Admin bootstrap skipped: LABNEXUS_SERVER_ADMIN_PASSWORD does "
                "not meet the password policy ({}). Set a compliant password "
                "and restart to create {}.",
                exc.reason,
                settings.admin_email,
            )
            return
        logger.info("Created bootstrap admin user {}", settings.admin_email)
        return

    patch = UserUpdate()
    changed = False
    if not user.is_superuser:
        patch.is_superuser = True
        changed = True
    if not user.is_verified:
        patch.is_verified = True
        changed = True
    if not user.is_active:
        patch.is_active = True
        changed = True

    if changed:
        await user_manager.update(patch, user)
        logger.info("Promoted existing user {} to admin", settings.admin_email)


async def ensure_system_settings(session: AsyncSession) -> None:
    """Ensure runtime settings exist and reflect env unless admin-overridden."""
    dao = SystemSettingsDAO(session)
    row = await dao.sync_anonymous_access_from_env()
    logger.info(
        "System settings ready (anonymous_access_enabled={}, admin_override={})",
        row.anonymous_access_enabled,
        row.anonymous_access_set_by_admin,
    )


async def ensure_anonymous_user(user_manager: UserManager) -> None:
    """Ensure the system anonymous user exists for public API attribution."""
    try:
        await user_manager.get_by_email(settings.anonymous_user_email)
    except UserNotExists:
        await user_manager.create(
            UserCreate(
                email=settings.anonymous_user_email,
                password=generate_compliant_password(),
                is_active=True,
                is_superuser=False,
                is_verified=True,
                display_name="Anonymous",
            ),
        )
        logger.info("Created anonymous system user {}", settings.anonymous_user_email)


async def run_share_token_cleanup(session_factory: async_sessionmaker) -> int:
    """Delete all expired workspace share tokens."""
    async with session_factory() as session:
        dao = WorkSpaceDAO(session)
        removed = await dao.clean_all_expired_share_tokens()
        if removed:
            logger.info("Removed {} expired workspace share token(s)", removed)
        return removed


async def _share_token_cleanup_loop(
    session_factory: async_sessionmaker,
) -> None:
    interval = settings.share_token_cleanup_interval_seconds
    while True:
        await asyncio.sleep(interval)
        try:
            await run_share_token_cleanup(session_factory)
        except Exception as exc:
            logger.error("Share token cleanup failed: {}", exc)


def start_share_token_cleanup(
    session_factory: async_sessionmaker,
) -> asyncio.Task[None]:
    """Run an immediate cleanup and schedule periodic cleanups."""

    async def _startup() -> None:
        await run_share_token_cleanup(session_factory)
        await _share_token_cleanup_loop(session_factory)

    return asyncio.create_task(_startup())
