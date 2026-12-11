"""Test unitari del motore finanziario puro (nessun database)."""
from datetime import date

import pytest
from hypothesis import given, settings, strategies as st

from silvia.engine import allocation as al
from silvia.engine import pension as pe
from silvia.engine import tax as tx
from silvia.engine.dates import closures_between, week_start
from silvia.engine.money import fmt_eur, mul_bp, parse_eur, split_by_bp
from silvia.engine.pricing import (ENPAP_ADDED, ENPAP_INCLUDED, Price, commission_on, compute_price,
                                   cumulative_parts, receipt_parts)
from silvia.engine.transfers import EnvelopeTarget, apply_partial, plan_transfers


# --- denaro -----------------------------------------------------------------

def test_parse_and_format():
    assert parse_eur("1.234,56") == 123456
    assert parse_eur("60") == 6000
    assert parse_eur("0,1") == 10
    assert fmt_eur(123456) == "1.234,56 €"
    assert fmt_eur(-5) == "-0,05 €"


def test_distribution_example_from_spec():
    # test 26-27: 316,38 con 25/20/55 -> 79,10 / 63,28 / 174,00
    assert split_by_bp(31638, [2500, 2000, 5500]) == [7910, 6328, 17400]


@given(st.integers(min_value=0, max_value=10_000_000),
       st.integers(min_value=0, max_value=10000), st.integers(min_value=0, max_value=10000))
def test_split_sum_invariant(total, a, b):
    if a + b > 10000:
        a, b = a // 2, b // 2
    parts = split_by_bp(total, [a, b, 10000 - a - b])
    assert sum(parts) == total
    assert all(p >= 0 for p in parts)


# --- prezzi e integrativo ----------------------------------------------------

def test_enpap_included_and_added():
    # test 12: tariffa ENPAP inclusa ed esclusa (4%)
    p = compute_price(6000, ENPAP_INCLUDED, 400)
    assert (p.professional, p.integrativo, p.total) == (5769, 231, 6000)
    p = compute_price(6000, ENPAP_ADDED, 400)
    assert (p.professional, p.integrativo, p.total) == (6000, 240, 6240)


@given(st.integers(min_value=1, max_value=100000), st.integers(min_value=0, max_value=100000),
       st.integers(min_value=1, max_value=5))
