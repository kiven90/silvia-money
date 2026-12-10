"""Prestazioni, fatture e incassi."""
from __future__ import annotations

import uuid
from collections import defaultdict
from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import clock
from ..engine.dates import add_months, month_end, safe_date, week_start
from ..engine.money import mul_bp
from ..engine.pension import default_params
from ..engine.pricing import Price, commission_on, compute_price, cumulative_parts, receipt_parts
from ..engine.status import SessionFacts, derive_status
from ..models import (BankAccount, ExpenseObligation, Invoice, InvoiceLine, Patient, PensionYear, Receipt,
                      ReceiptAllocation, SavingsContainer, ServiceSession, ServiceType)
from . import ledger as L
from .catalog import get_setting


class DomainError(ValueError):
    pass


def integr_rate(db: Session, year: int) -> int:
    row = db.get(PensionYear, year)
    return row.integr_rate_bp if row else default_params(year).integr_rate_bp


def session_price(s: ServiceSession) -> Price:
    return Price(s.professional, s.integrativo, s.bollo, s.total)


def expected_dates(st: ServiceType, d: date) -> tuple[date | None, date | None, bool]:
    """(data prevista fattura, data prevista incasso, fatturazione mensile)."""
    if st.billing_mode == "monthly":
        inv = safe_date(*_next_month(d), st.invoice_day)
        return inv, inv + timedelta(days=st.collection_days), True
    return d, d + timedelta(days=st.collection_days), False


def _next_month(d: date) -> tuple[int, int]:
    n = add_months(date(d.year, d.month, 1), 1, 1)
    return n.year, n.month


def create_session(db: Session, *, service_type_id: int, when: date, patient_id: int | None = None,
                   rate: int | None = None, enpap_mode: str | None = None, studio_id: int | None = None,
                   client_label: str | None = None, note: str | None = None, bollo: int | None = None,
                   account_id: int | None = None) -> ServiceSession:
    st = db.get(ServiceType, service_type_id)
    if st is None:
        raise DomainError("tipologia inesistente")
    patient = db.get(Patient, patient_id) if patient_id else None
    if patient_id and patient is None:
        raise DomainError("paziente inesistente")
    r = rate if rate is not None else (patient.custom_rate if patient and patient.custom_rate is not None else st.rate)
    mode = enpap_mode or (patient.enpap_mode if patient and patient.enpap_mode else st.enpap_mode)
    inv_date, coll_date, monthly = expected_dates(st, when)
    bp = integr_rate(db, (inv_date or when).year)
    price = compute_price(r, mode, bp, st.bollo if bollo is None else bollo)
    s = ServiceSession(
        uid=uuid.uuid4().hex[:12], patient_id=patient_id, client_label=client_label or st.client_name,
        date=when, service_type_id=st.id,
        studio_id=studio_id if studio_id is not None else (patient.studio_id if patient else st.studio_id),
        rate=r, enpap_mode=mode, integr_bp=bp, professional=price.professional, integrativo=price.integrativo,
        bollo=price.bollo, total=price.total, monthly_billing=monthly, expected_invoice_date=inv_date,
        expected_collection=coll_date,
        default_account_id=account_id or (patient.payment_account_id if patient else None) or st.default_account_id,
        commission_bp=st.commission_bp, commission_base=st.commission_base,
        commission_due_days=st.commission_due_days, note=note)
    db.add(s)
    db.flush()
    L.audit(db, "create", "session", s.id, tipo=st.code, totale=s.total)
    return s


def reprice(db: Session, s: ServiceSession, *, rate: int | None = None, enpap_mode: str | None = None,
            invoice_date: date | None = None) -> None:
    """Ricalcola il prezzo di una prestazione non ancora incassata."""
    if s.collected:
        raise DomainError("la prestazione ha gia' incassi: registra un rimborso o una rettifica")
    if rate is not None:
        s.rate = rate
    if enpap_mode is not None:
        s.enpap_mode = enpap_mode
    bp = integr_rate(db, (invoice_date or s.expected_invoice_date or s.date).year)
    p = compute_price(s.rate, s.enpap_mode, bp, s.bollo)
    s.integr_bp, s.professional, s.integrativo, s.total = bp, p.professional, p.integrativo, p.total


