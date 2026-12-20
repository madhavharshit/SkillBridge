"""Local accounts, single-use invitations and revocable organization sessions."""
import hashlib
import os
import secrets
import threading
import time
from collections import deque
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field, SecretStr
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from .db import get_db
from .config import PRODUCTION
from .models import Invite, LoginSession, Member, Organization, ReviewEvent

router = APIRouter(prefix="/api")
COOKIE = "skillbridge_session"
TTL = 8 * 3600
Role = Literal["admin", "expert", "trainee"]


class Credentials(BaseModel):
    organization: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{1,47}$")
    username: str = Field(pattern=r"^[a-z0-9][a-z0-9._-]{1,59}$")
    password: SecretStr = Field(min_length=12, max_length=256)


class Registration(Credentials):
    name: str = Field(default="", max_length=100)
    invite: SecretStr | None = None


class Invitation(BaseModel):
    username: str = Field(pattern=r"^[a-z0-9][a-z0-9._-]{1,59}$")
    role: Role = "trainee"


class MemberChange(BaseModel):
    role: Role
    active: bool


class Rename(BaseModel):
    name: str = Field(min_length=1, max_length=100)


class PasswordChange(BaseModel):
    current: SecretStr = Field(max_length=256)
    password: SecretStr = Field(min_length=12, max_length=256)


def digest(token):
    return hashlib.sha256(token.encode()).hexdigest()


def password_hash(password, salt=None):
    salt = salt or secrets.token_hex(16)
    key = hashlib.scrypt(password.encode(), salt=bytes.fromhex(salt), n=2**15, r=8, p=3, maxmem=64*1024*1024)
    return f"scrypt1:{salt}:{key.hex()}"


def matches(member, password):
    salt = member.password_hash.split(":")[1] if member else None
    candidate = password_hash(password, salt)
    return bool(member and secrets.compare_digest(member.password_hash, candidate))


# Bounded single-process throttling for the local deployment.
_attempts = deque(maxlen=4096)
_lock = threading.Lock()


def throttle(request, username):
    now = time.monotonic()
    client = request.client.host if request.client else ""
    if PRODUCTION:
        # The only published listener overwrites this header from its TCP peer.
        client = request.headers.get("x-real-ip", client)
    with _lock:
        while _attempts and now - _attempts[0][0] > 60:
            _attempts.popleft()
        if sum(ip == client and name == username for _, ip, name in _attempts) >= 10 or sum(
                ip == client for _, ip, _ in _attempts) >= 100:
            raise HTTPException(429, "Too many attempts. Wait one minute and try again.")
        _attempts.append((now, client, username))


def identity(db, user):
    org = db.get(Organization, user.org_id)
    return dict(id=user.id, username=user.username, role=user.role,
                organization=org.slug, name=org.name)


def issue(request, response, db, user):
    token = secrets.token_urlsafe(32)
    now = int(time.time())
    db.query(LoginSession).filter(LoginSession.expires <= now).delete()
    db.add(LoginSession(digest=digest(token), member_id=user.id, expires=now + TTL))
    result = identity(db, user)
    db.commit()
    if request.headers.get("X-SkillBridge") == "mobile":
        result["token"] = token
    else:
        response.set_cookie(COOKIE, token, httponly=True, samesite="strict", max_age=TTL,
                            secure=request.url.scheme == "https" or os.getenv("COOKIE_SECURE") == "1",
                            path="/api")
    return result


def signed_in(request: Request, db: Session = Depends(get_db)):
    auth = request.headers.get("authorization", "")
    token = auth[7:] if auth.startswith("Bearer ") else request.cookies.get(COOKIE)
    session = db.get(LoginSession, digest(token)) if token else None
    user = db.get(Member, session.member_id) if session and session.expires > time.time() else None
    if not user or not user.active:
        raise HTTPException(401, "Please sign in again.")
    if request.headers.get("X-Member", str(user.id)) != str(user.id):
        raise HTTPException(401, "Account changed. Please reopen the workspace.")
    db.info.update(org_id=user.org_id, member=user, session=session)
    return db


def staff(db: Session = Depends(signed_in)):
    if db.info["member"].role not in ("admin", "expert"):
        raise HTTPException(403, "Expert or administrator access required.")
    return db


def admin(db: Session = Depends(staff)):
    if db.info["member"].role != "admin":
        raise HTTPException(403, "Administrator access required.")
    return db


@router.get("/auth/options")
def options():
    return {"organization_signup": not PRODUCTION and os.getenv("ALLOW_ORG_SIGNUP", "1") == "1"}


