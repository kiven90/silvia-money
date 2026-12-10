"""Motore dinamico di allocazione (specifica par. 12-13).

Funzioni pure, senza dipendenze dal database o dal frontend.

Concetti:
- Obligation: un'uscita futura (rata, affitto, imposta, contributo, commissione).
- Ogni salvadanaio (envelope) copre una o piu' obbligazioni; i fondi del
  salvadanaio sono assegnati alle obbligazioni in ordine di scadenza.
- Fabbisogno residuo = max(0, importo - pagato - accantonato).
- Quota settimanale = residuo / chiusure disponibili prima della scadenza.

Priorita':
 1 obbligazioni scadute e non coperte
 2 commissioni al centro e integrativo ENPAP maturati sugli incassi
 3 obbligazioni in scadenza prima della prossima chiusura
 4 quote regolari (spese programmate, tasse, ENPAP, debito maturato)
 5 recupero di accantonamenti arretrati
 6 distribuzione del netto personale (solo se 1-5 interamente coperte)
"""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, timedelta

from .dates import closures_between
from .money import div_ceil, split_by_bp

P_OVERDUE, P_ACCRUED, P_IMMINENT, P_REGULAR, P_RECOVERY, P_ADVANCE = 1, 2, 3, 4, 5, 5

PRIORITY_LABELS = {
    1: "Scadenze passate da coprire",
    2: "Commissioni al centro e integrativo ENPAP",
    3: "Scadenze entro la prossima settimana",
    4: "Accantonamento regolare",
    5: "Recupero arretrati",
}

KIND_COMMISSION = "commissione"
KIND_EXPENSE = "spesa"
KIND_TAX = "tasse"
KIND_PENSION = "enpap"


@dataclass(frozen=True)
class Obligation:
    id: str
    envelope: str
    name: str
    due: date
    amount: int
    paid: int
    funding_start: date
    kind: str = KIND_EXPENSE
    rank: int = 5  # priorita' configurata (1 = massima)

    @property
    def open_amount(self) -> int:
        return max(0, self.amount - self.paid)


@dataclass(frozen=True)
class ObligationStatus:
    obligation: Obligation
    funded: int
    residual: int
    closures_left: int
    weekly_quota: int
    regular_part: int
    recovery_part: int
    priority: int | None
    risk: str  # ok | attenzione | rischio | scaduta

    @property
    def coverage_bp(self) -> int:
        o = self.obligation.open_amount
        return 10000 if o == 0 else (self.funded * 10000) // o


@dataclass(frozen=True)
class Requirement:
    envelope: str
    obligation_id: str | None
    priority: int
    amount: int
    label: str
    due: date | None
    rank: int = 5


def fund_obligations(closure_date: date, obligations: list[Obligation],
                     envelope_balances: dict[str, int]) -> list[ObligationStatus]:
    """Assegna i saldi dei salvadanai alle obbligazioni e calcola le quote."""
    by_env: dict[str, list[Obligation]] = {}
    for o in obligations:
        by_env.setdefault(o.envelope, []).append(o)
    out: list[ObligationStatus] = []
    next_closure = closure_date + timedelta(days=7)
    for env, obs in sorted(by_env.items()):
        remaining = max(0, envelope_balances.get(env, 0))
        for o in sorted(obs, key=lambda x: (x.due, x.rank, x.id)):
            open_amt = o.open_amount
            funded = min(open_amt, remaining)
            remaining -= funded
            residual = open_amt - funded
            closures_left = closures_between(closure_date, o.due)
            quota = regular = recovery = 0
            priority: int | None = None
            if residual > 0:
                if o.due <= closure_date:
                    priority, quota, regular = P_OVERDUE, residual, residual
                elif o.kind == KIND_COMMISSION:
                    priority, quota, regular = P_ACCRUED, residual, residual
                elif o.due <= next_closure:
                    priority, quota, regular = P_IMMINENT, residual, residual
                elif closure_date >= o.funding_start or closures_left <= 1:
                    quota = div_ceil(residual, max(1, closures_left))
                    total_closures = max(1, closures_between(o.funding_start, o.due))
                    regular = min(quota, div_ceil(o.amount, total_closures))
                    recovery = quota - regular
                    priority = P_REGULAR
            risk = _risk(o, residual, quota, closure_date)
            out.append(ObligationStatus(o, funded, residual, closures_left, quota,
                                        regular, recovery, priority, risk))
    return out