def update_session(db: Session, s: ServiceSession, *, when: date | None = None, rate: int | None = None,
                   enpap_mode: str | None = None, studio_id: int | None = None, note: str | None = None) -> None:
    if s.cancelled:
        raise DomainError("prestazione annullata")
    before = {"data": s.date.isoformat(), "totale": s.total}
    if when is not None and when != s.date:
        st = s.service_type
        s.date = when
        if not s.invoice_line:
            s.expected_invoice_date, s.expected_collection, _ = expected_dates(st, when)
    if rate is not None or enpap_mode is not None:
        reprice(db, s, rate=rate, enpap_mode=enpap_mode)
    if studio_id is not None:
        s.studio_id = studio_id
    if note is not None:
        s.note = note
    L.audit(db, "update", "session", s.id, prima=before, dopo={"data": s.date.isoformat(), "totale": s.total})


def cancel_session(db: Session, s: ServiceSession, reason: str) -> None:
    if s.collected:
        raise DomainError("prima annulla o rimborsa gli incassi collegati")
    s.cancelled = True
    s.cancel_reason = reason
    L.audit(db, "cancel", "session", s.id, motivo=reason)


def duplicate_week(db: Session, source_week: date, target_week: date) -> list[ServiceSession]:
    """Copia le sedute (non annullate) della settimana indicata nella settimana target."""
    src = db.scalars(select(ServiceSession).where(
        ServiceSession.date >= source_week, ServiceSession.date <= source_week + timedelta(days=6),
        ServiceSession.cancelled.is_(False))).all()
    existing = {(s.patient_id, s.date) for s in db.scalars(select(ServiceSession).where(
        ServiceSession.date >= target_week, ServiceSession.date <= target_week + timedelta(days=6),
        ServiceSession.cancelled.is_(False)))}
    out = []
    for s in src:
        nd = target_week + (s.date - source_week)
        if (s.patient_id, nd) in existing:
            continue
        out.append(create_session(db, service_type_id=s.service_type_id, when=nd, patient_id=s.patient_id,
                                  rate=s.rate, enpap_mode=s.enpap_mode, studio_id=s.studio_id,
                                  client_label=s.client_label))
    return out


def status_of(s: ServiceSession, today: date | None = None) -> str:
    return derive_status(SessionFacts(s.date, s.total, s.collected, s.cancelled, s.monthly_billing,
                                      s.invoice_line is not None, s.expected_collection), today or clock.today())


# --- fatture ----------------------------------------------------------------

def monthly_candidates(db: Session, service_type_id: int, month: date) -> list[ServiceSession]:
    start = date(month.year, month.month, 1)
    return db.scalars(select(ServiceSession).where(
        ServiceSession.service_type_id == service_type_id, ServiceSession.date >= start,
        ServiceSession.date <= month_end(start), ServiceSession.cancelled.is_(False))
        .order_by(ServiceSession.date)).all()


def create_invoice(db: Session, session_ids: list[int], when: date, number: str | None = None,
                   client: str | None = None, period_month: str | None = None) -> Invoice:
    sessions = [db.get(ServiceSession, i) for i in session_ids]
    if not sessions or any(s is None for s in sessions):
        raise DomainError("prestazioni non valide")
    if any(s.invoice_line is not None for s in sessions):
        raise DomainError("una o piu' prestazioni risultano gia' fatturate")
    if any(s.cancelled for s in sessions):
        raise DomainError("prestazione annullata")
    st = sessions[0].service_type
    bp = integr_rate(db, when.year)
    for s in sessions:
        if not s.collected and s.integr_bp != bp:
            reprice(db, s, invoice_date=when)  # aliquota integrativo alla data del documento
    inv = Invoice(number=number, date=when, client=client or st.client_name or "Paziente",
                  period_month=period_month, service_type_id=st.id, integr_bp=bp,
                  professional=sum(s.professional for s in sessions), integrativo=sum(s.integrativo for s in sessions),
                  bollo=sum(s.bollo for s in sessions), total=sum(s.total for s in sessions),
                  expected_collection=when + timedelta(days=st.collection_days))
    db.add(inv)
    db.flush()
    for s in sessions:
        db.add(InvoiceLine(invoice=inv, session=s, amount=s.total))
        s.expected_collection = inv.expected_collection
        s.expected_invoice_date = when
    db.flush()
    L.audit(db, "create", "invoice", inv.id, totale=inv.total, prestazioni=len(sessions))
    return inv


