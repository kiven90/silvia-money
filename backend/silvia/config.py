"""Configurazione da variabili d'ambiente (nessun segreto nel codice)."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


@dataclass(frozen=True)
class Settings:
    data_dir: Path
    database_url: str
    backup_dir: Path
    backup_passphrase: str | None
    secure_cookies: bool
    session_hours: int
    static_dir: Path | None
    setup_code: str | None
    today_override: str | None
    allowed_origins: tuple[str, ...]


def load() -> Settings:
    data = Path(os.environ.get("SILVIA_DATA_DIR", Path.cwd() / "data")).resolve()
    data.mkdir(parents=True, exist_ok=True)
    db = os.environ.get("SILVIA_DATABASE_URL", f"sqlite:///{data / 'silvia.db'}")
    backup = Path(os.environ.get("SILVIA_BACKUP_DIR", data / "backups")).resolve()
    static = os.environ.get("SILVIA_STATIC_DIR")
    default_static = Path(__file__).resolve().parents[2] / "frontend" / "dist"
    return Settings(
        data_dir=data,
        database_url=db,
        backup_dir=backup,
        backup_passphrase=os.environ.get("SILVIA_BACKUP_PASSPHRASE") or None,
        secure_cookies=os.environ.get("SILVIA_SECURE_COOKIES", "0").strip().lower() in ("1", "true", "yes", "si", "sì"),
        session_hours=int(os.environ.get("SILVIA_SESSION_HOURS", "336")),
        static_dir=Path(static) if static else (default_static if default_static.exists() else None),
        setup_code=os.environ.get("SILVIA_SETUP_CODE") or None,
        today_override=os.environ.get("SILVIA_TODAY") or None,
        allowed_origins=tuple(o for o in os.environ.get("SILVIA_ALLOWED_ORIGINS", "").split(",") if o),
    )


settings = load()
