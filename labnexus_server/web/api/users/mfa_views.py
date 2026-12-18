"""MFA endpoints: custom login, TOTP, email-OTP, and settings management."""

import contextlib

import jwt
from fastapi import APIRouter, Body, Depends, HTTPException, Request, Response
from fastapi_users.exceptions import (
    InvalidID,
    InvalidPasswordException,
    InvalidResetPasswordToken,
    UserInactive,
    UserNotExists,
)
from fastapi_users.jwt import decode_jwt
from fastapi_users.router.common import ErrorCode
from loguru import logger
from pydantic import EmailStr
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from labnexus_server.communication.mail import EmailSender, get_email_sender
from labnexus_server.db.dao.email_otp_dao import EmailOTPDAO, generate_otp_code
from labnexus_server.db.dependencies import get_db_session
from labnexus_server.db.models.mfa_models import OTPPurpose
from labnexus_server.db.models.users import (
    User,
    UserManager,
    auth_cookie,
    current_active_user,
    get_jwt_strategy,
    get_user_manager,
    user_requires_mfa,
)
from labnexus_server.settings import settings
from labnexus_server.web.api.users.mfa_service import (
    create_challenge_token,
    create_totp_setup_token,
    decode_challenge_token,
    decode_totp_setup_token,
    generate_backup_codes,
    generate_totp_qr_data_uri,
    generate_totp_secret,
    verify_backup_code,
    verify_totp_code,
)
from labnexus_server.web.api.users.schema import (
    MFAChallengeResponse,
    MFAChallengeVerifyRequest,
    MFAStatusResponse,
    OAuthMFACheckResponse,
    OTPCodeRequest,
    PasswordLoginRequest,
    ResetPasswordCheckRequest,
    ResetPasswordCheckResponse,
    ResetPasswordRequest,
    SendMfaEmailOTPRequest,
    TOTPSetupConfirmRequest,
    TOTPSetupConfirmResponse,
    TOTPSetupInitResponse,
)
from labnexus_server.web.middleware.login_throttle import (
    assert_not_locked_out,
    mfa_challenge_scopes,
    password_login_scopes,
    record_failure,
    reset_failures,
)

mfa_router = APIRouter(tags=["auth"])


async def _set_auth_cookie(
    user: User,
    response: Response,
    *,
    mfa_authenticated: bool = False,
) -> None:
    """Write the JWT auth cookie onto the injected Response object.

    ``mfa_authenticated`` must be True only after a second factor has been
    verified; it is stamped into the token so ``current_active_user`` accepts the
    session for MFA-enabled users.
    """
    strategy = get_jwt_strategy()
    token = await strategy.write_token(user, mfa_authenticated=mfa_authenticated)
    auth_cookie.transport._set_login_cookie(response, token)  # noqa: SLF001


async def _load_user_by_email(
    email: str,
    user_manager: UserManager,
) -> User | None:
    """Return the User for the given email, or None if not found."""
    try:
        return await user_manager.get_by_email(email)
    except UserNotExists:
        return None


async def _issue_and_send_otp_email(
    user: User,
    purpose: OTPPurpose,
    otp_dao: EmailOTPDAO,
    email_sender: EmailSender,
    *,
    subject: str = "Your LabNexus verification code",
) -> None:
    """Send an OTP code and persist it only if the email sends successfully."""
    code = generate_otp_code()
    body = (
        f"Your LabNexus verification code is: {code}\n\n"
        "This code expires in 10 minutes. Do not share it with anyone."
    )
    html_body = (
        f"<p>Your LabNexus verification code is:</p>"
        f"<h2 style='letter-spacing:0.2em'>{code}</h2>"
        f"<p>This code expires in <strong>10 minutes</strong>. Do not share it.</p>"
    )
    success = await email_sender.send_email(
        sender=settings.email,
        recipients=[str(user.email)],
        subject=subject,
        body=body,
        html_body=html_body,
    )
    if not success:
        logger.warning("Failed to send OTP email to {}", user.email)
        raise HTTPException(
            status_code=503,
            detail="Unable to send verification email. Please try again later.",
        )
    # Persist only after delivery succeeds so a failed resend does not
    # invalidate a previously delivered code or commit an undelivered one.
    await otp_dao.create_otp(user.id, purpose, code=code)


def _verify_current_password(
    user: User,
    current_password: str,
    user_manager: UserManager,
) -> None:
    """Raise 400 INVALID_PASSWORD unless current_password matches the account."""
    valid, _ = user_manager.password_helper.verify_and_update(
        current_password, user.hashed_password
    )
    if not valid:
        raise HTTPException(status_code=400, detail="INVALID_PASSWORD")


