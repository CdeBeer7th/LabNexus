import uuid
from datetime import UTC, datetime
from html import escape
from typing import TYPE_CHECKING, Any

import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import OAuth2PasswordRequestForm
from fastapi_users import BaseUserManager, FastAPIUsers, UUIDIDMixin, schemas
from fastapi_users.authentication import (
    AuthenticationBackend,
    BearerTransport,
    CookieTransport,
    JWTStrategy,
)
from fastapi_users.db import (
    SQLAlchemyBaseOAuthAccountTableUUID,
    SQLAlchemyBaseUserTableUUID,
    SQLAlchemyUserDatabase,
)
from fastapi_users.exceptions import InvalidID, InvalidPasswordException, UserNotExists
from fastapi_users.jwt import decode_jwt, generate_jwt
from loguru import logger
from sqlalchemy import JSON, BigInteger, Boolean, DateTime, String
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Mapped, declared_attr, mapped_column, relationship

from labnexus_server.communication.email_templates import render_email
from labnexus_server.communication.mail import get_email_sender
from labnexus_server.db.base import Base
from labnexus_server.db.dependencies import get_db_session
from labnexus_server.password_policy import (
    PasswordPolicyError,
    validate_password_policy,
)
from labnexus_server.settings import settings
from labnexus_server.web.middleware.login_throttle import (
    bound_login_scopes,
    score_password_login,
)

if TYPE_CHECKING:
    from labnexus_server.db.models.pyprobe_models import PyProbeToken
    from labnexus_server.db.models.user_session_models import UserSessionRecord

UUID_ID = uuid.UUID


class OAuthAccount(SQLAlchemyBaseOAuthAccountTableUUID, Base):
    """OAuth account model extending the base FastAPI Users OAuth model."""

    access_token: Mapped[str] = mapped_column(String(length=2048), nullable=False)
    expires_at: Mapped[int | None] = mapped_column(
        BigInteger,
        nullable=True,
    )

    # Add any custom fields here
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        nullable=False,
    )

    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        default=lambda: datetime.now(UTC),
        onupdate=lambda: datetime.now(UTC),
        nullable=False,
    )

    # Override the user relationship to specify our User class
    @declared_attr
    def user(cls) -> Mapped["User"]:
        return relationship(
            "User",
            back_populates="oauth_accounts",
            lazy="joined",
        )


class User(SQLAlchemyBaseUserTableUUID, Base):
    """User model extending the base FastAPI Users model."""

    # Add custom profile fields
    display_name: Mapped[str | None] = mapped_column(
        String(255),
        nullable=True,
    )

    organization: Mapped[str | None] = mapped_column(
        String(255),
        nullable=True,
    )

    # Relationships
    oauth_accounts: Mapped[list[OAuthAccount]] = relationship(
        "OAuthAccount",
        back_populates="user",
        cascade="all, delete-orphan",
        lazy="joined",
    )

    workspaces: Mapped[list["WorkSpaceModel"] | None] = relationship(
        back_populates="user",
        cascade="all",
    )

    file_records: Mapped[list["FileDataStoreModel"] | None] = relationship(
        back_populates="user",
    )

    session_records: Mapped[list["UserSessionRecord"]] = relationship(
        "UserSessionRecord",
        back_populates="user",
        cascade="all, delete-orphan",
    )

    pyprobe_tokens: Mapped[list["PyProbeToken"]] = relationship(
        "PyProbeToken",
        back_populates="user",
        cascade="all, delete-orphan",
    )

    # MFA fields
    totp_secret: Mapped[str | None] = mapped_column(
        String(64),
        nullable=True,
        default=None,
    )
    totp_enabled: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default="false",
    )
    totp_backup_codes: Mapped[list[str] | None] = mapped_column(
        JSON,
        nullable=True,
        default=None,
    )
    email_otp_enabled: Mapped[bool] = mapped_column(
        Boolean,
        nullable=False,
        default=False,
        server_default="false",
    )


class UserRead(schemas.BaseUser[uuid.UUID]):
    """Schema for reading user data."""

    display_name: str | None = None
    totp_enabled: bool = False
    email_otp_enabled: bool = False


