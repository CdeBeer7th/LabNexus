import uuid
from collections.abc import Awaitable, Callable
from urllib.parse import urlencode

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import JSONResponse, RedirectResponse
from fastapi_users.exceptions import InvalidID, UserNotExists
from httpx_oauth.clients import google, microsoft, openid
from httpx_oauth.oauth2 import BaseOAuth2
from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import noload

from labnexus_server.communication.mail import EmailSender, get_email_sender
from labnexus_server.db.dao.anonymous_access_dao import AnonymousAccessDAO
from labnexus_server.db.dao.system_settings_dao import SystemSettingsDAO
from labnexus_server.db.dao.user_session_dao import (
    UserSessionDAO,
    serialize_session_record,
)
from labnexus_server.db.dao.workspace_dao import WorkSpaceDAO
from labnexus_server.db.dependencies import get_db_session
from labnexus_server.db.models.user_session_models import UserSessionRecord
from labnexus_server.db.models.users import (
    User,
    UserCreate,
    UserManager,
    UserRead,
    UserUpdate,
    api_users,
    auth_cookie,
    auth_jwt,
    current_active_user,
    current_admin_user,
    get_user_manager,
)
from labnexus_server.settings import settings
from labnexus_server.web.api.users.anonymous_access import (
    notify_admin_of_anonymous_request,
    request_geo,
    require_authenticated_or_approved_anonymous,
    serialize_request,
)
from labnexus_server.web.api.users.apple_oauth import AppleOAuth2
from labnexus_server.web.api.users.mfa_views import mfa_router
from labnexus_server.web.api.users.schema import (
    AdminSetPasswordDTO,
    AdminSettingsRead,
    AdminSettingsUpdate,
    AdminUserRead,
    AdminWorkspaceSummary,
    AnonymousAccessActivateResponse,
    AnonymousAccessDecisionResponse,
    AnonymousAccessRequestRead,
    AnonymousAccessRequestResponse,
    AnonymousAccessStatusResponse,
    PublicApiInfo,
    UserSessionRecordRead,
    VerifyUserDTO,
    WorkspaceTransferDTO,
)
from labnexus_server.web.middleware.geoip import get_client_ip
from labnexus_server.web.middleware.login_throttle import throttle_password_login
from labnexus_server.web.middleware.rate_limit import (
    SlidingWindowRateLimiter,
    rate_limit_by_ip,
)
from labnexus_server.web.middleware.reverify import require_captcha_valid

ORCID_OPENID_CONFIG = "https://orcid.org/.well-known/openid-configuration"

OAUTH_PROVIDER_NAMES: list[str] = []

_OAUTH_CALLBACK_QUERY_PARAMS = frozenset(
    {"code", "state", "error", "error_description"},
)


def _make_oauth_spa_redirect(
    provider_name: str,
) -> Callable[[Request], Awaitable[RedirectResponse]]:
    """Create a redirect handler forwarding OAuth callback params to the SPA."""

    async def _oauth_spa_redirect(request: Request) -> RedirectResponse:
        forwarded = [
            (key, value)
            for key, value in request.query_params.multi_items()
            if key in _OAUTH_CALLBACK_QUERY_PARAMS
        ]
        target = f"/oauth/callback/{provider_name}"
        if forwarded:
            target = f"{target}?{urlencode(forwarded)}"
        return RedirectResponse(
            url=target,
            status_code=status.HTTP_302_FOUND,
            headers={"Cache-Control": "no-store"},
        )

    return _oauth_spa_redirect


_ORCID_DISCOVERY_ATTEMPTS = 3