def create_monthly_invoice(db: Session, service_type_id: int, month: date, when: date,
                           number: str | None = None) -> Invoice:
    cands = [s for s in monthly_candidates(db, service_type_id, month) if s.invoice_line is None]
    if not cands:
        raise DomainError("nessuna seduta da fatturare nel mese")
    return create_invoice(db, [s.id for s in cands], when, number, period_month=f"{month.year}-{month.month:02d}")


def invoice_collected(inv: Invoice) -> int:
    return sum(l.session.collected for l in inv.lines)


# --- incassi ----------------------------------------------------------------

def _commission_obligation(db: Session, s: ServiceSession, receipt_date: date) -> None:
    total_comm = sum(a.commission for a in db.scalars(
        select(ReceiptAllocation).join(Receipt).where(ReceiptAllocation.session_id == s.id,
                                                      Receipt.voided.is_(False))))
    key = f"comm:session:{s.uid}"
    ob = db.scalar(select(ExpenseObligation).where(ExpenseObligation.source_key == key))
    env = db.scalar(select(SavingsContainer).where(SavingsContainer.code == "CENTRO"))
    contanti = db.scalar(select(BankAccount).where(BankAccount.code == "CONTANTI"))
    if ob is None:
        if total_comm == 0:
            return
        ob = ExpenseObligation(source_key=key, kind="commissione", name=f"Compenso al centro ({s.service_type.name})",
                               envelope_id=env.id, session_id=s.id,
                               due_date=receipt_date + timedelta(days=s.commission_due_days),
                               funding_start=receipt_date, estimated_amount=total_comm, priority=1,
                               payment_account_id=contanti.id if s.service_type.commission_method == "contanti" else None,
                               reliability="confermato")
        db.add(ob)
    else:
        ob.estimated_amount = total_comm
        ob.cancelled = total_comm == 0
    db.flush()


def register_receipt(db: Session, *, when: date, account_code: str, items: list[tuple[int, int]],
                     note: str | None = None, idem: str | None = None, kind: str = "incasso") -> Receipt:
    """Registra un incasso (anche cumulativo) ripartito su una o piu' prestazioni.

    items: (session_id, importo). Importi negativi = rimborso.
    Al momento dell'incasso la commissione al centro e l'integrativo ENPAP dovuto
    vengono subito accantonati nei rispettivi salvadanai (priorita' 2): non sono
    mai denaro distribuibile.
    """
    if idem:
        ex = db.scalar(select(Receipt).where(Receipt.idempotency_key == idem))
        if ex is not None:
            return ex
    acct = db.scalar(select(BankAccount).where(BankAccount.code == account_code))
    if acct is None or acct.kind in ("external", "family"):
        raise DomainError("conto di incasso non valido")
    if not items:
        raise DomainError("nessuna prestazione selezionata")
    total = sum(a for _, a in items)
    if total == 0:
        raise DomainError("importo nullo")
    rec = Receipt(date=when, amount=total, account_id=acct.id, note=note, idempotency_key=idem, kind=kind)
    db.add(rec)
    db.flush()
    due_rate = integr_rate(db, when.year)
    comm_total = integr_total = 0
    for sid, amount in items:
        s = db.get(ServiceSession, sid)
        if s is None or s.cancelled:
            raise DomainError("prestazione non valida")
        if amount > 0 and s.collected + amount > s.total:
            raise DomainError("importo superiore al residuo da incassare")
        if amount < 0 and s.collected + amount < 0:
            raise DomainError("rimborso superiore all'incassato")
        price = session_price(s)
        parts = receipt_parts(price, s.collected, amount)
        integr_due = parts.integrativo if s.integr_bp == due_rate else mul_bp(parts.professional, due_rate)
        before = commission_on(cumulative_parts(price, s.collected), s.collected, s.commission_bp, s.commission_base)
        after = commission_on(cumulative_parts(price, s.collected + amount), s.collected + amount,
                              s.commission_bp, s.commission_base)
        alloc = ReceiptAllocation(receipt_id=rec.id, session_id=s.id, amount=amount, professional=parts.professional,
                                  integrativo=parts.integrativo, bollo=parts.bollo, integr_due=integr_due,
                                  commission=after - before)
        db.add(alloc)
        s.collected += amount
        db.flush()
        if s.commission_bp:
            _commission_obligation(db, s, when)
        comm_total += after - before
        integr_total += integr_due
    lines = [(acct.code, L.DA_DISTRIBUIRE, total), (L.EXT_CLIENTI, None, -total)]
    if total > 0:
        lines += [(acct.code, L.DA_DISTRIBUIRE, -comm_total), (acct.code, "CENTRO", comm_total),
                  (acct.code, L.DA_DISTRIBUIRE, -integr_total), (acct.code, "ENPAP", integr_total)]
    else:
        lines = _refund_lines(db, acct.code, -total, comm_total, integr_total)
    tx = L.post(db, when, "incasso" if total > 0 else "rimborso",
                "Incasso prestazioni" if total > 0 else "Rimborso a paziente", lines,
                ref_type="receipt", ref_id=rec.id, idem=f"receipt:{rec.id}")
    rec.ledger_tx_id = tx.id
    L.audit(db, "create", "receipt", rec.id, importo=total, conto=acct.code, prestazioni=len(items))
    db.flush()
    return rec