def _mfa_status_response(user: User) -> MFAStatusResponse:
    backup_count = len(user.totp_backup_codes) if user.totp_backup_codes else 0
    return MFAStatusResponse(
        totp_enabled=user.totp_enabled,
        email_otp_enabled=user.email_otp_enabled,
        totp_backup_codes_remaining=backup_count,
    )


async def _verify_mfa_method(
    method: str,
    code: str,
    user: User,
    otp_dao: EmailOTPDAO,
    session: AsyncSession,
) -> bool:
    """Branch by MFA method and return True if the supplied code is valid."""
    if method == "totp":
        if not user.totp_enabled or not user.totp_secret:
            raise HTTPException(status_code=400, detail="TOTP_NOT_ENABLED")
        return verify_totp_code(user.totp_secret, code)

    if method == "email_otp":
        if not user.email_otp_enabled:
            raise HTTPException(status_code=400, detail="EMAIL_OTP_NOT_ENABLED")
        return await otp_dao.verify_and_consume(user.id, code, OTPPurpose.mfa_challenge)

    if method == "backup":
        if not user.totp_enabled or not user.totp_backup_codes:
            raise HTTPException(status_code=400, detail="BACKUP_CODES_NOT_AVAILABLE")
        valid, remaining = verify_backup_code(code, user.totp_backup_codes)
        if valid:
            user.totp_backup_codes = remaining
            await session.flush()
        return valid

    raise HTTPException(status_code=400, detail="INVALID_MFA_METHOD")


# ---------------------------------------------------------------------------
# Custom password login (MFA-aware replacement for /auth/cookie/login)
# ---------------------------------------------------------------------------


@mfa_router.post("/auth/login")
async def mfa_login(
    body: PasswordLoginRequest,
    request: Request,
    response: Response,
    user_manager: UserManager = Depends(get_user_manager),
) -> dict:
    """Password login with MFA awareness.

    Returns {mfa_required: false} with Set-Cookie on direct success,
    or {mfa_required: true, challenge_token, methods} when a second factor is needed.

    This route verifies the password itself rather than going through
    ``UserManager.authenticate``, so it scores the login throttle directly.
    """
    credentials_error = HTTPException(status_code=400, detail="LOGIN_BAD_CREDENTIALS")
    scopes = password_login_scopes(request, body.email)
    assert_not_locked_out(scopes)

    user = await _load_user_by_email(body.email, user_manager)
    if user is None or not user.is_active:
        record_failure(scopes)
        raise credentials_error

    # LOGIN_NO_PASSWORD and LOGIN_USER_NOT_VERIFIED are returned without ever
    # testing the password, so they are no guessing oracle and are not counted:
    # locking out an OAuth-only or not-yet-verified user teaches an attacker
    # nothing and only punishes the account's real owner.
    if not user.hashed_password:
        raise HTTPException(status_code=400, detail="LOGIN_NO_PASSWORD")

    if not user.is_verified:
        raise HTTPException(status_code=400, detail="LOGIN_USER_NOT_VERIFIED")

    verified, updated_password_hash = user_manager.password_helper.verify_and_update(
        body.password, user.hashed_password
    )
    if not verified:
        record_failure(scopes)
        raise credentials_error

    reset_failures(scopes)

    if updated_password_hash:
        await user_manager.user_db.update(
            user, {"hashed_password": updated_password_hash}
        )

    methods: list[str] = []
    if user.totp_enabled:
        methods.append("totp")
    if user.email_otp_enabled:
        methods.append("email_otp")

    if methods:
        return MFAChallengeResponse(
            challenge_token=create_challenge_token(user.id),
            methods=methods,
        ).model_dump()

    await _set_auth_cookie(user, response)
    return {"mfa_required": False}


# ---------------------------------------------------------------------------
# MFA challenge step (after password, before session is issued)
# ---------------------------------------------------------------------------


