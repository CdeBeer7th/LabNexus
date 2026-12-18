"""Pydantic schemas for CAPTCHA endpoints."""

from pydantic import BaseModel


class ReverifyRequest(BaseModel):
    """Request body for the re-verification endpoint."""

    cap_token: str
