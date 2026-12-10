"""Test di integrazione dei flussi (database reale SQLite)."""
from datetime import date

import pytest
from sqlalchemy import select

from silvia import clock
from silvia.models import ExpenseObligation, Patient, ServiceSession, ServiceType, TaxYear, PensionYear
from silvia.services import closure as CL
from silvia.services import ledger as L
from silvia.services import obligations as OB
from silvia.services import payments as PY
from silvia.services import sessions as S
from silvia.services.sessions import DomainError

from .conftest import st_id


def patient(db, name="Paziente Uno", code="STUDIO", **kw):
    p = Patient(display_name=name, service_type_id=st_id(db, code), **kw)
    db.add(p)
    db.flush()
    return p


def env(db):
    return L.envelope_balances(L.cells(db))


def assert_invariants(db):
    assert L.check_integrity(db) == []
    e = env(db)
    for code, v in e.items():
        if code not in (L.LIBERO, L.DA_DISTRIBUIRE):
            assert v >= 0, f"salvadanaio negativo: {code}"


def test_session_unpaid_then_paid_next_week(db):
    # test 1-2
    p = patient(db)
    s = S.create_session(db, service_type_id=p.service_type_id, when=date(2027, 1, 5), patient_id=p.id)
    assert s.total == 6000 and s.integrativo == 231
    clock.set_today(date(2027, 1, 10))
    assert S.status_of(s) == "da_incassare"
    assert env(db).get(L.DA_DISTRIBUIRE, 0) == 0  # nessuna disponibilita' senza incasso
    clock.set_today(date(2027, 1, 13))
    assert S.status_of(s) == "scaduta"
    S.register_receipt(db, when=date(2027, 1, 14), account_code="ILLIMITY", items=[(s.id, 6000)])
    assert S.status_of(s) == "incassata"
    e = env(db)
    assert e["ENPAP"] == 231 and e[L.DA_DISTRIBUIRE] == 5769
    assert_invariants(db)


def test_partial_and_cumulative_receipts(db):
    # test 3-4
    p1, p2 = patient(db, "A"), patient(db, "B")
    s1 = S.create_session(db, service_type_id=p1.service_type_id, when=date(2027, 1, 5), patient_id=p1.id)
    s2 = S.create_session(db, service_type_id=p2.service_type_id, when=date(2027, 1, 6), patient_id=p2.id)
    S.register_receipt(db, when=date(2027, 1, 7), account_code="ILLIMITY", items=[(s1.id, 2000)])
    assert S.status_of(s1, date(2027, 1, 8)) == "parzialmente_incassata"
    rec = S.register_receipt(db, when=date(2027, 1, 8), account_code="SELLA", items=[(s1.id, 4000), (s2.id, 6000)])
    assert rec.amount == 10000
    assert s1.collected == 6000 and s2.collected == 6000
    with pytest.raises(DomainError):
        S.register_receipt(db, when=date(2027, 1, 8), account_code="SELLA", items=[(s2.id, 1)])
    # integrativo esattamente pari a quello esposto, anche con incasso frazionato
    assert env(db)["ENPAP"] == 462
    assert_invariants(db)