def _build_orcid_client(client_id: str, client_secret: str) -> openid.OpenID | None:
    """
    Build the ORCID client, or return None if ORCID can't be reached.

    httpx_oauth's OpenID client downloads the provider's discovery document in
    its constructor, and this runs at import time. A slow or unreachable
    orcid.org used to raise out of the import and take the whole api down with
    it (production, 2026-12-20: "The handshake operation timed out"). Retry a
    few times, then start without ORCID sign-in and log an error, so one
    provider's outage costs that provider's button and nothing else. The next
    api restart tries again.
    """
    for attempt in range(1, _ORCID_DISCOVERY_ATTEMPTS + 1):
        try:
            return openid.OpenID(client_id, client_secret, ORCID_OPENID_CONFIG)
        except openid.OpenIDConfigurationError as exc:
            if attempt < _ORCID_DISCOVERY_ATTEMPTS:
                logger.warning(
                    "ORCID discovery failed (attempt {}/{}): {}",
                    attempt,
                    _ORCID_DISCOVERY_ATTEMPTS,
                    exc,
                )
            else:
                logger.error(
                    "ORCID sign-in disabled until the next restart: discovery at "
                    "{} failed {} times: {}",
                    ORCID_OPENID_CONFIG,
                    _ORCID_DISCOVERY_ATTEMPTS,
                    exc,
                )
    return None


def _build_oauth_clients() -> dict[str, BaseOAuth2]:
    clients: dict[str, BaseOAuth2] = {}

    if settings.google_client_id and settings.google_client_secret:
        clients["google"] = google.GoogleOAuth2(
            client_id=settings.google_client_id,
            client_secret=settings.google_client_secret,
        )

    if settings.microsoft_client_id and settings.microsoft_client_secret:
        clients["microsoft"] = microsoft.MicrosoftGraphOAuth2(
            client_id=settings.microsoft_client_id,
            client_secret=settings.microsoft_client_secret,
        )

    if settings.orcid_client_id and settings.orcid_client_secret:
        orcid = _build_orcid_client(
            settings.orcid_client_id, settings.orcid_client_secret
        )
        if orcid is not None:
            clients["orcid"] = orcid

    if (
        settings.apple_client_id
        and settings.apple_team_id
        and settings.apple_key_id
        and settings.apple_private_key
    ):
        clients["apple"] = AppleOAuth2(
            client_id=settings.apple_client_id,
            team_id=settings.apple_team_id,
            key_id=settings.apple_key_id,
            private_key=settings.apple_private_key,
        )

    return clients


oauth_clients = _build_oauth_clients()
OAUTH_PROVIDER_NAMES = list(oauth_clients.keys())

router = APIRouter()

# Per-IP throttle for the unauthenticated pre-registration email check, which
# triggers an outbound SMTP RCPT probe and is therefore not CAPTCHA-gated.
_email_verify_limiter = SlidingWindowRateLimiter(
    max_requests=settings.email_verify_rate_limit_max_requests,
    window_seconds=settings.email_verify_rate_limit_window,
)

admin_router = APIRouter(
    prefix="/api/admin",
    tags=["admin"],
    dependencies=[Depends(require_captcha_valid)],
)

PUBLIC_API_ENDPOINTS = [
    "/api/compound/rest_search",
    "/api/protein/rest_search",
    "/echo/",
    "/captcha/config",
]

router.include_router(
    api_users.get_register_router(UserRead, UserCreate),
    prefix="/auth",
    tags=["auth"],
)

router.include_router(
    api_users.get_verify_router(UserRead),
    prefix="/auth",
    tags=["auth"],
)

router.include_router(
    api_users.get_users_router(UserRead, UserUpdate, requires_verification=True),
    prefix="/users",
    tags=["users"],
)

# The stock login routers verify passwords inside UserManager.authenticate,
# which sees the outcome but not the request. This dependency refuses attempts
# from a locked-out IP or account before the endpoint runs, and parks the keys
# for authenticate() to score the result against.
router.include_router(
    api_users.get_auth_router(auth_jwt, True),
    prefix="/auth/jwt",
    tags=["auth"],
    dependencies=[Depends(throttle_password_login)],
)

router.include_router(
    api_users.get_auth_router(auth_cookie, True),
    prefix="/auth/cookie",
    tags=["auth"],
    dependencies=[Depends(throttle_password_login)],
)

