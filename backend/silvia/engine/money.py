"""Aritmetica monetaria esatta in centesimi interi.

Regole:
- tutti gli importi sono `int` in centesimi di euro;
- le percentuali sono `int` in punti base (1% = 100 bp, 100% = 10000 bp);
- gli arrotondamenti sono deterministici: half-up simmetrico (lontano da zero).
Nessun float viene mai usato nei calcoli.
"""
from __future__ import annotations

from decimal import Decimal, InvalidOperation, ROUND_HALF_UP

Cents = int
BP_ONE = 10_000


def div_round(numerator: int, denominator: int) -> int:
    """Divisione intera con arrotondamento half-up simmetrico."""
    if denominator == 0:
        raise ZeroDivisionError("denominatore nullo")
    if denominator < 0:
        numerator, denominator = -numerator, -denominator
    sign = -1 if numerator < 0 else 1
    q, r = divmod(abs(numerator), denominator)
    if r * 2 >= denominator:
        q += 1
    return sign * q


def div_ceil(numerator: int, denominator: int) -> int:
    """Divisione intera arrotondata per eccesso (solo valori non negativi)."""
    if numerator <= 0:
        return 0
    return -(-numerator // denominator)


def mul_bp(cents: int, bp: int) -> int:
    """Applica una percentuale in punti base con arrotondamento half-up."""
    return div_round(cents * bp, BP_ONE)


def parse_eur(value: str | int | Decimal) -> int:
    """Converte "1.234,56", "60", "60.5" o Decimal in centesimi."""
    if isinstance(value, int):
        return value * 100
    if isinstance(value, Decimal):
        d = value
    else:
        s = str(value).strip().replace("€", "").replace(" ", "")
        if not s:
            raise ValueError("importo vuoto")
        if "," in s:
            s = s.replace(".", "").replace(",", ".")
        try:
            d = Decimal(s)
        except InvalidOperation as exc:
            raise ValueError(f"importo non valido: {value!r}") from exc
    return int((d * 100).quantize(Decimal("1"), rounding=ROUND_HALF_UP))


def fmt_eur(cents: int, symbol: bool = True) -> str:
    """Formato italiano: 1.234,56 €"""
    sign = "-" if cents < 0 else ""
    c = abs(cents)
    euros, rest = divmod(c, 100)
    euros_s = f"{euros:,}".replace(",", ".")
    out = f"{sign}{euros_s},{rest:02d}"
    return f"{out} €" if symbol else out


def split_by_bp(total: int, shares_bp: list[int]) -> list[int]:
    """Ripartisce `total` secondo percentuali (somma 10000 bp).

    Ogni quota tranne l'ultima è arrotondata half-up; l'ultima riceve il
    residuo, cosi' la somma coincide sempre esattamente con `total`.
    Esempio specifica: 316,38 con 25/20/55 -> 79,10 / 63,28 / 174,00.
    """
    if sum(shares_bp) != BP_ONE:
        raise ValueError("le percentuali devono sommare a 100%")
    if not shares_bp:
        return []
    parts = [mul_bp(total, bp) for bp in shares_bp[:-1]]
    last = total - sum(parts)
    # con importi minimi gli arrotondamenti half-up possono superare il totale (1 cent al 50/50):
    # si toglie il centesimo in eccesso alle quote precedenti, partendo dall'ultima
    i = len(parts) - 1
    while last < 0 and i >= 0:
        if parts[i] > 0:
            parts[i] -= 1
            last += 1
        else:
            i -= 1
    return parts + [last]


def prorate(total: int, part: int, whole: int) -> int:
    """Quota proporzionale `total * part / whole` arrotondata half-up."""
    if whole == 0:
        return 0
    return div_round(total * part, whole)
