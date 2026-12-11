"""Verify Supabase Auth access tokens without supabase-py.

Verification order:
1. Asymmetric JWTs (ES256 / RS256 / EdDSA): verified locally via Supabase JWKS
   at ``{SUPABASE_URL}/auth/v1/.well-known/jwks.json`` (cached).
2. Symmetric JWTs (HS256) when ``SUPABASE_JWT_SECRET`` is set: verified locally.
3. Fallback (HS256 without ``SUPABASE_JWT_SECRET``): calls ``GET {SUPABASE_URL}/auth/v1/user``
   using ``SUPABASE_ANON_KEY`` (or ``SUPABASE_PUBLISHABLE_KEY``).
"""

from __future__ import annotations

import os
from functools import lru_cache
from uuid import UUID

import httpx
import jwt
from jwt import InvalidTokenError, PyJWKClient


class AuthVerificationError(Exception):
    """Raised when a bearer token cannot be verified as a valid Supabase user."""


def _supabase_url() -> str:
    url = os.getenv("SUPABASE_URL", "").strip().rstrip("/")
    if not url:
        raise AuthVerificationError("SUPABASE_URL is not configured")
    return url


@lru_cache(maxsize=4)
def _jwks_client(jwks_url: str) -> PyJWKClient:
    return PyJWKClient(jwks_url, cache_keys=True, lifespan=300)


def verified_supabase_user(token: str) -> tuple[UUID, str | None]:
    supabase_url = _supabase_url()
    apikey = (
        os.getenv("SUPABASE_ANON_KEY")
        or os.getenv("SUPABASE_PUBLISHABLE_KEY")
        or os.getenv("SUPABASE_SERVICE_KEY")
        or ""
    ).strip()
    if not apikey:
        raise AuthVerificationError(
            "SUPABASE_JWT_SECRET or SUPABASE_ANON_KEY is required to verify HS256 tokens"
        )
    try:
        response = httpx.get(
            f"{supabase_url}/auth/v1/user",
            headers={"apikey": apikey, "Authorization": f"Bearer {token}"},
            timeout=5.0,
        )
    except httpx.HTTPError as exc:
        raise AuthVerificationError("Supabase Auth verification request failed") from exc
    if response.status_code != 200:
        raise AuthVerificationError("Invalid authentication token")
    try:
        user = response.json()
        user_id = UUID(str(user["id"]))
        email = user.get("email") if user.get("email_confirmed_at") and not user.get("is_anonymous") else None
        return user_id, email.strip().lower() if isinstance(email, str) else None
    except (ValueError, KeyError, TypeError) as exc:
        raise AuthVerificationError("Invalid user id in auth response") from exc


def verify_supabase_token(token: str) -> UUID:
    """Validate a Supabase Auth JWT and return the user's UUID."""
    if not token or not token.isascii():
        raise AuthVerificationError("Invalid authentication token")

    supabase_url = _supabase_url()
    issuer = f"{supabase_url}/auth/v1"

    try:
        header = jwt.get_unverified_header(token)
    except InvalidTokenError as exc:
        raise AuthVerificationError("Malformed JWT header") from exc

    alg = header.get("alg", "")
    if alg in ("ES256", "RS256", "EdDSA"):
        try:
            signing_key = _jwks_client(f"{issuer}/.well-known/jwks.json").get_signing_key_from_jwt(
                token
            )
            claims = jwt.decode(
                token,
                signing_key.key,
                algorithms=[alg],
                audience="authenticated",
                issuer=issuer,
            )
        except Exception as exc:
            raise AuthVerificationError("Invalid authentication token") from exc
    elif alg == "HS256":
        secret = os.getenv("SUPABASE_JWT_SECRET", "").strip()
        if not secret:
            return verified_supabase_user(token)[0]
        try:
            claims = jwt.decode(
                token,
                secret,
                algorithms=["HS256"],
                audience="authenticated",
                issuer=issuer,
            )
        except InvalidTokenError as exc:
            raise AuthVerificationError("Invalid authentication token") from exc
    else:
        raise AuthVerificationError(f"Unsupported JWT algorithm: {alg}")

    sub = claims.get("sub")
    if not sub:
        raise AuthVerificationError("Token missing subject claim")
    try:
        return UUID(str(sub))
    except ValueError as exc:
        raise AuthVerificationError("Invalid subject UUID") from exc
