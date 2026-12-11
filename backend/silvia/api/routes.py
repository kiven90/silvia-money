"""API REST. Tutti gli importi sono in centesimi interi."""
from __future__ import annotations

import json
from datetime import date, timedelta
from datetime import date as Date
from typing import Any

from fastapi import APIRouter, Depends, File, HTTPException, Request, Response, UploadFile
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from .. import clock, security
from ..db import get_db
from ..engine.dates import week_start
from ..engine.status import LABELS
from ..models import (AuditEvent, BankAccount, BankTransfer, ExpenseCategory, ExpenseObligation, ExpensePayment,
                      Invoice, Patient, PensionYear, Receipt, RecurringExpense, RecurringExpenseVersion,
                      RegulatoryParameter, SavingsContainer, ServiceSession, ServiceType, Studio, TaxYear,
                      WeeklyClosure)
from ..services import backup as BK
from ..services import closure as CL
from ..services import fiscal
from ..services import ledger as L
from ..services import obligations as OB
from ..services import onboarding as ON
from ..services import payments as PY
from ..services import reports as RP
from ..services import sessions as S
from ..services.catalog import get_setting, set_setting

public = APIRouter(prefix="/api")
api = APIRouter(prefix="/api", dependencies=[Depends(security.require_user)])

EDITABLE_SETTINGS = {"default_receipt_account", "hide_names", "horizon_months", "advance_cap_bp",
                     "forecast_advance_enabled", "min_transfer_cents", "personal_target_monthly",
                     "forfettario_threshold", "forfettario_exit_threshold", "enpap_installments",
                     "auto_backup_days", "backup_keep", "theme", "typical_mix"}


def commit(db: Session):
    db.commit()


def _err(e: Exception):
    raise HTTPException(400, str(e))


# --- autenticazione ---------------------------------------------------------

class LoginIn(BaseModel):
    username: str = Field(max_length=80)
    password: str = Field(max_length=200)


class SetupIn(LoginIn):
    code: str = Field(max_length=40)


@public.get("/auth/status")
def auth_status(request: Request, db: Session = Depends(get_db)):
    has_users = security.users_exist(db)
    if not has_users:
        security.setup_code()  # genera il codice su disco al primo avvio
    try:
        s = security.current_session(request, db)
        return {"setup_needed": False, "authenticated": True, "csrf": s.csrf_token}
    except HTTPException:
        return {"setup_needed": not has_users, "authenticated": False}


@public.post("/auth/setup")
def auth_setup(body: SetupIn, request: Request, response: Response, db: Session = Depends(get_db)):
    security.create_first_user(db, body.username, body.password, body.code)
    return security.login(db, request, response, body.username, body.password)