for name, client in oauth_clients.items():
    logger.info("Registering OAuth provider: {}", name)

    router.add_api_route(
        f"/auth/{name}",
        _make_oauth_spa_redirect(name),
        methods=["GET"],
        name=f"oauth:{name}:spa_redirect",
        include_in_schema=False,
    )

    router.include_router(
        api_users.get_oauth_router(
            client,
            auth_cookie,
            settings.users_secret,
            redirect_url=f"{settings.frontend_url}/auth/{name}",
            is_verified_by_default=True,
        ),
        prefix=f"/auth/{name}/cookie",
        tags=["auth"],
    )

    router.include_router(
        api_users.get_oauth_router(
            client,
            auth_jwt,
            settings.users_secret,
            redirect_url=f"{settings.frontend_url}/auth/{name}/jwt/callback",
            is_verified_by_default=True,
        ),
        prefix=f"/auth/{name}/jwt",
        tags=["auth"],
    )

    router.include_router(
        api_users.get_oauth_associate_router(
            client,
            UserRead,
            settings.users_secret,
            redirect_url=f"{settings.frontend_url}/auth/{name}/cookie/associate/callback",
            requires_verification=True,
        ),
        prefix=f"/auth/{name}/cookie/associate",
        tags=["auth"],
    )

    router.include_router(
        api_users.get_oauth_associate_router(
            client,
            UserRead,
            settings.users_secret,
            redirect_url=f"{settings.frontend_url}/auth/{name}/jwt/associate/callback",
            requires_verification=True,
        ),
        prefix=f"/auth/{name}/jwt/associate",
        tags=["auth"],
    )


@router.post(
    "/auth/user/email/verify",
    dependencies=[Depends(rate_limit_by_ip(_email_verify_limiter))],
)
async def verify_email_exists(
    request: Request,
    email_data: VerifyUserDTO,
    user_manager: UserManager = Depends(get_user_manager),
    email_sender: EmailSender | None = Depends(get_email_sender),
) -> JSONResponse:
    """
    Verifies if an email is valid (SMTP) and available for registration.

    SECURITY NOTE:
    Returns a generic error if the email is invalid OR already exists.
    This prevents attackers from enumerating valid users in your database.
    """

    try:
        existing_user = await user_manager.get_by_email(email_data.email)
    except Exception:
        existing_user = None

    if not email_sender:
        raise HTTPException(status_code=503, detail="Email service is not configured.")
    is_valid_smtp = await email_sender.verify_email(email_data.email)

    if existing_user or not is_valid_smtp:
        return JSONResponse(
            status_code=400,
            content={"detail": "The email address is invalid or unavailable."},
        )

    return JSONResponse(
        status_code=200,
        content={"detail": "Email is valid and available."},
    )


@router.post("/auth/user/unlink/{provider}")
async def unlink_provider(
    provider: str,
    user: User = Depends(current_active_user),
    session: AsyncSession = Depends(get_db_session),
) -> dict[str, str]:
    """Remove OAuth provider from user account."""
    if provider not in OAUTH_PROVIDER_NAMES:
        raise HTTPException(status_code=400, detail="Invalid OAuth provider")

    has_password = bool(user.hashed_password)
    oauth_accounts = len(user.oauth_accounts)

    if not has_password and oauth_accounts <= 1:
        raise HTTPException(
            status_code=400,
            detail="Cannot remove last authentication method."
            " Set up password authentication first.",
        )

    for account in list(user.oauth_accounts):
        if account.oauth_name == provider:
            await session.delete(account)

    return {"status": "success"}


@router.get("/auth/user/linked-accounts")
async def get_linked_accounts(
    user: User = Depends(current_active_user),
) -> dict[str, bool]:
    """Get OAuth providers linked to user account."""
    providers = {acc.oauth_name for acc in user.oauth_accounts}
    return {name: name in providers for name in OAUTH_PROVIDER_NAMES}


@router.get("/auth/public", response_model=PublicApiInfo)
async def public_api_info(
    settings_dao: SystemSettingsDAO = Depends(),
) -> PublicApiInfo:
    """Describe anonymous access and public API endpoints."""
    return PublicApiInfo(
        anonymous_enabled=await settings_dao.is_anonymous_access_enabled(),
        public_endpoints=PUBLIC_API_ENDPOINTS,
    )


