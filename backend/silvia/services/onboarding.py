"""Procedura guidata di primo avvio: salvataggio progressivo e applicazione idempotente."""
from __future__ import annotations

from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..engine.money import BP_ONE
from ..models import (BankAccount, DistributionRuleRow, LedgerTransaction, PensionYear, RecurringExpense,
                      ServiceType, TaxYear, WeeklyClosure)
from . import ledger as L
from . import obligations as OB
from . import sessions as S
from .catalog import app_start, get_setting, set_setting
from .sessions import DomainError

STEPS = 7


def state(db: Session) -> dict:
    st = get_setting(db, "onboarding") or {}
    return {"step": st.get("step", 1), "completed": bool(st.get("completed")), "data": st.get("data", {}),
            "steps": STEPS, "missing": missing_data(db)}


def _save(db: Session, step: int, data: dict, completed: bool | None = None) -> None:
    st = dict(get_setting(db, "onboarding") or {})
    all_data = dict(st.get("data", {}))
    all_data[str(step)] = data
    st["data"] = all_data
    st["step"] = max(int(st.get("step", 1)), min(step + 1, STEPS))
    if completed is not None:
        st["completed"] = completed
    set_setting(db, "onboarding", st)


def save_step(db: Session, step: int, data: dict, apply: bool = True) -> dict:
    if not 1 <= step <= STEPS:
        raise DomainError("passaggio non valido")
    if apply:
        {1: _profile, 2: _history, 3: _balances, 4: _open_items, 5: _calendar, 6: _services,
         7: _distribution}[step](db, data)
    _save(db, step, data)
    L.audit(db, "onboarding", "step", step)
    return state(db)


def complete(db: Session) -> dict:
    st = dict(get_setting(db, "onboarding") or {})
    st["completed"] = True
    set_setting(db, "onboarding", st)
    return state(db)


def _int(v) -> int | None:
    if v is None or v == "":
        return None
    return int(v)


def _profile(db: Session, d: dict) -> None:
    prof = dict(get_setting(db, "profile") or {})
    for k in ("piva_year", "regime", "ateco", "enpap_enrollment", "enpap_reduction", "rate_bp", "coefficient_bp",
              "rate_5_until"):
        if k in d:
            prof[k] = d[k]
    set_setting(db, "profile", prof)
    coeff = _int(d.get("coefficient_bp"))
    piva = _int(d.get("piva_year"))
    rate = _int(d.get("rate_bp")) or 500
    until = _int(d.get("rate_5_until")) or (piva + 4 if piva else None)
    for row in db.scalars(select(TaxYear)):
        if coeff:
            row.coefficient_bp = coeff
        if rate == 500 and until:
            row.rate_bp = 500 if row.year <= until else 1500
        elif rate:
            row.rate_bp = rate
    red = d.get("enpap_reduction")
    enroll = d.get("enpap_enrollment")
    for row in db.scalars(select(PensionYear)):
        if red and red != "auto":
            row.reduction = red
        elif enroll:
            y0 = date.fromisoformat(enroll).year
            row.reduction = "neoiscritto" if row.year <= y0 + 2 else "nessuna"
    conf = dict(get_setting(db, "confirmations") or {})
    conf["coefficient"] = bool(coeff)
    set_setting(db, "confirmations", conf)


def _history(db: Session, d: dict) -> None:
    """Dati storici. Un valore assente resta sconosciuto (None), mai zero."""
    for y in (2025, 2026):
        t = db.get(TaxYear, y)
        p = db.get(PensionYear, y)
        yd = d.get(str(y), {}) or {}
        t.income_manual = _int(yd.get("income"))
        t.deductible_manual = _int(yd.get("deductible"))
        t.declared_tax = _int(yd.get("declared_tax"))
        t.acconti_paid_manual = _int(yd.get("acconti_paid"))
        p.compensi_manual = _int(yd.get("compensi")) if yd.get("compensi") not in (None, "") else t.income_manual
        p.confirmed_sogg = _int(yd.get("enpap_sogg"))
        p.confirmed_integr = _int(yd.get("enpap_integr"))
        p.acconto_paid_manual = _int(yd.get("enpap_acconto_paid"))
    db.flush()