def test_partial_receipts_sum_to_price(rate, bollo, n):
    price = compute_price(rate, ENPAP_INCLUDED, 400, bollo % 300)
    step = max(1, price.total // n)
    collected = 0
    tot = [0, 0, 0]
    while collected < price.total:
        amt = min(step, price.total - collected)
        parts = receipt_parts(price, collected, amt)
        tot[0] += parts.professional
        tot[1] += parts.integrativo
        tot[2] += parts.bollo
        assert parts.total == amt
        collected += amt
    assert tot == [price.professional, price.integrativo, price.bollo]


def test_commission_bases():
    # test 5-6: valutazione 180 con 30% su totale o su compenso netto integrativo
    price = compute_price(18000, ENPAP_INCLUDED, 400)
    parts = cumulative_parts(price, 18000)
    assert commission_on(parts, 18000, 3000, "total") == 5400
    assert commission_on(parts, 18000, 3000, "professional") == mul_bp(17308, 3000) == 5192


# --- date -------------------------------------------------------------------

def test_closures_between():
    sun = date(2027, 1, 3)  # domenica
    assert closures_between(sun, date(2027, 1, 4)) == 1
    assert closures_between(sun, date(2027, 1, 10)) == 1
    assert closures_between(sun, date(2027, 1, 11)) == 2
    assert closures_between(sun, sun) == 0
    assert week_start(date(2027, 1, 3)) == date(2026, 12, 28)


# --- allocazione -------------------------------------------------------------

def ob(id, env, due, amount, paid=0, start=date(2027, 1, 1), kind=al.KIND_EXPENSE):
    return al.Obligation(id, env, id, due, amount, paid, start, kind)


def test_spec_allocation_example():
    # esempio par. 12: 700 incassati, 383,62 di accantonamenti -> 316,38 di netto
    reqs = [al.Requirement("CENTRO", "c", 2, 5400, "centro", None),
            al.Requirement("TASSE", "t", 4, 2500, "tasse", date(2027, 6, 30)),
            al.Requirement("ENPAP", "e", 4, 8000, "enpap", date(2027, 3, 1)),
            al.Requirement("ALTRE", "a", 4, 22462, "spese", date(2027, 2, 1))]
    r = al.allocate(70000, reqs, al.DistributionRule())
    assert r.allocated_professional == 38362
    assert r.net_distributable == 31638
    assert (r.casa, r.risparmi, r.libero) == (7910, 6328, 17400)


def test_insufficient_week_distributes_nothing():
    # test 24: incassa 100, deve accantonare 250
    reqs = [al.Requirement("SCUOLA", "s", 4, 25000, "scuola", date(2027, 3, 1))]
    r = al.allocate(10000, reqs, al.DistributionRule())
    assert r.allocated_professional == 10000
    assert r.uncovered == 15000
    assert r.distributed == 0


def test_week_without_receipts():
    # test 23
    reqs = [al.Requirement("SCUOLA", "s", 4, 5000, "scuola", date(2027, 3, 1))]
    r = al.allocate(0, reqs, al.DistributionRule())
    assert r.allocated_professional == 0 and r.uncovered == 5000 and r.distributed == 0


def test_recovery_without_duplication():
    # test 25: il deficit di una settimana viene ripartito nelle successive, non sommato due volte
    d0 = date(2027, 1, 3)
    o = ob("scuola", "SCUOLA", date(2027, 3, 1), 87500, start=date(2026, 12, 1))
    s1 = al.fund_obligations(d0, [o], {"SCUOLA": 0})[0]
    # settimana 1: copre solo 100
    after = 10000
    s2 = al.fund_obligations(date(2027, 1, 10), [o], {"SCUOLA": after})[0]
    assert s2.residual == 87500 - after
    # la quota della settimana 2 e' solo residuo / chiusure rimaste
    assert s2.weekly_quota == -(-(87500 - after) // s2.closures_left)
    assert s1.weekly_quota * s1.closures_left >= 87500


def test_school_installment_imminent():
    # test 22: rata scuola entro la prossima chiusura -> copertura immediata
    d = date(2027, 2, 28)
    o = ob("scuola", "SCUOLA", date(2027, 3, 1), 87500)
    st_ = al.fund_obligations(d, [o], {"SCUOLA": 54000})[0]
    assert st_.priority == al.P_IMMINENT
    assert st_.weekly_quota == 87500 - 54000


def test_overdue_priority_and_funding_order():
    d = date(2027, 3, 7)
    o1 = ob("a", "STUDI", date(2027, 3, 1), 10000)
    o2 = ob("b", "STUDI", date(2027, 4, 1), 10000)
    sts = {s.obligation.id: s for s in al.fund_obligations(d, [o1, o2], {"STUDI": 5000})}
    assert sts["a"].funded == 5000 and sts["a"].priority == al.P_OVERDUE
    assert sts["b"].funded == 0


def test_accrual_floor_uses_max_not_sum():
    d = date(2027, 1, 10)
    o = ob("tax", "TASSE", date(2027, 6, 30), 26000, kind=al.KIND_TAX)
    sts = al.fund_obligations(d, [o], {"TASSE": 0})
    q = sts[0].weekly_quota
    reqs = al.build_requirements(sts, {"TASSE": q + 500}, {"TASSE": 0})
    assert sum(r.amount for r in reqs) == q + 500
    reqs = al.build_requirements(sts, {"TASSE": q - 500}, {"TASSE": 0})
    assert sum(r.amount for r in reqs) == q


def test_integrativo_reclassified_priority_2():
    d = date(2027, 1, 10)
    o = ob("enpap", "ENPAP", date(2027, 10, 1), 100000, kind=al.KIND_PENSION)
    sts = al.fund_obligations(d, [o], {"ENPAP": 0})
    reqs = al.build_requirements(sts, {}, {}, {"ENPAP": 231})
    p2 = [r for r in reqs if r.priority == 2]
    assert sum(r.amount for r in p2) == 231
    assert sum(r.amount for r in reqs) == sts[0].weekly_quota


@settings(max_examples=200)
@given(st.integers(min_value=0, max_value=500000),
       st.lists(st.integers(min_value=0, max_value=100000), max_size=8))
def test_allocation_invariants(available, amounts):
    reqs = [al.Requirement(f"E{i}", str(i), 1 + i % 5, a, "x", date(2027, 5, 1)) for i, a in enumerate(amounts)]
    r = al.allocate(available, reqs, al.DistributionRule())
    # nessuna creazione di denaro
    assert r.allocated_professional + r.distributed <= available
    # tutto il disponibile e' assegnato, nulla e' perso
    assert r.allocated_professional + r.distributed == min(available, available)
    # impossibile distribuire se restano fabbisogni scoperti
    if r.uncovered:
        assert r.distributed == 0
    assert r.casa + r.risparmi + r.libero == r.net_distributable


def test_assign_cells_prefers_cash_for_commission():
    cells = al.assign_cells({"CONTANTI": 5400, "ILLIMITY": 20000},
                            [("CENTRO", 5400), ("SCUOLA", 10000)],
                            {"CENTRO": ["CONTANTI", "SELLA"], "SCUOLA": ["SELLA"]})
    assert ("CONTANTI", "CENTRO", 5400) in cells
    assert ("ILLIMITY", "SCUOLA", 10000) in cells


# --- trasferimenti ----------------------------------------------------------

TARGETS = {
    "DA_DISTRIBUIRE": EnvelopeTarget([], stay=True),
    "SCUOLA": EnvelopeTarget(["SELLA"]),
    "TASSE": EnvelopeTarget(["SELLA"]),
    "CENTRO": EnvelopeTarget(["SELLA", "CONTANTI"], cash_account="CONTANTI"),
    "CASA": EnvelopeTarget(["MPS"]),
    "RISPARMI": EnvelopeTarget(["PROGETTO"]),
    "LIBERO": EnvelopeTarget(["ILLIMITY", "CONTANTI"]),
}
ORDER = ["ILLIMITY", "SELLA", "PROGETTO", "MPS", "CONTANTI"]


def test_transfer_plan_spec_example():
    # test 29-31: tutti gli incassi su Illimity
    cells = {("ILLIMITY", "SCUOLA"): 38362, ("ILLIMITY", "CASA"): 7910,
             ("ILLIMITY", "RISPARMI"): 6328, ("ILLIMITY", "LIBERO"): 17400}
    plan = plan_transfers(cells, TARGETS, ORDER)
    got = {(t.from_account, t.to_account): t.amount for t in plan}
    assert got == {("ILLIMITY", "SELLA"): 38362, ("ILLIMITY", "PROGETTO"): 6328, ("ILLIMITY", "MPS"): 7910}


def test_no_superfluous_transfer():
    # test 32: fondi gia' sul conto corretto
    cells = {("SELLA", "SCUOLA"): 38362, ("MPS", "CASA"): 7910, ("ILLIMITY", "LIBERO"): 100}
    assert plan_transfers(cells, TARGETS, ORDER) == []


def test_cash_withdrawal_only_for_missing_part():
    # par. 15: 54 da consegnare al centro, 20 gia' in contanti destinati
    t = dict(TARGETS)
    t["CENTRO"] = EnvelopeTarget(["SELLA", "CONTANTI"], cash_account="CONTANTI", cash_needed=5400)
    cells = {("CONTANTI", "CENTRO"): 2000, ("SELLA", "CENTRO"): 3400}
    plan = plan_transfers(cells, t, ORDER)
    assert [(p.from_account, p.to_account, p.amount) for p in plan] == [("SELLA", "CONTANTI", 3400)]
    cells = {("CONTANTI", "CENTRO"): 5400}
    assert plan_transfers(cells, t, ORDER) == []


def test_partial_confirmation():
    cells = {("ILLIMITY", "SCUOLA"): 10000, ("ILLIMITY", "TASSE"): 5000}
    plan = plan_transfers(cells, TARGETS, ORDER)
    assert plan[0].amount == 15000
    part = apply_partial(plan[0], 12000, ["TASSE", "SCUOLA"])
    assert part == {"TASSE": 5000, "SCUOLA": 7000}


@settings(max_examples=200)
@given(st.dictionaries(st.tuples(st.sampled_from(ORDER), st.sampled_from(list(TARGETS))),
                       st.integers(min_value=0, max_value=100000), max_size=12))
def test_transfer_neutrality(cells):
    plan = plan_transfers(cells, TARGETS, ORDER)
    new = dict(cells)
    for t in plan:
        for env, amt in t.breakdown.items():
            new[(t.from_account, env)] = new.get((t.from_account, env), 0) - amt
            new[(t.to_account, env)] = new.get((t.to_account, env), 0) + amt
    # trasferimenti contabilmente neutrali: totali per salvadanaio invariati
    for env in TARGETS:
        assert sum(v for (a, e), v in new.items() if e == env) == sum(v for (a, e), v in cells.items() if e == env)
    # dopo l'esecuzione il piano e' vuoto (idempotenza: nulla viene riproposto)
    assert plan_transfers(new, TARGETS, ORDER) == []


# --- fisco ------------------------------------------------------------------

def test_tax_with_deductible_contributions():
    # test 18: 30.000 incassati, 78%, 2.000 contributi deducibili, 5%
    gross, taxable, tax = tx.compute_tax(3_000_000, 200_000, 7800, 500)
    assert gross == 2_340_000 and taxable == 2_140_000 and tax == 107_000


def test_tax_does_not_go_negative():
    assert tx.compute_tax(100_000, 500_000, 7800, 500)[2] == 0


def test_acconti_thresholds():
    p = tx.TaxParams(year=2027)
    assert tx.acconti_storico(5000, p) == (0, 0)          # sotto 51,65
    assert tx.acconti_storico(20000, p) == (0, 20000)     # unica soluzione a novembre
    assert tx.acconti_storico(107000, p) == (53500, 53500)


def test_tax_schedule_no_duplication():
    # test 19: acconti 2027 riducono il saldo 2027, nessun doppio conteggio
    years = {2026: tx.TaxYearData(2026, 3_000_000, 200_000, acconti_paid=80_000),
             2027: tx.TaxYearData(2027, 3_000_000, 200_000)}
    sched, res = tx.build_schedule(years, {}, 2027, 2027)
    by = {s.key: s for s in sched}
    june27 = by["tax:2027-06-30"]
    assert june27.components["saldo:2026"] == 107_000 - 80_000
    assert june27.components["acconto1:2027"] == 53_500
    assert by["tax:2027-11-30"].components["acconto2:2027"] == 53_500
    june28 = by["tax:2028-06-30"]
    # saldo 2027 = imposta 2027 - acconti 2027 (107.000 - 107.000)
    assert june28.components["saldo:2027"] == 0
    total_2027 = june27.components["acconto1:2027"] + by["tax:2027-11-30"].components["acconto2:2027"] \
        + june28.components["saldo:2027"]
    assert total_2027 == res[2027].effective_tax


def test_confirmed_tax_prevails():
    d = tx.TaxYearData(2026, 3_000_000, 0, declared_tax=99_000)
    r = tx.tax_for_year(d, tx.TaxParams(year=2026))
    assert r.effective_tax == 99_000 and r.estimated_tax == 117_000 and r.reliability == tx.CONFIRMED


# --- ENPAP ------------------------------------------------------------------

def test_soggettivo_minimum():
    # test 13: reddito basso -> minimo 856
    d = pe.PensionYearData(2027, compensi=500_000)
    r = pe.compute_year(d, pe.default_params(2027))
    assert r.sogg_pct == mul_bp(mul_bp(500_000, 7800), 1200) == 46_800
    assert r.soggettivo == 85_600


def test_reduction_applies_only_to_minimum():
    # test 14: riduzione neoiscritta -> minimo 286, la percentuale resta
    d = pe.PensionYearData(2027, compensi=500_000, reduction=pe.RED_NEW)
    r = pe.compute_year(d, pe.default_params(2027))
    assert r.soggettivo == 46_800
    d = pe.PensionYearData(2027, compensi=100_000, reduction=pe.RED_NEW)
    assert pe.compute_year(d, pe.default_params(2027)).soggettivo == 28_600


def test_acconto_2027_based_on_2025():
    # test 15: acconto marzo 2027 (redditi 2026) sui dati 2025, aliquota 2025 (10%)
    years = {2025: pe.PensionYearData(2025, compensi=3_000_000),
             2026: pe.PensionYearData(2026, compensi=3_500_000)}
    sched, res = pe.build_schedule(years, {}, 2026, 2026)
    acc = [s for s in sched if s.kind == "acconto" and s.year == 2026][0]
    assert acc.due == date(2027, 3, 1)
    sogg25 = mul_bp(mul_bp(3_000_000, 7800), 1000)  # 2.340
    assert res[2025].soggettivo == sogg25
    assert acc.components["soggettivo"] == mul_bp(sogg25, 7000)


def test_saldo_2026_at_11_percent():
    # test 16: saldo ottobre 2027 sui redditi 2026 all'11%
    years = {2025: pe.PensionYearData(2025, compensi=3_000_000),
             2026: pe.PensionYearData(2026, compensi=3_500_000)}
    sched, res = pe.build_schedule(years, {}, 2026, 2026)
    assert res[2026].soggettivo == mul_bp(mul_bp(3_500_000, 7800), 1100)
    saldo = [s for s in sched if s.kind == "saldo"][0]
    assert saldo.due == date(2027, 10, 1)
    acc = [s for s in sched if s.kind == "acconto"][0]
    assert saldo.amount == res[2026].total - acc.amount


def test_accrual_2027_at_12_percent():
    # test 17: accantonamento redditi 2027 al 12% + integrativo 4%
    years = {2027: pe.PensionYearData(2027, compensi=1_000_000, integr_due=40_000)}
    t = pe.accrued_target(years, {}, {})
    assert t == mul_bp(mul_bp(1_000_000, 7800), 1200) + 40_000


def test_split_tiny_total():
    assert split_by_bp(1, [5000, 5000, 0]) == [1, 0, 0]
    assert split_by_bp(1, [5000, 5000]) == [1, 0]


def test_break_even_mix():
    from silvia.engine.forecast import break_even_mix
    # seduta: 57,69 di compenso, nessuna commissione; altre: 4 Therapsy da 50 e 1 valutazione 221,15 con 69,60 al centro
    n1, n2, n3 = break_even_mix((5769, 0), [(4, 5000, 0), (1, 22115, 6960)], 101500, 2000, 0)
    assert n1 == -(-(101500 - 20000 - 15155) // 5769)  # 12
    assert n2 > n1 and n3 == n2
    assert break_even_mix((5769, 0), [(100, 5000, 0)], 101500, 0, 0) == (0, 0, 0)