@mfa_router.post("/auth/mfa/email-otp/send")
async def send_mfa_email_otp(
    body: SendMfaEmailOTPRequest,
    otp_dao: EmailOTPDAO = Depends(),
    email_sender: EmailSender | None = Depends(get_email_sender),
    session: AsyncSession = Depends(get_db_session),
) -> dict:
    """Send an email OTP to the user identified by the challenge token."""
    if not email_sender:
        raise HTTPException(status_code=503, detail="Email service not configured")

    try:
        user_id = decode_challenge_token(body.challenge_token)
    except (jwt.PyJWTError, ValueError) as exc:
        raise HTTPException(status_code=401, detail="INVALID_CHALLENGE_TOKEN") from exc

    result = await session.execute(select(User).where(User.id == user_id))
    user = result.unique().scalar_one_or_none()
    if user is None or not user.email_otp_enabled:
        raise HTTPException(status_code=400, detail="EMAIL_OTP_NOT_ENABLED")

    await _issue_and_send_otp_email(
        user, OTPPurpose.mfa_challenge, otp_dao, email_sender
    )
    return {"detail": "OTP sent"}


@mfa_router.post("/auth/mfa/challenge")
async def verify_mfa_challenge(
    body: MFAChallengeVerifyRequest,
    request: Request,
    response: Response,
    otp_dao: EmailOTPDAO = Depends(),
    session: AsyncSession = Depends(get_db_session),
) -> dict:
    """Verify MFA code (TOTP, email OTP, or backup) and issue the auth cookie.

    Throttled on its own budget: a second factor is six digits, so unlimited
    guesses would undo the factor entirely for anyone whose password is known.
    """
    ip_scopes = mfa_challenge_scopes(request)
    assert_not_locked_out(ip_scopes)

    try:
        user_id = decode_challenge_token(body.challenge_token)
    except (jwt.PyJWTError, ValueError) as exc:
        record_failure(ip_scopes)
        raise HTTPException(status_code=401, detail="INVALID_CHALLENGE_TOKEN") from exc

    scopes = mfa_challenge_scopes(request, user_id)
    assert_not_locked_out(scopes)

    result = await session.execute(select(User).where(User.id == user_id))
    user = result.unique().scalar_one_or_none()
    if user is None or not user.is_active or not user.is_verified:
        record_failure(scopes)
        raise HTTPException(status_code=401, detail="INVALID_CHALLENGE_TOKEN")

    valid = await _verify_mfa_method(body.method, body.code, user, otp_dao, session)
    if not valid:
        record_failure(scopes)
        raise HTTPException(status_code=400, detail="INVALID_MFA_CODE")

    reset_failures(scopes)
    await _set_auth_cookie(user, response, mfa_authenticated=True)
    return {"mfa_required": False}


# ---------------------------------------------------------------------------
# OAuth login MFA gate
#
# get_oauth_router's callback (fastapi_users.router.oauth) mints its session
# token via strategy.write_token(user) with no mfa_authenticated claim, so
# MFAAwareJWTStrategy.read_token already fails it closed for any MFA-enabled
# user — current_active_user simply 401s on the very next request, with no
# challenge step ever offered. This endpoint reads that same (MFA-pending)
# cookie purely to identify who just completed the OAuth handshake, then
# routes them through the same challenge-token flow mfa_login uses. It never
# grants a session itself — /auth/mfa/challenge still does that.
# ---------------------------------------------------------------------------


@mfa_router.post("/auth/oauth/mfa-check", response_model=OAuthMFACheckResponse)
async def oauth_mfa_check(
    request: Request,
    user_manager: UserManager = Depends(get_user_manager),
) -> OAuthMFACheckResponse:
    """Check whether the just-set OAuth cookie belongs to an MFA-enabled user."""
    strategy = get_jwt_strategy()
    token = request.cookies.get(auth_cookie.transport.cookie_name)
    user = await strategy.read_token_ignoring_mfa(token, user_manager)
    if user is None or not user.is_active or not user.is_verified:
        raise HTTPException(status_code=401, detail="INVALID_SESSION")

    methods: list[str] = []
    if user.totp_enabled:
        methods.append("totp")
    if user.email_otp_enabled:
        methods.append("email_otp")

    if not methods:
        # Not actually MFA-gated — the OAuth cookie is already a valid session.
        return OAuthMFACheckResponse(mfa_required=False)

    return OAuthMFACheckResponse(
        mfa_required=True,
        challenge_token=create_challenge_token(user.id),
        methods=methods,
        email=str(user.email),
    )


# ---------------------------------------------------------------------------
# Forgot / reset password
#
# Replaces fastapi-users' stock get_reset_password_router() so a second
# factor can be required before the reset is applied: the stock router would
# otherwise let anyone holding the emailed token reset a TOTP/email-OTP
# protected account's password with no further proof of possession.
# ---------------------------------------------------------------------------


