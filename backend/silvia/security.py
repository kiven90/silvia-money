"""Autenticazione, sessioni, CSRF e blocco dei tentativi ripetuti."""
from __future__ import annotations

import hashlib
import logging
import secrets
from datetime import timedelta

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError, VerifyMismatchError
from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy import delete, func, select
from sqlalchemy.orm import Session

from . import clock
from .config import settings
from .db import get_db
from .models import AuthSession, User

log = logging.getLogger("silvia.security")
ph = PasswordHasher()
COOKIE = "silvia_session"
MAX_ATTEMPTS = 5
LOCK_MINUTES = 15
_ip_failures: dict[str, list] = {}


def hash_password(pw: str) -> str:
    validate_password(pw)
    return ph.hash(pw)


def validate_password(pw: str) -> None:
    if len(pw) < 10:
        raise HTTPException(400, "La password deve avere almeno 10 caratteri.")


def _h(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _ip(request: Request) -> str:
    return request.client.host if request.client else "?"


def _ip_blocked(ip: str) -> bool:
    now = clock.now()
    recent = [t for t in _ip_failures.get(ip, []) if now - t < timedelta(minutes=LOCK_MINUTES)]
    _ip_failures[ip] = recent
    return len(recent) >= MAX_ATTEMPTS * 4


def login(db: Session, request: Request, response: Response, username: str, password: str) -> dict:
    ip = _ip(request)
    if _ip_blocked(ip):
        raise HTTPException(429, "Troppi tentativi. Riprova tra qualche minuto.")
    user = db.scalar(select(User).where(User.username == username))
    now = clock.now()
    generic = HTTPException(401, "Nome utente o password non corretti.")
    if user is None:
        ph.hash("timing-equalizer")  # tempo di risposta simile
        _ip_failures.setdefault(ip, []).append(now)
        raise generic
    if user.locked_until and user.locked_until > now:
        raise HTTPException(429, "Accesso temporaneamente bloccato per troppi tentativi. Riprova piu' tardi.")
    try:
        ph.verify(user.password_hash, password)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        user.failed_attempts += 1
        _ip_failures.setdefault(ip, []).append(now)
        if user.failed_attempts >= MAX_ATTEMPTS:
            user.locked_until = now + timedelta(minutes=LOCK_MINUTES)
            user.failed_attempts = 0
            log.warning("account bloccato per tentativi ripetuti")
        db.commit()
        raise generic
    if ph.check_needs_rehash(user.password_hash):
        user.password_hash = ph.hash(password)
    user.failed_attempts = 0
    user.locked_until = None
    token = secrets.token_urlsafe(32)
    csrf = secrets.token_urlsafe(24)
    db.execute(delete(AuthSession).where(AuthSession.expires_at < now))
    db.add(AuthSession(token_hash=_h(token), csrf_token=csrf, user_id=user.id,
                       expires_at=now + timedelta(hours=settings.session_hours), last_seen=now))
    db.commit()
    response.set_cookie(COOKIE, token, httponly=True, samesite="strict", secure=settings.secure_cookies,
                        max_age=settings.session_hours * 3600, path="/")
    return {"username": user.username, "csrf": csrf}


def logout(db: Session, request: Request, response: Response) -> None:
    token = request.cookies.get(COOKIE)
    if token:
        db.execute(delete(AuthSession).where(AuthSession.token_hash == _h(token)))
        db.commit()
    response.delete_cookie(COOKIE, path="/")


def current_session(request: Request, db: Session = Depends(get_db)) -> AuthSession:
    token = request.cookies.get(COOKIE)
    if not token:
        raise HTTPException(401, "Accesso richiesto.")
    s = db.scalar(select(AuthSession).where(AuthSession.token_hash == _h(token)))
    now = clock.now()
    if s is None or s.expires_at < now:
        raise HTTPException(401, "Sessione scaduta.")
    if request.method not in ("GET", "HEAD", "OPTIONS"):
        sent = request.headers.get("x-csrf-token", "")
        if not secrets.compare_digest(sent, s.csrf_token):
            raise HTTPException(403, "Richiesta non valida (CSRF).")
    if (now - s.last_seen) > timedelta(minutes=5):
        s.last_seen = now
        db.commit()
    return s


def require_user(s: AuthSession = Depends(current_session)) -> int:
    return s.user_id


def users_exist(db: Session) -> bool:
    return (db.scalar(select(func.count(User.id))) or 0) > 0


def setup_code() -> str:
    """Codice monouso per creare il primo utente (nessuna registrazione pubblica)."""
    if settings.setup_code:
        return settings.setup_code
    path = settings.data_dir / "SETUP_CODE.txt"
    if path.exists():
        return path.read_text().strip()
    code = secrets.token_hex(4).upper()
    path.write_text(code)
    path.chmod(0o600)
    return code


def create_first_user(db: Session, username: str, password: str, code: str) -> None:
    if users_exist(db):
        raise HTTPException(403, "Configurazione gia' completata.")
    if not secrets.compare_digest(code.strip().upper(), setup_code().upper()):
        raise HTTPException(403, "Codice di attivazione non valido.")
    if not username.strip():
        raise HTTPException(400, "Indica un nome utente.")
    db.add(User(username=username.strip(), password_hash=hash_password(password)))
    db.commit()
    p = settings.data_dir / "SETUP_CODE.txt"
    if p.exists():
        p.unlink()


def change_password(db: Session, user_id: int, old: str, new: str) -> None:
    user = db.get(User, user_id)
    try:
        ph.verify(user.password_hash, old)
    except (VerifyMismatchError, VerificationError, InvalidHashError):
        raise HTTPException(400, "La password attuale non e' corretta.")
    user.password_hash = hash_password(new)
    db.execute(delete(AuthSession).where(AuthSession.user_id == user_id))
    db.commit()