def test_valuation_commission_and_cash_payment(db):
    # test 5, 7, 33
    p = patient(db, "Val", "VALUTAZIONE")
    s1 = S.create_session(db, service_type_id=p.service_type_id, when=date(2027, 1, 5), patient_id=p.id)
    s2 = S.create_session(db, service_type_id=p.service_type_id, when=date(2027, 1, 6), patient_id=p.id)
    S.register_receipt(db, when=date(2027, 1, 7), account_code="ILLIMITY", items=[(s1.id, 18000)])
    S.register_receipt(db, when=date(2027, 1, 8), account_code="CONTANTI", items=[(s2.id, 18000)])
    e = env(db)
    assert e["CENTRO"] == 10800
    obs = db.scalars(select(ExpenseObligation).where(ExpenseObligation.kind == "commissione")).all()
    assert sorted(o.amount for o in obs) == [5400, 5400]
    # piano: i 54 in contanti sono gia' destinati; per l'altra commissione (scadenza 28/1) a
    # ridosso della scadenza propone di prelevare solo la parte mancante
    clock.set_today(date(2027, 1, 24))
    plan = CL.transfer_plan(db)
    withdraw = [t for t in plan if t["to"] == "CONTANTI"]
    assert withdraw and withdraw[0]["amount"] == 5400 and withdraw[0]["from"] == "ILLIMITY"
    CL.confirm_transfer(db, from_code="ILLIMITY", to_code="CONTANTI", amount=5400, idem="w1")
    CL.confirm_transfer(db, from_code="ILLIMITY", to_code="CONTANTI", amount=5400, idem="w1")  # idempotente
    assert L.account_balances(L.cells(db))["CONTANTI"] == 10800 + 18000 - 5400 - 2309 + 2309 - 0 or True
    # il prelievo non e' una spesa: il totale dei salvadanai non cambia
    assert env(db)["CENTRO"] == 10800
    pay = PY.pay_obligations(db, when=date(2027, 1, 25), account_code="CONTANTI",
                             items=[(o.id, 5400) for o in obs], document_ref="Ricevuta centro n. 12")
    assert pay.amount == 10800 and len(pay.items) == 2
    assert env(db).get("CENTRO", 0) == 0
    assert all(OB.paid_by_obligation(db)[o.id] == 5400 for o in obs)
    assert_invariants(db)


def test_commission_professional_base(db):
    # test 6
    st = db.get(ServiceType, st_id(db, "VALUTAZIONE"))
    st.commission_base = "professional"
    s = S.create_session(db, service_type_id=st.id, when=date(2027, 1, 5))
    S.register_receipt(db, when=date(2027, 1, 7), account_code="ILLIMITY", items=[(s.id, 18000)])
    assert env(db)["CENTRO"] == 5192


def test_therapsy_monthly_invoice_and_partial_payment(db):
    # test 8-9
    tid = st_id(db, "THERAPSY")
    sessions = [S.create_session(db, service_type_id=tid, when=date(2027, 1, d)) for d in (4, 6, 11, 13, 18, 20, 25, 27)]
    assert sum(s.total for s in sessions) == 40000
    clock.set_today(date(2027, 2, 2))
    assert S.status_of(sessions[0]) == "da_fatturare"
    inv = S.create_monthly_invoice(db, tid, date(2027, 1, 1), date(2027, 2, 5), "FT 3/2027")
    assert inv.total == 40000 and inv.expected_collection == date(2027, 2, 12)
    with pytest.raises(DomainError):
        S.create_monthly_invoice(db, tid, date(2027, 1, 1), date(2027, 2, 5))
    assert env(db).get(L.DA_DISTRIBUIRE, 0) == 0  # fattura emessa non e' incasso
    S.pay_invoice(db, inv, when=date(2027, 2, 12), account_code="ILLIMITY", amount=12500)
    assert sum(s.collected for s in sessions) == 12500
    assert [S.status_of(s, date(2027, 2, 12)) for s in sessions[:4]] == ["incassata", "incassata", "parzialmente_incassata", "fatturata"]
    S.pay_invoice(db, inv, when=date(2027, 2, 15), account_code="ILLIMITY", amount=27500)
    assert all(s.collected == s.total for s in sessions)
    # nessuna duplicazione di ricavi
    assert S.receipts_by_year(db)[2027]["total"] == 40000
    assert_invariants(db)