class UserCreate(schemas.BaseUserCreate):
    """Schema for creating a user."""

    display_name: str | None = None


class UserUpdate(schemas.BaseUserUpdate, schemas.BaseOAuthAccountMixin):
    """Schema for updating a user."""

    display_name: str | None = None
    # Required by UserManager.update() whenever email or password is changing;
    # never persisted, so it's stripped from the dicts fastapi-users applies.
    current_password: str | None = None

    def create_update_dict(self) -> dict[str, Any]:
        data = super().create_update_dict()
        data.pop("current_password", None)
        return data

    def create_update_dict_superuser(self) -> dict[str, Any]:
        data = super().create_update_dict_superuser()
        data.pop("current_password", None)
        return data


def is_admin_user(user: User) -> bool:
    """Return True when the user has administrator privileges."""
    return bool(user.is_superuser)


def user_requires_mfa(user: User) -> bool:
    """Return True when the user has at least one second factor enabled."""
    return bool(user.totp_enabled or user.email_otp_enabled)


class UserManager(UUIDIDMixin, BaseUserManager[User, uuid.UUID]):
    """Manages user operations."""

    reset_password_token_secret = settings.users_secret
    verification_token_secret = settings.users_secret

    async def authenticate(  # type: ignore[override]
        self,
        credentials: OAuth2PasswordRequestForm,
    ) -> User | None:
        """Authenticate, scoring the outcome against the login throttle.

        The stock login routers reach password verification only through here,
        so this is the one place that sees whether an attempt succeeded. The
        client IP is parked by the route's ``throttle_password_login``
        dependency, which has already refused the request if either scope is
        locked out; this call only records what happened.
        """
        user = await super().authenticate(credentials)
        scopes = bound_login_scopes()
        if scopes:
            # An inactive account cannot yield a session either way, so treat a
            # correct password for one as a failed attempt rather than letting
            # it clear the counter.
            succeeded = user is not None and user.is_active
            score_password_login(scopes, succeeded=succeeded)
        return user

    async def validate_password(  # type: ignore[override]
        self,
        password: str,
        user: UserCreate | User,
    ) -> None:
        """Enforce the server-side password policy.

        ``BaseUserManager.validate_password`` is a no-op, which left the
        8-character rule to the React client alone and therefore bypassable by
        calling the API directly. fastapi-users invokes this on register, on
        password change and on reset-by-token, and the admin set-password
        endpoint reaches it through ``update()``, so overriding it here covers
        every path that sets a password.
        """
        try:
            validate_password_policy(password, getattr(user, "email", None))
        except PasswordPolicyError as exc:
            raise InvalidPasswordException(reason=exc.reason) from exc

    async def update(  # type: ignore[override]
        self,
        user_update: UserUpdate,
        user: User,
        safe: bool = False,
        request: Request | None = None,
    ) -> User:
        """Require the current password before a self-service email/password change.

        PATCH /users/me otherwise lets anyone holding a valid session cookie
        (e.g. via XSS) silently change the account's email or password with no
        further proof of ownership. Privileged callers (safe=False) are exempt:
        they are authorised as admins rather than as the account's owner and
        cannot be expected to know its current password.
        """
        email_changing = (
            user_update.email is not None and user_update.email != user.email
        )
        password_changing = user_update.password is not None

        # Only self-service updates. fastapi-users passes safe=True for
        # PATCH /users/me — the XSS-with-a-session-cookie case this guards — and
        # safe=False for privileged callers: the admin set-password endpoint and
        # the startup bootstrap, neither of which knows the target's current
        # password and both of which are already authorised by other means.
        if safe and (email_changing or password_changing):
            current_password = user_update.current_password
            valid = False
            if current_password:
                valid, _ = self.password_helper.verify_and_update(
                    current_password, user.hashed_password
                )
            if not valid:
                raise InvalidPasswordException(
                    reason=(
                        "Your current password is required and must be "
                        "correct to change your email or password."
                    )
                )

        return await super().update(user_update, user, safe=safe, request=request)

    async def on_after_register(
        self,
        user: User,
        request: Request | None = None,
    ) -> None:
        """Validate the mailbox, then send the first verification email."""
        logger.info("User {} has registered.", user.id)
        if user.is_verified:
            return
        email_sender = get_email_sender()
        if not email_sender:
            logger.warning(
                "Mail system is not configured — skipping email verification."
            )
            return

        success = await email_sender.verify_email(str(user.email))
        if not success:
            logger.warning("Email {} failed SMTP validation.", user.email)
            try:
                await self.user_db.delete(user)
            except Exception:
                logger.info(
                    "Deleted user {} due to email verification failure.",
                    user.id,
                )
            return

        logger.info(
            "Email {} passed SMTP validation; sending verification link.",
            user.email,
        )
        try:
            await self.request_verify(user, request)
        except Exception as exc:
            logger.error(
                "Failed to send verification email to {}: {}",
                user.email,
                exc,
            )

    async def on_after_forgot_password(
        self,
        user: User,
        token: str,
        request: Request | None = None,
    ):
        logger.info(f"User {user.id} has forgot their password. Reset token: {token}")

        logger.info(f"Sending password reset link to {user.email}.")

        email_sender = get_email_sender()
        if not email_sender:
            logger.warning("Mail system is not configured.")
            return

        link = f"{settings.frontend_url}/recovery/{token}"
        safe_email = escape(str(user.email))

        success = await email_sender.send_email(
            sender=settings.email,
            recipients=[str(user.email)],
            subject="Reset your LabNexus password",
            body=f"Click on this link to reset your password:\n{link}",
            html_body=render_email(
                preheader="Reset your LabNexus password",
                heading="Reset your password",
                body_html=(
                    "<p style='margin:0 0 8px 0;'>We received a request to reset "
                    f"the password for your LabNexus account "
                    f"(<strong>{safe_email}</strong>).</p>"
                    "<p style='margin:0;'>Click the button below to choose "
                    "a new one.</p>"
                ),
                button_label="Reset Password",
                button_url=link,
                footer_note="This link can only be used once.",
            ),
        )

        if success:
            logger.info("Email sent successfully!")
        else:
            logger.warning("Failed to send email")

    async def on_after_request_verify(
        self,
        user: User,
        token: str,
        request: Request | None = None,
    ):
        logger.info(
            f"User {user.id} wants to verify their email. Verification token: {token}"
        )

        logger.info("Sending verification link to {}.", user.email)

        email_sender = get_email_sender()
        if not email_sender:
            logger.warning("Mail system is not configured.")
            return

        link = f"{settings.frontend_url}/verify/{token}"
        safe_email = escape(str(user.email))

        success = await email_sender.send_email(
            sender=settings.email,
            recipients=[str(user.email)],
            subject="Verify your LabNexus account",
            body=f"Click on this link to verify your account:\n{link}",
            html_body=render_email(
                preheader="Verify your LabNexus email address",
                heading="Verify your email",
                body_html=(
                    f"<p style='margin:0 0 8px 0;'>Welcome to LabNexus! Confirm "
                    f"<strong>{safe_email}</strong> to activate your account.</p>"
                    "<p style='margin:0;'>Click the button below to verify "
                    "your email address.</p>"
                ),
                button_label="Verify Email",
                button_url=link,
            ),
        )

        if success:
            logger.info("Email sent successfully!")
        else:
            logger.warning("Failed to send email")


