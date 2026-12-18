"""Apple Sign In OAuth2 client for httpx_oauth / fastapi-users."""

import time
from typing import Any

import jwt
from httpx_oauth.exceptions import GetIdEmailError
from httpx_oauth.oauth2 import BaseOAuth2, OAuth2Token

_AUTHORIZE = "https://appleid.apple.com/auth/authorize"
_TOKEN = "https://appleid.apple.com/auth/token"  # noqa: S105
_REVOKE = "https://appleid.apple.com/auth/revoke"


def _generate_client_secret(
    team_id: str,
    key_id: str,
    client_id: str,
    private_key: str,
    lifetime: int = 15_777_000,
) -> str:
    now = int(time.time())
    payload = {
        "iss": team_id,
        "iat": now,
        "exp": now + lifetime,
        "aud": "https://appleid.apple.com",
        "sub": client_id,
    }
    return jwt.encode(
        payload,
        private_key,
        algorithm="ES256",
        headers={"kid": key_id},
    )


class AppleOAuth2(BaseOAuth2):
    """Apple Sign In via httpx_oauth BaseOAuth2."""

    def __init__(
        self,
        client_id: str,
        team_id: str,
        key_id: str,
        private_key: str,
    ) -> None:
        client_secret = _generate_client_secret(
            team_id,
            key_id,
            client_id,
            private_key,
        )
        super().__init__(
            client_id,
            client_secret,
            _AUTHORIZE,
            _TOKEN,
            revoke_token_endpoint=_REVOKE,
            name="apple",
            base_scopes=["openid", "email", "name"],
            token_endpoint_auth_method="client_secret_post",  # noqa: S106
        )
        self._id_token_cache: dict[str, dict[str, Any]] = {}

    async def get_access_token(
        self,
        code: str,
        redirect_uri: str,
        code_verifier: str | None = None,
    ) -> OAuth2Token:
        """Exchange auth code and cache the id_token claims."""
        token = await super().get_access_token(
            code,
            redirect_uri,
            code_verifier,
        )
        id_token_raw = token.get("id_token")
        if id_token_raw:
            claims = jwt.decode(
                id_token_raw,
                options={"verify_signature": False, "verify_aud": False},
            )
            self._id_token_cache[token["access_token"]] = claims
        return token

    async def get_id_email(self, token: str) -> tuple[str, str | None]:
        """Extract user id and email from the cached id_token."""
        claims = self._id_token_cache.pop(token, None)
        if claims:
            return str(claims["sub"]), claims.get("email")
        raise GetIdEmailError("No cached id_token for access token")