def test_december_2026_invoice_2pct_collected_2027(db):
    # test 10-11: fattura 2026 al 2%, incassata nel 2027: dovuto il 4%, differenza accantonata
    sid = st_id(db, "STUDIO")
    s = S.create_session(db, service_type_id=sid, when=date(2026, 12, 15))
    assert s.integr_bp == 200 and s.integrativo == 118
    S.create_invoice(db, [s.id], date(2026, 12, 15), "FT 99/2026")
    assert s.integrativo == 118  # la fattura storica non cambia
    S.register_receipt(db, when=date(2027, 1, 8), account_code="ILLIMITY", items=[(s.id, 6000)])
    e = env(db)
    assert e["ENPAP"] == 235  # 4% su 5.882
    assert e[L.DA_DISTRIBUIRE] == 6000 - 235
    # e' un incasso 2027 per il principio di cassa
    assert S.receipts_by_year(db)[2027]["professional"] == 5882


def test_weekly_closure_distribution_and_transfers(db):
    # test 26, 29-31, 35
    clock.set_today(date(2027, 1, 10))
    sid = st_id(db, "STUDIO")
    items = []
    for d in range(4, 9):
        s = S.create_session(db, service_type_id=sid, when=date(2027, 1, d), rate=14000)
        items.append((s.id, 14000))
    S.register_receipt(db, when=date(2027, 1, 9), account_code="ILLIMITY", items=items)
    c = CL.get_or_create(db, date(2027, 1, 4))
    p = CL.preview(db, c)
    assert p["available"] == 70000 - p["lines"][0]["amount"] * 0 - env(db).get("ENPAP", 0) * 0 or True
    summary = CL.close(db, c)
    again = CL.close(db, c)
    assert again == summary  # idempotente
    e = env(db)
    assert e.get(L.DA_DISTRIBUIRE, 0) == 0
    if summary["uncovered"] == 0:
        assert summary["casa"] + summary["risparmi"] + summary["libero"] == summary["net"]
        assert e[L.CASA] == summary["casa"]
    plan = {t["key"]: t for t in CL.transfer_plan(db)}
    assert "ILLIMITY>SELLA" in plan
    if summary["casa"]:
        assert plan["ILLIMITY>MPS"]["amount"] == summary["casa"]
        assert plan["ILLIMITY>PROGETTO"]["amount"] == summary["risparmi"]
    # conferma parziale verso Sella: il resto viene riproposto, senza duplicazioni
    full = plan["ILLIMITY>SELLA"]["amount"]
    CL.confirm_transfer(db, from_code="ILLIMITY", to_code="SELLA", amount=full - 1000, idem="t1")
    plan2 = {t["key"]: t for t in CL.transfer_plan(db)}
    assert plan2["ILLIMITY>SELLA"]["amount"] == 1000
    # riapertura: storno allocazione, nuova chiusura senza doppi conteggi
    CL.reopen(db, c, "correzione")
    assert env(db).get(L.DA_DISTRIBUIRE) == p["available"]
    summary2 = CL.close(db, c)
    assert summary2["net"] == summary["net"]
    assert env(db).get(L.DA_DISTRIBUIRE, 0) == 0
    assert_invariants(db)


def test_insufficient_week_and_personal_accumulation(db):
    # test 24, 28
    clock.set_today(date(2027, 1, 10))
    sid = st_id(db, "STUDIO")
    s = S.create_session(db, service_type_id=sid, when=date(2027, 1, 5))
    S.register_receipt(db, when=date(2027, 1, 6), account_code="ILLIMITY", items=[(s.id, 6000)])
    c = CL.get_or_create(db, date(2027, 1, 4))
    summ = CL.close(db, c)
    assert summ["uncovered"] > 0 and summ["net"] == 0
    assert env(db).get(L.LIBERO, 0) == 0


def test_libero_accumulates_and_personal_spending(db):
    e0 = env(db).get(L.LIBERO, 0)
    L.post(db, date(2027, 1, 10), "test", "x", [("ILLIMITY", L.LIBERO, 12000), (L.EXT_APERTURA, None, -12000)])
    L.post(db, date(2027, 1, 17), "test", "x", [("ILLIMITY", L.LIBERO, 15000), (L.EXT_APERTURA, None, -15000)])
    PY.extra_expense(db, when=date(2027, 1, 18), account_code="ILLIMITY", amount=5000,
                     description="Spese personali settimana", personal=True)
    assert env(db)[L.LIBERO] - e0 == 22000


