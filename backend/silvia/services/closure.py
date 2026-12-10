"""Chiusura settimanale e piano dei trasferimenti."""
from __future__ import annotations

from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import clock
from ..engine import allocation as al
from ..engine.forecast import shortfall_advance
from ..engine.money import fmt_eur, mul_bp
from ..engine.transfers import EnvelopeTarget, apply_partial, plan_transfers
from ..models import (BankAccount, BankTransfer, ContainerAllocation, DistributionRuleRow, ExpenseObligation,
                      SavingsContainer, ServiceSession, WeeklyClosure)
from . import fiscal
from . import ledger as L
from . import obligations as OB
from .catalog import get_setting
from .sessions import DomainError


def closure_week_for(db: Session, today: date) -> date:
    """Settimana da chiudere: la corrente; lun-mer si propone la precedente se non chiusa."""
    ws = today - timedelta(days=today.weekday())
    if today.weekday() <= 2:
        prev = db.scalar(select(WeeklyClosure).where(WeeklyClosure.week_start == ws - timedelta(days=7)))
        if prev is None or prev.status != "chiusa":
            return ws - timedelta(days=7)
    return ws


def get_or_create(db: Session, week_start: date) -> WeeklyClosure:
    if week_start.weekday() != 0:
        raise DomainError("la settimana deve iniziare di lunedì")
    c = db.scalar(select(WeeklyClosure).where(WeeklyClosure.week_start == week_start))
    if c is None:
        c = WeeklyClosure(week_start=week_start, week_end=week_start + timedelta(days=6))
        db.add(c)
        db.flush()
    return c


def distribution_rule(db: Session, when: date) -> al.DistributionRule:
    row = db.scalar(select(DistributionRuleRow).where(DistributionRuleRow.valid_from <= when)
                    .order_by(DistributionRuleRow.valid_from.desc()))
    if row is None:
        return al.DistributionRule()
    return al.DistributionRule(row.casa_bp, row.risparmi_bp, row.libero_bp)


def _preferences(db: Session) -> dict[str, list[str]]:
    return {e.code: list(e.accepted_accounts or []) for e in db.scalars(select(SavingsContainer))}


def reserve_bp(db: Session, year: int) -> int:
    """Quota marginale prudenziale per imposte e contributi sui compensi."""
    _, _, tparams, pparams, _ = fiscal.build_data(db, date(year, 12, 31) if year < clock.today().year else clock.today())
    tp = tparams.get(year)
    pp = pparams.get(year)
    if tp is None or pp is None:
        return 0
    sogg = mul_bp(tp.coefficient_bp, pp.sogg_rate_bp)
    taxable = tp.coefficient_bp - sogg
    return sogg + mul_bp(taxable, tp.rate_bp)


