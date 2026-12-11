import hashlib
import hmac
import os
import re
from dataclasses import dataclass
from typing import Annotated, Literal
from uuid import UUID

from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from psycopg import Connection

from db import get_db
from supabase_auth import AuthVerificationError, verify_supabase_token

from .config import configured_owner_id

Scope = Literal[
    "ingest:write", "catalog:read", "annotations:write", "edits:write", "media:presign"
]
INTERNAL_MCP_SCOPES: frozenset[str] = frozenset(
    {"catalog:read", "annotations:write", "edits:write", "media:presign"}
)
TOKEN_PREFIX = "dm_"
_bearer = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class Principal:
    owner_id: UUID
    scopes: frozenset[str] | None = None

    def permits(self, scope: Scope) -> bool:
        return self.scopes is None or scope in self.scopes


CatalogDB = Annotated[Connection, Depends(get_db)]
BearerCredentials = Annotated[HTTPAuthorizationCredentials | None, Depends(_bearer)]


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def unauthorized() -> HTTPException:
    return HTTPException(
        401, "Invalid authentication token", headers={"WWW-Authenticate": "Bearer"}
    )


def configured_mcp_service_secret() -> str | None:
    return os.getenv("MEDIA_MCP_SERVICE_SECRET", "").strip() or None


def _matches_mcp_secret(token: str, secret: str | None) -> bool:
    return (
        secret is not None
        and secret.isascii()
        and token.isascii()
        and hmac.compare_digest(token.encode("ascii"), secret.encode("ascii"))
    )


def authenticate_internal_mcp(credentials: BearerCredentials) -> Principal:
    secret = configured_mcp_service_secret()
    if secret is None:
        raise HTTPException(503, "Internal MCP is not configured")
    if credentials is None or not _matches_mcp_secret(credentials.credentials, secret):
        raise unauthorized()
    owner_id = configured_owner_id()
    if owner_id is None:
        raise HTTPException(503, "Internal MCP is not configured")
    return Principal(owner_id, INTERNAL_MCP_SCOPES)


InternalMcpAuthenticated = Annotated[Principal, Depends(authenticate_internal_mcp)]


def public_token(credentials: BearerCredentials) -> str:
    if credentials is None:
        raise unauthorized()
    token = credentials.credentials
    if not token.isascii() or _matches_mcp_secret(token, configured_mcp_service_secret()):
        raise unauthorized()
    return token


def authenticate(token: Annotated[str, Depends(public_token)], db: CatalogDB) -> Principal:
    if token.startswith(TOKEN_PREFIX):
        if not re.fullmatch(r"dm_[a-zA-Z0-9_-]{43}", token):
            raise unauthorized()
        row = db.execute(
            "SELECT owner_id, scopes FROM media_api_tokens WHERE token_hash = %s LIMIT 1",
            (token_hash(token),),
        ).fetchone()
        if row is None:
            raise unauthorized()
        owner_id = row["owner_id"]
        if not isinstance(owner_id, UUID):
            owner_id = UUID(str(owner_id))
        return Principal(owner_id, frozenset(row["scopes"]))

    try:
        owner_id = verify_supabase_token(token)
    except AuthVerificationError:
        raise unauthorized() from None
    if owner_id != configured_owner_id():
        raise HTTPException(403, "Forbidden")
    return Principal(owner_id)


Authenticated = Annotated[Principal, Depends(authenticate)]


def owner_only(principal: Authenticated) -> Principal:
    if principal.scopes is not None:
        raise HTTPException(403, "Owner sign-in required")
    return principal


Owner = Annotated[Principal, Depends(owner_only)]


def require_scope(scope: Scope):
    def dependency(principal: Authenticated) -> Principal:
        if not principal.permits(scope):
            raise HTTPException(403, "Token scope is insufficient")
        return principal

    return dependency
