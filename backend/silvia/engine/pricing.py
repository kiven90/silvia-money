"""Composizione del prezzo di una prestazione e ripartizione degli incassi."""
from __future__ import annotations

from dataclasses import dataclass

from .money import BP_ONE, div_round, mul_bp, prorate

ENPAP_INCLUDED = "included"  # tariffa comprensiva di integrativo
ENPAP_ADDED = "added"        # integrativo in aggiunta alla tariffa


@dataclass(frozen=True)
class Price:
    professional: int   # compenso professionale
    integrativo: int    # contributo integrativo ENPAP esposto
    bollo: int          # marca da bollo addebitata
    total: int          # importo complessivo dovuto dal cliente


def compute_price(rate: int, enpap_mode: str, integr_bp: int, bollo: int = 0) -> Price:
    if rate < 0:
        raise ValueError("tariffa negativa")
    if enpap_mode == ENPAP_INCLUDED:
        professional = div_round(rate * BP_ONE, BP_ONE + integr_bp)
        integrativo = rate - professional
    elif enpap_mode == ENPAP_ADDED:
        professional = rate
        integrativo = mul_bp(rate, integr_bp)
    else:
        raise ValueError(f"modalita' integrativo sconosciuta: {enpap_mode}")
    return Price(professional, integrativo, bollo, professional + integrativo + bollo)


@dataclass(frozen=True)
class Parts:
    professional: int
    integrativo: int
    bollo: int

    @property
    def total(self) -> int:
        return self.professional + self.integrativo + self.bollo


def cumulative_parts(price: Price, collected: int) -> Parts:
    """Componenti incassate cumulativamente dato l'incassato totale.

    Calcolo sul cumulato: alla riscossione completa le parti coincidono
    esattamente con il prezzo, senza deriva da arrotondamento.
    """
    if price.total == 0:
        return Parts(0, 0, 0)
    c = max(0, min(collected, price.total))
    bollo = prorate(price.bollo, c, price.total)
    integr = prorate(price.integrativo, c, price.total)
    return Parts(c - bollo - integr, integr, bollo)


def receipt_parts(price: Price, collected_before: int, amount: int) -> Parts:
    """Componenti di un singolo incasso (positivo o negativo per rimborsi)."""
    before = cumulative_parts(price, collected_before)
    after = cumulative_parts(price, collected_before + amount)
    return Parts(after.professional - before.professional,
                 after.integrativo - before.integrativo,
                 after.bollo - before.bollo)


COMMISSION_BASE_TOTAL = "total"
COMMISSION_BASE_PROFESSIONAL = "professional"


def commission_on(collected_parts: Parts, collected_total: int, pct_bp: int, base: str) -> int:
    """Commissione al centro maturata sul cumulato incassato."""
    if pct_bp <= 0:
        return 0
    if base == COMMISSION_BASE_TOTAL:
        return mul_bp(collected_total, pct_bp)
    if base == COMMISSION_BASE_PROFESSIONAL:
        return mul_bp(collected_parts.professional, pct_bp)
    raise ValueError(f"base commissione sconosciuta: {base}")
