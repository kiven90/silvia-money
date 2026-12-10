"""Utility di calendario. Settimana contabile lunedi'-domenica, Europe/Rome."""
from __future__ import annotations

import calendar
from datetime import date, timedelta

MESI = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio",
        "agosto", "settembre", "ottobre", "novembre", "dicembre"]


def week_start(d: date) -> date:
    return d - timedelta(days=d.weekday())


def week_end(d: date) -> date:
    return week_start(d) + timedelta(days=6)


def next_sunday_on_or_after(d: date) -> date:
    return d + timedelta(days=(6 - d.weekday()) % 7)


def closures_between(start: date, end: date) -> int:
    """Numero di domeniche s con start <= s < end (chiusure disponibili)."""
    if end <= start:
        return 0
    first = next_sunday_on_or_after(start)
    if first >= end:
        return 0
    return (end - first - timedelta(days=1)).days // 7 + 1


def add_months(d: date, months: int, day: int | None = None) -> date:
    m = d.month - 1 + months
    y = d.year + m // 12
    m = m % 12 + 1
    target_day = day if day is not None else d.day
    last = calendar.monthrange(y, m)[1]
    return date(y, m, min(target_day, last))


def month_end(d: date) -> date:
    return date(d.year, d.month, calendar.monthrange(d.year, d.month)[1])


def safe_date(y: int, m: int, day: int) -> date:
    return date(y, m, min(day, calendar.monthrange(y, m)[1]))


def fmt_it(d: date) -> str:
    return d.strftime("%d/%m/%Y")


def fmt_month(d: date) -> str:
    return f"{MESI[d.month - 1]} {d.year}"
