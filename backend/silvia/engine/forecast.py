"""Previsione finanziaria rolling (12-24 mesi), scenari, simulazioni, pareggio.

Gli incassi futuri non sono MAI denaro disponibile: servono solo a stimare la
copertura delle scadenze e a proporre eventuali anticipi di accantonamento.
"""
from __future__ import annotations

from dataclasses import dataclass, field, replace
from datetime import date, timedelta

from .dates import add_months, safe_date
from .money import div_ceil, div_round, mul_bp

FREQ_PER_100_WEEKS = {"settimanale": 100, "quindicinale": 50, "mensile": 23, "occasionale": 0}


@dataclass(frozen=True)
class IncomeSource:
    key: str
    weekly_sessions_x100: int   # sedute settimanali x 100 (1 a settimana = 100)
    total: int                  # incasso per seduta (compreso integrativo)
    professional: int
    integrativo: int
    commission: int             # commissione al centro per seduta
    delay_days: int = 7
    monthly_billing: bool = False
    invoice_day: int = 5


@dataclass(frozen=True)
class Scenario:
    key: str
    name: str
    volume_bp: int = 10000
    extra_delay_days: int = 0
    receivables_bp: int = 10000         # quota dei crediti aperti che si prevede di incassare
    holiday_weeks: tuple[date, ...] = ()  # lunedì delle settimane di ferie
    rate_increase_bp: int = 0
    new_weekly_sessions_x100: int = 0
    new_session_total: int = 6000
    extra_monthly_costs: int = 0
    removed_obligation_prefixes: tuple[str, ...] = ()
    removed_from: date | None = None
    savings_bp: int | None = None