@router.post("/auth/anonymous/request", response_model=AnonymousAccessRequestResponse)
async def request_anonymous_access(
    request: Request,
    dao: AnonymousAccessDAO = Depends(),
    settings_dao: SystemSettingsDAO = Depends(),
    email_sender: EmailSender | None = Depends(get_email_sender),
) -> AnonymousAccessRequestResponse:
    """Submit an anonymous access request for admin approval."""
    if not await settings_dao.is_anonymous_access_enabled():
        raise HTTPException(status_code=403, detail="ANONYMOUS_ACCESS_DISABLED")

    client_ip, geo = request_geo(request)
    existing = await dao.get_pending_for_ip(client_ip)
    if existing is not None:
        return AnonymousAccessRequestResponse(
            request_id=str(existing.id),
            status=existing.status,
            message="A pending request already exists for this IP address.",
        )

    record = await dao.create_request(
        client_ip=client_ip,
        geo=geo,
        user_agent=request.headers.get("user-agent"),
    )
    await notify_admin_of_anonymous_request(record, email_sender)
    logger.info(
        "Anonymous access requested from {} ({})",
        client_ip,
        geo.country_name or geo.country_code or "unknown location",
    )
    return AnonymousAccessRequestResponse(
        request_id=str(record.id),
        status=record.status,
        message="Request submitted. An administrator must approve access.",
    )


@router.get(
    "/auth/anonymous/status/{request_id}",
    response_model=AnonymousAccessStatusResponse,
)
async def anonymous_access_status(
    request_id: uuid.UUID,
    request: Request,
    dao: AnonymousAccessDAO = Depends(),
) -> AnonymousAccessStatusResponse:
    """Poll anonymous access approval status for the requesting client."""
    record = await dao.get_by_id(request_id)
    if record is None:
        raise HTTPException(status_code=404, detail="Request not found")

    client_ip = get_client_ip(request)
    if record.client_ip != client_ip:
        raise HTTPException(status_code=403, detail="Request IP mismatch")

    return AnonymousAccessStatusResponse(
        request_id=str(record.id),
        status=record.status,
        access_token=None,
        expires_at=record.expires_at.isoformat() if record.expires_at else None,
    )


@router.post(
    "/auth/anonymous/activate/{request_id}",
    response_model=AnonymousAccessActivateResponse,
)
async def activate_anonymous_access(
    request_id: uuid.UUID,
    request: Request,
    dao: AnonymousAccessDAO = Depends(),
) -> AnonymousAccessActivateResponse:
    """Exchange an approved request for an anonymous access token."""
    client_ip = get_client_ip(request)
    try:
        record, access_token = await dao.activate(request_id, client_ip)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return AnonymousAccessActivateResponse(
        request_id=str(record.id),
        access_token=access_token,
        expires_at=record.expires_at.isoformat() if record.expires_at else None,
    )


@router.get("/auth/anonymous/me", response_model=UserRead)
async def anonymous_user_profile(
    session: AsyncSession = Depends(get_db_session),
    user: User | None = Depends(require_authenticated_or_approved_anonymous),
) -> UserRead:
    """Return the authenticated user, or the system anonymous profile."""
    if user is not None:
        return UserRead.model_validate(user)

    result = await session.execute(
        select(User)
        .options(noload(User.oauth_accounts))
        .where(User.email == settings.anonymous_user_email),
    )
    anonymous = result.scalar_one_or_none()
    if anonymous is None:
        raise HTTPException(status_code=503, detail="Anonymous user not configured")
    return UserRead.model_validate(anonymous)


async def _get_user_or_404(
    user_id: uuid.UUID,
    user_manager: UserManager,
) -> User:
    try:
        return await user_manager.get(user_id)
    except (UserNotExists, InvalidID) as exc:
        raise HTTPException(status_code=404, detail="User not found") from exc


def _admin_user_from_session(
    user: User,
    session_record: UserSessionRecord | None,
) -> AdminUserRead:
    """Build an admin user payload with optional session metadata."""
    summary = UserSessionDAO.summary_from_record(session_record)
    return AdminUserRead(
        **UserRead.model_validate(user).model_dump(),
        **summary,
        is_system=user.email == settings.anonymous_user_email,
    )


