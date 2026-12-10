"""Pagamenti di spese, spese personali, giroconti e rettifiche."""
from __future__ import annotations

from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..engine.money import prorate
from ..models import (BankAccount, ExpenseObligation, ExpensePayment, ExpensePaymentItem, PensionPayment,
                      SavingsContainer, TaxPayment)
from . import ledger as L
from .obligations import paid_by_obligation
from .sessions import DomainError

EXT_BY_KIND = {"tasse": L.EXT_FISCO, "enpap": L.EXT_ENPAP, "commissione": L.EXT_CENTRO, "spesa": L.EXT_FORNITORI}


def _account(db: Session, code: str) -> BankAccount:
    a = db.scalar(select(BankAccount).where(BankAccount.code == code))
    if a is None or a.kind in ("external",):
        raise DomainError("conto non valido")
    return a


def _draw(env_bal: dict[str, int], acct: str, env: str, amount: int, allow_personal: bool = True) -> list:
    """Righe di prelievo: prima dal salvadanaio dedicato, poi dai fondi non assegnati
    sullo stesso conto, poi dal non distribuito,
    infine (se necessario) dalla disponibilità personale, che può diventare negativa
    a indicare un anticipo. Non si crea mai denaro fittizio."""
    lines = []
    left = amount
    for e in dict.fromkeys((env, L.RISERVA, L.DA_DISTRIBUIRE)):
        take = min(left, max(0, env_bal.get(e, 0)))
        if take:
            lines.append((acct, e, -take))
            env_bal[e] = env_bal.get(e, 0) - take
            left -= take
    if left:
        if not allow_personal:
            raise DomainError("fondi insufficienti nel salvadanaio")
        lines.append((acct, L.LIBERO, -left))
        env_bal[L.LIBERO] = env_bal.get(L.LIBERO, 0) - left
    return lines


def pay_obligations(db: Session, *, when: date, account_code: str, items: list[tuple[int, int]],
                    document_ref: str | None = None, description: str | None = None,
                    idem: str | None = None) -> ExpensePayment:
    """Pagamento (anche cumulativo) di una o più obbligazioni."""
    if idem:
        ex = db.scalar(select(ExpensePayment).where(ExpensePayment.idempotency_key == idem))
        if ex is not None:
            return ex
    acct = _account(db, account_code)
    if not items:
        raise DomainError("nessuna voce selezionata")
    paid = paid_by_obligation(db)
    obs = []
    for oid, amount in items:
        o = db.get(ExpenseObligation, oid)
        if o is None or o.cancelled:
            raise DomainError("scadenza non valida")
        if amount <= 0:
            raise DomainError("importo non valido")
        obs.append((o, amount))
    total = sum(a for _, a in items)
    names = ", ".join(sorted({o.name for o, _ in obs}))[:180]
    pay = ExpensePayment(date=when, amount=total, account_id=acct.id, description=description or names,
                         document_ref=document_ref, kind="spesa", idempotency_key=idem)
    db.add(pay)
    db.flush()
    env_bal = L.envelope_balances(L.cells(db))
    envs = {e.id: e.code for e in db.scalars(select(SavingsContainer))}
    lines = []
    for o, amount in obs:
        db.add(ExpensePaymentItem(payment_id=pay.id, obligation_id=o.id, amount=amount))
        lines += _draw(env_bal, acct.code, envs[o.envelope_id], amount)
        lines.append((EXT_BY_KIND.get(o.kind, L.EXT_FORNITORI), None, amount))
        if o.kind == "tasse":
            _record_tax_payment(db, o, amount, paid.get(o.id, 0), when, pay.id)
        elif o.kind == "enpap":
            _record_pension_payment(db, o, amount, paid.get(o.id, 0), when, pay.id)
    tx = L.post(db, when, "pagamento", f"Pagamento: {names}"[:200], lines, ref_type="expense_payment",
                ref_id=pay.id, idem=f"payment:{pay.id}")
    pay.ledger_tx_id = tx.id
    L.audit(db, "create", "expense_payment", pay.id, importo=total, conto=acct.code, voci=len(items))
    db.flush()
    return pay


def _record_tax_payment(db: Session, o: ExpenseObligation, amount: int, already: int, when: date, pay_id: int):
    """Attribuisce il versamento ai singoli componenti (saldo prima, poi acconti)."""
    comps = sorted(((k, v) for k, v in (o.components or {}).items() if v > 0), key=lambda kv: kv[0] != "saldo" and 1)
    comps = sorted(comps, key=lambda kv: (0 if kv[0].startswith("saldo") else 1, kv[0]))
    skip = already
    left = amount
    if not comps:
        db.add(TaxPayment(tax_year=when.year, kind="altro", date=when, amount=amount, expense_payment_id=pay_id))
        return
    for k, v in comps:
        avail = v - min(v, skip)
        skip -= min(v, skip)
        take = min(avail, left)
        if take > 0:
            kind, year = k.split(":")
            db.add(TaxPayment(tax_year=int(year), kind=kind, date=when, amount=take, expense_payment_id=pay_id))
            left -= take
    if left > 0:  # versamento eccedente (es. importo confermato maggiore)
        k = comps[-1][0]
        kind, year = k.split(":")
        db.add(TaxPayment(tax_year=int(year), kind=kind, date=when, amount=left, expense_payment_id=pay_id))