def default_holidays(start: date, months: int, august_weeks: int, christmas_weeks: int) -> tuple[date, ...]:
    out: list[date] = []
    for y in range(start.year, start.year + months // 12 + 2):
        d = date(y, 8, 1)
        d += timedelta(days=(7 - d.weekday()) % 7)  # primo lunedì di agosto
        d += timedelta(days=7)  # ferie dalla seconda settimana
        out += [d + timedelta(weeks=i) for i in range(august_weeks)]
        c = date(y, 12, 22)
        c -= timedelta(days=c.weekday())
        out += [c + timedelta(weeks=i) for i in range(christmas_weeks)]
    return tuple(out)


def default_scenarios(start: date, months: int = 24) -> list[Scenario]:
    return [
        Scenario("prudenziale", "Prudenziale", volume_bp=8500, extra_delay_days=14, receivables_bp=9000,
                 holiday_weeks=default_holidays(start, months, 4, 2)),
        Scenario("base", "Base", holiday_weeks=default_holidays(start, months, 3, 1)),
        Scenario("ottimistico", "Ottimistico", volume_bp=11000, extra_delay_days=0,
                 holiday_weeks=default_holidays(start, months, 2, 1)),
    ]


@dataclass(frozen=True)
class ScheduledOutflow:
    key: str
    due: date
    amount: int
    envelope: str
    label: str


@dataclass(frozen=True)
class Receivable:
    expected: date
    amount: int
    commission: int = 0


@dataclass
class MonthRow:
    month: date
    receipts: int = 0
    outflows: int = 0
    commissions: int = 0
    tax_reserve: int = 0
    personal: int = 0
    buffer_end: int = 0
    shortfall: int = 0
    sessions_x100: int = 0


@dataclass
class ForecastResult:
    scenario: str
    months: list[MonthRow] = field(default_factory=list)
    first_shortfall: date | None = None
    total_personal: int = 0
    total_receipts: int = 0


def _weeks_in_month(m: date, holidays: set[date]) -> int:
    d = m
    d += timedelta(days=(7 - d.weekday()) % 7)
    n = 0
    while d.month == m.month:
        if d not in holidays:
            n += 1
        d += timedelta(days=7)
    return n


def run_forecast(start: date, months: int, sources: list[IncomeSource], receivables: list[Receivable],
                 outflows: list[ScheduledOutflow], professional_funds: int, scenario: Scenario,
                 reserve_bp: int, monthly_fixed_hint: int = 0, coverage_months: int = 3) -> ForecastResult:
    """Simulazione mensile.

    buffer = fondi professionali + incassi - uscite - riserva fiscale/previdenziale
    Il netto personale si libera solo quando il buffer copre le uscite dei
    successivi `coverage_months` mesi (stesso principio del motore di allocazione).
    `reserve_bp`: quota marginale per imposte e contributi sui nuovi compensi.
    """
    holidays = set(scenario.holiday_weeks)
    first = date(start.year, start.month, 1)
    rows = [MonthRow(add_months(first, i, 1)) for i in range(months)]
    idx = {(r.month.year, r.month.month): r for r in rows}

    def add(d: date, attr: str, amount: int) -> None:
        r = idx.get((d.year, d.month))
        if r is not None and d >= start:
            setattr(r, attr, getattr(r, attr) + amount)

    srcs = list(sources)
    if scenario.new_weekly_sessions_x100:
        prof = div_round(scenario.new_session_total * 10000, 10400)
        srcs.append(IncomeSource("nuovi", scenario.new_weekly_sessions_x100, scenario.new_session_total,
                                 prof, scenario.new_session_total - prof, 0))
    for r in rows:
        weeks = _weeks_in_month(r.month, holidays)
        for s in srcs:
            n_x100 = mul_bp(s.weekly_sessions_x100 * weeks, scenario.volume_bp)
            if n_x100 <= 0:
                continue
            total = s.total + mul_bp(s.total, scenario.rate_increase_bp)
            prof = s.professional + mul_bp(s.professional, scenario.rate_increase_bp)
            receipts = n_x100 * total // 100
            commission = n_x100 * s.commission // 100
            prof_amt = n_x100 * prof // 100
            r.sessions_x100 += n_x100
            if s.monthly_billing:
                pay = safe_date(*_ym(add_months(r.month, 1, 1)), s.invoice_day) + timedelta(days=s.delay_days + scenario.extra_delay_days)
            else:
                pay = r.month + timedelta(days=14 + s.delay_days + scenario.extra_delay_days)
            add(pay, "receipts", receipts)
            add(pay, "tax_reserve", mul_bp(prof_amt, reserve_bp) + (receipts - prof_amt - 0))
            add(pay + timedelta(days=21), "commissions", commission)
    for rc in receivables:
        amt = mul_bp(rc.amount, scenario.receivables_bp)
        when = max(rc.expected, start) + timedelta(days=scenario.extra_delay_days)
        add(when, "receipts", amt)
        add(when + timedelta(days=21), "commissions", mul_bp(rc.commission, scenario.receivables_bp))
    for o in outflows:
        if scenario.removed_from and any(o.key.startswith(p) for p in scenario.removed_obligation_prefixes) \
                and o.due >= scenario.removed_from:
            continue
        add(o.due, "outflows", o.amount)
    if scenario.extra_monthly_costs:
        for r in rows:
            r.outflows += scenario.extra_monthly_costs
    buffer = professional_funds
    res = ForecastResult(scenario.key, months=rows)
    for i, r in enumerate(rows):
        buffer += r.receipts - r.outflows - r.commissions - r.tax_reserve
        if buffer < 0:
            r.shortfall = -buffer
            if res.first_shortfall is None:
                res.first_shortfall = r.month
        ahead = sum(x.outflows + x.commissions for x in rows[i + 1:i + 1 + coverage_months])
        ahead_in = sum(x.receipts - x.tax_reserve for x in rows[i + 1:i + 1 + coverage_months])
        need = max(0, ahead - ahead_in)
        free = max(0, buffer - need)
        r.personal = free
        buffer -= free
        r.buffer_end = buffer
        res.total_personal += r.personal
        res.total_receipts += r.receipts
    return res


def _ym(d: date) -> tuple[int, int]:
    return d.year, d.month


def shortfall_advance(statuses_due: list[tuple[str, date, int, str]], expected_receipts: int,
                      reserve_bp: int) -> list[tuple[str, int, str]]:
    """Anticipi suggeriti quando le scadenze delle prossime settimane superano
    gli incassi prudenziali attesi nello stesso periodo.

    statuses_due: (envelope, due, residuo non coperto, nome) entro l'orizzonte.
    """
    usable = expected_receipts - mul_bp(expected_receipts, reserve_bp)
    need = sum(x[2] for x in statuses_due)
    gap = need - max(0, usable)
    out: list[tuple[str, int, str]] = []
    if gap <= 0:
        return out
    for env, due, amt, name in sorted(statuses_due, key=lambda x: x[1]):
        if gap <= 0:
            break
        take = min(gap, amt)
        out.append((env, take, f"{name}: gli incassi previsti non bastano a coprirla"))
        gap -= take
    return out


@dataclass(frozen=True)
class BreakEven:
    avg_total: int
    avg_professional: int
    avg_commission: int
    avg_charges: int
    contribution_expenses: int  # margine per seduta dopo commissioni
    contribution_full: int      # margine per seduta dopo commissioni, imposte e contributi
    sessions_expenses: int
    sessions_full: int
    sessions_target: int
    monthly_fixed: int
    target: int


def break_even(mix: list[tuple[int, int, int, int]], monthly_fixed: int, charges_bp: int,
               monthly_target: int) -> BreakEven:
    """mix: (quantità, totale, compenso professionale, commissione) per tipologia."""
    q = sum(m[0] for m in mix) or 1
    avg_total = sum(m[0] * m[1] for m in mix) // q
    avg_prof = sum(m[0] * m[2] for m in mix) // q
    avg_comm = sum(m[0] * m[3] for m in mix) // q
    charges = mul_bp(avg_prof, charges_bp)
    c1 = avg_prof - avg_comm
    c2 = c1 - charges

    def n(amount: int, c: int) -> int:
        return div_ceil(amount, c) if c > 0 else 0

    return BreakEven(avg_total, avg_prof, avg_comm, charges, c1, c2,
                     n(monthly_fixed, c1), n(monthly_fixed, c2), n(monthly_fixed + monthly_target, c2),
                     monthly_fixed, monthly_target)


def break_even_mix(base: tuple[int, int], others: list[tuple[int, int, int]], monthly_fixed: int,
                   charges_bp: int, monthly_target: int) -> tuple[int, int, int]:
    """Sedute "base" (in studio) al mese che servono, dato un mese tipo con le altre prestazioni fisse.

    base: (compenso professionale, commissione) di una seduta base.
    others: (quantità al mese, compenso professionale, commissione) delle altre prestazioni.
    Ritorna le sedute base per coprire: spese fisse; anche imposte e contributi; anche l'obiettivo personale.
    """
    def margin(prof: int, comm: int, charged: bool) -> int:
        return prof - comm - (mul_bp(prof, charges_bp) if charged else 0)

    out = []
    for need, charged in ((monthly_fixed, False), (monthly_fixed, True), (monthly_fixed + monthly_target, True)):
        rest = need - sum(q * margin(p, c, charged) for q, p, c in others)
        unit = margin(base[0], base[1], charged)
        out.append(div_ceil(rest, unit) if rest > 0 and unit > 0 else 0)
    return out[0], out[1], out[2]


def with_overrides(s: Scenario, **kw) -> Scenario:
    return replace(s, **kw)