def preview(db: Session, closure: WeeklyClosure, extra_advance: list[tuple[str, int]] | None = None) -> dict:
    """Calcola (senza salvare) l'allocazione della settimana."""
    d = closure.week_end
    today = clock.today()
    OB.regenerate(db, today)
    cells = L.cells(db)
    sts, idx, _ = OB.statuses(db, d, cells)
    env_bal = L.envelope_balances(cells)
    targets = fiscal.accrual_targets(db, min(today, d) if d.year == today.year else d)
    reqs = al.build_requirements(sts, targets, env_bal)
    pool_cells = {a: v for (a, e), v in cells.items() if e == L.DA_DISTRIBUIRE}
    available = sum(pool_cells.values())
    advance_targets = None
    if get_setting(db, "forecast_advance_enabled"):
        advance_targets = _forecast_advance(db, sts, d)
    if extra_advance:
        advance_targets = (advance_targets or []) + [(e, a, "anticipo scelto da te") for e, a in extra_advance]
    rule = distribution_rule(db, d)
    res = al.allocate(available, reqs, rule, advance_targets, int(get_setting(db, "advance_cap_bp") or 5000))
    week_receipts = _week_receipts(db, closure)
    prev = db.scalar(select(WeeklyClosure).where(WeeklyClosure.week_start < closure.week_start,
                                                 WeeklyClosure.status == "chiusa")
                     .order_by(WeeklyClosure.week_start.desc()))
    names = {e.code: e.name for e in db.scalars(select(SavingsContainer))}
    by_env: dict[str, int] = {}
    for line in res.lines:
        by_env[line.envelope] = by_env.get(line.envelope, 0) + line.amount
    explanation = _explain(res, prev, names, week_receipts)
    return {
        "week_start": closure.week_start.isoformat(), "week_end": d.isoformat(),
        "available": res.available, "week_receipts": week_receipts,
        "pool_negative": min(0, available),
        "required_total": res.required_total, "professional": res.allocated_professional,
        "uncovered": res.uncovered, "net": res.net_distributable,
        "casa": res.casa, "risparmi": res.risparmi, "libero": res.libero,
        "rule": {"casa_bp": rule.casa_bp, "risparmi_bp": rule.risparmi_bp, "libero_bp": rule.libero_bp},
        "advance": res.advance, "advance_reason": res.advance_reason,
        "by_envelope": [{"code": k, "name": names.get(k, k), "amount": v} for k, v in by_env.items()],
        "lines": [{"envelope": l.envelope, "name": names.get(l.envelope, l.envelope), "amount": l.amount,
                   "required": l.required, "priority": l.priority, "label": l.label,
                   "obligation_id": int(l.obligation_id) if l.obligation_id else None} for l in res.lines],
        "uncovered_items": [{"envelope": r.envelope, "name": names.get(r.envelope, r.envelope), "amount": r.amount,
                             "label": r.label, "due": r.due.isoformat() if r.due else None,
                             "priority": r.priority} for r in res.uncovered_items],
        "explanation": explanation,
        "reserve": sum(v for (a, e), v in cells.items() if e == L.RISERVA and v > 0),
        "reserve_cover": sum(x[2] for x in reserve_plan(db, closure, cells)),
        "_result": res, "_pool": pool_cells,
    }


def _week_receipts(db: Session, closure: WeeklyClosure) -> int:
    from ..models import Receipt
    q = select(Receipt).where(Receipt.date >= closure.week_start, Receipt.date <= closure.week_end,
                              Receipt.voided.is_(False))
    return sum(r.amount for r in db.scalars(q))


def _forecast_advance(db: Session, sts, d: date):
    """Se nelle prossime 8 settimane le scadenze superano gli incassi prudenziali attesi
    (crediti aperti), propone un anticipo limitato."""
    horizon = d + timedelta(weeks=8)
    due = [(s.obligation.envelope, s.obligation.due, s.residual - s.weekly_quota, s.obligation.name)
           for s in sts if d + timedelta(days=7) < s.obligation.due <= horizon and s.residual - s.weekly_quota > 0
           and s.obligation.kind != al.KIND_COMMISSION]
    if not due:
        return None
    open_recv = db.scalars(select(ServiceSession).where(ServiceSession.cancelled.is_(False),
                                                        ServiceSession.collected < ServiceSession.total)).all()
    expected = sum(s.total - s.collected for s in open_recv) * 9 // 10
    # ritmo recente degli incassi (ultime 8 settimane) come stima prudenziale (80%)
    from ..models import Receipt
    recent = sum(r.amount for r in db.scalars(select(Receipt).where(
        Receipt.date > d - timedelta(weeks=8), Receipt.date <= d, Receipt.voided.is_(False))))
    expected += recent * 8 // 10
    adv = shortfall_advance(due, expected, reserve_bp(db, d.year) + 1500)
    return adv or None