@public.post("/auth/login")
def auth_login(body: LoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    return security.login(db, request, response, body.username, body.password)


@public.post("/auth/logout")
def auth_logout(request: Request, response: Response, db: Session = Depends(get_db)):
    security.logout(db, request, response)
    return {"ok": True}


class PwIn(BaseModel):
    old: str
    new: str


@api.post("/auth/password")
def auth_password(body: PwIn, user_id: int = Depends(security.require_user), db: Session = Depends(get_db)):
    security.change_password(db, user_id, body.old, body.new)
    return {"ok": True}


# --- configurazione ---------------------------------------------------------

def _account(a: BankAccount) -> dict:
    return {"id": a.id, "code": a.code, "name": a.name, "kind": a.kind, "parent_id": a.parent_id,
            "included_in_parent": a.included_in_parent, "can_receive": a.can_receive, "active": a.active}


def _type(t: ServiceType) -> dict:
    return {k: getattr(t, k) for k in ("id", "code", "name", "rate", "billing_mode", "client_name", "collection_days",
                                        "invoice_day", "commission_bp", "commission_base", "commission_method",
                                        "commission_due_days", "enpap_mode", "bollo", "default_account_id",
                                        "studio_id", "active")}


def _patient(p: Patient) -> dict:
    return {"id": p.id, "name": p.display_name, "alias": p.alias, "service_type_id": p.service_type_id,
            "custom_rate": p.custom_rate, "studio_id": p.studio_id, "payment_account_id": p.payment_account_id,
            "enpap_mode": p.enpap_mode, "frequency": p.frequency, "usual_weekday": p.usual_weekday,
            "archived": p.archived, "anonymized": p.anonymized}


@api.get("/bootstrap")
def bootstrap(db: Session = Depends(get_db)):
    return {
        "accounts": [_account(a) for a in db.scalars(select(BankAccount).order_by(BankAccount.sort)) if a.kind != "external"],
        "envelopes": [{"code": e.code, "name": e.name, "kind": e.kind, "active": e.active, "icon": e.icon,
                       "accepted_accounts": e.accepted_accounts}
                      for e in db.scalars(select(SavingsContainer).order_by(SavingsContainer.sort))],
        "studios": [{"id": s.id, "name": s.name, "active": s.active} for s in db.scalars(select(Studio))],
        "service_types": [_type(t) for t in db.scalars(select(ServiceType).order_by(ServiceType.sort))],
        "patients": [_patient(p) for p in db.scalars(select(Patient).order_by(Patient.display_name))],
        "settings": {k: get_setting(db, k) for k in EDITABLE_SETTINGS | {"profile", "confirmations", "app_start"}},
        "onboarding": ON.state(db),
        "status_labels": LABELS,
        "today": clock.today().isoformat(),
        "distribution": CL.distribution_rule(db, clock.today()).__dict__,
    }


@api.put("/settings")
def put_settings(body: dict[str, Any], db: Session = Depends(get_db)):
    for k, v in body.items():
        if k not in EDITABLE_SETTINGS:
            raise HTTPException(400, f"impostazione non modificabile: {k}")
        set_setting(db, k, v)
    L.audit(db, "update", "settings", None, chiavi=sorted(body))
    commit(db)
    return {"ok": True}


class AccountIn(BaseModel):
    name: str = Field(max_length=80)
    kind: str = "bank"
    code: str | None = None
    included_in_parent: bool | None = None
    active: bool = True


@api.post("/accounts")
def add_account(body: AccountIn, db: Session = Depends(get_db)):
    if body.kind not in ("bank", "cash", "savings"):
        raise HTTPException(400, "tipo conto non valido")
    code = (body.code or body.name).upper().replace(" ", "_")[:30]
    if db.scalar(select(BankAccount).where(BankAccount.code == code)):
        raise HTTPException(400, "codice già esistente")
    a = BankAccount(code=code, name=body.name, kind=body.kind, sort=60)
    db.add(a)
    L.audit(db, "create", "account", code)
    commit(db)
    return _account(a)


@api.put("/accounts/{code}")
def edit_account(code: str, body: AccountIn, db: Session = Depends(get_db)):
    a = db.scalar(select(BankAccount).where(BankAccount.code == code))
    if a is None or a.kind == "external":
        raise HTTPException(404, "conto inesistente")
    a.name = body.name
    a.active = body.active
    if body.included_in_parent is not None:
        a.included_in_parent = body.included_in_parent
    L.audit(db, "update", "account", code)
    commit(db)
    return _account(a)


class StudioIn(BaseModel):
    name: str = Field(max_length=80)
    active: bool = True
    monthly_rent: int | None = None
    rent_day: int | None = None


@api.post("/studios")
def add_studio(body: StudioIn, db: Session = Depends(get_db)):
    st = Studio(name=body.name, active=body.active)
    db.add(st)
    db.flush()
    if body.monthly_rent:
        env = db.scalar(select(SavingsContainer).where(SavingsContainer.code == "STUDI"))
        cat = db.scalar(select(ExpenseCategory).where(ExpenseCategory.envelope_id == env.id))
        sella = db.scalar(select(BankAccount).where(BankAccount.code == "SELLA"))
        db.add(RecurringExpense(name=f"Studio {body.name}", category_id=cat.id, envelope_id=env.id,
                                account_id=sella.id, studio_id=st.id, frequency="monthly", day=body.rent_day,
                                amount=body.monthly_rent, start_date=max(clock.today(), date(2027, 1, 1)),
                                priority=3, date_confirmed=bool(body.rent_day)))
    L.audit(db, "create", "studio", st.id)
    commit(db)
    return {"id": st.id}


@api.put("/studios/{sid}")
def edit_studio(sid: int, body: StudioIn, db: Session = Depends(get_db)):
    st = db.get(Studio, sid)
    if st is None:
        raise HTTPException(404, "studio inesistente")
    st.name, st.active = body.name, body.active
    if not body.active:  # disattivazione: termina l'affitto dal mese successivo
        for r in db.scalars(select(RecurringExpense).where(RecurringExpense.studio_id == sid)):
            r.end_date = r.end_date or clock.today()
    L.audit(db, "update", "studio", sid, attivo=body.active)
    commit(db)
    return {"ok": True}


class TypeIn(BaseModel):
    name: str
    rate: int
    billing_mode: str = "individual"
    client_name: str | None = None
    collection_days: int = 7
    invoice_day: int = 5
    commission_bp: int = 0
    commission_base: str = "total"
    commission_method: str = "contanti"
    commission_due_days: int = 21
    enpap_mode: str = "included"
    bollo: int = 0
    default_account_id: int | None = None
    studio_id: int | None = None
    active: bool = True


@api.post("/service-types")
def add_type(body: TypeIn, db: Session = Depends(get_db)):
    t = ServiceType(code=f"T{len(db.scalars(select(ServiceType)).all()) + 1}_{body.name[:10].upper()}", **body.model_dump())
    db.add(t)
    L.audit(db, "create", "service_type", t.code)
    commit(db)
    return _type(t)


@api.put("/service-types/{tid}")
def edit_type(tid: int, body: TypeIn, db: Session = Depends(get_db)):
    """Le tariffe modificate valgono solo per le nuove prestazioni (le registrate conservano il proprio prezzo)."""
    t = db.get(ServiceType, tid)
    if t is None:
        raise HTTPException(404, "tipologia inesistente")
    for k, v in body.model_dump().items():
        setattr(t, k, v)
    L.audit(db, "update", "service_type", tid)
    commit(db)
    return _type(t)


# --- pazienti ---------------------------------------------------------------

class PatientIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    alias: str | None = Field(default=None, max_length=40)
    service_type_id: int
    custom_rate: int | None = None
    studio_id: int | None = None
    payment_account_id: int | None = None
    enpap_mode: str | None = None
    frequency: str = "settimanale"
    usual_weekday: int | None = None
    archived: bool = False


@api.post("/patients")
def add_patient(body: PatientIn, db: Session = Depends(get_db)):
    p = Patient(display_name=body.name.strip(), **body.model_dump(exclude={"name"}))
    db.add(p)
    db.flush()
    L.audit(db, "create", "patient", p.id)
    commit(db)
    return _patient(p)


@api.put("/patients/{pid}")
def edit_patient(pid: int, body: PatientIn, db: Session = Depends(get_db)):
    p = db.get(Patient, pid)
    if p is None:
        raise HTTPException(404, "paziente inesistente")
    p.display_name = body.name.strip()
    for k, v in body.model_dump(exclude={"name"}).items():
        setattr(p, k, v)
    L.audit(db, "update", "patient", pid)
    commit(db)
    return _patient(p)


@api.post("/patients/{pid}/anonymize")
def anonymize_patient(pid: int, db: Session = Depends(get_db)):
    """Sostituisce il nominativo con un codice: i dati economici restano per gli obblighi di conservazione."""
    p = db.get(Patient, pid)
    if p is None:
        raise HTTPException(404, "paziente inesistente")
    p.display_name = p.alias or f"Paziente P{p.id:04d}"
    p.anonymized = True
    p.archived = True
    L.audit(db, "anonymize", "patient", pid)
    commit(db)
    return _patient(p)


# --- prestazioni ------------------------------------------------------------

def _session(s: ServiceSession, today: Date | None = None) -> dict:
    return {"id": s.id, "uid": s.uid, "date": s.date.isoformat(), "patient_id": s.patient_id,
            "patient": s.patient.display_name if s.patient else (s.client_label or ""),
            "alias": (s.patient.alias if s.patient else None),
            "service_type_id": s.service_type_id, "type": s.service_type.name, "studio_id": s.studio_id,
            "rate": s.rate, "enpap_mode": s.enpap_mode, "professional": s.professional,
            "integrativo": s.integrativo, "bollo": s.bollo, "total": s.total, "collected": s.collected,
            "due": s.total - s.collected, "status": S.status_of(s, today),
            "expected_collection": s.expected_collection.isoformat() if s.expected_collection else None,
            "expected_invoice": s.expected_invoice_date.isoformat() if s.expected_invoice_date else None,
            "invoice_id": s.invoice_line.invoice_id if s.invoice_line else None,
            "monthly_billing": s.monthly_billing, "commission_bp": s.commission_bp,
            "default_account_id": s.default_account_id, "cancelled": s.cancelled, "note": s.note}


@api.get("/sessions")
def list_sessions(start: Date | None = None, end: Date | None = None, patient_id: int | None = None,
                  type_id: int | None = None, status: str | None = None, q: str | None = None,
                  open_only: bool = False, limit: int = 300, db: Session = Depends(get_db)):
    qry = select(ServiceSession).outerjoin(Patient).order_by(ServiceSession.date.desc(), ServiceSession.id.desc())
    if start:
        qry = qry.where(ServiceSession.date >= start)
    if end:
        qry = qry.where(ServiceSession.date <= end)
    if patient_id:
        qry = qry.where(ServiceSession.patient_id == patient_id)
    if type_id:
        qry = qry.where(ServiceSession.service_type_id == type_id)
    if open_only:
        qry = qry.where(ServiceSession.cancelled.is_(False), ServiceSession.collected < ServiceSession.total)
    if q:
        like = f"%{q}%"
        qry = qry.where(or_(Patient.display_name.ilike(like), Patient.alias.ilike(like),
                            ServiceSession.client_label.ilike(like)))
    rows = [_session(s) for s in db.scalars(qry.limit(min(limit, 2000)))]
    if status:
        rows = [r for r in rows if r["status"] == status]
    return rows


class SessionIn(BaseModel):
    service_type_id: int
    date: Date
    patient_id: int | None = None
    rate: int | None = None
    enpap_mode: str | None = None
    studio_id: int | None = None
    client_label: str | None = None
    note: str | None = None


@api.post("/sessions")
def add_sessions(body: list[SessionIn], db: Session = Depends(get_db)):
    try:
        out = [S.create_session(db, service_type_id=b.service_type_id, when=b.date, patient_id=b.patient_id,
                                rate=b.rate, enpap_mode=b.enpap_mode, studio_id=b.studio_id,
                                client_label=b.client_label, note=b.note) for b in body]
    except S.DomainError as e:
        _err(e)
    commit(db)
    return [_session(s) for s in out]


class SessionEdit(BaseModel):
    date: Date | None = None
    rate: int | None = None
    enpap_mode: str | None = None
    studio_id: int | None = None
    note: str | None = None


@api.put("/sessions/{sid}")
def edit_session(sid: int, body: SessionEdit, db: Session = Depends(get_db)):
    s = db.get(ServiceSession, sid)
    if s is None:
        raise HTTPException(404, "prestazione inesistente")
    try:
        S.update_session(db, s, when=body.date, rate=body.rate, enpap_mode=body.enpap_mode,
                         studio_id=body.studio_id, note=body.note)
    except S.DomainError as e:
        _err(e)
    commit(db)
    return _session(s)


class ReasonIn(BaseModel):
    reason: str = Field(min_length=1, max_length=200)


@api.post("/sessions/{sid}/cancel")
def cancel_session(sid: int, body: ReasonIn, db: Session = Depends(get_db)):
    s = db.get(ServiceSession, sid)
    if s is None:
        raise HTTPException(404, "prestazione inesistente")
    try:
        S.cancel_session(db, s, body.reason)
    except S.DomainError as e:
        _err(e)
    commit(db)
    return _session(s)


class DupIn(BaseModel):
    source_week: Date
    target_week: Date


@api.post("/sessions/duplicate-week")
def duplicate_week(body: DupIn, db: Session = Depends(get_db)):
    out = S.duplicate_week(db, week_start(body.source_week), week_start(body.target_week))
    commit(db)
    return [_session(s) for s in out]


# --- fatture e incassi ------------------------------------------------------

def _invoice(i: Invoice) -> dict:
    collected = S.invoice_collected(i)
    return {"id": i.id, "number": i.number, "date": i.date.isoformat(), "client": i.client,
            "period_month": i.period_month, "total": i.total, "professional": i.professional,
            "integrativo": i.integrativo, "collected": collected, "due": i.total - collected,
            "expected_collection": i.expected_collection.isoformat() if i.expected_collection else None,
            "sessions": len(i.lines), "cancelled": i.cancelled}


@api.get("/invoices")
def list_invoices(open_only: bool = False, db: Session = Depends(get_db)):
    rows = [_invoice(i) for i in db.scalars(select(Invoice).order_by(Invoice.date.desc()))]
    return [r for r in rows if r["due"] > 0] if open_only else rows


@api.get("/invoices/monthly-candidates")
def monthly_candidates(db: Session = Depends(get_db)):
    today = clock.today()
    out = []
    for st in db.scalars(select(ServiceType).where(ServiceType.billing_mode == "monthly")):
        months: dict[str, list] = {}
        for s in db.scalars(select(ServiceSession).where(ServiceSession.service_type_id == st.id,
                                                         ServiceSession.cancelled.is_(False))):
            if s.invoice_line is None:
                months.setdefault(f"{s.date.year}-{s.date.month:02d}", []).append(s)
        for m, ss in sorted(months.items()):
            y, mo = map(int, m.split("-"))
            out.append({"service_type_id": st.id, "name": st.name, "month": m, "sessions": len(ss),
                        "total": sum(s.total for s in ss), "closed": (y, mo) < (today.year, today.month)})
    return out


class InvoiceIn(BaseModel):
    date: Date
    number: str | None = None
    session_ids: list[int] | None = None
    service_type_id: int | None = None
    month: str | None = None


@api.post("/invoices")
def add_invoice(body: InvoiceIn, db: Session = Depends(get_db)):
    try:
        if body.month and body.service_type_id:
            y, m = map(int, body.month.split("-"))
            inv = S.create_monthly_invoice(db, body.service_type_id, date(y, m, 1), body.date, body.number)
        else:
            invs = [S.create_invoice(db, [sid], body.date, body.number) for sid in body.session_ids or []]
            inv = invs[-1] if invs else None
    except S.DomainError as e:
        _err(e)
    commit(db)
    return _invoice(inv) if inv else {}


class ReceiptItem(BaseModel):
    session_id: int | None = None
    invoice_id: int | None = None
    amount: int


class ReceiptIn(BaseModel):
    date: Date
    account: str
    items: list[ReceiptItem]
    note: str | None = None
    idem: str | None = Field(default=None, max_length=100)


@api.post("/receipts")
def add_receipt(body: ReceiptIn, db: Session = Depends(get_db)):
    """Incasso, anche cumulativo (un bonifico per più prestazioni o per una fattura mensile)."""
    try:
        items: list[tuple[int, int]] = []
        for it in body.items:
            if it.invoice_id:
                inv = db.get(Invoice, it.invoice_id)
                left = it.amount
                for line in sorted(inv.lines, key=lambda l: (l.session.date, l.session.id)):
                    take = min(line.session.total - line.session.collected, left)
                    if take > 0:
                        items.append((line.session_id, take))
                        left -= take
                if left:
                    raise S.DomainError("importo superiore al residuo della fattura")
            elif it.session_id:
                items.append((it.session_id, it.amount))
        rec = S.register_receipt(db, when=body.date, account_code=body.account, items=items, note=body.note,
                                 idem=body.idem)
    except S.DomainError as e:
        _err(e)
    commit(db)
    return {"id": rec.id, "amount": rec.amount}


@api.get("/receipts")
def list_receipts(start: Date | None = None, end: Date | None = None, db: Session = Depends(get_db)):
    q = select(Receipt).order_by(Receipt.date.desc(), Receipt.id.desc())
    if start:
        q = q.where(Receipt.date >= start)
    if end:
        q = q.where(Receipt.date <= end)
    accts = {a.id: a.name for a in db.scalars(select(BankAccount))}
    return [{"id": r.id, "date": r.date.isoformat(), "amount": r.amount, "account": accts[r.account_id],
             "kind": r.kind, "voided": r.voided, "note": r.note,
             "items": [{"session_id": a.session_id, "amount": a.amount,
                        "patient": a.session.patient.display_name if a.session.patient else (a.session.client_label or ""),
                        "date": a.session.date.isoformat()} for a in r.allocations]}
            for r in db.scalars(q.limit(500))]


@api.post("/receipts/{rid}/void")
def void_receipt(rid: int, body: ReasonIn, db: Session = Depends(get_db)):
    r = db.get(Receipt, rid)
    if r is None:
        raise HTTPException(404, "incasso inesistente")
    S.void_receipt(db, r, body.reason)
    commit(db)
    return {"ok": True}


class RefundIn(BaseModel):
    session_id: int
    amount: int
    date: Date
    account: str
    reason: str


@api.post("/refunds")
def refund(body: RefundIn, db: Session = Depends(get_db)):
    s = db.get(ServiceSession, body.session_id)
    try:
        r = S.refund_session(db, s, when=body.date, account_code=body.account, amount=body.amount, reason=body.reason)
    except S.DomainError as e:
        _err(e)
    commit(db)
    return {"id": r.id}


# --- scadenze, spese, pagamenti --------------------------------------------

def _obligation(o: ExpenseObligation, paid: int, envs: dict) -> dict:
    return {"id": o.id, "name": o.name, "kind": o.kind, "envelope": envs.get(o.envelope_id),
            "due": o.due_date.isoformat(), "amount": o.amount, "estimated": o.estimated_amount,
            "confirmed": o.confirmed_amount, "paid": paid, "open": max(0, o.amount - paid),
            "reliability": "pagato" if paid >= o.amount and o.amount else o.reliability,
            "date_confirmed": o.date_confirmed, "components": o.components,
            "payment_account_id": o.payment_account_id}


@api.get("/obligations")
def list_obligations(until: Date | None = None, open_only: bool = True, kind: str | None = None,
                     db: Session = Depends(get_db)):
    OB.regenerate(db, clock.today())
    commit(db)
    paid = OB.paid_by_obligation(db)
    envs = {e.id: e.code for e in db.scalars(select(SavingsContainer))}
    q = select(ExpenseObligation).where(ExpenseObligation.cancelled.is_(False)).order_by(ExpenseObligation.due_date)
    if until:
        q = q.where(ExpenseObligation.due_date <= until)
    if kind:
        q = q.where(ExpenseObligation.kind == kind)
    rows = [_obligation(o, paid.get(o.id, 0), envs) for o in db.scalars(q)]
    return [r for r in rows if r["open"] > 0] if open_only else rows


class ConfirmAmountIn(BaseModel):
    amount: int | None
    note: str | None = None


@api.post("/obligations/{oid}/confirm")
def confirm_obligation(oid: int, body: ConfirmAmountIn, db: Session = Depends(get_db)):
    """Importo confermato (es. dal commercialista o dall'area riservata ENPAP): prevale sulla stima,
    che resta registrata."""
    o = db.get(ExpenseObligation, oid)
    if o is None:
        raise HTTPException(404, "scadenza inesistente")
    o.confirmed_amount = body.amount
    o.reliability = "confermato" if body.amount is not None else "stimato"
    o.note = body.note
    L.audit(db, "confirm", "obligation", oid, stima=o.estimated_amount, confermato=body.amount)
    commit(db)
    return {"ok": True}


class ManualObligationIn(BaseModel):
    name: str
    envelope: str = "ALTRE"
    due: Date
    amount: int


@api.post("/obligations")
def add_obligation(body: ManualObligationIn, db: Session = Depends(get_db)):
    o = OB.add_manual_obligation(db, name=body.name, envelope_code=body.envelope, due=body.due, amount=body.amount,
                                 funding_start=clock.today())
    commit(db)
    return {"id": o.id}


class PayItem(BaseModel):
    obligation_id: int
    amount: int


class PayIn(BaseModel):
    date: Date
    account: str
    items: list[PayItem]
    document_ref: str | None = None
    idem: str | None = None


@api.post("/payments")
def pay(body: PayIn, db: Session = Depends(get_db)):
    try:
        p = PY.pay_obligations(db, when=body.date, account_code=body.account,
                               items=[(i.obligation_id, i.amount) for i in body.items],
                               document_ref=body.document_ref, idem=body.idem)
    except S.DomainError as e:
        _err(e)
    commit(db)
    return {"id": p.id}


class ExtraIn(BaseModel):
    date: Date
    account: str
    amount: int
    description: str = Field(min_length=1, max_length=200)
    envelope: str = "ALTRE"
    personal: bool = False
    document_ref: str | None = None
    idem: str | None = None


@api.post("/expenses/extra")
def extra(body: ExtraIn, db: Session = Depends(get_db)):
    try:
        p = PY.extra_expense(db, when=body.date, account_code=body.account, amount=body.amount,
                             description=body.description, envelope_code=body.envelope, personal=body.personal,
                             document_ref=body.document_ref, idem=body.idem)
    except S.DomainError as e:
        _err(e)
    commit(db)
    return {"id": p.id}


@api.get("/payments")
def list_payments(db: Session = Depends(get_db)):
    accts = {a.id: a.name for a in db.scalars(select(BankAccount))}
    return [{"id": p.id, "date": p.date.isoformat(), "amount": p.amount, "account": accts[p.account_id],
             "description": p.description, "document_ref": p.document_ref, "kind": p.kind, "voided": p.voided,
             "items": len(p.items)}
            for p in db.scalars(select(ExpensePayment).order_by(ExpensePayment.date.desc()).limit(500))]


@api.post("/payments/{pid}/void")
def void_payment(pid: int, body: ReasonIn, db: Session = Depends(get_db)):
    p = db.get(ExpensePayment, pid)
    if p is None:
        raise HTTPException(404, "pagamento inesistente")
    PY.void_payment(db, p, body.reason, clock.today())
    commit(db)
    return {"ok": True}


def _recurring(r: RecurringExpense, db: Session) -> dict:
    envs = {e.id: e.code for e in db.scalars(select(SavingsContainer))}
    return {"id": r.id, "name": r.name, "envelope": envs.get(r.envelope_id), "frequency": r.frequency,
            "months": r.months, "day": r.day, "month": r.month, "amount": r.amount,
            "start_date": r.start_date.isoformat(), "end_date": r.end_date.isoformat() if r.end_date else None,
            "suspended_from": r.suspended_from.isoformat() if r.suspended_from else None,
            "suspended_to": r.suspended_to.isoformat() if r.suspended_to else None,
            "priority": r.priority, "date_confirmed": r.date_confirmed, "active": r.active,
            "studio_id": r.studio_id, "account_id": r.account_id,
            "versions": [{"valid_from": v.valid_from.isoformat(), "amount": v.amount} for v in r.versions]}


@api.get("/recurring")
def list_recurring(db: Session = Depends(get_db)):
    return [_recurring(r, db) for r in db.scalars(select(RecurringExpense).order_by(RecurringExpense.name))]


class RecurringIn(BaseModel):
    name: str
    envelope: str = "ALTRE"
    frequency: str = "monthly"
    months: list[int] = []
    day: int | None = None
    month: int | None = None
    amount: int
    start_date: Date
    end_date: Date | None = None
    suspended_from: Date | None = None
    suspended_to: Date | None = None
    priority: int = 5
    active: bool = True


@api.post("/recurring")
def add_recurring(body: RecurringIn, db: Session = Depends(get_db)):
    env = db.scalar(select(SavingsContainer).where(SavingsContainer.code == body.envelope))
    cat = db.scalar(select(ExpenseCategory).where(ExpenseCategory.envelope_id == env.id))
    if cat is None:
        cat = ExpenseCategory(name=env.name, envelope_id=env.id)
        db.add(cat)
        db.flush()
    sella = db.scalar(select(BankAccount).where(BankAccount.code == "SELLA"))
    r = RecurringExpense(name=body.name, category_id=cat.id, envelope_id=env.id, account_id=sella.id,
                         frequency=body.frequency, months=body.months, day=body.day, month=body.month,
                         amount=body.amount, start_date=body.start_date, end_date=body.end_date,
                         suspended_from=body.suspended_from, suspended_to=body.suspended_to,
                         priority=body.priority, active=body.active,
                         date_confirmed=bool(body.day) and (body.frequency != "annual" or bool(body.month)))
    db.add(r)
    db.flush()
    L.audit(db, "create", "recurring", r.id)
    OB.regenerate(db, clock.today())
    commit(db)
    return _recurring(r, db)


@api.put("/recurring/{rid}")
def edit_recurring(rid: int, body: RecurringIn, db: Session = Depends(get_db)):
    """Le modifiche d'importo diventano una variazione con decorrenza: lo storico non cambia."""
    r = db.get(RecurringExpense, rid)
    if r is None:
        raise HTTPException(404, "spesa inesistente")
    if body.amount != OB.amount_at(r, clock.today()):
        db.add(RecurringExpenseVersion(expense_id=r.id, valid_from=max(clock.today(), r.start_date),
                                       amount=body.amount))
    env = db.scalar(select(SavingsContainer).where(SavingsContainer.code == body.envelope))
    r.name, r.envelope_id, r.frequency, r.months = body.name, env.id, body.frequency, body.months
    r.day, r.month, r.end_date, r.priority, r.active = body.day, body.month, body.end_date, body.priority, body.active
    r.suspended_from, r.suspended_to = body.suspended_from, body.suspended_to
    r.date_confirmed = bool(body.day) and (body.frequency != "annual" or bool(body.month))
    db.flush()
    db.refresh(r)
    L.audit(db, "update", "recurring", rid)
    OB.regenerate(db, clock.today())
    commit(db)
    return _recurring(r, db)


# --- salvadanai -------------------------------------------------------------

@api.get("/envelopes")
def envelopes(db: Session = Depends(get_db)):
    today = clock.today()
    OB.regenerate(db, today)
    commit(db)
    return OB.envelope_view(db, today + timedelta(days=(6 - today.weekday())))


class ReassignIn(BaseModel):
    account: str
    from_env: str
    to_env: str
    amount: int
    reason: str
    confirm_savings: bool = False


@api.post("/envelopes/reassign")
def reassign(body: ReassignIn, db: Session = Depends(get_db)):
    try:
        PY.reassign(db, when=clock.today(), account_code=body.account, from_env=body.from_env, to_env=body.to_env,
                    amount=body.amount, reason=body.reason, confirm_savings=body.confirm_savings)
    except S.DomainError as e:
        _err(e)
    commit(db)
    return {"ok": True}


class WithdrawIn(BaseModel):
    amount: int
    reason: str
    confirm: bool


@api.post("/savings/withdraw")
def withdraw(body: WithdrawIn, db: Session = Depends(get_db)):
    try:
        PY.savings_withdrawal(db, when=clock.today(), amount=body.amount, reason=body.reason, confirm=body.confirm)
    except S.DomainError as e:
        _err(e)
    commit(db)
    return {"ok": True}


# --- trasferimenti ----------------------------------------------------------

@api.get("/transfers/plan")
def plan(db: Session = Depends(get_db)):
    return CL.transfer_plan(db)


class ConfirmIn(BaseModel):
    from_account: str
    to_account: str
    amount: int | None = None
    date: Date | None = None
    idem: str | None = None
    closure_id: int | None = None


@api.post("/transfers/confirm")
def confirm(body: ConfirmIn, db: Session = Depends(get_db)):
    try:
        bt = CL.confirm_transfer(db, from_code=body.from_account, to_code=body.to_account, amount=body.amount,
                                 when=body.date, idem=body.idem, closure_id=body.closure_id)
    except S.DomainError as e:
        _err(e)
    commit(db)
    return {"id": bt.id, "amount": bt.amount}


class ManualMoveIn(BaseModel):
    from_account: str
    to_account: str
    amount: int
    envelope: str = "LIBERO"
    date: Date
    description: str = "Giroconto"


@api.post("/transfers/manual")
def manual_move(body: ManualMoveIn, db: Session = Depends(get_db)):
    try:
        PY.move_money(db, when=body.date, from_code=body.from_account, to_code=body.to_account, amount=body.amount,
                      envelope_code=body.envelope, description=body.description)
    except S.DomainError as e:
        _err(e)
    commit(db)
    return {"ok": True}


@api.get("/transfers")
def transfers(db: Session = Depends(get_db)):
    accts = {a.id: a.name for a in db.scalars(select(BankAccount))}
    return [{"id": t.id, "date": t.date.isoformat(), "from": accts[t.from_account_id], "to": accts[t.to_account_id],
             "amount": t.amount, "planned": t.planned_amount, "status": t.status, "causale": t.causale,
             "reason": t.reason}
            for t in db.scalars(select(BankTransfer).order_by(BankTransfer.date.desc(), BankTransfer.id.desc()).limit(300))]


@api.post("/transfers/{tid}/cancel")
def cancel_transfer(tid: int, body: ReasonIn, db: Session = Depends(get_db)):
    t = db.get(BankTransfer, tid)
    if t is None:
        raise HTTPException(404, "trasferimento inesistente")
    CL.cancel_transfer(db, t, body.reason)
    commit(db)
    return {"ok": True}


# --- chiusura settimanale ---------------------------------------------------

def _closure_payload(db: Session, c: WeeklyClosure) -> dict:
    today = clock.today()
    ws, we = c.week_start, c.week_end
    prev_ws = ws - timedelta(days=7)
    week_sessions = db.scalars(select(ServiceSession).where(ServiceSession.date >= ws, ServiceSession.date <= we)
                               .order_by(ServiceSession.date)).all()
    prev_sessions = db.scalars(select(ServiceSession).where(ServiceSession.date >= prev_ws, ServiceSession.date < ws,
                                                            ServiceSession.cancelled.is_(False))).all()
    unpaid = db.scalars(select(ServiceSession).where(ServiceSession.cancelled.is_(False),
                                                     ServiceSession.collected < ServiceSession.total,
                                                     ServiceSession.date <= we).order_by(ServiceSession.date)).all()
    OB.regenerate(db, today)
    paid = OB.paid_by_obligation(db)
    envs = {e.id: e.code for e in db.scalars(select(SavingsContainer))}
    due = db.scalars(select(ExpenseObligation).where(ExpenseObligation.cancelled.is_(False),
                                                     ExpenseObligation.due_date <= we + timedelta(days=7))
                     .order_by(ExpenseObligation.due_date)).all()
    open_invoices = [_invoice(i) for i in db.scalars(select(Invoice).where(Invoice.cancelled.is_(False)))
                     if S.invoice_collected(i) < i.total]
    return {
        "id": c.id, "week_start": ws.isoformat(), "week_end": we.isoformat(), "status": c.status,
        "version": c.version, "summary": c.summary or None,
        "sessions": [_session(s, today) for s in week_sessions],
        "previous_week": [_session(s, today) for s in prev_sessions],
        "unpaid": [_session(s, today) for s in unpaid if not s.monthly_billing or s.invoice_line is None],
        "open_invoices": open_invoices,
        "due": [r for r in (_obligation(o, paid.get(o.id, 0), envs) for o in due) if r["open"] > 0],
        "transfers": CL.transfer_plan(db, today) if c.status == "chiusa" else [],
    }


@api.get("/closures/current")
def current_closure(db: Session = Depends(get_db)):
    c = CL.get_or_create(db, CL.closure_week_for(db, clock.today()))
    out = _closure_payload(db, c)
    commit(db)
    return out


@api.get("/closures")
def closures(db: Session = Depends(get_db)):
    return [{"id": c.id, "week_start": c.week_start.isoformat(), "week_end": c.week_end.isoformat(),
             "status": c.status, "summary": c.summary}
            for c in db.scalars(select(WeeklyClosure).order_by(WeeklyClosure.week_start.desc()).limit(104))]


@api.get("/closures/{ws}")
def get_closure(ws: Date, db: Session = Depends(get_db)):
    c = CL.get_or_create(db, week_start(ws))
    out = _closure_payload(db, c)
    commit(db)
    return out


class AdvanceIn(BaseModel):
    advances: list[tuple[str, int]] = []


@api.post("/closures/{ws}/preview")
def preview(ws: Date, body: AdvanceIn, db: Session = Depends(get_db)):
    c = CL.get_or_create(db, week_start(ws))
    if c.status == "chiusa":
        return c.summary
    p = CL.preview(db, c, body.advances or None)
    commit(db)
    return {k: v for k, v in p.items() if not k.startswith("_")}


@api.post("/closures/{ws}/close")
def close(ws: Date, body: AdvanceIn, db: Session = Depends(get_db)):
    c = CL.get_or_create(db, week_start(ws))
    try:
        out = CL.close(db, c, body.advances or None)
    except S.DomainError as e:
        _err(e)
    commit(db)
    return out


@api.post("/closures/{ws}/use-reserve")
def use_reserve(ws: Date, db: Session = Depends(get_db)):
    c = CL.get_or_create(db, week_start(ws))
    try:
        moved = CL.use_reserve(db, c)
    except S.DomainError as e:
        _err(e)
    commit(db)
    return {"moved": moved}


@api.post("/closures/{ws}/reopen")
def reopen(ws: Date, body: ReasonIn, db: Session = Depends(get_db)):
    c = CL.get_or_create(db, week_start(ws))
    try:
        CL.reopen(db, c, body.reason)
    except S.DomainError as e:
        _err(e)
    commit(db)
    return {"ok": True}


# --- home, report, forecast -------------------------------------------------

@api.get("/home")
def home(db: Session = Depends(get_db)):
    out = RP.home(db)
    commit(db)
    return out


@api.get("/reports/kpis")
def kpis(year: int | None = None, db: Session = Depends(get_db)):
    out = RP.kpis(db, year or clock.today().year)
    commit(db)
    return out


@api.get("/reports/forecast")
def forecast(months: int = 12, db: Session = Depends(get_db)):
    out = RP.forecast(db, max(1, min(months, 24)))
    commit(db)
    return out


@api.post("/reports/simulate")
def simulate(body: dict[str, Any], months: int = 12, db: Session = Depends(get_db)):
    out = RP.simulate(db, max(1, min(months, 24)), body)
    db.rollback()  # le simulazioni non modificano i dati reali
    return out


class ApplyIn(BaseModel):
    action: str
    value: Any = None


@api.post("/reports/simulate/apply")
def apply_simulation(body: ApplyIn, db: Session = Depends(get_db)):
    """Applicazione esplicita di una decisione simulata."""
    today = clock.today()
    if body.action == "savings_pct":
        rule = CL.distribution_rule(db, today)
        r = int(float(body.value) * 100)
        lib = 10000 - rule.casa_bp - r
        ON.set_distribution(db, today, rule.casa_bp, r, lib)
    elif body.action in ("stop_miodottore", "end_school"):
        pat = "%miodottore%" if body.action == "stop_miodottore" else "%scuola%"
        for r in db.scalars(select(RecurringExpense).where(RecurringExpense.name.ilike(pat))):
            r.end_date = today
            L.audit(db, "update", "recurring", r.id, fine=today.isoformat())
        OB.regenerate(db, today)
    elif body.action == "rate_increase_pct":
        for t in db.scalars(select(ServiceType).where(ServiceType.active.is_(True))):
            t.rate = t.rate + t.rate * int(float(body.value) * 100) // 10000
    else:
        raise HTTPException(400, "azione non supportata")
    commit(db)
    return {"ok": True}


@api.get("/reports/breakeven")
def breakeven(db: Session = Depends(get_db)):
    return RP.breakeven(db)


@api.get("/fiscal")
def fiscal_overview(db: Session = Depends(get_db)):
    out = fiscal.fiscal_overview(db, clock.today())
    commit(db)
    return out


@api.put("/fiscal/tax-year/{year}")
def edit_tax_year(year: int, body: dict[str, Any], db: Session = Depends(get_db)):
    row = db.get(TaxYear, year)
    if row is None:
        raise HTTPException(404, "anno inesistente")
    allowed = {"coefficient_bp", "rate_bp", "income_manual", "deductible_manual", "declared_tax",
               "acconti_paid_manual", "acconto_pct_bp", "exempt_threshold", "single_threshold", "first_split_bp",
               "saldo_due", "acc2_due", "note"}
    for k, v in body.items():
        if k not in allowed:
            raise HTTPException(400, f"campo non modificabile: {k}")
        setattr(row, k, date.fromisoformat(v) if k.endswith("_due") and v else v)
    L.audit(db, "update", "tax_year", year, campi=sorted(body))
    OB.regenerate(db, clock.today())
    commit(db)
    return {"ok": True}


@api.put("/fiscal/pension-year/{year}")
def edit_pension_year(year: int, body: dict[str, Any], db: Session = Depends(get_db)):
    row = db.get(PensionYear, year)
    if row is None:
        raise HTTPException(404, "anno inesistente")
    allowed = {c.name for c in PensionYear.__table__.columns} - {"year"}
    for k, v in body.items():
        if k not in allowed:
            raise HTTPException(400, f"campo non modificabile: {k}")
        setattr(row, k, v)
    L.audit(db, "update", "pension_year", year, campi=sorted(body))
    OB.regenerate(db, clock.today())
    commit(db)
    return {"ok": True}


@api.get("/fiscal/years")
def fiscal_years(db: Session = Depends(get_db)):
    return {"tax": [{c.name: getattr(r, c.name) for c in TaxYear.__table__.columns} for r in db.scalars(select(TaxYear))],
            "pension": [{c.name: getattr(r, c.name) for c in PensionYear.__table__.columns}
                        for r in db.scalars(select(PensionYear))]}


@api.get("/regulatory")
def regulatory(db: Session = Depends(get_db)):
    return [{"id": p.id, "key": p.key, "year": p.year, "label": p.label, "value": p.value, "unit": p.unit,
             "source": p.source, "last_verified": p.last_verified.isoformat() if p.last_verified else None,
             "status": p.status} for p in db.scalars(select(RegulatoryParameter).order_by(RegulatoryParameter.key))]


class RegIn(BaseModel):
    value: str
    status: str
    source: str | None = None


@api.put("/regulatory/{pid}")
def edit_regulatory(pid: int, body: RegIn, db: Session = Depends(get_db)):
    """Registro dei parametri: aggiornato solo con approvazione esplicita dell'utente."""
    p = db.get(RegulatoryParameter, pid)
    p.value, p.status = body.value, body.status
    if body.source:
        p.source = body.source
    p.last_verified = clock.today()
    L.audit(db, "update", "regulatory", pid, valore=body.value, stato=body.status)
    commit(db)
    return {"ok": True}


# --- riconciliazione --------------------------------------------------------

class ReconcileIn(BaseModel):
    balances: dict[str, int]
    date: Date | None = None


@api.post("/reconciliation/check")
def reconcile(body: ReconcileIn, db: Session = Depends(get_db)):
    out = RP.reconciliation_check(db, body.balances, body.date or clock.today())
    commit(db)
    return out


class AdjustIn(BaseModel):
    account: str
    amount: int
    kind: str = "rettifica"  # spesa_personale | interessi | commissioni_bancarie | rettifica
    reason: str


@api.post("/reconciliation/adjust")
def adjust(body: AdjustIn, db: Session = Depends(get_db)):
    env = L.LIBERO
    try:
        PY.adjustment(db, when=clock.today(), account_code=body.account, amount=body.amount, envelope_code=env,
                      reason=body.reason, kind=body.kind)
    except S.DomainError as e:
        _err(e)
    commit(db)
    return {"ok": True}


# --- onboarding -------------------------------------------------------------

@api.get("/onboarding")
def onboarding(db: Session = Depends(get_db)):
    return ON.state(db)


@api.put("/onboarding/{step}")
def onboarding_step(step: int, body: dict[str, Any], db: Session = Depends(get_db)):
    try:
        out = ON.save_step(db, step, body)
    except S.DomainError as e:
        db.rollback()
        _err(e)
    commit(db)
    return out


@api.post("/onboarding/complete")
def onboarding_complete(db: Session = Depends(get_db)):
    out = ON.complete(db)
    commit(db)
    return out


# --- backup ed esportazioni -------------------------------------------------

@api.get("/backups")
def backups():
    return BK.list_backups()


@api.post("/backups")
def create_backup():
    from ..db import engine
    try:
        return BK.create_backup(engine())
    except BK.BackupError as e:
        _err(e)


@api.post("/backups/{name}/verify")
def verify_backup(name: str):
    try:
        return BK.verify(name)
    except BK.BackupError as e:
        _err(e)


class RestoreIn(BaseModel):
    confirm: bool


@api.post("/backups/{name}/restore")
def restore_backup(name: str, body: RestoreIn):
    if not body.confirm:
        raise HTTPException(400, "conferma richiesta")
    from ..main import reinit_database
    try:
        return BK.restore(name, reinit_database)
    except BK.BackupError as e:
        _err(e)


@api.get("/backups/{name}/download")
def download_backup(name: str):
    try:
        p = BK._safe(name)
    except BK.BackupError as e:
        raise HTTPException(404, str(e))
    return Response(p.read_bytes(), media_type="application/octet-stream",
                    headers={"Content-Disposition": f'attachment; filename="{p.name}"'})


@api.post("/backups/upload")
async def upload_backup(file: UploadFile = File(...)):
    content = await file.read()
    if len(content) > 200 * 1024 * 1024:
        raise HTTPException(400, "file troppo grande")
    try:
        name = BK.import_upload(content, file.filename or "")
        return {"name": name, **BK.verify(name)}
    except BK.BackupError as e:
        _err(e)


@api.get("/export/json")
def export_json(confirm: bool = False, db: Session = Depends(get_db)):
    if not confirm:
        raise HTTPException(400, "L'esportazione completa contiene i nominativi: conferma richiesta.")
    data = BK.export_json(db)
    commit(db)
    return Response(json.dumps(data, ensure_ascii=False, default=str), media_type="application/json",
                    headers={"Content-Disposition": 'attachment; filename="silvia-money-export.json"'})


@api.get("/export/csv")
def export_csv(include_names: bool = False, db: Session = Depends(get_db)):
    data = BK.export_csv_zip(db, include_names)
    commit(db)
    return Response(data, media_type="application/zip",
                    headers={"Content-Disposition": 'attachment; filename="silvia-money-csv.zip"'})


@api.get("/export/commercialista/{year}")
def export_accountant(year: int, db: Session = Depends(get_db)):
    out = BK.accountant_summary(db, year)
    commit(db)
    return out


@api.get("/audit")
def audit(limit: int = 100, db: Session = Depends(get_db)):
    return [{"ts": a.ts.isoformat(), "action": a.action, "entity": a.entity, "entity_id": a.entity_id,
             "details": a.details}
            for a in db.scalars(select(AuditEvent).order_by(AuditEvent.id.desc()).limit(min(limit, 1000)))]
