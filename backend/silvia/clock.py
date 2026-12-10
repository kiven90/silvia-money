"""Orologio dell'applicazione (Europe/Rome). SILVIA_TODAY permette test e demo."""
from __future__ import annotations

from datetime import date, datetime
from zoneinfo import ZoneInfo

TZ = ZoneInfo("Europe/Rome")
_override: date | None = None


def set_today(d: date | None) -> None:
    global _override
    _override = d


def today() -> date:
    if _override is not None:
        return _override
    from .config import settings
    if settings.today_override:
        return date.fromisoformat(settings.today_override)
    return datetime.now(TZ).date()


def now() -> datetime:
    return datetime.now(TZ).replace(tzinfo=None)
