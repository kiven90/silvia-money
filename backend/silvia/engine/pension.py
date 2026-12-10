"""Motore previdenziale ENPAP (separato dal motore fiscale).

Distinzione chiave: anno di produzione del reddito (Y) e anno dell'adempimento.
- 1 marzo Y+1: acconto contributi relativi ai redditi Y (metodo storico sui dati Y-1)
- 1 ottobre Y+1: comunicazione reddituale e saldo contributi redditi Y

Contributo soggettivo Y = max(aliquota_Y x base_Y, minimo applicabile)
  base_Y (forfettario) = compensi incassati Y x coefficiente di redditivita'
Contributo integrativo dovuto Y = max(somma integrativo dovuto sugli incassi Y, minimo)
  (l'aliquota dovuta segue l'anno di incasso: una fattura 2026 al 2% incassata
   nel 2027 puo' richiedere il 4%; la differenza e' a carico della professionista)
Maternita' Y: importo fisso annuale.
Le riduzioni si applicano solo ai minimi monetari, mai all'aliquota percentuale.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date

from .money import mul_bp

RED_NONE = "nessuna"
RED_NEW = "neoiscritto"        # iscrizione non superiore a 3 anni
RED_HALF = "riduzione_50"      # condizioni per riduzione del 50%
RED_LOW = "reddito_basso"      # reddito professionale sotto soglia

REDUCTION_LABELS = {
    RED_NONE: "Nessuna riduzione",
    RED_NEW: "Neoiscritta (primi 3 anni)",
    RED_HALF: "Riduzione del 50%",
    RED_LOW: "Reddito sotto soglia",
}


@dataclass(frozen=True)
class PensionParams:
    year: int                     # anno di produzione del reddito
    sogg_rate_bp: int
    integr_rate_bp: int           # aliquota integrativo dovuta sugli incassi dell'anno
    min_sogg: int = 85600
    min_sogg_new: int = 28600
    min_sogg_half: int = 42800
    min_sogg_low: int = 17200
    min_integr: int = 6600
    maternita: int = 13000
    acconto_pct_bp: int = 7000
    acconto_due: date | None = None   # default 1/3 Y+1
    saldo_due: date | None = None     # default 1/10 Y+1

    def min_soggettivo(self, reduction: str) -> int:
        return {RED_NONE: self.min_sogg, RED_NEW: self.min_sogg_new,
                RED_HALF: self.min_sogg_half, RED_LOW: self.min_sogg_low}.get(reduction, self.min_sogg)

    def acconto_date(self) -> date:
        return self.acconto_due or date(self.year + 1, 3, 1)

    def saldo_date(self) -> date:
        return self.saldo_due or date(self.year + 1, 10, 1)


# Tabella riforma ENPAP (approvata dai Ministeri vigilanti il 4/11/2026).
# Chiave: anno di produzione del reddito.
DEFAULT_SOGG_RATES = {2025: 1000, 2026: 1100, 2027: 1200, 2028: 1300, 2029: 1400}
DEFAULT_INTEGR_RATES = {2025: 200, 2026: 200}  # dal 2027: 4%


def default_params(year: int) -> PensionParams:
    sogg = DEFAULT_SOGG_RATES.get(year, 1500 if year >= 2030 else 1000)
    integr = DEFAULT_INTEGR_RATES.get(year, 400 if year >= 2027 else 200)
    return PensionParams(year=year, sogg_rate_bp=sogg, integr_rate_bp=integr)


def integr_rate_for_invoice(invoice_year: int) -> int:
    """Aliquota integrativo da esporre in fattura (per data documento)."""
    return default_params(invoice_year).integr_rate_bp


@dataclass
class PensionYearData:
    year: int
    compensi: int | None            # compensi professionali incassati (esclusi integrativo)
    integr_due: int | None = None   # integrativo dovuto sugli incassi dell'anno
    coefficient_bp: int = 7800
    reduction: str = RED_NONE
    official_base: int | None = None    # reddito comunicato a ENPAP (sostituisce la stima)
    official_volume: int | None = None  # volume d'affari comunicato
    confirmed_sogg: int | None = None
    confirmed_integr: int | None = None
    acconto_official: int | None = None  # importo ufficiale area riservata
    acconto_paid: int = 0
    saldo_paid: int = 0


@dataclass(frozen=True)
class PensionResult:
    year: int
    base: int
    sogg_pct: int
    sogg_min: int
    soggettivo: int
    integrativo: int
    maternita: int
    missing: tuple[str, ...] = ()

    @property
    def total(self) -> int:
        return self.soggettivo + self.integrativo + self.maternita

    @property
    def deductible(self) -> int:
        """Soggettivo e maternita' sono deducibili; l'integrativo no."""
        return self.soggettivo + self.maternita


def compute_year(d: PensionYearData, p: PensionParams, apply_minimums: bool = True) -> PensionResult:
    missing: list[str] = []
    compensi = d.compensi
    if compensi is None:
        missing.append(f"compensi {d.year}")
        compensi = 0
    base = d.official_base if d.official_base is not None else mul_bp(compensi, d.coefficient_bp)
    sogg_pct = mul_bp(base, p.sogg_rate_bp)
    sogg_min = p.min_soggettivo(d.reduction) if apply_minimums else 0
    sogg = d.confirmed_sogg if d.confirmed_sogg is not None else max(sogg_pct, sogg_min)
    if d.confirmed_integr is not None:
        integr = d.confirmed_integr
    else:
        if d.official_volume is not None:
            integr_raw = mul_bp(d.official_volume, p.integr_rate_bp)
        elif d.integr_due is not None:
            integr_raw = d.integr_due
        else:
            integr_raw = mul_bp(compensi, p.integr_rate_bp)
        integr = max(integr_raw, p.min_integr if apply_minimums else 0)
    mat = p.maternita if apply_minimums else 0
    return PensionResult(d.year, base, sogg_pct, sogg_min, sogg, integr, mat, tuple(missing))


def acconto_for(prev: PensionResult | None, p: PensionParams, reduction: str) -> tuple[int, dict[str, int]]:
    """Acconto (1 marzo Y+1) per i redditi Y, metodo storico sui contributi Y-1.

    70% di soggettivo e integrativo dell'anno precedente, rispettando i minimi
    dell'anno, piu' la maternita'.
    """
    prev_sogg = prev.soggettivo if prev else 0
    prev_integr = prev.integrativo if prev else 0
    sogg = max(mul_bp(prev_sogg, p.acconto_pct_bp), p.min_soggettivo(reduction))
    integr = max(mul_bp(prev_integr, p.acconto_pct_bp), p.min_integr)
    comp = {"soggettivo": sogg, "integrativo": integr, "maternita": p.maternita}
    return sum(comp.values()), comp


@dataclass
class PensionDue:
    key: str
    due: date
    label: str
    year: int
    kind: str  # acconto | saldo
    components: dict[str, int] = field(default_factory=dict)
    reliability: str = "stimato"

    @property
    def amount(self) -> int:
        return max(0, sum(self.components.values()))


def build_schedule(years: dict[int, PensionYearData], params: dict[int, PensionParams],
                   first_income_year: int, last_income_year: int,
                   installments: int = 1) -> tuple[list[PensionDue], dict[int, PensionResult]]:
    results = {y: compute_year(d, params.get(y) or default_params(y)) for y, d in years.items()}
    out: list[PensionDue] = []
    for y in range(first_income_year, last_income_year + 1):
        p = params.get(y) or default_params(y)
        d = years.get(y) or PensionYearData(year=y, compensi=None)
        if d.acconto_official is not None:
            acc_total = d.acconto_official
            acc_comp = {"acconto": acc_total}
            rel = "confermato"
        else:
            acc_total, acc_comp = acconto_for(results.get(y - 1), p, d.reduction)
            rel = "stimato"
        out.append(PensionDue(f"enpap:acconto:{y}", p.acconto_date(),
                              f"ENPAP: acconto redditi {y}", y, "acconto", acc_comp, rel))
        r = results.get(y) or compute_year(d, p)
        acc_credit = max(acc_total, d.acconto_paid)
        saldo_comp = {"soggettivo": r.soggettivo, "integrativo": r.integrativo,
                      "maternita": r.maternita, "acconto_versato": -acc_credit}
        rel_s = "confermato" if (d.confirmed_sogg is not None and d.confirmed_integr is not None) else "stimato"
        if installments <= 1:
            out.append(PensionDue(f"enpap:saldo:{y}", p.saldo_date(),
                                  f"ENPAP: saldo redditi {y}", y, "saldo", saldo_comp, rel_s))
        else:
            total = max(0, sum(saldo_comp.values()))
            base_q, rem = divmod(total, installments)
            for i in range(installments):
                m = p.saldo_date().month - 1 + i
                due = date(p.saldo_date().year + m // 12, m % 12 + 1, 1)
                amt = base_q + (rem if i == installments - 1 else 0)
                out.append(PensionDue(f"enpap:saldo:{y}:rata{i + 1}", due,
                                      f"ENPAP: saldo redditi {y} (rata {i + 1}/{installments})",
                                      y, "saldo", {"rata": amt}, rel_s))
    return sorted(out, key=lambda x: x.due), results


def accrued_target(years: dict[int, PensionYearData], params: dict[int, PensionParams],
                   paid_by_year: dict[int, int]) -> int:
    """Contributi maturati (aliquote su quanto incassato, senza minimi) non ancora versati."""
    total = 0
    for y, d in years.items():
        p = params.get(y) or default_params(y)
        r = compute_year(d, p, apply_minimums=False)
        total += max(0, r.soggettivo + r.integrativo - paid_by_year.get(y, 0))
    return total
