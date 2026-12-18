"""ASGI middleware that enforces CapJS CAPTCHA verification on login/register."""

import json
import re
from urllib.parse import parse_qs

import httpx
from loguru import logger
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from labnexus_server.settings import settings

# NOTE: "/auth/user/email/verify" is intentionally NOT protected.
# Cap tokens are single-use (the standalone server invalidates them on the
# first /siteverify call, with no keepToken bypass), and the default Cap widget
# produces one token per user interaction. The signup flow makes two sequential
# requests — the pre-flight email check followed by /auth/register — so a single
# solved token can only protect one of them. We reserve it for /auth/register,
# the request that actually creates the account and triggers verification email.
PROTECTED_PATHS: set[str] = {
    "/auth/cookie/login",
    "/auth/jwt/login",
    "/auth/login",
    "/auth/register",
    "/auth/forgot-password",
    # Emails the MFA-challenge OTP code to the account behind a still-valid
    # challenge token (issued only after a correct password) — this is the
    # login flow's one remaining "email a code" moment, covering both the
    # initial send and any resend, the same abuse surface as
    # /auth/forgot-password above.
    "/auth/mfa/email-otp/send",
    # fastapi-users' built-in verify router — emails a fresh verification
    # link to any (registered, unverified) address on request, the same
    # spam/abuse surface as /auth/forgot-password above. Called both right
    # after signup and from the login page's "resend verification" action
    # for an existing-but-unverified account.
    "/auth/request-verify-token",
}


async def verify_cap_token(token: str) -> bool:
    """Call the Cap siteverify endpoint to validate a CAPTCHA token."""
    url = f"{settings.cap_api_url}/{settings.cap_site_key}/siteverify"
    payload = {"secret": settings.cap_secret_key, "response": token}
    try:
        async with httpx.AsyncClient() as client:
            resp = await client.post(url, json=payload, timeout=5.0)
            data = resp.json()
            logger.debug(
                "Cap siteverify response (status={}): {}",
                resp.status_code,
                data,
            )
            if resp.status_code == 200:
                return data.get("success", False)
    except Exception as exc:
        logger.error("Cap siteverify request failed: {}", exc)
    return False


def _extract_cap_token(body: bytes, content_type: str) -> tuple[str | None, bytes]:
    """Extract cap_token from the request body and return (token, cleaned_body).

    For JSON bodies the cap_token key is stripped so fastapi-users Pydantic
    models don't reject the unknown field.  For form-data the extra field is
    harmless so the body is returned unchanged.
    """
    ct = content_type.lower()

    if "application/json" in ct:
        try:
            data = json.loads(body)
            token = data.pop("cap_token", None)
            return token, json.dumps(data).encode()
        except (json.JSONDecodeError, TypeError):
            return None, body

    if "application/x-www-form-urlencoded" in ct:
        try:
            parsed = parse_qs(body.decode(), keep_blank_values=True)
            tokens = parsed.get("cap_token", [])
            return tokens[0] if tokens else None, body
        except Exception:
            return None, body

    if "multipart/form-data" in ct:
        try:
            # Extract boundary from content-type header
            m = re.search(r"boundary=([^\s;]+)", ct)
            if not m:
                return None, body
            boundary = m.group(1).encode()
            parts = body.split(b"--" + boundary)
            for part in parts:
                # Look for the cap_token field by its Content-Disposition name
                if b'name="cap_token"' in part:
                    # Value follows the blank line after headers
                    _, _, value = part.partition(b"\r\n\r\n")
                    token = value.rstrip(b"\r\n-").decode()
                    if token:
                        return token, body
        except Exception:
            return None, body

    return None, body


class CaptchaASGIMiddleware:
    """Pure ASGI middleware — reads the body once, verifies, then replays."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if not settings.cap_enabled:
            return await self.app(scope, receive, send)

        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        method = scope.get("method", "")
        path = scope.get("path", "")

        if method != "POST" or path not in PROTECTED_PATHS:
            return await self.app(scope, receive, send)

        # Collect the full request body
        body = b""
        while True:
            message: Message = await receive()
            body += message.get("body", b"")
            if not message.get("more_body", False):
                break

        # Extract content-type from headers
        headers = dict(scope.get("headers", []))
        content_type = (headers.get(b"content-type", b"")).decode()

        cap_token, cleaned_body = _extract_cap_token(body, content_type)

        if not cap_token:
            await self._send_json(
                send,
                422,
                {"detail": "CAPTCHA token is required."},
            )
            return None

        verified = await verify_cap_token(cap_token)
        if not verified:
            await self._send_json(
                send,
                403,
                {"detail": "CAPTCHA verification failed."},
            )
            return None

        # Update content-length header to match cleaned body
        new_headers: list[tuple[bytes, bytes]] = []
        for key, value in scope.get("headers", []):
            if key == b"content-length":
                new_headers.append((key, str(len(cleaned_body)).encode()))
            else:
                new_headers.append((key, value))
        scope["headers"] = new_headers

        # Replay the (possibly cleaned) body to the downstream app
        body_sent = False

        async def replay_receive() -> Message:
            nonlocal body_sent
            if not body_sent:
                body_sent = True
                return {
                    "type": "http.request",
                    "body": cleaned_body,
                    "more_body": False,
                }
            # After the body has been sent, wait for disconnect
            return await receive()

        await self.app(scope, replay_receive, send)
        return None

    @staticmethod
    async def _send_json(send: Send, status: int, data: dict) -> None:
        body = json.dumps(data).encode()
        await send(
            {
                "type": "http.response.start",
                "status": status,
                "headers": [
                    (b"content-type", b"application/json"),
                    (b"content-length", str(len(body)).encode()),
                ],
            },
        )
        await send({"type": "http.response.body", "body": body})