def _balances(db: Session, d: dict) -> None:
    """Saldi al 1/1: il patrimonio esistente non viene ridistribuito con le percentuali.

    d = {"accounts": {"SELLA": {"balance": c, "allocations": {"SCUOLA": c, ...}}, ...}}
    La parte non attribuita resta: su Sella in "Fondi non assegnati", sul Progetto nei
    risparmi, altrove nella disponibilità personale."""
    start = app_start(db)
    prev = db.scalars(select(LedgerTransaction).where(LedgerTransaction.kind == "apertura",
                                                      LedgerTransaction.reversed_by.is_(None))).all()
    closed = db.scalar(select(WeeklyClosure).where(WeeklyClosure.status == "chiusa"))
    if prev and closed is not None:
        raise DomainError("i saldi iniziali non sono modificabili dopo la prima chiusura: usa la riconciliazione")
    for tx in prev:
        L.reverse(db, tx.id, start, "Sostituzione saldi iniziali")
    lines = []
    default_env = {"SELLA": "RISERVA", "PROGETTO": L.RISPARMI}
    for code, info in (d.get("accounts") or {}).items():
        acct = db.scalar(select(BankAccount).where(BankAccount.code == code))
        if acct is None or acct.kind in ("external", "family"):
            continue
        bal = _int(info.get("balance"))
        if bal is None:
            continue
        allocs = {k: _int(v) or 0 for k, v in (info.get("allocations") or {}).items()}
        if sum(allocs.values()) > bal:
            raise DomainError(f"le somme destinate superano il saldo di {acct.name}")
        for env, amt in allocs.items():
            if amt:
                lines.append((code, env, amt))
        rest = bal - sum(allocs.values())
        if rest:
            lines.append((code, default_env.get(code, L.LIBERO), rest))
    total = sum(l[2] for l in lines)
    if lines:
        n = len(prev) + 1
        L.post(db, start, "apertura", "Saldi iniziali", lines + [(L.EXT_APERTURA, None, -total)],
               idem=f"opening:{n}:{len(db.scalars(select(LedgerTransaction)).all())}")


def _open_items(db: Session, d: dict) -> None:
    """Situazione aperta al 31/12/2026: crediti, Therapsy di dicembre, compensi al centro, arretrati."""
    st = get_setting(db, "onboarding") or {}
    done = (st.get("data", {}).get("4") or {}).get("_created", {})
    created = {"sessions": list(done.get("sessions", [])), "obligations": list(done.get("obligations", []))}
    types = {t.code: t for t in db.scalars(select(ServiceType))}
    if not done.get("sessions"):
        for item in d.get("receivables", []):
            t = types.get(item.get("type", "STUDIO"))
            amount = _int(item.get("amount"))
            if amount is not None and t.bollo and amount > t.bollo:
                amount -= t.bollo  # l'importo indicato è il totale da ricevere, marca da bollo compresa
            s = S.create_session(db, service_type_id=t.id, when=date.fromisoformat(item["date"]),
                                 rate=amount, client_label=item.get("label") or None)
            created["sessions"].append(s.id)
        th = d.get("therapsy_december") or {}
        if _int(th.get("sessions")):
            t = types["THERAPSY"]
            ids = []
            for i in range(int(th["sessions"])):
                s = S.create_session(db, service_type_id=t.id, when=date(2026, 12, min(28, 1 + i * 3)),
                                     rate=_int(th.get("rate")) or t.rate)
                ids.append(s.id)
                created["sessions"].append(s.id)
            if th.get("invoice_date"):
                S.create_invoice(db, ids, date.fromisoformat(th["invoice_date"]), th.get("invoice_number"),
                                 period_month="2026-12")
    if not done.get("obligations"):
        for c in d.get("commissions", []):
            o = OB.add_manual_obligation(db, name="Compenso al centro (2026)", envelope_code="CENTRO",
                                         due=date.fromisoformat(c["due"]), amount=int(c["amount"]),
                                         kind="commissione", priority=1)
            created["obligations"].append(o.id)
        for e in d.get("arrears", []):
            o = OB.add_manual_obligation(db, name=e.get("name") or "Spesa arretrata",
                                         envelope_code=e.get("envelope") or "ALTRE",
                                         due=date.fromisoformat(e["due"]), amount=int(e["amount"]), priority=1)
            created["obligations"].append(o.id)
    d["_created"] = created


