import re
import secrets
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Request
from pydantic import Field, field_validator, model_validator

from supabase_auth import AuthVerificationError, verified_supabase_user

from .auth import TOKEN_PREFIX, BearerCredentials, CatalogDB, Owner, public_token, unauthorized
from .config import configured_owner_id
from .router import GET_TTL, Input, PrivateRoute, _store

router = APIRouter(route_class=PrivateRoute)


class Sharing(Input):
    mode: Literal["private", "link", "public"]
    emails: list[str] = Field(max_length=100)
    rotate: bool = False

    @field_validator("emails")
    @classmethod
    def normalize_emails(cls, values: list[str]) -> list[str]:
        emails = list(dict.fromkeys(value.strip().lower() for value in values))
        for email in emails:
            local, _, domain = email.partition("@")
            if (
                len(email) > 254 or len(local) > 64
                or not re.fullmatch(r"[a-z0-9_+%-]+(?:\.[a-z0-9_+%-]+)*", local)
                or "." not in domain
                or not all(re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", part) for part in domain.split("."))
            ):
                raise ValueError("Invalid email address")
        return emails

    @model_validator(mode="after")
    def check_mode(self):
        if self.mode != "private" and self.emails:
            raise ValueError("Invitations require private access")
        if self.rotate and self.mode != "link":
            raise ValueError("Only link access supports rotation")
        return self


class ViewRequest(Input):
    token: str | None = Field(default=None, max_length=128)


def _settings(db, key):
    return db.execute(
        "SELECT mode, emails, token FROM media_edit_sharing WHERE owner_id = %s AND edit_id = %s",
        key,
    ).fetchone() or {"mode": "private", "emails": [], "token": None}


@router.get("/edits/{edit_id}/sharing")
def get_sharing(edit_id: UUID, principal: Owner, db: CatalogDB):
    key = (str(principal.owner_id), str(edit_id))
    if not db.execute("SELECT id FROM media_edits WHERE owner_id = %s AND id = %s", key).fetchone():
        raise HTTPException(404, "Media edit not found")
    return _settings(db, key)


@router.put("/edits/{edit_id}/sharing")
def update_sharing(edit_id: UUID, data: Sharing, principal: Owner, db: CatalogDB):
    key = (str(principal.owner_id), str(edit_id))
    with db.transaction():
        edit = db.execute(
            "SELECT status, output_storage_key FROM media_edits WHERE owner_id = %s AND id = %s FOR UPDATE",
            key,
        ).fetchone()
        if not edit:
            raise HTTPException(404, "Media edit not found")
        previous = _settings(db, key)
        if edit["status"] != "ready" or not edit["output_storage_key"]:
            if data.mode != "private" or set(data.emails).difference(previous["emails"]):
                raise HTTPException(409, "Wait until the edit is ready before sharing")
        token = None
        if data.mode == "link":
            token = previous["token"] if previous["token"] and not data.rotate else secrets.token_urlsafe(32)
        db.execute("DELETE FROM media_edit_sharing WHERE owner_id = %s AND edit_id = %s", key)
        if data.mode != "private" or data.emails:
            db.execute(
                "INSERT INTO media_edit_sharing (owner_id, edit_id, mode, emails, token) VALUES (%s, %s, %s, %s, %s)",
                (*key, data.mode, data.emails, token),
            )
        return {"mode": data.mode, "emails": data.emails, "token": token}


@router.get("/shared/edits")
def public_edits(db: CatalogDB):
    owner_id = configured_owner_id()
    if owner_id is None:
        return {"edits": []}
    return {"edits": db.execute(
        """
        SELECT e.id, e.title, e.duration_ms
        FROM media_edits e JOIN media_edit_sharing s ON s.owner_id = e.owner_id AND s.edit_id = e.id
        WHERE e.owner_id = %s AND s.mode = 'public' AND e.status = 'ready' AND e.output_storage_key IS NOT NULL
        ORDER BY e.created_at DESC, e.id DESC
        """,
        (str(owner_id),),
    ).fetchall()}


@router.post("/shared/edits/{edit_id}")
def view_edit(edit_id: UUID, data: ViewRequest, request: Request, credentials: BearerCredentials, db: CatalogDB):
    owner_id = configured_owner_id()
    if owner_id is None:
        raise HTTPException(503, "Media is not configured")
    key = (str(owner_id), str(edit_id))
    sharing = _settings(db, key)
    allowed = sharing["mode"] == "public" or (
        sharing["mode"] == "link" and data.token and data.token.isascii()
        and secrets.compare_digest(sharing["token"], data.token)
    )
    if not allowed:
        token = public_token(credentials)
        if token.startswith(TOKEN_PREFIX):
            raise unauthorized()
        try:
            user_id, email = verified_supabase_user(token)
        except AuthVerificationError:
            raise unauthorized() from None
        if user_id != owner_id and not (sharing["mode"] == "private" and email in sharing["emails"]):
            raise HTTPException(403, "Access denied")
    edit = db.execute(
        """
        SELECT id, title, duration_ms, output_storage_key FROM media_edits
        WHERE owner_id = %s AND id = %s AND status = 'ready'
        """,
        key,
    ).fetchone()
    if not edit or not edit["output_storage_key"]:
        raise HTTPException(403 if credentials else 401, "Access denied")
    url = _store(request).presign_get(edit["output_storage_key"], expires_in=GET_TTL)
    return {"id": edit["id"], "title": edit["title"], "duration_ms": edit["duration_ms"],
            "output_url": url, "expires_in": GET_TTL}