def _risk(o: Obligation, residual: int, quota: int, today: date) -> str:
    if residual == 0:
        return "ok"
    if o.due <= today:
        return "scaduta"
    days = (o.due - today).days
    if days <= 14:
        return "rischio"
    if quota * 2 > o.open_amount and days < 60:
        return "attenzione"
    return "ok" if days > 30 else "attenzione"


def build_requirements(statuses: list[ObligationStatus],
                       accrual_targets: dict[str, int],
                       envelope_balances: dict[str, int],
                       accrued_this_week: dict[str, int] | None = None) -> list[Requirement]:
    """Trasforma lo stato delle obbligazioni in fabbisogni per priorita'.

    Per tasse ed ENPAP il fabbisogno della settimana e' il MAGGIORE tra
    (a) le quote delle scadenze e (b) il debito maturato non ancora accantonato:
    le due misure descrivono lo stesso debito e non vanno sommate.
    L'integrativo maturato sugli incassi della settimana viene riclassificato
    in priorita' 2, senza aggiungere importi.
    """
    accrued_this_week = accrued_this_week or {}
    reqs: list[Requirement] = []
    sched_total: dict[str, int] = {}
    for s in statuses:
        if s.priority is None or s.weekly_quota == 0:
            continue
        o = s.obligation
        sched_total[o.envelope] = sched_total.get(o.envelope, 0) + s.weekly_quota
        if s.priority == P_REGULAR:
            if s.regular_part:
                reqs.append(Requirement(o.envelope, o.id, P_REGULAR, s.regular_part, o.name, o.due, o.rank))
            if s.recovery_part:
                reqs.append(Requirement(o.envelope, o.id, P_RECOVERY, s.recovery_part,
                                        f"{o.name} (recupero)", o.due, o.rank))
        else:
            reqs.append(Requirement(o.envelope, o.id, s.priority, s.weekly_quota, o.name, o.due, o.rank))
    for env, target in sorted(accrual_targets.items()):
        need = max(0, target - max(0, envelope_balances.get(env, 0)))
        extra = need - sched_total.get(env, 0)
        if extra > 0:
            reqs.append(Requirement(env, None, P_REGULAR, extra,
                                    "Debito maturato sugli incassi", None, 3))
    # riclassifica l'integrativo maturato della settimana in priorita' 2
    out: list[Requirement] = []
    for env, amount in sorted(accrued_this_week.items()):
        left = amount
        for r in sorted([r for r in reqs if r.envelope == env and r.priority >= P_REGULAR],
                        key=_req_key):
            if left <= 0:
                break
            take = min(left, r.amount)
            reqs.remove(r)
            out.append(Requirement(env, r.obligation_id, P_ACCRUED, take,
                                   "Integrativo ENPAP sugli incassi", r.due, r.rank))
            if r.amount - take:
                reqs.append(Requirement(r.envelope, r.obligation_id, r.priority,
                                        r.amount - take, r.label, r.due, r.rank))
            left -= take
    return sorted(reqs + out, key=_req_key)


def _req_key(r: Requirement):
    return (r.priority, r.due or date.max, r.rank, r.envelope, r.obligation_id or "")


@dataclass(frozen=True)
class DistributionRule:
    casa_bp: int = 2500
    risparmi_bp: int = 2000
    libero_bp: int = 5500

    def validate(self) -> None:
        if min(self.casa_bp, self.risparmi_bp, self.libero_bp) < 0:
            raise ValueError("percentuali negative")
        if self.casa_bp + self.risparmi_bp + self.libero_bp != 10000:
            raise ValueError("le percentuali devono sommare a 100%")


