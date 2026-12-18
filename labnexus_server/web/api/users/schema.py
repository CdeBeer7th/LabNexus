import uuid
from typing import Literal

from pydantic import BaseModel, Field

from labnexus_server.db.models.users import UserRead


class VerifyUserDTO(BaseModel):
    email: str


class AdminSetPasswordDTO(BaseModel):
    password: str = Field(min_length=8)


class WorkspaceTransferDTO(BaseModel):
    workspace_id: uuid.UUID
    new_owner_id: uuid.UUID


class AdminUserRead(UserRead):
    """User record enriched with last-known session metadata when available."""

    last_ip: str | None = None
    last_location: str | None = None
    last_seen_at: str | None = None
    # True for the built-in anonymous attribution account, which the admin UI
    # badges and refuses to promote. Derived from the configured system email
    # rather than a stored field, so it can never be self-assigned.
    is_system: bool = False


class AdminSettingsRead(BaseModel):
    """Administrator-controlled runtime settings."""

    anonymous_access_enabled: bool
    updated_at: str | None = None


class AdminSettingsUpdate(BaseModel):
    """Patch payload for runtime settings."""

    anonymous_access_enabled: bool


class UserSessionRecordRead(BaseModel):
    """Historical session fingerprint for a user."""

    id: str
    client_ip: str
    country_code: str | None = None
    country_name: str | None = None
    city: str | None = None
    region: str | None = None
    user_agent: str | None = None
    location: str | None = None
    first_seen_at: str
    last_seen_at: str


class AdminWorkspaceSummary(BaseModel):
    id: str
    name: str | None
    file_count: int
    last_updated: str | None
    owner_id: str


class PublicApiInfo(BaseModel):
    anonymous_enabled: bool
    public_endpoints: list[str]


class AnonymousAccessRequestRead(BaseModel):
    id: str
    client_ip: str
    country_code: str | None = None
    country_name: str | None = None
    city: str | None = None
    region: str | None = None
    user_agent: str | None = None
    status: str
    created_at: str
    reviewed_at: str | None = None
    expires_at: str | None = None
    location: str


class AnonymousAccessRequestResponse(BaseModel):
    request_id: str
    status: str
    message: str


class AnonymousAccessStatusResponse(BaseModel):
    request_id: str
    status: str
    access_token: str | None = None
    expires_at: str | None = None


class AnonymousAccessDecisionResponse(BaseModel):
    request: AnonymousAccessRequestRead


class AnonymousAccessActivateResponse(BaseModel):
    request_id: str
    access_token: str
    expires_at: str | None = None


# ---------------------------------------------------------------------------
# MFA — login / challenge flow
# ---------------------------------------------------------------------------


class PasswordLoginRequest(BaseModel):
    email: str
    password: str
    cap_token: str | None = None


class MFAChallengeResponse(BaseModel):
    mfa_required: Literal[True] = True
    challenge_token: str
    methods: list[str]


class MFAChallengeVerifyRequest(BaseModel):
    challenge_token: str
    code: str
    method: str  # "totp" | "email_otp" | "backup"


class SendMfaEmailOTPRequest(BaseModel):
    challenge_token: str
    cap_token: str | None = None


class OAuthMFACheckResponse(BaseModel):
    mfa_required: bool
    challenge_token: str | None = None
    methods: list[str] = []
    email: str | None = None


# ---------------------------------------------------------------------------
# Forgot / reset password (unauthenticated, token-driven)
# ---------------------------------------------------------------------------


class ResetPasswordCheckRequest(BaseModel):
    token: str


class ResetPasswordCheckResponse(BaseModel):
    mfa_required: bool
    methods: list[str]


class ResetPasswordRequest(BaseModel):
    token: str
    password: str
    # Present only when the account has TOTP/email-OTP enabled — checked
    # against ResetPasswordCheckResponse.methods; "totp" | "email_otp" | "backup".
    method: str | None = None
    code: str | None = None


# ---------------------------------------------------------------------------
# MFA — settings management (authenticated)
# ---------------------------------------------------------------------------


class MFAStatusResponse(BaseModel):
    totp_enabled: bool
    email_otp_enabled: bool
    totp_backup_codes_remaining: int


class OTPCodeRequest(BaseModel):
    code: str
    current_password: str


class TOTPSetupInitResponse(BaseModel):
    qr_code_url: str
    secret: str
    challenge_id: str


class TOTPSetupConfirmRequest(BaseModel):
    challenge_id: str
    totp_code: str
    email_code: str
    current_password: str


class TOTPSetupConfirmResponse(BaseModel):
    backup_codes: list[str]