async def get_user_db(
    session: AsyncSession = Depends(get_db_session),
) -> SQLAlchemyUserDatabase:
    """
    Get SQLAlchemy user database instance.

    :param session: asynchronous SQLAlchemy session.
    :yields: instance of SQLAlchemyUserDatabase.
    """
    yield SQLAlchemyUserDatabase(session, User, OAuthAccount)


async def get_user_manager(
    user_db: SQLAlchemyUserDatabase = Depends(get_user_db),
) -> UserManager:
    """
    Get UserManager instance.

    :param user_db: SQLAlchemy user db instance
    :yields: instance of UserManager.
    """
    yield UserManager(user_db)


# Claim recording that a second factor was satisfied when the token was minted.
MFA_AUTHENTICATED_CLAIM = "mfa_authenticated"


class MFAAwareJWTStrategy(JWTStrategy[User, uuid.UUID]):
    """JWT strategy that binds MFA completion to the session token itself.

    ``write_token`` stamps each token with whether a second factor was satisfied
    when it was minted. ``read_token`` then refuses any token that skipped MFA for
    a user who has it enabled.

    This is what makes MFA non-circumventable: the legacy fastapi-users login
    routers (``/auth/cookie/login``, ``/auth/jwt/login``, and the OAuth callbacks)
    mint tokens via ``write_token(user)`` with no MFA claim, so those tokens are
    rejected on use by any MFA-enabled user. Only the MFA-aware endpoints in
    ``mfa_views`` mint tokens with ``mfa_authenticated=True`` after verifying a
    second factor.
    """

    async def write_token(
        self,
        user: User,
        mfa_authenticated: bool = False,
    ) -> str:
        """Mint a JWT, recording whether MFA was satisfied for this session."""
        data = {
            "sub": str(user.id),
            "aud": self.token_audience,
            MFA_AUTHENTICATED_CLAIM: mfa_authenticated,
        }
        return generate_jwt(
            data,
            self.encode_key,
            self.lifetime_seconds,
            algorithm=self.algorithm,
        )

    async def _decode_user(
        self,
        token: str | None,
        user_manager: BaseUserManager[User, uuid.UUID],
    ) -> tuple[User, dict[str, Any]] | None:
        """Decode a JWT and look up its user, without checking the MFA claim."""
        if token is None:
            return None

        try:
            data = decode_jwt(
                token,
                self.decode_key,
                self.token_audience,
                algorithms=[self.algorithm],
            )
            user_id = data.get("sub")
            if user_id is None:
                return None
        except jwt.PyJWTError:
            return None

        try:
            parsed_id = user_manager.parse_id(user_id)
            user = await user_manager.get(parsed_id)
        except (UserNotExists, InvalidID):
            return None

        return user, data

    async def read_token(
        self,
        token: str | None,
        user_manager: BaseUserManager[User, uuid.UUID],
    ) -> User | None:
        """Decode a JWT, rejecting MFA-skipping tokens for MFA-enabled users."""
        decoded = await self._decode_user(token, user_manager)
        if decoded is None:
            return None
        user, data = decoded

        # Block tokens that bypassed MFA for users who have a second factor on.
        if user_requires_mfa(user) and not data.get(MFA_AUTHENTICATED_CLAIM, False):
            logger.warning(
                "Rejecting non-MFA session token for MFA-enabled user {}",
                user.id,
            )
            return None

        return user

    async def read_token_ignoring_mfa(
        self,
        token: str | None,
        user_manager: BaseUserManager[User, uuid.UUID],
    ) -> User | None:
        """Decode a JWT and return its user even without a satisfied MFA claim.

        Used only to identify who just completed an OAuth login (which mints a
        token via ``write_token(user)`` with no MFA claim, see the class
        docstring) so the same challenge-token flow ``mfa_login`` uses can be
        issued for them. Never treat the result as an authenticated session —
        callers must still verify a second factor before granting one.
        """
        decoded = await self._decode_user(token, user_manager)
        return decoded[0] if decoded is not None else None


def get_jwt_strategy() -> MFAAwareJWTStrategy:
    """Get the MFA-aware JWT strategy instance."""
    return MFAAwareJWTStrategy(secret=settings.users_secret, lifetime_seconds=43200)


# Authentication setup
bearer_transport = BearerTransport(tokenUrl="auth/jwt/login")
auth_jwt = AuthenticationBackend(
    name="jwt",
    transport=bearer_transport,
    get_strategy=get_jwt_strategy,
)

cookie_transport = CookieTransport()
auth_cookie = AuthenticationBackend(
    name="cookie",
    transport=cookie_transport,
    get_strategy=get_jwt_strategy,
)

backends = [
    auth_cookie,
    auth_jwt,
]

api_users = FastAPIUsers[User, uuid.UUID](get_user_manager, backends)
current_active_user = api_users.current_user(active=True)
current_active_superuser = api_users.current_user(active=True, superuser=True)
optional_current_user = api_users.current_user(active=True, optional=True)


async def current_admin_user(
    user: User = Depends(current_active_user),
) -> User:
    """Require an authenticated user with administrator privileges."""
    if not is_admin_user(user):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Admin access required",
        )
    return user