async def _get_reset_password_user(token: str, user_manager: UserManager) -> User:
    """Decode a reset-password token and return the user it names.

    Uses the same secret/audience UserManager.reset_password() itself
    validates against, so the account (and its MFA status) can be resolved
    before that call consumes the token.
    """
    secret = user_manager.reset_password_token_secret
    if secret is None:
        raise HTTPException(status_code=500, detail="SERVER_MISCONFIGURED")

    try:
        data = decode_jwt(
            token,
            secret,
            [user_manager.reset_password_token_audience],
        )
        user_id = data["sub"]
    except (jwt.PyJWTError, KeyError) as exc:
        raise HTTPException(
            status_code=400, detail=ErrorCode.RESET_PASSWORD_BAD_TOKEN
        ) from exc

    try:
        parsed_id = user_manager.parse_id(user_id)
        return await user_manager.get(parsed_id)
    except (InvalidID, UserNotExists) as exc:
        raise HTTPException(
            status_code=400, detail=ErrorCode.RESET_PASSWORD_BAD_TOKEN
        ) from exc


@mfa_router.post("/auth/forgot-password", status_code=202)
async def forgot_password(
    request: Request,
    email: EmailStr = Body(..., embed=True),
    user_manager: UserManager = Depends(get_user_manager),
) -> None:
    """Start a password reset. Always returns 202 (enumeration-safe)."""
    try:
        user = await user_manager.get_by_email(email)
    except UserNotExists:
        return

    with contextlib.suppress(UserInactive):
        await user_manager.forgot_password(user, request)
    return


@mfa_router.post(
    "/auth/reset-password/check", response_model=ResetPasswordCheckResponse
)
async def reset_password_check(
    body: ResetPasswordCheckRequest,
    user_manager: UserManager = Depends(get_user_manager),
) -> ResetPasswordCheckResponse:
    """Tell the frontend whether the token's account needs a second factor."""
    user = await _get_reset_password_user(body.token, user_manager)
    methods: list[str] = []
    if user.totp_enabled:
        methods.append("totp")
    if user.email_otp_enabled:
        methods.append("email_otp")
    return ResetPasswordCheckResponse(mfa_required=bool(methods), methods=methods)


@mfa_router.post("/auth/reset-password")
async def reset_password(
    body: ResetPasswordRequest,
    request: Request,
    user_manager: UserManager = Depends(get_user_manager),
    otp_dao: EmailOTPDAO = Depends(),
    session: AsyncSession = Depends(get_db_session),
) -> None:
    """Reset the password, requiring a second factor when the account has one."""
    user = await _get_reset_password_user(body.token, user_manager)

    if user_requires_mfa(user):
        if not body.method or not body.code:
            raise HTTPException(status_code=400, detail="MFA_REQUIRED")
        valid = await _verify_mfa_method(body.method, body.code, user, otp_dao, session)
        if not valid:
            raise HTTPException(status_code=400, detail="INVALID_MFA_CODE")

    try:
        await user_manager.reset_password(body.token, body.password, request)
    except (InvalidResetPasswordToken, UserNotExists, UserInactive) as exc:
        raise HTTPException(
            status_code=400, detail=ErrorCode.RESET_PASSWORD_BAD_TOKEN
        ) from exc
    except InvalidPasswordException as exc:
        raise HTTPException(
            status_code=400,
            detail={
                "code": ErrorCode.RESET_PASSWORD_INVALID_PASSWORD,
                "reason": exc.reason,
            },
        ) from exc


@mfa_router.post("/auth/reset-password/send-email-otp")
async def reset_password_send_email_otp(
    body: ResetPasswordCheckRequest,
    user_manager: UserManager = Depends(get_user_manager),
    otp_dao: EmailOTPDAO = Depends(),
    email_sender: EmailSender | None = Depends(get_email_sender),
) -> dict[str, str]:
    """Send an email-OTP code to the reset token's account.

    For accounts with email-OTP (but not necessarily TOTP) as their second factor.
    """
    if not email_sender:
        raise HTTPException(status_code=503, detail="Email service not configured")

    user = await _get_reset_password_user(body.token, user_manager)
    if not user.email_otp_enabled:
        raise HTTPException(status_code=400, detail="EMAIL_OTP_NOT_ENABLED")

    await _issue_and_send_otp_email(
        user, OTPPurpose.mfa_challenge, otp_dao, email_sender
    )
    return {"detail": "OTP sent"}


# ---------------------------------------------------------------------------
# MFA status (authenticated)
# ---------------------------------------------------------------------------


