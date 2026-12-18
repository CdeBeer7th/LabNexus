"""Unit tests for mfa_service — pure functions, no DB."""

import time
import uuid

import jwt
import pyotp
import pytest

from labnexus_server.settings import settings
from labnexus_server.web.api.users.mfa_service import (
    _CHALLENGE_AUD,
    create_challenge_token,
    create_totp_setup_token,
    decode_challenge_token,
    decode_totp_setup_token,
    generate_backup_codes,
    generate_totp_secret,
    verify_backup_code,
    verify_totp_code,
)


def test_challenge_token_round_trip() -> None:
    user_id = uuid.uuid4()
    token = create_challenge_token(user_id)
    assert isinstance(token, str)
    decoded_id = decode_challenge_token(token)
    assert decoded_id == user_id


def test_challenge_token_expired_raises() -> None:
    user_id = uuid.uuid4()
    # Create a token with zero lifetime
    payload = {
        "sub": str(user_id),
        "aud": _CHALLENGE_AUD,
        "purpose": "mfa_challenge",
        "exp": int(time.time()) - 1,
    }
    expired_token = jwt.encode(payload, settings.users_secret, algorithm="HS256")
    with pytest.raises(jwt.ExpiredSignatureError):
        decode_challenge_token(expired_token)


def test_challenge_token_wrong_audience_raises() -> None:
    user_id = uuid.uuid4()
    payload = {
        "sub": str(user_id),
        "aud": "wrong:audience",
        "exp": int(time.time()) + 300,
    }
    bad_token = jwt.encode(payload, settings.users_secret, algorithm="HS256")
    with pytest.raises(jwt.InvalidAudienceError):
        decode_challenge_token(bad_token)


def test_totp_setup_token_round_trip() -> None:
    user_id = uuid.uuid4()
    secret = generate_totp_secret()
    token = create_totp_setup_token(user_id, secret)
    decoded_id, decoded_secret = decode_totp_setup_token(token)
    assert decoded_id == user_id
    assert decoded_secret == secret


def test_verify_totp_code_valid() -> None:
    secret = generate_totp_secret()
    current_code = pyotp.TOTP(secret).now()
    assert verify_totp_code(secret, current_code) is True


def test_verify_totp_code_invalid() -> None:
    secret = generate_totp_secret()
    assert verify_totp_code(secret, "000000") is False


def test_generate_backup_codes_count_and_format() -> None:
    plaintext, hashed = generate_backup_codes()
    assert len(plaintext) == 8
    assert len(hashed) == 8
    for code in plaintext:
        assert len(code) == 16
        assert code.isalnum()
    for h in hashed:
        assert len(h) == 64  # SHA-256 hex


def test_verify_backup_code_valid_consumes() -> None:
    plaintext, hashed = generate_backup_codes()
    code = plaintext[0]
    valid, remaining = verify_backup_code(code, hashed)
    assert valid is True
    assert len(remaining) == 7
    # Using same code again should fail
    valid2, _ = verify_backup_code(code, remaining)
    assert valid2 is False


def test_verify_backup_code_invalid() -> None:
    _, hashed = generate_backup_codes()
    valid, same = verify_backup_code("NOTAVALIDCODE1234", hashed)
    assert valid is False
    assert same == hashed