async def _latest_sessions_by_user(
    session: AsyncSession,
    user_ids: list[uuid.UUID],
) -> dict[uuid.UUID, UserSessionRecord]:
    if not user_ids:
        return {}

    result = await session.execute(
        select(UserSessionRecord)
        .where(UserSessionRecord.user_id.in_(user_ids))
        .order_by(
            UserSessionRecord.user_id,
            UserSessionRecord.last_seen_at.desc(),
        ),
    )
    latest: dict[uuid.UUID, UserSessionRecord] = {}
    for record in result.scalars().all():
        if record.user_id not in latest:
            latest[record.user_id] = record
    return latest


@admin_router.get("/settings", response_model=AdminSettingsRead)
async def get_admin_settings(
    _: User = Depends(current_admin_user),
    settings_dao: SystemSettingsDAO = Depends(),
) -> AdminSettingsRead:
    """Return administrator-controlled runtime settings."""
    row = await settings_dao.get_settings()
    return AdminSettingsRead(
        anonymous_access_enabled=row.anonymous_access_enabled,
        updated_at=row.updated_at.isoformat(),
    )


@admin_router.patch("/settings", response_model=AdminSettingsRead)
async def update_admin_settings(
    body: AdminSettingsUpdate,
    admin: User = Depends(current_admin_user),
    settings_dao: SystemSettingsDAO = Depends(),
) -> AdminSettingsRead:
    """Update administrator-controlled runtime settings."""
    row = await settings_dao.set_anonymous_access_enabled(
        body.anonymous_access_enabled,
        by_admin=True,
    )
    logger.info(
        "Admin {} set anonymous_access_enabled={}",
        admin.email,
        body.anonymous_access_enabled,
    )
    return AdminSettingsRead(
        anonymous_access_enabled=row.anonymous_access_enabled,
        updated_at=row.updated_at.isoformat(),
    )


@admin_router.get("/users", response_model=list[AdminUserRead])
async def list_users(
    session: AsyncSession = Depends(get_db_session),
    _: User = Depends(current_admin_user),
) -> list[AdminUserRead]:
    """List all users. Admin only."""
    result = await session.execute(
        select(User).options(noload(User.oauth_accounts)).order_by(User.email),
    )
    users = list(result.scalars().all())
    latest_sessions = await _latest_sessions_by_user(
        session,
        [user.id for user in users],
    )
    return [
        _admin_user_from_session(user, latest_sessions.get(user.id)) for user in users
    ]


@admin_router.get(
    "/users/{user_id}/sessions",
    response_model=list[UserSessionRecordRead],
)
async def list_user_sessions(
    user_id: uuid.UUID,
    _: User = Depends(current_admin_user),
    user_manager: UserManager = Depends(get_user_manager),
    session_dao: UserSessionDAO = Depends(),
) -> list[UserSessionRecordRead]:
    """List session history for a user. Admin only."""
    await _get_user_or_404(user_id, user_manager)
    records = await session_dao.list_for_user(user_id)
    return [UserSessionRecordRead(**serialize_session_record(r)) for r in records]


@admin_router.get(
    "/anonymous-requests",
    response_model=list[AnonymousAccessRequestRead],
)
async def list_anonymous_access_requests(
    status: str | None = None,
    _: User = Depends(current_admin_user),
    dao: AnonymousAccessDAO = Depends(),
) -> list[AnonymousAccessRequestRead]:
    """List anonymous access requests. Admin only."""
    records = await dao.list_requests(status=status)
    return [AnonymousAccessRequestRead(**serialize_request(r)) for r in records]


