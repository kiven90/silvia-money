"""Generazione idempotente delle obbligazioni e stato di copertura."""
from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import clock
from ..engine import allocation as al
from ..engine.dates import add_months, safe_date
from ..models import (ExpenseObligation, ExpensePayment, ExpensePaymentItem, RecurringExpense, SavingsContainer)
from . import fiscal
from . import ledger as L
from .catalog import app_start, get_setting

PERIOD_MONTHS = {"monthly": 1, "annual": 12}


def amount_at(rec: RecurringExpense, when: date) -> int:
    amount = rec.amount
    for v in rec.versions:
        if v.valid_from <= when:
            amount = v.amount
    return amount


def occurrences(rec: RecurringExpense, start: date, end: date) -> list[tuple[date, date, bool]]:
    """(scadenza, inizio finanziamento, data confermata) delle occorrenze in [start, end]."""
    out: list[tuple[date, date, bool]] = []
    first = max(rec.start_date, start)
    last = min(rec.end_date or end, end)
    confirmed = rec.date_confirmed and rec.day is not None
    day = rec.day or 1  # data non nota: prudenzialmente il primo del mese
    if rec.frequency == "once":
        d = safe_date(rec.start_date.year, rec.month or rec.start_date.month, day) if rec.month else rec.start_date
        if first <= d <= last or (d < first and rec.start_date >= start - timedelta(days=366)):
            out.append((d, d - timedelta(days=90), confirmed))
        return out
    if rec.frequency == "monthly":
        months = list(range(1, 13))
    elif rec.frequency == "annual":
        months = [rec.month or ((first.month + 1) % 12 + 1)]
    else:
        months = sorted(rec.months or [])
    if not months:
        return out
    cur = date(first.year, first.month, 1)
    prev_due: date | None = None
    while cur <= last:
        if cur.month in months:
            due = safe_date(cur.year, cur.month, day)
            if first <= due <= last or (due < first and due.month == first.month and due.year == first.year):
                if prev_due is None:
                    # inizio finanziamento: occorrenza precedente (anche se fuori orizzonte)
                    idx = months.index(cur.month)
                    pm = months[idx - 1]
                    py = cur.year if pm < cur.month else cur.year - 1
                    prev_due = safe_date(py, pm, day)
                out.append((due, prev_due, confirmed))
                prev_due = due
        cur = add_months(cur, 1, 1)
    return [(d, f, c) for d, f, c in out
            if not (rec.suspended_from and rec.suspended_from <= d <= (rec.suspended_to or date.max))]


def regenerate(db: Session, today: date) -> None:
    """Rigenera obbligazioni da spese ricorrenti, imposte e contributi.

    Idempotente (chiave sorgente unica). Non altera obbligazioni già pagate,
    ne' importi confermati: lo storico non viene mai modificato retroattivamente.
    """
    start = app_start(db)
    horizon = add_months(today if today > start else start, int(get_setting(db, "horizon_months") or 24))
    paid = paid_by_obligation(db)
    existing = {o.source_key: o for o in db.scalars(select(ExpenseObligation))}
    seen: set[str] = set()

    def upsert(key: str, **kw) -> None:
        seen.add(key)
        o = existing.get(key)
        if o is None:
            o = ExpenseObligation(source_key=key, **kw)
            db.add(o)
            existing[key] = o
            return
        if paid.get(o.id, 0) >= o.amount and o.amount > 0:
            return  # già pagata: storico immutabile
        for k, v in kw.items():
            if k == "estimated_amount" and paid.get(o.id, 0) > 0 and v < paid.get(o.id, 0):
                v = paid.get(o.id, 0)
            setattr(o, k, v)
        o.cancelled = False

    for rec in db.scalars(select(RecurringExpense)):
        if not rec.active:
            continue
        for due, fstart, confirmed in occurrences(rec, start, horizon):
            upsert(f"exp:{rec.id}:{due.year}-{due.month:02d}", kind="spesa", name=rec.name,
                   envelope_id=rec.envelope_id, recurring_id=rec.id, due_date=due, funding_start=fstart,
                   estimated_amount=amount_at(rec, due), priority=rec.priority, payment_account_id=rec.account_id,
                   date_confirmed=confirmed, reliability="confermato")
    envs = {e.code: e.id for e in db.scalars(select(SavingsContainer))}
    tsched, _, psched, *_ = fiscal.schedules(db, today)
    prev = start - timedelta(days=183)
    for d in tsched:
        if d.due < start or d.due > horizon:
            continue
        upsert(d.key, kind="tasse", name=d.label, envelope_id=envs["TASSE"], due_date=d.due,
               funding_start=prev, estimated_amount=d.amount, components=d.components,
               reliability=d.reliability, priority=1)
        prev = d.due
    prev = start - timedelta(days=153)
    for d in psched:
        if d.due < start or d.due > horizon:
            continue
        upsert(d.key, kind="enpap", name=d.label, envelope_id=envs["ENPAP"], due_date=d.due,
               funding_start=prev, estimated_amount=d.amount, components=d.components,
               reliability=d.reliability, priority=1)
        prev = d.due
    # obbligazioni generate in passato e non più previste (es. spesa terminata): annullate se non pagate
    for key, o in existing.items():
        if key in seen or o.kind == "commissione" or key.startswith("manual:") or o.cancelled:
            continue
        if paid.get(o.id, 0) == 0 and o.due_date >= today:
            o.cancelled = True
    db.flush()