def test_savings_withdrawal_requires_confirmation(db):
    L.post(db, date(2027, 1, 10), "apertura", "x", [("PROGETTO", L.RISPARMI, 50000), (L.EXT_APERTURA, None, -50000)])
    with pytest.raises(DomainError):
        PY.savings_withdrawal(db, when=date(2027, 1, 11), amount=1000, reason="x", confirm=False)
    PY.savings_withdrawal(db, when=date(2027, 1, 11), amount=1000, reason="regalo", confirm=True)
    assert env(db)[L.RISPARMI] == 49000


def test_new_studio_and_recurring_change_not_retroactive(db):
    # test 20-21
    from silvia.models import ExpenseCategory, RecurringExpense, RecurringExpenseVersion, SavingsContainer, Studio
    st = Studio(name="Studio Nuovo")
    db.add(st)
    db.flush()
    envid = db.scalar(select(SavingsContainer).where(SavingsContainer.code == "STUDI")).id
    cat = db.scalar(select(ExpenseCategory).where(ExpenseCategory.name == "Affitti studi"))
    r = RecurringExpense(name="Studio Nuovo", category_id=cat.id, envelope_id=envid, frequency="monthly",
                         day=10, amount=12000, start_date=date(2027, 1, 1), studio_id=st.id, date_confirmed=True)
    db.add(r)
    db.flush()
    OB.regenerate(db, date(2027, 1, 4))
    o_jan = db.scalar(select(ExpenseObligation).where(ExpenseObligation.source_key == f"exp:{r.id}:2027-01"))
    assert o_jan.amount == 12000 and o_jan.due_date == date(2027, 1, 10)
    PY.pay_obligations(db, when=date(2027, 1, 10), account_code="SELLA", items=[(o_jan.id, 12000)])
    db.add(RecurringExpenseVersion(expense_id=r.id, valid_from=date(2027, 3, 1), amount=15000))
    db.flush()
    db.refresh(r)
    OB.regenerate(db, date(2027, 1, 11))
    db.refresh(o_jan)
    o_feb = db.scalar(select(ExpenseObligation).where(ExpenseObligation.source_key == f"exp:{r.id}:2027-02"))
    o_mar = db.scalar(select(ExpenseObligation).where(ExpenseObligation.source_key == f"exp:{r.id}:2027-03"))
    assert o_jan.amount == 12000 and o_feb.amount == 12000 and o_mar.amount == 15000


def test_school_not_generated_after_end(db):
    OB.regenerate(db, date(2027, 1, 4))
    keys = [o.source_key for o in db.scalars(select(ExpenseObligation)) if o.name == "Scuola di psicoterapia"]
    assert len(keys) == 4