@mfa_router.get("/auth/mfa/status", response_model=MFAStatusResponse)
async def get_mfa_status(
    user: User = Depends(current_active_user),
) -> MFAStatusResponse:
    """Return the current MFA configuration for the authenticated user."""
    return _mfa_status_response(user)


# ---------------------------------------------------------------------------
# Email OTP — enable / disable (authenticated)
# ---------------------------------------------------------------------------


@mfa_router.post("/auth/mfa/email-otp/enable/send")
async def send_enable_email_otp_code(
    user: User = Depends(current_active_user),
    otp_dao: EmailOTPDAO = Depends(),
    email_sender: EmailSender | None = Depends(get_email_sender),
) -> dict:
    """Send an OTP to gate enabling email 2FA."""
    if not email_sender:
        raise HTTPException(status_code=503, detail="Email service not configured")
    await _issue_and_send_otp_email(user, OTPPurpose.mfa_setup, otp_dao, email_sender)
    return {"detail": "OTP sent"}


@mfa_router.post("/auth/mfa/email-otp/enable/confirm", response_model=MFAStatusResponse)
async def confirm_enable_email_otp(
    body: OTPCodeRequest,
    response: Response,
    user: User = Depends(current_active_user),
    user_manager: UserManager = Depends(get_user_manager),
    otp_dao: EmailOTPDAO = Depends(),
    session: AsyncSession = Depends(get_db_session),
) -> MFAStatusResponse:
    """Confirm the OTP and enable email OTP as a second factor."""
    _verify_current_password(user, body.current_password, user_manager)
    valid = await otp_dao.verify_and_consume(user.id, body.code, OTPPurpose.mfa_setup)
    if not valid:
        raise HTTPException(status_code=400, detail="INVALID_CODE")
    user.email_otp_enabled = True
    await session.flush()
    # Re-issue the session as MFA-satisfied so enabling MFA doesn't lock the
    # user out of their current session on the next request.
    await _set_auth_cookie(user, response, mfa_authenticated=True)
    logger.info("User {} enabled email OTP 2FA", user.id)
    return _mfa_status_response(user)


@mfa_router.post("/auth/mfa/disable/send")
async def send_disable_code(
    user: User = Depends(current_active_user),
    otp_dao: EmailOTPDAO = Depends(),
    email_sender: EmailSender | None = Depends(get_email_sender),
) -> dict:
    """Send an email OTP to gate disabling any MFA factor."""
    if not email_sender:
        raise HTTPException(status_code=503, detail="Email service not configured")
    await _issue_and_send_otp_email(
        user,
        OTPPurpose.mfa_disable,
        otp_dao,
        email_sender,
        subject="LabNexus: Confirm disabling two-factor authentication",
    )
    return {"detail": "OTP sent"}


@mfa_router.post("/auth/mfa/email-otp/disable", response_model=MFAStatusResponse)
async def disable_email_otp(
    body: OTPCodeRequest,
    user: User = Depends(current_active_user),
    user_manager: UserManager = Depends(get_user_manager),
    otp_dao: EmailOTPDAO = Depends(),
    session: AsyncSession = Depends(get_db_session),
) -> MFAStatusResponse:
    """Confirm email OTP (mfa_disable purpose) and disable email 2FA."""
    _verify_current_password(user, body.current_password, user_manager)
    valid = await otp_dao.verify_and_consume(user.id, body.code, OTPPurpose.mfa_disable)
    if not valid:
        raise HTTPException(status_code=400, detail="INVALID_CODE")
    user.email_otp_enabled = False
    await session.flush()
    logger.info("User {} disabled email OTP 2FA", user.id)
    return _mfa_status_response(user)


# ---------------------------------------------------------------------------
# TOTP — setup / confirm / disable (authenticated)
# ---------------------------------------------------------------------------


@mfa_router.post("/auth/mfa/totp/setup", response_model=TOTPSetupInitResponse)
async def totp_setup_init(
    user: User = Depends(current_active_user),
    otp_dao: EmailOTPDAO = Depends(),
    email_sender: EmailSender | None = Depends(get_email_sender),
) -> TOTPSetupInitResponse:
    """Generate a new TOTP secret + QR code and send a gating email OTP.

    The pending secret is encoded in challenge_id (a short-lived JWT) and is not
    written to the DB until the user confirms with both a valid TOTP code and email OTP.
    """
    if not email_sender:
        raise HTTPException(status_code=503, detail="Email service not configured")

    pending_secret = generate_totp_secret()
    qr_code_url = generate_totp_qr_data_uri(pending_secret, str(user.email))
    challenge_id = create_totp_setup_token(user.id, pending_secret)

    await _issue_and_send_otp_email(
        user,
        OTPPurpose.mfa_setup,
        otp_dao,
        email_sender,
        subject="LabNexus: Confirm authenticator app setup",
    )

    return TOTPSetupInitResponse(
        qr_code_url=qr_code_url,
        secret=pending_secret,
        challenge_id=challenge_id,
    )