@dataclass
class AllocationLine:
    envelope: str
    amount: int
    priority: int
    label: str
    obligation_id: str | None = None
    required: int = 0


@dataclass
class AllocationResult:
    available: int
    required_total: int
    allocated_professional: int
    uncovered: int
    net_distributable: int
    casa: int
    risparmi: int
    libero: int
    lines: list[AllocationLine] = field(default_factory=list)
    uncovered_items: list[Requirement] = field(default_factory=list)
    advance: int = 0
    advance_reason: str | None = None

    @property
    def distributed(self) -> int:
        return self.casa + self.risparmi + self.libero


ENV_CASA, ENV_RISPARMI, ENV_LIBERO = "CASA", "RISPARMI", "LIBERO"


def allocate(available: int, requirements: list[Requirement], rule: DistributionRule,
             advance_targets: list[tuple[str, int, str]] | None = None,
             advance_cap_bp: int = 5000) -> AllocationResult:
    """Alloca la liquidita' disponibile secondo priorita'.

    - `available`: denaro incassato e non ancora allocato (puo' essere 0).
    - `advance_targets`: anticipi suggeriti dalla previsione (envelope, importo, motivo);
      usati solo dopo aver coperto tutti i fabbisogni, entro `advance_cap_bp` del netto.
    Il netto viene distribuito SOLO se tutti i fabbisogni sono coperti.
    """
    rule.validate()
    remaining = max(0, available)
    lines: list[AllocationLine] = []
    uncovered_items: list[Requirement] = []
    required_total = 0
    for r in sorted(requirements, key=_req_key):
        required_total += r.amount
        take = min(r.amount, remaining)
        remaining -= take
        if take:
            lines.append(AllocationLine(r.envelope, take, r.priority, r.label, r.obligation_id, r.amount))
        if take < r.amount:
            uncovered_items.append(Requirement(r.envelope, r.obligation_id, r.priority,
                                               r.amount - take, r.label, r.due, r.rank))
    uncovered = sum(r.amount for r in uncovered_items)
    allocated_prof = sum(l.amount for l in lines)
    advance = 0
    reason = None
    casa = risp = lib = 0
    if uncovered == 0 and remaining > 0:
        if advance_targets:
            cap = remaining * advance_cap_bp // 10000
            for env, amt, why in advance_targets:
                take = min(amt, cap - advance)
                if take <= 0:
                    break
                lines.append(AllocationLine(env, take, P_ADVANCE, f"Anticipo: {why}", None, amt))
                advance += take
                reason = why
            remaining -= advance
            allocated_prof += advance
        casa, risp, lib = split_by_bp(remaining, [rule.casa_bp, rule.risparmi_bp, rule.libero_bp])
        remaining = 0
    return AllocationResult(max(0, available), required_total, allocated_prof, uncovered,
                            casa + risp + lib, casa, risp, lib, lines, uncovered_items,
                            advance, reason)


def assign_cells(pool_cells: dict[str, int], allocations: list[tuple[str, int]],
                 preferences: dict[str, list[str]]) -> list[tuple[str, str, int]]:
    """Decide da quale conto fisico prelevare ogni allocazione.

    Si preleva prima dai conti preferiti dal salvadanaio (cosi' i contanti
    incassati coprono le commissioni in contanti e si evitano trasferimenti),
    poi dagli altri conti in ordine di saldo decrescente.
    Ritorna (account, envelope, amount).
    """
    cells = {a: v for a, v in pool_cells.items() if v > 0}
    out: list[tuple[str, str, int]] = []
    for env, amount in allocations:
        left = amount
        prefs = preferences.get(env, [])
        order = [a for a in prefs if a in cells] + \
            sorted([a for a in cells if a not in prefs], key=lambda a: (-cells[a], a))
        for acct in order:
            if left == 0:
                break
            take = min(left, cells.get(acct, 0))
            if take > 0:
                cells[acct] -= take
                left -= take
                out.append((acct, env, take))
        if left:
            raise ValueError("liquidita' insufficiente per l'assegnazione ai conti")
    return out