def _explain(res: al.AllocationResult, prev: WeeklyClosure | None, names: dict, week_receipts: int) -> list[str]:
    msgs: list[str] = []
    if res.available <= 0 and week_receipts > 0:
        msgs.append(f"Gli incassi della settimana ({fmt_eur(week_receipts)}) sono serviti a pagare spese "
                    "che non avevano ancora un accantonamento sufficiente.")
    elif res.available <= 0:
        msgs.append("Questa settimana non ci sono incassi da distribuire.")
    if res.uncovered:
        msgs.append(f"Gli incassi non bastano a coprire tutti gli accantonamenti: mancano {fmt_eur(res.uncovered)}. "
                    "Per questo non c'è nulla da distribuire a casa, risparmi e spese libere; "
                    "il fabbisogno verrà ripartito sulle prossime settimane.")
    if res.advance:
        msgs.append(f"Accantono {fmt_eur(res.advance)} in anticipo: {res.advance_reason}.")
    if prev and prev.summary:
        pn = prev.summary.get("net", 0)
        if res.net_distributable and pn and abs(res.net_distributable - pn) * 100 > 30 * max(pn, 1):
            more = res.net_distributable > pn
            word, why = ("più", "hai incassato di più") if more else ("meno", "ci sono più accantonamenti o meno incassi")
            msgs.append(f"Il netto da distribuire è {word} alto della settimana scorsa ({fmt_eur(pn)}): {why}.")
    if not msgs and res.net_distributable:
        msgs.append("Tutte le quote della settimana sono coperte.")
    return msgs


def close(db: Session, closure: WeeklyClosure, extra_advance: list[tuple[str, int]] | None = None) -> dict:
    """Chiude la settimana in modo idempotente: richiamarla due volte non duplica nulla."""
    if closure.status == "chiusa":
        return closure.summary
    p = preview(db, closure, extra_advance)
    res: al.AllocationResult = p["_result"]
    alloc_pairs = [(l.envelope, l.amount) for l in res.lines]
    alloc_pairs += [(L.CASA, res.casa), (L.RISPARMI, res.risparmi), (L.LIBERO, res.libero)]
    alloc_pairs = [(e, a) for e, a in alloc_pairs if a > 0]
    cells = al.assign_cells(p["_pool"], alloc_pairs, _preferences(db))
    lines = []
    for acct, env, amt in cells:
        lines += [(acct, L.DA_DISTRIBUIRE, -amt), (acct, env, amt)]
    version = closure.version + 1
    tx = L.post(db, closure.week_end, "allocazione", f"Chiusura settimana {closure.week_start:%d/%m/%Y}",
                lines, closure_id=closure.id, idem=f"closure:{closure.id}:v{version}") if lines else None
    for l in res.lines:
        env = db.scalar(select(SavingsContainer).where(SavingsContainer.code == l.envelope))
        db.add(ContainerAllocation(closure_id=closure.id, version=version, envelope_id=env.id,
                                   obligation_id=l.obligation_id and int(l.obligation_id), priority=l.priority,
                                   required=l.required, allocated=l.amount, label=l.label[:160]))
    summary = {k: v for k, v in p.items() if not k.startswith("_")}
    closure.summary = summary
    closure.version = version
    closure.status = "chiusa"
    closure.closed_at = clock.now()
    closure.allocation_tx_id = tx.id if tx else None
    L.audit(db, "close", "weekly_closure", closure.id, versione=version, netto=res.net_distributable,
            scoperto=res.uncovered)
    db.flush()
    return summary


def reopen(db: Session, closure: WeeklyClosure, reason: str) -> None:
    """Riapertura controllata: storno dell'allocazione, nessuna cancellazione.

    I trasferimenti già eseguiti restano (sono movimenti reali); il piano
    successivo si ricalcola dalla posizione effettiva, senza duplicazioni."""
    if closure.status != "chiusa":
        raise DomainError("la settimana non è chiusa")
    later = db.scalar(select(WeeklyClosure).where(WeeklyClosure.week_start > closure.week_start,
                                                  WeeklyClosure.status == "chiusa"))
    if later is not None:
        raise DomainError("riapri prima le settimane successive")
    if closure.allocation_tx_id:
        L.reverse(db, closure.allocation_tx_id, clock.today(), f"Riapertura settimana: {reason}",
                  idem=f"reopen:{closure.id}:v{closure.version}")
    for a in db.scalars(select(ContainerAllocation).where(ContainerAllocation.closure_id == closure.id,
                                                          ContainerAllocation.version == closure.version)):
        a.active = False
    closure.status = "riaperta"
    closure.allocation_tx_id = None
    L.audit(db, "reopen", "weekly_closure", closure.id, versione=closure.version, motivo=reason)
    db.flush()