def _calendar(db: Session, d: dict) -> None:
    recs = {r.name: r for r in db.scalars(select(RecurringExpense))}
    for name, info in (d.get("expenses") or {}).items():
        r = recs.get(name)
        if r is None:
            continue
        if _int(info.get("day")):
            r.day = int(info["day"])
        if _int(info.get("month")):
            r.month = int(info["month"])
        if "months" in info and info["months"]:
            r.months = [int(m) for m in info["months"]]
        if info.get("end_date") is not None:
            r.end_date = date.fromisoformat(info["end_date"]) if info["end_date"] else None
        if "amount" in info and _int(info.get("amount")):
            r.amount = int(info["amount"])
        r.date_confirmed = bool(r.day) and (r.frequency != "annual" or bool(r.month))
    conf = dict(get_setting(db, "confirmations") or {})
    if "school_last_year" in d:
        conf["school_last_year"] = True
        school = recs.get("Scuola di psicoterapia")
        if school is not None:
            school.end_date = date(2027, 12, 31) if d["school_last_year"] else None
    conf["expense_dates"] = True
    set_setting(db, "confirmations", conf)
    db.flush()
    OB.regenerate(db, app_start(db))


def _services(db: Session, d: dict) -> None:
    for code, info in (d.get("types") or {}).items():
        t = db.scalar(select(ServiceType).where(ServiceType.code == code))
        if t is None:
            continue
        for f in ("rate", "collection_days", "commission_bp", "invoice_day", "commission_due_days", "bollo"):
            if _int(info.get(f)) is not None:
                setattr(t, f, int(info[f]))
        for f in ("enpap_mode", "commission_base"):
            if info.get(f):
                setattr(t, f, info[f])
    if d.get("default_account"):
        set_setting(db, "default_receipt_account", d["default_account"])
        acct = db.scalar(select(BankAccount).where(BankAccount.code == d["default_account"]))
        for t in db.scalars(select(ServiceType)):
            t.default_account_id = acct.id
    conf = dict(get_setting(db, "confirmations") or {})
    conf["commission_base"] = True
    conf["enpap_mode"] = True
    set_setting(db, "confirmations", conf)


def _distribution(db: Session, d: dict) -> None:
    c, r, l = int(d.get("casa_bp", 2500)), int(d.get("risparmi_bp", 2000)), int(d.get("libero_bp", 5500))
    if c + r + l != BP_ONE or min(c, r, l) < 0:
        raise DomainError("le percentuali devono sommare a 100%")
    set_distribution(db, app_start(db), c, r, l)


def set_distribution(db: Session, valid_from: date, c: int, r: int, l: int) -> None:
    """Nuova regola di distribuzione con decorrenza: le distribuzioni passate restano invariate."""
    if c + r + l != BP_ONE or min(c, r, l) < 0:
        raise DomainError("le percentuali devono sommare a 100%")
    row = db.scalar(select(DistributionRuleRow).where(DistributionRuleRow.valid_from == valid_from))
    if row is None:
        db.add(DistributionRuleRow(valid_from=valid_from, casa_bp=c, risparmi_bp=r, libero_bp=l))
    else:
        row.casa_bp, row.risparmi_bp, row.libero_bp = c, r, l
    L.audit(db, "update", "distribution_rule", valid_from.isoformat(), casa=c, risparmi=r, libero=l)
    db.flush()


def missing_data(db: Session) -> list[str]:
    out = []
    prof = get_setting(db, "profile") or {}
    if not prof.get("piva_year"):
        out.append("Anno di apertura della partita IVA")
    if not prof.get("enpap_enrollment"):
        out.append("Data di iscrizione ENPAP")
    for y in (2025, 2026):
        t = db.get(TaxYear, y)
        if t and t.income_manual is None:
            out.append(f"Compensi incassati nel {y}")
    t26 = db.get(TaxYear, 2026)
    if t26 and t26.acconti_paid_manual is None:
        out.append("Acconti fiscali 2026 già versati")
    t25 = db.get(TaxYear, 2025)
    if t25 and t25.declared_tax is None:
        out.append("Imposta dichiarata per il 2025")
    opened = db.scalar(select(LedgerTransaction).where(LedgerTransaction.kind == "apertura"))
    if opened is None:
        out.append("Saldi dei conti al 1° gennaio 2027")
    conf = get_setting(db, "confirmations") or {}
    if not conf.get("expense_dates"):
        out.append("Date di pagamento delle spese fisse")
    if not conf.get("commission_base"):
        out.append("Base di calcolo della commissione al centro")
    return out
