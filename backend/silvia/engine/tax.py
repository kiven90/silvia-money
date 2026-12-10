"""Motore fiscale: imposta sostitutiva del regime forfettario (principio di cassa).

Formula gestionale (specifica par. 9):
    reddito lordo  = compensi fiscalmente rilevanti incassati x coefficiente
    imponibile     = max(0, reddito lordo - contributi previdenziali deducibili versati)
    imposta        = imponibile x aliquota

Gli acconti (metodo storico) si calcolano sull'imposta dell'anno precedente.
Ogni anno d'imposta ha un registro separato; un acconto versato per l'anno Y
riduce il saldo dell'anno Y e non rappresenta una seconda imposta.
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date

from .money import mul_bp

EST = "stimato"
CONFIRMED = "confermato"
PAID = "pagato"


@dataclass(frozen=True)
class TaxParams:
    year: int
    coefficient_bp: int = 7800
    rate_bp: int = 500
    acconto_pct_bp: int = 10000
    exempt_threshold: int = 5165     # 51,65 EUR
    single_threshold: int = 25752    # 257,52 EUR
    first_split_bp: int = 5000       # 50/50 (forfettari soggetti ISA)
    saldo_due: date | None = None    # default 30/06 dell'anno successivo
    acc2_due: date | None = None     # default 30/11 dell'anno stesso

    def saldo_date(self) -> date:
        return self.saldo_due or date(self.year + 1, 6, 30)

    def acc2_date(self) -> date:
        return self.acc2_due or date(self.year, 11, 30)


@dataclass
class TaxYearData:
    year: int
    income: int | None              # compensi fiscalmente rilevanti incassati (None = sconosciuto)
    deductible_paid: int | None = 0  # contributi deducibili versati nell'anno
    declared_tax: int | None = None  # imposta dichiarata / confermata dal commercialista
    acconti_paid: int = 0            # acconti versati per questo anno d'imposta
    saldo_paid: int = 0              # saldo versato per questo anno d'imposta
    is_current: bool = False         # anno in corso: imposta maturata finora
    acconti_final: bool = False      # anni chiusi prima dell'app: contano solo gli acconti versati


@dataclass(frozen=True)
class TaxResult:
    year: int
    gross_income: int
    taxable: int
    estimated_tax: int
    effective_tax: int
    reliability: str
    missing: tuple[str, ...] = ()


def compute_tax(income: int, deductible: int, coefficient_bp: int, rate_bp: int) -> tuple[int, int, int]:
    gross = mul_bp(max(0, income), coefficient_bp)
    taxable = max(0, gross - max(0, deductible))
    return gross, taxable, mul_bp(taxable, rate_bp)


def tax_for_year(d: TaxYearData, p: TaxParams, fallback_income: int | None = None) -> TaxResult:
    missing: list[str] = []
    income = d.income
    if income is None:
        missing.append(f"compensi incassati {d.year}")
        income = fallback_income or 0
    deductible = d.deductible_paid
    if deductible is None:
        missing.append(f"contributi deducibili {d.year}")
        deductible = 0  # prudenziale: nessuna deduzione -> imposta piu' alta
    gross, taxable, est = compute_tax(income, deductible, p.coefficient_bp, p.rate_bp)
    if d.declared_tax is not None:
        return TaxResult(d.year, gross, taxable, est, d.declared_tax, CONFIRMED, tuple(missing))
    return TaxResult(d.year, gross, taxable, est, est, EST, tuple(missing))


def acconti_storico(prev_tax: int, p: TaxParams) -> tuple[int, int]:
    """(primo, secondo) acconto dell'anno p.year sulla base dell'imposta precedente."""
    total = mul_bp(max(0, prev_tax), p.acconto_pct_bp)
    if total <= p.exempt_threshold:
        return 0, 0
    if total < p.single_threshold:
        return 0, total
    first = mul_bp(total, p.first_split_bp)
    return first, total - first


@dataclass
class DuePayment:
    key: str
    due: date
    label: str
    components: dict[str, int] = field(default_factory=dict)  # es. {"saldo:2026": x, "acconto1:2027": y}
    reliability: str = EST

    @property
    def amount(self) -> int:
        return max(0, sum(self.components.values()))


def build_schedule(years: dict[int, TaxYearData], params: dict[int, TaxParams],
                   first_year: int, last_year: int,
                   acconti_override: dict[int, tuple[int, int]] | None = None
                   ) -> tuple[list[DuePayment], dict[int, TaxResult]]:
    """Scadenze fiscali generate a partire dall'anno operativo `first_year`.

    Per ogni anno d'imposta Y in [first_year-1, last_year]:
    - 30/06 Y+1: saldo Y + primo acconto Y+1
    - 30/11 Y+1: secondo (o unico) acconto Y+1
    Il saldo Y e' l'imposta Y meno gli acconti dovuti (o versati, se maggiori)
    per Y: un acconto non versato resta una sua obbligazione e non viene
    ricontato nel saldo. Un saldo a credito compensa gli acconti successivi.
    """
    acconti_override = acconti_override or {}
    results: dict[int, TaxResult] = {}
    prev_income: int | None = None
    for y in sorted(years):
        p = params.get(y) or TaxParams(year=y)
        results[y] = tax_for_year(years[y], p, fallback_income=prev_income)
        if years[y].income is not None:
            prev_income = years[y].income

    def acconti(y: int) -> tuple[int, int]:
        if y in acconti_override:
            return acconti_override[y]
        prev = results.get(y - 1)
        if prev is None:
            return 0, 0
        return acconti_storico(prev.effective_tax, params.get(y) or TaxParams(year=y))

    out: list[DuePayment] = []
    for y in range(first_year - 1, last_year + 1):
        p = params.get(y) or TaxParams(year=y)
        pn = params.get(y + 1) or TaxParams(year=y + 1)
        r = results.get(y)
        d = years.get(y)
        a1, a2 = acconti(y)
        if d is not None and d.acconti_final:
            credited = d.acconti_paid
        else:
            credited = max(a1 + a2, d.acconti_paid if d else 0)
        saldo = (r.effective_tax - credited) if r else 0
        n1, n2 = acconti(y + 1)
        credit = min(0, saldo + n1)  # credito residuo dopo il primo acconto
        out.append(DuePayment(
            key=f"tax:{p.saldo_date().isoformat()}", due=p.saldo_date(),
            label=f"Tasse: saldo {y} e 1° acconto {y + 1}",
            components={f"saldo:{y}": saldo, f"acconto1:{y + 1}": n1},
            reliability=r.reliability if r else EST))
        out.append(DuePayment(
            key=f"tax:{pn.acc2_date().isoformat()}", due=pn.acc2_date(),
            label=f"Tasse: 2° acconto {y + 1}" if n1 else f"Tasse: acconto {y + 1}",
            components={f"acconto2:{y + 1}": max(0, n2 + credit)}))
    return sorted(out, key=lambda x: x.due), results


def accrued_tax_target(years: dict[int, TaxYearData], params: dict[int, TaxParams],
                       paid_by_year: dict[int, int]) -> int:
    """Debito fiscale maturato e non ancora versato (base del minimo accantonamento)."""
    total = 0
    for y, d in sorted(years.items()):
        p = params.get(y) or TaxParams(year=y)
        r = tax_for_year(d, p)
        total += max(0, r.effective_tax - paid_by_year.get(y, 0))
    return total
