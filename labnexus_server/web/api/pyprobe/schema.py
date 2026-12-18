"""Request/response models for the pyProbe token API."""

from pydantic import BaseModel, EmailStr, Field

from labnexus_server.db.dao.pyprobe_token_dao import (
    MAX_TOKEN_TTL_DAYS,
    MIN_TOKEN_TTL_DAYS,
)


class PyProbeTokenCreate(BaseModel):
    """Payload for minting a new pyProbe access token."""

    name: str = Field(min_length=1, max_length=100)
    expires_in_days: int = Field(
        default=90,
        ge=MIN_TOKEN_TTL_DAYS,
        le=MAX_TOKEN_TTL_DAYS,
    )


class PyProbeTokenRead(BaseModel):
    """A token as shown in the settings list — never includes the secret."""

    id: str
    name: str
    token_prefix: str
    created_at: str
    expires_at: str
    last_used_at: str | None = None
    expired: bool


class PyProbeTokenCreated(PyProbeTokenRead):
    """Creation response, carrying the raw token exactly once."""

    token: str


class PyProbeAuthRequest(BaseModel):
    """Credentials pyProbe presents to open a session."""

    email: EmailStr
    token: str


class PyProbeAuthResponse(BaseModel):
    """A short-lived bearer session for the authenticated bench client."""

    access_token: str
    token_type: str = "bearer"  # noqa: S105 — the OAuth2 scheme name
    expires_in: int
    user_id: str
    email: str
    display_name: str | None = None
    default_workspace_id: str
    default_workspace_name: str
