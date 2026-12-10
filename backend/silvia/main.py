"""Applicazione FastAPI: API + frontend statico (PWA) in un unico processo."""
from __future__ import annotations

import asyncio
import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, Request
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from . import db as dbmod
from .config import settings
from .services import catalog

log = logging.getLogger("silvia")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


def run_migrations() -> None:
    """Applica le migrazioni Alembic: un aggiornamento non cancella mai i dati."""
    from alembic import command
    from alembic.config import Config
    here = Path(__file__).resolve().parent.parent
    cfg = Config(str(here / "alembic.ini"))
    cfg.set_main_option("script_location", os.environ.get("SILVIA_ALEMBIC_DIR") or str(here / "alembic"))
    cfg.set_main_option("sqlalchemy.url", settings.database_url)
    command.upgrade(cfg, "head")


def reinit_database() -> None:
    dbmod.init_engine()
    run_migrations()


def startup() -> None:
    dbmod.init_engine()
    run_migrations()
    s = dbmod.session_factory()()
    try:
        catalog.seed(s)
        s.commit()
        from .security import setup_code, users_exist
        if not users_exist(s):
            log.warning("Primo avvio: codice di attivazione = %s (anche in %s/SETUP_CODE.txt)",
                        setup_code(), settings.data_dir)
    finally:
        s.close()


async def _auto_backup_loop() -> None:
    from .services.backup import maybe_auto_backup
    while True:
        try:
            s = dbmod.session_factory()()
            try:
                r = maybe_auto_backup(dbmod.engine(), s)
                if r:
                    log.info("backup automatico creato: %s", r["name"])
            finally:
                s.close()
        except Exception:  # pragma: no cover - il backup non deve fermare l'app
            log.exception("backup automatico non riuscito")
        await asyncio.sleep(3600)


@asynccontextmanager
async def lifespan(app: FastAPI):
    startup()
    task = asyncio.create_task(_auto_backup_loop())
    yield
    task.cancel()


def create_app(run_startup: bool = True) -> FastAPI:
    app = FastAPI(title="Silvia Money", docs_url=None, redoc_url=None, openapi_url=None,
                  lifespan=lifespan if run_startup else None)
    from .api.routes import api, public
    app.include_router(public)
    app.include_router(api)

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        resp = await call_next(request)
        resp.headers["X-Content-Type-Options"] = "nosniff"
        resp.headers["X-Frame-Options"] = "DENY"
        resp.headers["Referrer-Policy"] = "no-referrer"
        resp.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        resp.headers["Content-Security-Policy"] = (
            "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; "
            "connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'")
        if request.url.path.startswith("/api"):
            resp.headers["Cache-Control"] = "no-store"
        if settings.secure_cookies:
            resp.headers["Strict-Transport-Security"] = "max-age=31536000"
        return resp

    @app.exception_handler(Exception)
    async def unhandled(request: Request, exc: Exception):  # log senza dati personali nel corpo
        log.exception("errore non gestito su %s", request.url.path)
        return JSONResponse({"detail": "Errore interno. Riprova; se persiste, esegui un backup e controlla i log."},
                            status_code=500)

    static = settings.static_dir
    if static and Path(static).exists():
        app.mount("/assets", StaticFiles(directory=Path(static) / "assets"), name="assets")

        @app.get("/{path:path}", include_in_schema=False)
        async def spa(path: str):
            if path.startswith("api/"):
                return JSONResponse({"detail": "Not Found"}, status_code=404)
            f = (Path(static) / path).resolve()
            if path and f.is_file() and Path(static).resolve() in f.parents:
                headers = {"Cache-Control": "no-cache"} if f.name in ("sw.js", "manifest.webmanifest") else {}
                return FileResponse(f, headers=headers)
            return FileResponse(Path(static) / "index.html", headers={"Cache-Control": "no-cache"})
    return app


app = create_app()