def paid_by_obligation(db: Session) -> dict[int, int]:
    q = (select(ExpensePaymentItem.obligation_id, func.sum(ExpensePaymentItem.amount))
         .join(ExpensePayment).where(ExpensePayment.voided.is_(False))
         .group_by(ExpensePaymentItem.obligation_id))
    return {oid: int(v) for oid, v in db.execute(q)}


def active_obligations(db: Session) -> list[ExpenseObligation]:
    return db.scalars(select(ExpenseObligation).where(ExpenseObligation.cancelled.is_(False))
                      .order_by(ExpenseObligation.due_date)).all()


def engine_obligations(db: Session) -> tuple[list[al.Obligation], dict[str, ExpenseObligation]]:
    paid = paid_by_obligation(db)
    envs = {e.id: e.code for e in db.scalars(select(SavingsContainer))}
    out, idx = [], {}
    for o in active_obligations(db):
        p = paid.get(o.id, 0)
        if p >= o.amount:
            continue
        kind = {"commissione": al.KIND_COMMISSION, "tasse": al.KIND_TAX, "enpap": al.KIND_PENSION}.get(o.kind, al.KIND_EXPENSE)
        out.append(al.Obligation(str(o.id), envs[o.envelope_id], o.name, o.due_date, o.amount, p,
                                 o.funding_start, kind, o.priority))
        idx[str(o.id)] = o
    return out, idx


def statuses(db: Session, closure_date: date, cells: dict | None = None):
    c = cells if cells is not None else L.cells(db)
    obs, idx = engine_obligations(db)
    sts = al.fund_obligations(closure_date, obs, L.envelope_balances(c))
    return sts, idx, c


def add_manual_obligation(db: Session, *, name: str, envelope_code: str, due: date, amount: int,
                          funding_start: date | None = None, priority: int = 5, kind: str = "spesa") -> ExpenseObligation:
    env = db.scalar(select(SavingsContainer).where(SavingsContainer.code == envelope_code))
    n = db.scalar(select(func.count(ExpenseObligation.id))) or 0
    o = ExpenseObligation(source_key=f"manual:{n + 1}:{due.isoformat()}:{name[:30]}", kind=kind, name=name,
                          envelope_id=env.id, due_date=due, funding_start=funding_start or min(due, clock.today()),
                          estimated_amount=amount, priority=priority, reliability="confermato")
    db.add(o)
    db.flush()
    L.audit(db, "create", "obligation", o.id, importo=amount)
    return o


def envelope_view(db: Session, closure_date: date) -> list[dict]:
    sts, idx, c = statuses(db, closure_date)
    bal = L.envelope_balances(c)
    by_env: dict[str, list] = defaultdict(list)
    for s in sts:
        by_env[s.obligation.envelope].append(s)
    out = []
    for e in db.scalars(select(SavingsContainer).order_by(SavingsContainer.sort)):
        if not e.active and not bal.get(e.code):
            continue
        items = sorted(by_env.get(e.code, []), key=lambda s: s.obligation.due)
        nxt = items[0] if items else None
        out.append({
            "code": e.code, "name": e.name, "kind": e.kind, "icon": e.icon,
            "balance": bal.get(e.code, 0),
            "by_account": {a: v for (a, en), v in c.items() if en == e.code and v},
            "next_due": nxt.obligation.due.isoformat() if nxt else None,
            "next_amount": nxt.obligation.open_amount if nxt else None,
            "next_name": nxt.obligation.name if nxt else None,
            "next_funded": nxt.funded if nxt else None,
            "weekly_quota": sum(s.weekly_quota for s in items),
            "obligations": [{
                "id": int(s.obligation.id), "name": s.obligation.name, "due": s.obligation.due.isoformat(),
                "amount": s.obligation.amount, "paid": s.obligation.paid, "funded": s.funded,
                "residual": s.residual, "weekly_quota": s.weekly_quota, "risk": s.risk,
                "reliability": idx[s.obligation.id].reliability,
                "date_confirmed": idx[s.obligation.id].date_confirmed,
            } for s in items],
        })
    return out
