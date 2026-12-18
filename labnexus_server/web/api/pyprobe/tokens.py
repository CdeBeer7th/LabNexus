"""Minting and recognising pyProbe session JWTs.

Kept apart from ``views.py`` so ``middleware/reverify.py`` can recognise a
pyProbe session without importing the API package (which would close an import
cycle through the router).
"""

import jwt
from fastapi import Request
from fastapi_users.jwt import decode_jwt, generate_jwt

from labnexus_server.db.models.users import (
    MFA_AUTHENTICATED_CLAIM,
    User,
    get_jwt_strategy,
)

# Marks a session that was obtained by exchanging a pyProbe access token rather
# than by an interactive browser login.
PYPROBE_CLAIM = "pyprobe"


def mint_pyprobe_session_token(user: User, lifetime_seconds: int) -> str:
    """Mint a bearer JWT for a pyProbe client.

    ``mfa_authenticated`` is set because the access token *is* the second
    factor here: it was minted from an already-MFA-satisfied browser session,
    is stored only as an HMAC, and expires on a schedule the user chose. Without
    the claim ``MFAAwareJWTStrategy.read_token`` would reject every request from
    an MFA-enabled user's bench client, which is precisely who needs this path.
    """
    strategy = get_jwt_strategy()
    data = {
        "sub": str(user.id),
        "aud": strategy.token_audience,
        MFA_AUTHENTICATED_CLAIM: True,
        PYPROBE_CLAIM: True,
    }
    return generate_jwt(
        data,
        strategy.encode_key,
        lifetime_seconds,
        algorithm=strategy.algorithm,
    )


def request_has_pyprobe_session(request: Request) -> bool:
    """Return True when this request carries a valid pyProbe session JWT.

    The signature is verified rather than merely decoded: the claim only waives
    CAPTCHA re-verification, but a forgeable one would hand that waiver to
    anyone who could guess the header.
    """
    header = request.headers.get("Authorization", "")
    scheme, _, token = header.partition(" ")
    if scheme.lower() != "bearer" or not token:
        return False

    strategy = get_jwt_strategy()
    try:
        data = decode_jwt(
            token,
            strategy.decode_key,
            strategy.token_audience,
            algorithms=[strategy.algorithm],
        )
    except jwt.PyJWTError:
        return False

    return bool(data.get(PYPROBE_CLAIM))