def _refund_lines(db: Session, acct: str, refund: int, comm_delta: int, integr_delta: int) -> list:
    """Uscita di un rimborso: riduce commissione e integrativo accantonati,
    poi il denaro non ancora distribuito, infine la disponibilita' personale."""
    c = L.cells(db)
    env_bal = L.envelope_balances(c)
    lines = [(L.EXT_CLIENTI, None, refund)]
    left = refund
    for env, amt in (("CENTRO", -comm_delta), ("ENPAP", -integr_delta)):
        take = min(left, max(0, amt), max(0, env_bal.get(env, 0)))
        if take:
            lines.append((acct, env, -take))
            left -= take
    take = min(left, max(0, env_bal.get(L.DA_DISTRIBUIRE, 0)))
    if take:
        lines.append((acct, L.DA_DISTRIBUIRE, -take))
        left -= take
    if left:
        lines.append((acct, L.LIBERO, -left))
    return lines


def pay_invoice(db: Session, inv: Invoice, *, when: date, account_code: str, amount: int,
                idem: str | None = None) -> Receipt:
    """Incasso (anche parziale) di una fattura cumulativa: riparte sulle sedute in ordine di data."""
    left = amount
    items = []
    for line in sorted(inv.lines, key=lambda l: (l.session.date, l.session.id)):
        s = line.session
        open_amt = s.total - s.collected
        take = min(open_amt, left)
        if take > 0:
            items.append((s.id, take))
            left -= take
    if left > 0:
        raise DomainError("importo superiore al residuo della fattura")
    return register_receipt(db, when=when, account_code=account_code, items=items, idem=idem,
                            note=f"Fattura {inv.number or inv.id}")


def void_receipt(db: Session, rec: Receipt, reason: str) -> None:
    """Annulla un incasso registrato per errore (storno tracciato)."""
    if rec.voided:
        return
    rec.voided = True
    rec.void_reason = reason
    for a in rec.allocations:
        a.session.collected -= a.amount
    db.flush()
    for a in rec.allocations:
        if a.session.commission_bp:
            _commission_obligation(db, a.session, rec.date)
    if rec.ledger_tx_id:
        L.reverse(db, rec.ledger_tx_id, clock.today(), f"Storno incasso: {reason}")
    L.audit(db, "void", "receipt", rec.id, motivo=reason)


def refund_session(db: Session, s: ServiceSession, *, when: date, account_code: str, amount: int,
                   reason: str) -> Receipt:
    if amount <= 0:
        raise DomainError("importo rimborso non valido")
    return register_receipt(db, when=when, account_code=account_code, items=[(s.id, -amount)],
                            note=f"Rimborso: {reason}", kind="rimborso")


def open_receivables(db: Session) -> list[ServiceSession]:
    return db.scalars(select(ServiceSession).where(ServiceSession.cancelled.is_(False),
                                                   ServiceSession.collected < ServiceSession.total)
                      .order_by(ServiceSession.date)).all()


def receipts_by_year(db: Session) -> dict[int, dict[str, int]]:
    """Componenti incassate per anno (principio di cassa), esclusi gli incassi annullati."""
    out: dict[int, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    q = select(Receipt.date, ReceiptAllocation).join(Receipt).where(Receipt.voided.is_(False))
    for d, a in db.execute(q):
        y = out[d.year]
        y["professional"] += a.professional
        y["integrativo"] += a.integrativo
        y["bollo"] += a.bollo
        y["integr_due"] += a.integr_due
        y["commission"] += a.commission
        y["total"] += a.amount
    return out


def default_receipt_account(db: Session) -> str:
    return get_setting(db, "default_receipt_account") or "ILLIMITY"


def week_of(d: date) -> date:
    return week_start(d)
