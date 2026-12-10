"""Modalità artifact: lo stesso backend gira nel browser (Pyodide), senza server HTTP.

Il frontend chiama `request(method, path, query, body)` al posto di fetch('/api/...').
L'accesso è già protetto da claude.ai (l'artifact è visibile solo a chi è autorizzato),
quindi qui non ci sono login, sessioni né CSRF. Il database SQLite vive nel file system
in memoria di Pyodide; la pagina lo salva e lo ricarica dallo spazio dati dell'artifact.
"""
from __future__ import annotations

import base64
import json
import os
import sys
import types
from contextlib import asynccontextmanager

os.environ.setdefault("SILVIA_DATA_DIR", "/data")
os.environ["SILVIA_JOURNAL"] = "DELETE"  # un solo file .db, facile da salvare
os.environ["SILVIA_EMBEDDED"] = "1"


def _stub_module(name: str, **attrs) -> types.ModuleType:
    m = types.ModuleType(name)
    m.__dict__.update(attrs)
    sys.modules[name] = m
    return m


def _install_stubs() -> None:
    """Moduli nativi non necessari nel browser: argon2 (login) e cryptography (backup cifrati)."""
    try:
        import argon2  # noqa: F401
    except ImportError:
        class _Err(Exception):
            pass

        class PasswordHasher:  # mai usato: in modalità artifact non c'è login
            def hash(self, *_a, **_k):
                raise RuntimeError("login non disponibile in modalità artifact")

            verify = hash

            def check_needs_rehash(self, *_a):
                return False

        _stub_module("argon2", PasswordHasher=PasswordHasher)
        _stub_module("argon2.exceptions", InvalidHashError=_Err, VerificationError=_Err, VerifyMismatchError=_Err)
    try:
        import cryptography  # noqa: F401
    except ImportError:
        class Fernet:
            def __init__(self, *_a, **_k):
                raise RuntimeError("backup cifrati non disponibili nell'app online: usa l'export")

        class InvalidToken(Exception):
            pass

        _stub_module("cryptography")
        _stub_module("cryptography.fernet", Fernet=Fernet, InvalidToken=InvalidToken)
        _stub_module("cryptography.hazmat")
        _stub_module("cryptography.hazmat.primitives")
        _stub_module("cryptography.hazmat.primitives.kdf")
        _stub_module("cryptography.hazmat.primitives.kdf.scrypt", Scrypt=Fernet)


def _patch_threads() -> None:
    """Pyodide non ha thread: le funzioni sincrone di FastAPI girano direttamente."""
    import fastapi.concurrency as fc
    import fastapi.dependencies.utils as fdu
    import fastapi.routing as fr
    import starlette.concurrency as sc

    async def run_in_threadpool(func, *args, **kwargs):
        return func(*args, **kwargs)

    @asynccontextmanager
    async def contextmanager_in_threadpool(cm):
        with cm as value:
            yield value

    for mod in (sc, fc, fdu, fr):
        if hasattr(mod, "run_in_threadpool"):
            mod.run_in_threadpool = run_in_threadpool
        if hasattr(mod, "contextmanager_in_threadpool"):
            mod.contextmanager_in_threadpool = contextmanager_in_threadpool


_app = None


def _ensure_user() -> None:
    from . import db as dbmod
    from .models import User
    s = dbmod.session_factory()()
    try:
        if not s.query(User).count():
            s.add(User(username="silvia", password_hash="!artifact"))
            s.commit()
    finally:
        s.close()


def start(today: str | None = None) -> str:
    """Applica migrazioni e dati iniziali, poi prepara l'app. Restituisce la versione dello schema."""
    global _app
    _install_stubs()
    _patch_threads()
    os.makedirs(os.environ["SILVIA_DATA_DIR"], exist_ok=True)
    from . import clock
    if today:
        from datetime import date
        clock.set_today(date.fromisoformat(today))
    from fastapi import FastAPI
    from fastapi.responses import JSONResponse

    from . import security
    from .api.routes import api
    from .main import startup
    startup()
    _ensure_user()
    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)
    app.include_router(api)
    app.dependency_overrides[security.require_user] = lambda: 1

    @app.exception_handler(Exception)
    async def unhandled(_request, _exc):
        import traceback
        traceback.print_exc()
        return JSONResponse({"detail": "Errore interno. Riprova; se persiste, esporta i dati."}, status_code=500)

    _app = app
    return "ok"


async def request(method: str, path: str, query: str = "", body: str | None = None) -> str:
    """Esegue una richiesta API in memoria e restituisce {status, type, text|b64, filename}."""
    raw = (body or "").encode()
    scope = {
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": method.upper(),
        "scheme": "http", "path": path, "raw_path": path.encode(), "root_path": "",
        "query_string": query.encode(), "client": ("127.0.0.1", 0), "server": ("artifact", 80),
        "headers": [(b"content-type", b"application/json"), (b"content-length", str(len(raw)).encode()),
                    (b"host", b"artifact")],
    }
    sent = False
    out: dict = {"status": 500, "headers": [], "body": []}

    async def receive():
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": raw, "more_body": False}
        return {"type": "http.disconnect"}

    async def send(msg):
        if msg["type"] == "http.response.start":
            out["status"] = msg["status"]
            out["headers"] = [(k.decode().lower(), v.decode()) for k, v in msg.get("headers", [])]
        elif msg["type"] == "http.response.body":
            out["body"].append(msg.get("body", b""))

    await _app(scope, receive, send)
    data = b"".join(out["body"])
    headers = dict(out["headers"])
    ctype = headers.get("content-type", "")
    res = {"status": out["status"], "type": ctype}
    disp = headers.get("content-disposition", "")
    if "filename=" in disp:
        res["filename"] = disp.split("filename=", 1)[1].strip('"; ')
    if ctype.startswith(("application/json", "text/")):
        res["text"] = data.decode("utf-8", "replace")
    else:
        res["b64"] = base64.b64encode(data).decode()
    return json.dumps(res)


def reload() -> str:
    """Riapre il database dopo che la pagina ha sostituito il file (dati di un altro dispositivo o ripristino)."""
    from . import db as dbmod
    from .main import startup
    old = dbmod._engine
    if old is not None:
        old.dispose()
    startup()
    _ensure_user()
    return "ok"


def validate(path: str) -> str:
    """Controlla che un file sia un database di Silvia Money integro prima del ripristino."""
    import sqlite3
    con = sqlite3.connect(path)
    try:
        if con.execute("PRAGMA integrity_check").fetchone()[0] != "ok":
            return "Il file è danneggiato."
        names = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        if not {"ledger_lines", "patients", "app_settings"} <= names:
            return "Il file non è una copia di Silvia Money."
        return "ok"
    finally:
        con.close()