@router.post("/auth/register")
def register(body: Registration, request: Request, response: Response, db: Session = Depends(get_db)):
    throttle(request, body.username)
    try:
        if body.invite is not None:
            org = db.query(Organization).filter_by(slug=body.organization).first()
            invitation = db.query(Invite).filter_by(
                digest=digest(body.invite.get_secret_value()), username=body.username,
                org_id=org.id if org else -1).with_for_update().first()
            if not invitation or invitation.expires <= time.time():
                raise HTTPException(400, "Invalid or expired invitation. Check the key and username.")
            role = invitation.role
            db.delete(invitation)
        else:
            if not options()["organization_signup"]:
                raise HTTPException(403, "Organization signup is closed. Ask for an invitation.")
            if not body.name.strip():
                raise HTTPException(422, "Enter an organization name.")
            org = Organization(slug=body.organization, name=body.name.strip())
            db.add(org)
            db.flush()
            role = "admin"
        user = Member(org_id=org.id, username=body.username, role=role,
                      password_hash=password_hash(body.password.get_secret_value()))
        db.add(user)
        db.flush()
        return issue(request, response, db, user)
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "That organization key or username is already taken.") from exc


@router.post("/auth/login")
def login(body: Credentials, request: Request, response: Response, db: Session = Depends(get_db)):
    throttle(request, body.username)
    member = db.query(Member).join(Organization).filter(
        Organization.slug == body.organization, Member.username == body.username).with_for_update(of=Member).first()
    if not matches(member, body.password.get_secret_value()) or not member.active:
        raise HTTPException(401, "Check the organization key, username and password or contact your administrator.")
    return issue(request, response, db, member)


@router.get("/auth/me")
def me(db: Session = Depends(signed_in)):
    return identity(db, db.info["member"])


@router.post("/auth/logout")
def logout(response: Response, db: Session = Depends(signed_in)):
    db.delete(db.info["session"])
    db.commit()
    response.delete_cookie(COOKIE, path="/api")
    return {"signed_out": True}


def revoke(db, member):
    db.query(LoginSession).filter_by(member_id=member.id).delete(synchronize_session=False)


@router.post("/auth/password")
def change_password(body: PasswordChange, request: Request, response: Response, db: Session = Depends(signed_in)):
    member = db.info["member"]
    throttle(request, member.username)
    db.refresh(member, with_for_update=True)
    if not matches(member, body.current.get_secret_value()):
        raise HTTPException(400, "Current password did not match.")
    member.password_hash = password_hash(body.password.get_secret_value())
    revoke(db, member)
    db.commit()
    response.delete_cookie(COOKIE, path="/api")
    return {"signed_out": True}


@router.get("/organization")
def team(db: Session = Depends(admin)):
    org_id = db.info["org_id"]
    members = db.query(Member).filter_by(org_id=org_id).order_by(Member.username)
    invites = db.query(Invite).filter_by(org_id=org_id).filter(Invite.expires > time.time())
    return {"members": [dict(id=m.id, username=m.username, active=m.active, role=m.role) for m in members],
            "invites": [dict(id=i.id, username=i.username, role=i.role, expires=i.expires) for i in invites]}


@router.patch("/organization")
def rename(body: Rename, db: Session = Depends(admin)):
    if not body.name.strip():
        raise HTTPException(422, "Enter a name.")
    org = db.get(Organization, db.info["org_id"])
    org.name = body.name.strip()
    db.commit()
    return identity(db, db.info["member"])


@router.post("/organization/invites")
def invite(body: Invitation, db: Session = Depends(admin)):
    org_id = db.info["org_id"]
    db.get(Organization, org_id, with_for_update=True)
    if db.query(Member).filter_by(org_id=org_id, username=body.username).first():
        raise HTTPException(409, "This username is already a member.")
    db.query(Invite).filter_by(org_id=org_id, username=body.username).delete()
    code = secrets.token_urlsafe(24)
    db.add(Invite(org_id=org_id, username=body.username, role=body.role,
                  digest=digest(code), expires=int(time.time()) + 86400))
    db.commit()
    return {"code": code}


@router.delete("/organization/invites/{invite_id}")
def cancel(invite_id: int, db: Session = Depends(admin)):
    if not db.query(Invite).filter_by(id=invite_id, org_id=db.info["org_id"]).delete():
        raise HTTPException(404, "Invitation not found.")
    db.commit()
    return {"revoked": True}


@router.patch("/organization/members/{member_id}")
def manage(member_id: int, body: MemberChange, db: Session = Depends(admin)):
    org_id = db.info["org_id"]
    db.get(Organization, org_id, with_for_update=True)
    actor = db.info["member"]
    db.refresh(actor)
    if not actor.active or actor.role != "admin":
        raise HTTPException(403, "Administrator access required.")
    if actor.id == member_id:
        raise HTTPException(409, "Another administrator must change your access.")
    member = db.query(Member).filter_by(org_id=org_id, id=member_id).with_for_update().first()
    if not member:
        raise HTTPException(404, "Member not found.")
    member.role, member.active = body.role, body.active
    revoke(db, member)
    db.commit()
    return {"updated": True}


@router.get("/reviews")
def reviews(db: Session = Depends(staff)):
    rows = db.query(ReviewEvent, Member.username).join(Member, Member.id == ReviewEvent.member_id).filter(
        Member.org_id == db.info["org_id"]).order_by(ReviewEvent.id.desc()).limit(100)
    import json
    return [dict(id=e.id, procedure_id=e.procedure_id, reviewer=name, action=e.action,
                 created_at=e.created_at, procedure=json.loads(e.snapshot)) for e, name in rows]
