"""Derivazione deterministica dello stato di una prestazione."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import date

REGISTRATA = "registrata"
DA_FATTURARE = "da_fatturare"
FATTURATA = "fatturata"
DA_INCASSARE = "da_incassare"
PARZIALE = "parzialmente_incassata"
INCASSATA = "incassata"
SCADUTA = "scaduta"
ANNULLATA = "annullata"

LABELS = {
    REGISTRATA: "Registrata",
    DA_FATTURARE: "Da fatturare",
    FATTURATA: "Fatturata",
    DA_INCASSARE: "Da incassare",
    PARZIALE: "Pagata in parte",
    INCASSATA: "Pagata",
    SCADUTA: "In ritardo",
    ANNULLATA: "Annullata",
}


@dataclass(frozen=True)
class SessionFacts:
    session_date: date
    total: int
    collected: int
    cancelled: bool
    monthly_billing: bool
    invoiced: bool
    expected_collection: date | None


def derive_status(f: SessionFacts, today: date) -> str:
    if f.cancelled:
        return ANNULLATA
    if f.total > 0 and f.collected >= f.total:
        return INCASSATA
    overdue = f.expected_collection is not None and today > f.expected_collection
    if f.collected > 0:
        return SCADUTA if overdue else PARZIALE
    if overdue:
        return SCADUTA
    if f.monthly_billing and not f.invoiced:
        month_closed = (today.year, today.month) > (f.session_date.year, f.session_date.month)
        return DA_FATTURARE if month_closed else REGISTRATA
    if f.session_date > today:
        return REGISTRATA
    return FATTURATA if f.invoiced else DA_INCASSARE