# --- trasferimenti ----------------------------------------------------------

def _targets(db: Session, today: date) -> dict[str, EnvelopeTarget]:
    paid = OB.paid_by_obligation(db)
    soon = today + timedelta(days=7)
    cash_needed: dict[str, int] = {}
    envs = {e.id: e for e in db.scalars(select(SavingsContainer))}
    for o in db.scalars(select(ExpenseObligation).where(ExpenseObligation.cancelled.is_(False),
                                                        ExpenseObligation.due_date <= soon)):
        e = envs[o.envelope_id]
        if e.cash_for_payments:
            cash_needed[e.code] = cash_needed.get(e.code, 0) + max(0, o.amount - paid.get(o.id, 0))
    out = {}
    for e in envs.values():
        if e.code == L.DA_DISTRIBUIRE:
            out[e.code] = EnvelopeTarget([], stay=True)
        else:
            out[e.code] = EnvelopeTarget(list(e.accepted_accounts or []),
                                         cash_account="CONTANTI" if e.cash_for_payments else None,
                                         cash_needed=cash_needed.get(e.code, 0))
    return out


def transfer_plan(db: Session, today: date | None = None) -> list[dict]:
    today = today or clock.today()
    cells = L.cells(db)
    accounts = {a.code: a for a in db.scalars(select(BankAccount).order_by(BankAccount.sort))}
    order = [c for c, a in accounts.items() if a.kind != "external"]
    plan = plan_transfers(cells, _targets(db, today), order, int(get_setting(db, "min_transfer_cents") or 0))
    names = {e.code: e.name for e in db.scalars(select(SavingsContainer))}
    out = []
    week = today.isocalendar()
    for t in plan:
        fa, ta = accounts[t.from_account], accounts[t.to_account]
        if ta.kind == "cash":
            verb = "Preleva"
            text = f"Preleva {fmt_eur(t.amount)} da {fa.name}"
        elif fa.kind == "cash":
            verb = "Versa"
            text = f"Versa {fmt_eur(t.amount)} in contanti su {ta.name}"
        elif ta.parent_id == fa.id:
            verb = "Sposta"
            text = f"Sposta {fmt_eur(t.amount)} nel {ta.name}"
        else:
            verb = "Trasferisci"
            text = f"Trasferisci {fmt_eur(t.amount)} da {fa.name} a {ta.name}"
        def _nm(e: str) -> str:
            if e == L.LIBERO and ta.kind not in ("personal", "cash"):
                return "spese pagate con la tua disponibilità"
            if e == L.DA_DISTRIBUIRE:
                return "incassi da distribuire"
            return names.get(e, e)
        parts = [f"{_nm(e)} {fmt_eur(v)}" for e, v in sorted(t.breakdown.items(), key=lambda kv: -kv[1]) if v > 0]
        out.append({"key": f"{t.from_account}>{t.to_account}", "from": t.from_account, "to": t.to_account,
                    "from_name": fa.name, "to_name": ta.name, "amount": t.amount, "verb": verb, "text": text,
                    "breakdown": t.breakdown, "reason": "Per: " + ", ".join(parts),
                    "causale": _causale(t.breakdown, ta, week), "status": "da_effettuare"})
    return out


def _causale(bd: dict[str, int], to: BankAccount, week) -> str:
    if to.kind == "family":
        return f"Contributo casa sett. {week[1]}/{week[0]}"
    if to.kind == "savings":
        return f"Risparmi sett. {week[1]}/{week[0]}"
    if to.kind == "cash":
        return "Prelievo contanti"
    return f"Accantonamento sett. {week[1]}/{week[0]}"