@admin_router.post(
    "/anonymous-requests/{request_id}/approve",
    response_model=AnonymousAccessDecisionResponse,
)
async def approve_anonymous_access(
    request_id: uuid.UUID,
    admin: User = Depends(current_admin_user),
    dao: AnonymousAccessDAO = Depends(),
) -> AnonymousAccessDecisionResponse:
    """Approve an anonymous access request. Admin only."""
    try:
        record = await dao.approve(request_id, admin.id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    logger.info(
        "Admin {} approved anonymous access for {} ({})",
        admin.email,
        record.client_ip,
        record.country_name or record.country_code,
    )
    return AnonymousAccessDecisionResponse(
        request=AnonymousAccessRequestRead(**serialize_request(record)),
    )


@admin_router.post(
    "/anonymous-requests/{request_id}/deny",
    response_model=AnonymousAccessDecisionResponse,
)
async def deny_anonymous_access(
    request_id: uuid.UUID,
    admin: User = Depends(current_admin_user),
    dao: AnonymousAccessDAO = Depends(),
) -> AnonymousAccessDecisionResponse:
    """Deny an anonymous access request. Admin only."""
    try:
        record = await dao.deny(request_id, admin.id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    logger.info(
        "Admin {} denied anonymous access for {}",
        admin.email,
        record.client_ip,
    )
    return AnonymousAccessDecisionResponse(
        request=AnonymousAccessRequestRead(**serialize_request(record)),
    )


@admin_router.post("/users/{user_id}/send-password-reset", status_code=204)
async def admin_send_password_reset(
    user_id: uuid.UUID,
    request: Request,
    _: User = Depends(current_admin_user),
    user_manager: UserManager = Depends(get_user_manager),
) -> None:
    """Trigger a password-reset email for a user. Admin only."""
    target = await _get_user_or_404(user_id, user_manager)
    await user_manager.forgot_password(target, request)


@admin_router.post("/users/{user_id}/set-password", response_model=UserRead)
async def admin_set_password(
    user_id: uuid.UUID,
    body: AdminSetPasswordDTO,
    request: Request,
    _: User = Depends(current_admin_user),
    user_manager: UserManager = Depends(get_user_manager),
) -> UserRead:
    """Set a user's password directly. Admin only."""
    target = await _get_user_or_404(user_id, user_manager)
    updated = await user_manager.update(
        UserUpdate(password=body.password),
        target,
        safe=False,
        request=request,
    )
    return UserRead.model_validate(updated)


@admin_router.post("/users/{user_id}/verify", response_model=UserRead)
async def admin_verify_user(
    user_id: uuid.UUID,
    request: Request,
    admin: User = Depends(current_admin_user),
    user_manager: UserManager = Depends(get_user_manager),
) -> UserRead:
    """Mark a user's email address as verified without the emailed link.

    For accounts whose verification mail never arrived (relay trouble, a
    typo the user has since had corrected, an institutional filter). Admin
    only; idempotent.
    """
    target = await _get_user_or_404(user_id, user_manager)
    if target.is_verified:
        return UserRead.model_validate(target)
    updated = await user_manager.update(
        UserUpdate(is_verified=True),
        target,
        safe=False,
        request=request,
    )
    logger.info("Admin {} verified user {} by override", admin.email, updated.email)
    return UserRead.model_validate(updated)


@admin_router.get(
    "/users/{user_id}/workspaces",
    response_model=list[AdminWorkspaceSummary],
)
async def admin_list_user_workspaces(
    user_id: uuid.UUID,
    _: User = Depends(current_admin_user),
    workspace_dao: WorkSpaceDAO = Depends(),
) -> list[AdminWorkspaceSummary]:
    """List workspaces owned by a user. Admin only."""
    workspaces = await workspace_dao.get_owned_workspaces_for_admin(user_id=user_id)
    return [
        AdminWorkspaceSummary(
            id=str(ws.id),
            name=ws.name,
            file_count=len(ws.files or []),
            last_updated=ws.last_updated,
            owner_id=str(ws.user_id),
        )
        for ws in workspaces
    ]


@admin_router.post("/workspaces/transfer", response_model=AdminWorkspaceSummary)
async def admin_transfer_workspace(
    body: WorkspaceTransferDTO,
    _: User = Depends(current_admin_user),
    workspace_dao: WorkSpaceDAO = Depends(),
    user_manager: UserManager = Depends(get_user_manager),
) -> AdminWorkspaceSummary:
    """Transfer workspace ownership to another user. Admin only."""
    await _get_user_or_404(body.new_owner_id, user_manager)
    workspace = await workspace_dao.transfer_workspace_ownership(
        workspace_id=body.workspace_id,
        new_owner_id=body.new_owner_id,
    )
    if workspace is None:
        raise HTTPException(status_code=404, detail="Workspace not found")

    return AdminWorkspaceSummary(
        id=str(workspace.id),
        name=workspace.name,
        file_count=len(workspace.files or []),
        last_updated=workspace.last_updated,
        owner_id=str(workspace.user_id),
    )


router.include_router(admin_router)
router.include_router(mfa_router)
