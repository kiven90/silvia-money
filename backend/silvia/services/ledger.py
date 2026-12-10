"""Registro monetario a partita doppia (immutabile)."""
from __future__ import annotations

from collections import defaultdict
from datetime import date

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..models import AuditEvent, BankAccount, LedgerLine, LedgerTransaction, SavingsContainer

DA_DISTRIBUIRE = "DA_DISTRIBUIRE"
RISERVA = "RISERVA"
LIBERO, CASA, RISPARMI = "LIBERO", "CASA", "RISPARMI"
EXT_CLIENTI, EXT_FORNITORI, EXT_FISCO, EXT_ENPAP = "EXT_CLIENTI", "EXT_FORNITORI", "EXT_FISCO", "EXT_ENPAP"
EXT_PERSONALE, EXT_RETTIFICHE, EXT_APERTURA, EXT_CENTRO = "EXT_PERSONALE", "EXT_RETTIFICHE", "EXT_APERTURA", "EXT_CENTRO"


class LedgerError(ValueError):
    pass


class Codes:
    """Cache codice <-> id per conti e salvadanai nella sessione corrente."""

    def __init__(self, db: Session):
        self.acc = {a.code: a for a in db.scalars(select(BankAccount))}
        self.env = {e.code: e for e in db.scalars(select(SavingsContainer))}
        self.acc_by_id = {a.id: a for a in self.acc.values()}
        self.env_by_id = {e.id: e for e in self.env.values()}

    def a(self, code: str) -> int:
        if code not in self.acc:
            raise LedgerError(f"conto sconosciuto: {code}")
        return self.acc[code].id

    def e(self, code: str | None) -> int | None:
        if code is None:
            return None
        if code not in self.env:
            raise LedgerError(f"salvadanaio sconosciuto: {code}")
        return self.env[code].id


def post(db: Session, when: date, kind: str, description: str,
         lines: list[tuple[str, str | None, int]], *, ref_type: str | None = None,
         ref_id: int | None = None, closure_id: int | None = None, idem: str | None = None,
         note: str | None = None, reversal_of: int | None = None) -> LedgerTransaction:
    if idem:
        existing = db.scalar(select(LedgerTransaction).where(LedgerTransaction.idempotency_key == idem))
        if existing is not None:
            return existing
    lines = [l for l in lines if l[2] != 0]
    if sum(l[2] for l in lines) != 0:
        raise LedgerError("transazione non bilanciata")
    codes = Codes(db)
    tx = LedgerTransaction(date=when, kind=kind, description=description, ref_type=ref_type, ref_id=ref_id,
                           closure_id=closure_id, idempotency_key=idem, note=note, reversal_of=reversal_of)
    for acct, env, amount in lines:
        a = codes.acc.get(acct)
        if a is None:
            raise LedgerError(f"conto sconosciuto: {acct}")
        if a.kind != "external" and env is None:
            raise LedgerError("le righe su conti reali richiedono un salvadanaio")
        tx.lines.append(LedgerLine(account_id=a.id, envelope_id=codes.e(env), amount=amount))
    db.add(tx)
    db.flush()
    return tx


def reverse(db: Session, tx_id: int, when: date, description: str, idem: str | None = None) -> LedgerTransaction:
    tx = db.get(LedgerTransaction, tx_id)
    if tx is None:
        raise LedgerError("transazione inesistente")
    if tx.reversed_by:
        return db.get(LedgerTransaction, tx.reversed_by)
    codes = Codes(db)
    lines = [(codes.acc_by_id[l.account_id].code,
              codes.env_by_id[l.envelope_id].code if l.envelope_id else None, -l.amount) for l in tx.lines]
    rev = post(db, when, f"storno_{tx.kind}"[:30], description, lines, ref_type=tx.ref_type, ref_id=tx.ref_id,
               closure_id=tx.closure_id, idem=idem or f"reverse:{tx.id}", reversal_of=tx.id)
    tx.reversed_by = rev.id
    db.flush()
    return rev


def cells(db: Session, as_of: date | None = None) -> dict[tuple[str, str], int]:
    """Saldo per (conto reale, salvadanaio)."""
    codes = Codes(db)
    q = (select(LedgerLine.account_id, LedgerLine.envelope_id, func.sum(LedgerLine.amount))
         .join(LedgerTransaction).group_by(LedgerLine.account_id, LedgerLine.envelope_id))
    if as_of is not None:
        q = q.where(LedgerTransaction.date <= as_of)
    out: dict[tuple[str, str], int] = {}
    for acc_id, env_id, total in db.execute(q):
        a = codes.acc_by_id[acc_id]
        if a.kind == "external" or env_id is None or not total:
            continue
        out[(a.code, codes.env_by_id[env_id].code)] = int(total)
    return out


def account_balances(c: dict[tuple[str, str], int]) -> dict[str, int]:
    out: dict[str, int] = defaultdict(int)
    for (a, _), v in c.items():
        out[a] += v
    return dict(out)


def envelope_balances(c: dict[tuple[str, str], int]) -> dict[str, int]:
    out: dict[str, int] = defaultdict(int)
    for (_, e), v in c.items():
        out[e] += v
    return dict(out)


def audit(db: Session, action: str, entity: str, entity_id: object = None, user_id: int | None = None,
          **details) -> None:
    db.add(AuditEvent(action=action, entity=entity, entity_id=None if entity_id is None else str(entity_id),
                      user_id=user_id, details=details))


def check_integrity(db: Session) -> list[str]:
    """Controlli di coerenza del registro (usati da test e backup)."""
    problems: list[str] = []
    unbalanced = db.execute(
        select(LedgerLine.tx_id, func.sum(LedgerLine.amount)).group_by(LedgerLine.tx_id)
        .having(func.sum(LedgerLine.amount) != 0)).all()
    if unbalanced:
        problems.append(f"{len(unbalanced)} transazioni non bilanciate")
    c = cells(db)
    total_accounts = sum(account_balances(c).values())
    total_envs = sum(envelope_balances(c).values())
    if total_accounts != total_envs:
        problems.append("saldi conti e salvadanai non coincidono")
    return problems