def confirm_transfer(db: Session, *, from_code: str, to_code: str, amount: int | None = None,
                     when: date | None = None, idem: str | None = None, closure_id: int | None = None) -> BankTransfer:
    """Conferma (anche parziale) di un trasferimento proposto. Idempotente."""
    if idem:
        ex = db.scalar(select(BankTransfer).where(BankTransfer.idempotency_key == idem))
        if ex is not None:
            return ex
    when = when or clock.today()
    plan = {p["key"]: p for p in transfer_plan(db, when)}
    p = plan.get(f"{from_code}>{to_code}")
    if p is None:
        raise DomainError("questo trasferimento non è più necessario")
    amt = p["amount"] if amount is None else amount
    if amt <= 0 or amt > p["amount"]:
        raise DomainError("importo non valido")
    from ..engine.transfers import PlannedTransfer
    env_order = [e.code for e in db.scalars(select(SavingsContainer).order_by(SavingsContainer.sort))]
    bd = apply_partial(PlannedTransfer(from_code, to_code, p["amount"], p["breakdown"]), amt, env_order)
    lines = []
    for env, v in bd.items():
        lines += [(from_code, env, -v), (to_code, env, v)]
    accounts = {a.code: a.id for a in db.scalars(select(BankAccount))}
    bt = BankTransfer(date=when, from_account_id=accounts[from_code], to_account_id=accounts[to_code], amount=amt,
                      planned_amount=p["amount"], breakdown=bd, reason=p["reason"][:300], causale=p["causale"],
                      status="effettuato", closure_id=closure_id, idempotency_key=idem)
    db.add(bt)
    db.flush()
    tx = L.post(db, when, "trasferimento", p["text"][:200], lines, ref_type="bank_transfer", ref_id=bt.id,
                idem=f"transfer:{bt.id}")
    bt.ledger_tx_id = tx.id
    L.audit(db, "confirm", "bank_transfer", bt.id, importo=amt, da=from_code, a=to_code)
    db.flush()
    return bt


def cancel_transfer(db: Session, bt: BankTransfer, reason: str) -> None:
    if bt.status == "annullato":
        return
    if bt.ledger_tx_id:
        L.reverse(db, bt.ledger_tx_id, clock.today(), f"Annullato trasferimento: {reason}")
    bt.status = "annullato"
    L.audit(db, "cancel", "bank_transfer", bt.id, motivo=reason)


RESERVE_HORIZON_DAYS = 92


def reserve_plan(db: Session, closure: WeeklyClosure, cells: dict | None = None) -> list[tuple[str, str, int, str]]:
    """Quanto dei fondi non assegnati serve per coprire per intero le scadenze dei prossimi 3 mesi.

    Restituisce (conto, salvadanaio, importo, descrizione), in ordine di scadenza."""
    cells = cells if cells is not None else L.cells(db)
    sts, _, _ = OB.statuses(db, closure.week_end, cells)
    pool = {a: v for (a, e), v in cells.items() if e == L.RISERVA and v > 0}
    horizon = closure.week_end + timedelta(days=RESERVE_HORIZON_DAYS)
    out = []
    for st in sorted(sts, key=lambda x: (x.obligation.due, x.obligation.rank)):
        o = st.obligation
        if st.residual <= 0 or o.due > horizon or o.kind == "commissione":
            continue
        need = st.residual
        for acct in sorted(pool, key=lambda a: -pool[a]):
            take = min(need, pool[acct])
            if take <= 0:
                continue
            out.append((acct, o.envelope, take, o.name))
            pool[acct] -= take
            need -= take
            if not need:
                break
    return out


def use_reserve(db: Session, closure: WeeklyClosure) -> int:
    """Copre per intero le scadenze dei prossimi 3 mesi con i fondi non assegnati.

    È una scelta esplicita dell'utente: sposta solo denaro professionale già presente (RISERVA),
    non tocca mai risparmi o disponibilità personale."""
    from . import payments as PY
    if closure.status == "chiusa":
        raise DomainError("settimana già chiusa")
    OB.regenerate(db, clock.today())
    moved = 0
    for acct, env, amount, name in reserve_plan(db, closure):
        PY.reassign(db, when=clock.today(), account_code=acct, from_env=L.RISERVA, to_env=env,
                    amount=amount, reason=f"copertura {name} con fondi non assegnati")
        moved += amount
    return moved