def _record_pension_payment(db: Session, o: ExpenseObligation, amount: int, already: int, when: date, pay_id: int):
    parts = o.source_key.split(":")  # enpap:acconto:2026 | enpap:saldo:2026[:rataN]
    kind, year = parts[1], int(parts[2])
    comps = o.components or {}
    gross = comps.get("soggettivo", 0) + comps.get("integrativo", 0) + comps.get("maternita", 0)
    ded_share = comps.get("soggettivo", 0) + comps.get("maternita", 0)
    if gross > 0:
        deductible = prorate(amount, ded_share, gross)
    else:
        deductible = prorate(amount, 85, 100)  # importo ufficiale senza dettaglio: stima prudenziale
    db.add(PensionPayment(income_year=year, kind="acconto" if kind == "acconto" else "saldo", date=when,
                          amount=amount, deductible=min(amount, deductible), expense_payment_id=pay_id))


def extra_expense(db: Session, *, when: date, account_code: str, amount: int, description: str,
                  envelope_code: str = "ALTRE", document_ref: str | None = None, personal: bool = False,
                  idem: str | None = None) -> ExpensePayment:
    """Spesa non programmata (professionale) o spesa personale (aggregata o singola)."""
    if idem:
        ex = db.scalar(select(ExpensePayment).where(ExpensePayment.idempotency_key == idem))
        if ex is not None:
            return ex
    if amount <= 0:
        raise DomainError("importo non valido")
    acct = _account(db, account_code)
    pay = ExpensePayment(date=when, amount=amount, account_id=acct.id, description=description,
                         document_ref=document_ref, kind="personale" if personal else "straordinaria",
                         idempotency_key=idem)
    db.add(pay)
    db.flush()
    if personal:
        lines = [(acct.code, L.LIBERO, -amount), (L.EXT_PERSONALE, None, amount)]
    else:
        env_bal = L.envelope_balances(L.cells(db))
        lines = _draw(env_bal, acct.code, envelope_code, amount) + [(L.EXT_FORNITORI, None, amount)]
    tx = L.post(db, when, "spesa_personale" if personal else "spesa", description[:200], lines,
                ref_type="expense_payment", ref_id=pay.id, idem=f"payment:{pay.id}")
    pay.ledger_tx_id = tx.id
    L.audit(db, "create", "expense_payment", pay.id, importo=amount, personale=personal)
    db.flush()
    return pay


def void_payment(db: Session, pay: ExpensePayment, reason: str, when: date) -> None:
    if pay.voided:
        return
    pay.voided = True
    for t in db.scalars(select(TaxPayment).where(TaxPayment.expense_payment_id == pay.id)):
        t.voided = True
    for p in db.scalars(select(PensionPayment).where(PensionPayment.expense_payment_id == pay.id)):
        p.voided = True
    if pay.ledger_tx_id:
        L.reverse(db, pay.ledger_tx_id, when, f"Storno pagamento: {reason}")
    L.audit(db, "void", "expense_payment", pay.id, motivo=reason)


def move_money(db: Session, *, when: date, from_code: str, to_code: str, amount: int, envelope_code: str,
               description: str, idem: str | None = None) -> None:
    """Giroconto tra conti propri (prelievo, versamento contanti, ecc.): mai ricavo ne' spesa."""
    if amount <= 0:
        raise DomainError("importo non valido")
    _account(db, from_code)
    _account(db, to_code)
    L.post(db, when, "giroconto", description, [(from_code, envelope_code, -amount), (to_code, envelope_code, amount)],
           idem=idem)
    L.audit(db, "create", "transfer_manual", None, importo=amount, da=from_code, a=to_code)


def reassign(db: Session, *, when: date, account_code: str, from_env: str, to_env: str, amount: int,
             reason: str, confirm_savings: bool = False, idem: str | None = None) -> None:
    """Sposta fondi tra salvadanai sullo stesso conto (rettifica virtuale tracciata).

    Prelevare dai risparmi richiede conferma esplicita."""
    if amount <= 0:
        raise DomainError("importo non valido")
    if from_env == L.RISPARMI and not confirm_savings:
        raise DomainError("il prelievo dai risparmi richiede una conferma esplicita")
    c = L.cells(db)
    if c.get((account_code, from_env), 0) < amount:
        raise DomainError("fondi insufficienti nel salvadanaio su questo conto")
    L.post(db, when, "riassegnazione", f"Riassegnazione: {reason}"[:200],
           [(account_code, from_env, -amount), (account_code, to_env, amount)], note=reason, idem=idem)
    L.audit(db, "reassign", "envelope", from_env, a=to_env, importo=amount, motivo=reason)


def savings_withdrawal(db: Session, *, when: date, amount: int, reason: str, confirm: bool) -> None:
    if not confirm:
        raise DomainError("conferma richiesta per il prelievo dai risparmi")
    c = L.cells(db)
    acct = max((a for (a, e) in c if e == L.RISPARMI), key=lambda a: c[(a, L.RISPARMI)], default=None)
    if acct is None:
        raise DomainError("nessun risparmio disponibile")
    reassign(db, when=when, account_code=acct, from_env=L.RISPARMI, to_env=L.LIBERO, amount=amount,
             reason=f"Prelievo dai risparmi: {reason}", confirm_savings=True)


def adjustment(db: Session, *, when: date, account_code: str, amount: int, envelope_code: str, reason: str,
               kind: str = "rettifica") -> None:
    """Rettifica documentata (es. da riconciliazione): +amount entra, -amount esce."""
    if not reason.strip():
        raise DomainError("indica il motivo della rettifica")
    ext = {"spesa_personale": L.EXT_PERSONALE, "incasso_non_registrato": L.EXT_CLIENTI}.get(kind, L.EXT_RETTIFICHE)
    L.post(db, when, "rettifica", f"Rettifica: {reason}"[:200],
           [(account_code, envelope_code, amount), (ext, None, -amount)], note=reason)
    L.audit(db, "adjust", "account", account_code, importo=amount, tipo=kind)