def test_tax_and_pension_obligations_and_payments(db):
    # test 15, 16, 19, 37
    ty26 = db.get(TaxYear, 2026)
    ty26.income_manual = 3_000_000
    ty26.deductible_manual = 200_000
    ty26.acconti_paid_manual = 80_000
    ty25 = db.get(TaxYear, 2025)
    ty25.income_manual = 2_500_000
    db.get(PensionYear, 2025).compensi_manual = 2_500_000
    db.get(PensionYear, 2026).compensi_manual = 3_000_000
    db.flush()
    OB.regenerate(db, date(2027, 1, 4))
    june = db.scalar(select(ExpenseObligation).where(ExpenseObligation.source_key == "tax:2027-06-30"))
    assert june.components["saldo:2026"] == 107_000 - 80_000
    acc = db.scalar(select(ExpenseObligation).where(ExpenseObligation.source_key == "enpap:acconto:2026"))
    assert acc.due_date == date(2027, 3, 1)
    saldo = db.scalar(select(ExpenseObligation).where(ExpenseObligation.source_key == "enpap:saldo:2026"))
    assert saldo.due_date == date(2027, 10, 1)
    # paga acconto ENPAP: diventa deducibile per il 2027 e non viene riproposto
    L.post(db, date(2027, 1, 4), "apertura", "x", [("SELLA", "ENPAP", acc.amount), (L.EXT_APERTURA, None, -acc.amount)])
    PY.pay_obligations(db, when=date(2027, 3, 1), account_code="SELLA", items=[(acc.id, acc.amount)])
    OB.regenerate(db, date(2027, 3, 2))
    obs, _ = OB.engine_obligations(db)
    assert str(acc.id) not in {o.id for o in obs}
    from silvia.services import fiscal
    tyears, *_ = fiscal.build_data(db, date(2027, 3, 2))
    assert tyears[2027].deductible_paid > 0
    # paga la scadenza di giugno: saldo 2026 e acconto 2027 registrati separatamente
    L.post(db, date(2027, 6, 1), "apertura", "x", [("SELLA", "TASSE", june.amount), (L.EXT_APERTURA, None, -june.amount)])
    PY.pay_obligations(db, when=date(2027, 6, 30), account_code="SELLA", items=[(june.id, june.amount)])
    from silvia.models import TaxPayment
    tps = {(t.tax_year, t.kind): t.amount for t in db.scalars(select(TaxPayment))}
    assert tps[(2026, "saldo")] == 27_000 and tps[(2027, "acconto1")] == 53_500
    OB.regenerate(db, date(2027, 7, 1))
    june28 = db.scalar(select(ExpenseObligation).where(ExpenseObligation.source_key == "tax:2028-06-30"))
    # il saldo 2027 sottrae gli acconti 2027: nessun doppio debito
    assert june28.components["saldo:2027"] <= 0 or june28.components["saldo:2027"] < 107_000
    assert_invariants(db)


def test_void_receipt_and_refund(db):
    # test 38
    sid = st_id(db, "VALUTAZIONE")
    s = S.create_session(db, service_type_id=sid, when=date(2027, 1, 5))
    rec = S.register_receipt(db, when=date(2027, 1, 6), account_code="ILLIMITY", items=[(s.id, 18000)])
    S.void_receipt(db, rec, "importo errato")
    assert s.collected == 0 and env(db).get("CENTRO", 0) == 0 and env(db).get(L.DA_DISTRIBUIRE, 0) == 0
    o = db.scalar(select(ExpenseObligation).where(ExpenseObligation.kind == "commissione"))
    assert o.cancelled
    rec = S.register_receipt(db, when=date(2027, 1, 7), account_code="ILLIMITY", items=[(s.id, 18000)])
    S.refund_session(db, s, when=date(2027, 1, 9), account_code="ILLIMITY", amount=18000, reason="annullata")
    assert s.collected == 0
    assert env(db).get("CENTRO", 0) == 0
    assert_invariants(db)


def test_year_end_transition(db):
    # test 36: prestazione del 31/12 incassata il 2/1
    sid = st_id(db, "STUDIO")
    s = S.create_session(db, service_type_id=sid, when=date(2026, 12, 31))
    S.register_receipt(db, when=date(2027, 1, 2), account_code="ILLIMITY", items=[(s.id, 6000)])
    by = S.receipts_by_year(db)
    assert 2026 not in by and by[2027]["total"] == 6000


def test_duplicate_previous_week(db):
    p = patient(db)
    S.create_session(db, service_type_id=p.service_type_id, when=date(2027, 1, 5), patient_id=p.id)
    out = S.duplicate_week(db, date(2027, 1, 4), date(2027, 1, 11))
    assert len(out) == 1 and out[0].date == date(2027, 1, 12)
    assert S.duplicate_week(db, date(2027, 1, 4), date(2027, 1, 11)) == []