@mfa_router.post(
    "/auth/mfa/totp/setup/confirm",
    response_model=TOTPSetupConfirmResponse,
)
async def totp_setup_confirm(
    body: TOTPSetupConfirmRequest,
    response: Response,
    user: User = Depends(current_active_user),
    user_manager: UserManager = Depends(get_user_manager),
    otp_dao: EmailOTPDAO = Depends(),
    session: AsyncSession = Depends(get_db_session),
) -> TOTPSetupConfirmResponse:
    """Verify TOTP code + email OTP, activate TOTP, return one-time backup codes."""
    _verify_current_password(user, body.current_password, user_manager)
    try:
        token_user_id, pending_secret = decode_totp_setup_token(body.challenge_id)
    except (jwt.PyJWTError, ValueError, KeyError) as exc:
        raise HTTPException(status_code=400, detail="INVALID_SETUP_TOKEN") from exc

    if token_user_id != user.id:
        raise HTTPException(status_code=400, detail="INVALID_SETUP_TOKEN")

    if not verify_totp_code(pending_secret, body.totp_code):
        raise HTTPException(status_code=400, detail="INVALID_TOTP_CODE")

    valid = await otp_dao.verify_and_consume(
        user.id, body.email_code, OTPPurpose.mfa_setup
    )
    if not valid:
        raise HTTPException(status_code=400, detail="INVALID_EMAIL_CODE")

    plaintext_codes, hashed_codes = generate_backup_codes()
    user.totp_secret = pending_secret
    user.totp_enabled = True
    user.totp_backup_codes = hashed_codes
    await session.flush()
    # Re-issue the session as MFA-satisfied so enabling MFA doesn't lock the
    # user out of their current session on the next request.
    await _set_auth_cookie(user, response, mfa_authenticated=True)

    logger.info("User {} enabled TOTP 2FA", user.id)
    return TOTPSetupConfirmResponse(backup_codes=plaintext_codes)


@mfa_router.post("/auth/mfa/totp/disable", response_model=MFAStatusResponse)
async def totp_disable(
    body: OTPCodeRequest,
    user: User = Depends(current_active_user),
    user_manager: UserManager = Depends(get_user_manager),
    otp_dao: EmailOTPDAO = Depends(),
    session: AsyncSession = Depends(get_db_session),
) -> MFAStatusResponse:
    """Verify email OTP (mfa_disable purpose) and remove TOTP from the account."""
    _verify_current_password(user, body.current_password, user_manager)
    valid = await otp_dao.verify_and_consume(user.id, body.code, OTPPurpose.mfa_disable)
    if not valid:
        raise HTTPException(status_code=400, detail="INVALID_CODE")

    user.totp_secret = None
    user.totp_enabled = False
    user.totp_backup_codes = None
    await session.flush()

    logger.info("User {} disabled TOTP 2FA", user.id)
    return _mfa_status_response(user)


@mfa_router.post(
    "/auth/mfa/totp/backup-codes/regenerate",
    response_model=TOTPSetupConfirmResponse,
)
async def regenerate_backup_codes(
    body: OTPCodeRequest,
    user: User = Depends(current_active_user),
    user_manager: UserManager = Depends(get_user_manager),
    otp_dao: EmailOTPDAO = Depends(),
    session: AsyncSession = Depends(get_db_session),
) -> TOTPSetupConfirmResponse:
    """Verify email OTP (mfa_disable purpose) and regenerate backup codes."""
    _verify_current_password(user, body.current_password, user_manager)
    if not user.totp_enabled:
        raise HTTPException(status_code=400, detail="TOTP_NOT_ENABLED")

    valid = await otp_dao.verify_and_consume(user.id, body.code, OTPPurpose.mfa_disable)
    if not valid:
        raise HTTPException(status_code=400, detail="INVALID_CODE")

    plaintext_codes, hashed_codes = generate_backup_codes()
    user.totp_backup_codes = hashed_codes
    await session.flush()

    logger.info("User {} regenerated TOTP backup codes", user.id)
    return TOTPSetupConfirmResponse(backup_codes=plaintext_codes)
