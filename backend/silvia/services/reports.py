"""Home, indicatori, assistente deterministico, forecast e riconciliazione."""
from __future__ import annotations

from collections import defaultdict
from datetime import date, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import clock
from ..engine import forecast as fc
from ..engine.dates import MESI, add_months, fmt_it, week_start
from ..engine.money import fmt_eur, mul_bp
from ..engine.reconciliation import reconcile
from ..models import (BankAccount, BankTransfer, ExpenseObligation, ExpensePayment, ForecastScenarioRow, Patient,
                      Receipt, ReceiptAllocation, Reconciliation, RecurringExpense, SavingsContainer, ServiceSession,
                      ServiceType, Studio, WeeklyClosure)
from . import closure as CL
from . import fiscal
from . import ledger as L
from . import obligations as OB
from .catalog import app_start, get_setting
from .sessions import status_of

SAVINGS_MILESTONES = [50000, 100000, 250000, 500000, 1000000, 2000000, 5000000]


def _sessions_between(db: Session, a: date, b: date) -> list[ServiceSession]:
    return db.scalars(select(ServiceSession).where(ServiceSession.date >= a, ServiceSession.date <= b,
                                                   ServiceSession.cancelled.is_(False))).all()


def _receipts_between(db: Session, a: date, b: date) -> list[Receipt]:
    return db.scalars(select(Receipt).where(Receipt.date >= a, Receipt.date <= b, Receipt.voided.is_(False))).all()


def home(db: Session) -> dict:
    today = clock.today()
    OB.regenerate(db, today)
    cells = L.cells(db)
    env = L.envelope_balances(cells)
    ws = week_start(today)
    we = ws + timedelta(days=6)
    week_rec = sum(r.amount for r in _receipts_between(db, ws, we))
    week_earned = sum(s.total for s in _sessions_between(db, ws, we))
    open_s = db.scalars(select(ServiceSession).where(ServiceSession.cancelled.is_(False),
                                                     ServiceSession.collected < ServiceSession.total)).all()
    receivable = sum(s.total - s.collected for s in open_s if s.date <= today)
    overdue = [s for s in open_s if s.expected_collection and s.expected_collection < today]
    sts, idx, _ = OB.statuses(db, we, cells)
    upcoming = sorted([s for s in sts if s.obligation.due >= today - timedelta(days=60)],
                      key=lambda s: s.obligation.due)[:6]
    plan = CL.transfer_plan(db, today)
    cw = CL.closure_week_for(db, today)
    cur = db.scalar(select(WeeklyClosure).where(WeeklyClosure.week_start == cw))
    ms = date(today.year, today.month, 1)
    month_rec = sum(r.amount for r in _receipts_between(db, ms, today))
    month_earned = sum(s.total for s in _sessions_between(db, ms, add_months(ms, 1, 1) - timedelta(days=1)))
    month_paid = sum(p.amount for p in db.scalars(select(ExpensePayment).where(
        ExpensePayment.date >= ms, ExpensePayment.date <= today, ExpensePayment.voided.is_(False),
        ExpensePayment.kind != "personale")))
    closures_month = db.scalars(select(WeeklyClosure).where(WeeklyClosure.week_end >= ms,
                                                            WeeklyClosure.status == "chiusa")).all()
    month_net = sum((c.summary or {}).get("net", 0) for c in closures_month)
    professional_total = sum(v for k, v in env.items() if k not in (L.LIBERO, L.CASA, L.RISPARMI, L.DA_DISTRIBUIRE))
    return {
        "today": today.isoformat(),
        "libero": env.get(L.LIBERO, 0),
        "da_distribuire": env.get(L.DA_DISTRIBUIRE, 0),
        "risparmi": env.get(L.RISPARMI, 0),
        "accantonato": professional_total,
        "week": {"start": ws.isoformat(), "end": we.isoformat(), "received": week_rec, "earned": week_earned},
        "receivable": receivable, "overdue_total": sum(s.total - s.collected for s in overdue),
        "overdue_count": len(overdue),
        "upcoming": [{"id": int(s.obligation.id), "name": s.obligation.name, "due": s.obligation.due.isoformat(),
                      "amount": s.obligation.open_amount, "funded": s.funded, "residual": s.residual,
                      "risk": s.risk, "envelope": s.obligation.envelope} for s in upcoming],
        "transfers": plan,
        "closure": {"week_start": cw.isoformat(), "week_end": (cw + timedelta(days=6)).isoformat(),
                    "status": cur.status if cur else "aperta"},
        "month": {"label": f"{MESI[today.month - 1]} {today.year}", "received": month_rec, "earned": month_earned,
                  "paid": month_paid, "net": month_net},
        "messages": assistant(db, today, env, sts, plan, open_s),
        "onboarding_completed": bool((get_setting(db, "onboarding") or {}).get("completed")),
        "alerts": fiscal.fiscal_overview(db, today)["alerts"],
    }


def assistant(db: Session, today: date, env: dict, sts, plan, open_s) -> list[dict]:
    """Suggerimenti in linguaggio naturale da regole deterministiche (senza nomi dei pazienti)."""
    msgs: list[dict] = []
    if today.weekday() == 6:
        cur = db.scalar(select(WeeklyClosure).where(WeeklyClosure.week_start == week_start(today)))
        if not cur or cur.status != "chiusa":
            msgs.append({"tone": "info", "text": "È domenica: bastano pochi minuti per chiudere la settimana."})
    last_ws = week_start(today) - timedelta(days=7)
    last_week_due = sum(s.total - s.collected for s in open_s if last_ws <= s.date <= last_ws + timedelta(days=6))
    if last_week_due:
        msgs.append({"tone": "info", "text": f"Hai ancora {fmt_eur(last_week_due)} da ricevere per le prestazioni della scorsa settimana."})
    late = [s for s in open_s if s.expected_collection and s.expected_collection < today - timedelta(days=7)]
    if late:
        msgs.append({"tone": "warn", "text": f"{len(late)} pagamenti risultano in ritardo di oltre una settimana "
                                              f"({fmt_eur(sum(s.total - s.collected for s in late))})."})
    # fattura mensile Therapsy
    for st in db.scalars(select(ServiceType).where(ServiceType.billing_mode == "monthly", ServiceType.active.is_(True))):
        pend = [s for s in open_s if s.service_type_id == st.id and s.invoice_line is None
                and (s.date.year, s.date.month) < (today.year, today.month)]
        if pend:
            m = pend[0].date
            msgs.append({"tone": "info", "text": f"Ricorda la fattura {st.name} di {MESI[m.month - 1]}: "
                                                  f"{len(pend)} sedute, {fmt_eur(sum(s.total for s in pend))}, entro il {st.invoice_day}."})
    # compensi al centro da consegnare
    comm = [s for s in sts if s.obligation.kind == "commissione" and s.obligation.due <= today + timedelta(days=7)]
    if comm:
        tot = sum(s.obligation.open_amount for s in comm)
        msgs.append({"tone": "info", "text": f"Devi consegnare {fmt_eur(tot)} al centro entro il {fmt_it(min(s.obligation.due for s in comm))}."})
    # scadenza più vicina non coperta
    prof = [s for s in sts if s.residual > 0 and s.obligation.kind != "commissione"
            and s.obligation.due <= today + timedelta(days=120)]
    if prof:
        s = min(prof, key=lambda s: s.obligation.due)
        msgs.append({"tone": "warn" if s.risk in ("rischio", "scaduta") else "info",
                     "text": f"Ti mancano {fmt_eur(s.residual)} per completare l'accantonamento di "
                             f"«{s.obligation.name}» (scadenza {fmt_it(s.obligation.due)})."})
    elif sts:
        msgs.append({"tone": "ok", "text": "Le prossime scadenze sono coperte."})
    sella = sum(t["amount"] for t in plan if t["to"] == "SELLA")
    if sella:
        msgs.append({"tone": "info", "text": f"Questa settimana devi trasferire {fmt_eur(sella)} su Banca Sella."})
    last = db.scalar(select(WeeklyClosure).where(WeeklyClosure.status == "chiusa").order_by(WeeklyClosure.week_start.desc()))
    if last and (last.summary or {}).get("uncovered"):
        msgs.append({"tone": "warn", "text": "L'ultima settimana gli incassi non sono stati sufficienti a coprire tutti gli accantonamenti programmati."})
    risp = env.get(L.RISPARMI, 0)
    reached = [m for m in SAVINGS_MILESTONES if risp >= m]
    if reached:
        msgs.append({"tone": "ok", "text": f"Hai raggiunto {fmt_eur(reached[-1])} di risparmi personali."})
    unconfirmed = db.scalars(select(RecurringExpense).where(RecurringExpense.active.is_(True),
                                                            RecurringExpense.date_confirmed.is_(False))).all()
    if unconfirmed:
        msgs.append({"tone": "info", "text": f"Conferma le date di pagamento di {len(unconfirmed)} spese "
                                              "(per ora uso date prudenziali)."})
    return msgs


# --- indicatori -------------------------------------------------------------

def kpis(db: Session, year: int) -> dict:
    today = clock.today()
    a, b = date(year, 1, 1), date(year, 12, 31)
    sessions = _sessions_between(db, a, b)
    receipts = _receipts_between(db, a, b)
    allocs = db.scalars(select(ReceiptAllocation).join(Receipt).where(
        Receipt.date >= a, Receipt.date <= b, Receipt.voided.is_(False))).all()
    types = {t.id: t.name for t in db.scalars(select(ServiceType))}
    studios = {s.id: s.name for s in db.scalars(select(Studio))}
    by_type: dict[str, int] = defaultdict(int)
    by_studio: dict[str, int] = defaultdict(int)
    for s in sessions:
        by_type[types.get(s.service_type_id, "?")] += s.total
        by_studio[studios.get(s.studio_id, "Senza studio")] += s.total
    delays, weights = 0, 0
    for al_ in allocs:
        if al_.amount > 0:
            d = (al_.receipt.date - al_.session.date).days
            delays += d * al_.amount
            weights += al_.amount
    payments = db.scalars(select(ExpensePayment).where(ExpensePayment.date >= a, ExpensePayment.date <= b,
                                                       ExpensePayment.voided.is_(False))).all()
    paid_by_kind: dict[str, int] = defaultdict(int)
    for p in payments:
        for it in p.items:
            paid_by_kind[it.obligation.kind] += it.amount
        if not p.items:
            paid_by_kind[p.kind] += p.amount
    obligations = db.scalars(select(ExpenseObligation).where(ExpenseObligation.due_date >= a,
                                                             ExpenseObligation.due_date <= b,
                                                             ExpenseObligation.cancelled.is_(False))).all()
    accrued_exp = sum(o.amount for o in obligations if o.kind == "spesa")
    if a <= today < b:
        # anno in corso: spese di competenza fino a oggi (pro rata), non l'intero anno
        from ..engine.money import div_round
        accrued_exp = div_round(accrued_exp * ((today - a).days + 1), (b - a).days + 1)
    commissions = sum(x.commission for x in allocs)
    ov = fiscal.fiscal_overview(db, today)
    yrow = next((y for y in ov["years"] if y["year"] == year), None)
    tax_est = yrow["tax_effective"] if yrow else 0
    pen_est = (yrow["pension"]["soggettivo"] + yrow["pension"]["maternita"]) if yrow and yrow["pension"] else 0
    if a <= today < b and yrow and yrow["pension"]:
        # anno in corso: contributo percentuale sul reddito finora + quota maturata di minimo e maternità
        from ..engine.money import div_round
        pp = yrow["pension"]
        fixed = max(0, pp["soggettivo"] - pp["sogg_pct"]) + pp["maternita"]
        pen_est = pp["sogg_pct"] + div_round(fixed * ((today - a).days + 1), (b - a).days + 1)
    earned_prof = sum(s.professional for s in sessions)
    closures = db.scalars(select(WeeklyClosure).where(WeeklyClosure.week_end >= a, WeeklyClosure.week_end <= b,
                                                      WeeklyClosure.status == "chiusa")).all()
    net = {k: sum((c.summary or {}).get(k, 0) for c in closures) for k in ("net", "casa", "risparmi", "libero")}
    accounts = {x.id: x for x in db.scalars(select(BankAccount))}
    to_family = sum(t.amount for t in db.scalars(select(BankTransfer).where(
        BankTransfer.date >= a, BankTransfer.date <= b, BankTransfer.status != "annullato"))
        if accounts[t.to_account_id].kind == "family")
    open_s = [s for s in db.scalars(select(ServiceSession).where(ServiceSession.cancelled.is_(False),
                                                                 ServiceSession.collected < ServiceSession.total))]
    env = L.envelope_balances(L.cells(db))
    months = []
    for m in range(1, 13):
        ms = date(year, m, 1)
        me = add_months(ms, 1, 1) - timedelta(days=1)
        months.append({"month": m, "label": MESI[m - 1][:3],
                       "earned": sum(s.total for s in sessions if ms <= s.date <= me),
                       "received": sum(r.amount for r in receipts if ms <= r.date <= me),
                       "paid": sum(p.amount for p in payments if ms <= p.date <= me and p.kind != "personale"),
                       "net": sum((c.summary or {}).get("net", 0) for c in closures if ms <= c.week_end <= me)})
    sts, _, _ = OB.statuses(db, today)
    soon = [s for s in sts if s.obligation.due <= today + timedelta(days=90)]
    cover_open = sum(s.obligation.open_amount for s in soon)
    cover_funded = sum(s.funded for s in soon)
    received_prof = sum(x.professional for x in allocs)
    return {
        "year": year,
        "earned": sum(s.total for s in sessions), "earned_professional": earned_prof,
        "received": sum(r.amount for r in receipts), "received_professional": received_prof,
        "received_integrativo": sum(x.integrativo for x in allocs), "received_bollo": sum(x.bollo for x in allocs),
        "integr_due": sum(x.integr_due for x in allocs),
        "receivable_open": sum(s.total - s.collected for s in open_s),
        "receivable_overdue": sum(s.total - s.collected for s in open_s if s.expected_collection and s.expected_collection < today),
        "avg_delay_days": round(delays / weights, 1) if weights else None,
        "by_type": dict(by_type), "by_studio": dict(by_studio),
        "paid": dict(paid_by_kind), "paid_total": sum(p.amount for p in payments if p.kind != "personale"),
        "personal_spent": sum(p.amount for p in payments if p.kind == "personale"),
        "accrued_expenses": accrued_exp, "commissions": commissions,
        "tax_estimated": tax_est, "pension_estimated": pen_est,
        "economic_result": earned_prof - commissions - accrued_exp - tax_est - pen_est,
        "cash_flow": sum(r.amount for r in receipts) - sum(p.amount for p in payments),
        "distributed": net, "to_family": to_family,
        "libero": env.get(L.LIBERO, 0), "risparmi": env.get(L.RISPARMI, 0),
        "coverage_bp": (cover_funded * 10000 // cover_open) if cover_open else 10000,
        "months": months,
    }


# --- forecast ---------------------------------------------------------------

def _sources(db: Session) -> list[fc.IncomeSource]:
    from ..engine.pricing import compute_price
    from .sessions import integr_rate
    today = clock.today()
    out = []
    bp = integr_rate(db, today.year)
    for p in db.scalars(select(Patient).where(Patient.archived.is_(False))):
        st = p.service_type
        rate = p.custom_rate if p.custom_rate is not None else st.rate
        price = compute_price(rate, p.enpap_mode or st.enpap_mode, bp, st.bollo)
        comm = mul_bp(price.total if st.commission_base == "total" else price.professional, st.commission_bp)
        out.append(fc.IncomeSource(f"p{p.id}", fc.FREQ_PER_100_WEEKS.get(p.frequency, 100), price.total,
                                   price.professional, price.integrativo, comm, st.collection_days,
                                   st.billing_mode == "monthly", st.invoice_day))
    if not out:
        recent = _receipts_between(db, today - timedelta(weeks=12), today)
        avg = sum(r.amount for r in recent) // 12
        if avg > 0:
            out.append(fc.IncomeSource("storico", 100, avg, avg * 100 // 104, avg - avg * 100 // 104, 0))
    return out


def forecast(db: Session, months: int = 12, overrides: dict | None = None) -> dict:
    today = clock.today()
    OB.regenerate(db, today)
    sts, idx, cells = OB.statuses(db, today)
    env = L.envelope_balances(cells)
    prof_funds = sum(v for k, v in env.items() if k not in (L.LIBERO, L.CASA, L.RISPARMI))
    outflows = [fc.ScheduledOutflow(idx[s.obligation.id].source_key, s.obligation.due, s.obligation.open_amount,
                                    s.obligation.envelope, s.obligation.name) for s in sts]
    recv = [fc.Receivable(s.expected_collection or today, s.total - s.collected,
                          mul_bp(s.total, s.commission_bp) if s.commission_bp else 0)
            for s in db.scalars(select(ServiceSession).where(ServiceSession.cancelled.is_(False),
                                                             ServiceSession.collected < ServiceSession.total))
            if s.date <= today]
    sources = _sources(db)
    rbp = CL.reserve_bp(db, today.year)
    rows = {r.key: r.params for r in db.scalars(select(ForecastScenarioRow))}
    results = {}
    for sc in fc.default_scenarios(today, months):
        params = dict(rows.get(sc.key, {}))
        params.pop("holiday_weeks", None)
        sc = fc.with_overrides(sc, **{k: v for k, v in params.items() if hasattr(sc, k)})
        if overrides:
            sc = fc.with_overrides(sc, **overrides)
        r = fc.run_forecast(today, months, sources, recv, outflows, prof_funds, sc, rbp)
        results[sc.key] = {
            "first_shortfall": r.first_shortfall.isoformat() if r.first_shortfall else None,
            "total_personal": r.total_personal, "total_receipts": r.total_receipts,
            "months": [{"month": m.month.isoformat(), "label": f"{MESI[m.month.month - 1][:3]} {m.month.year % 100}",
                        "receipts": m.receipts, "outflows": m.outflows + m.commissions, "reserve": m.tax_reserve,
                        "personal": m.personal, "buffer": m.buffer_end, "shortfall": m.shortfall,
                        "sessions": m.sessions_x100 // 100} for m in r.months]}
    rule = CL.distribution_rule(db, today)
    return {"months": months, "scenarios": results, "reserve_bp": rbp,
            "rule": {"casa_bp": rule.casa_bp, "risparmi_bp": rule.risparmi_bp, "libero_bp": rule.libero_bp},
            "sources": len(sources)}


def simulate(db: Session, months: int, sim: dict) -> dict:
    today = clock.today()
    ov: dict = {}
    if sim.get("rate_increase_pct"):
        ov["rate_increase_bp"] = int(sim["rate_increase_pct"] * 100)
    if sim.get("new_weekly_sessions"):
        ov["new_weekly_sessions_x100"] = int(sim["new_weekly_sessions"] * 100)
        ov["new_session_total"] = int(sim.get("new_session_price", 6000))
    extra = int(sim.get("new_studio_monthly_cost", 0))
    if extra:
        ov["extra_monthly_costs"] = extra
    removed = []
    if sim.get("stop_miodottore"):
        removed += [f"exp:{r.id}:" for r in db.scalars(select(RecurringExpense).where(RecurringExpense.name.ilike("%miodottore%")))]
    if sim.get("end_school"):
        removed += [f"exp:{r.id}:" for r in db.scalars(select(RecurringExpense).where(RecurringExpense.name.ilike("%scuola%")))]
    if removed:
        ov["removed_obligation_prefixes"] = tuple(removed)
        ov["removed_from"] = today
    if sim.get("holiday_weeks"):
        base_h = fc.default_holidays(today, months, 3, 1)
        extra_h = tuple(week_start(today) + timedelta(weeks=4 + i) for i in range(int(sim["holiday_weeks"])))
        ov["holiday_weeks"] = base_h + extra_h
    base = forecast(db, months)["scenarios"]["base"]
    simres = forecast(db, months, ov)["scenarios"]["base"]
    savings_bp = sim.get("savings_pct")
    rule = CL.distribution_rule(db, today)
    def split(personal):
        sb = int(savings_bp * 100) if savings_bp is not None else rule.risparmi_bp
        cb = rule.casa_bp
        return {"casa": mul_bp(personal, cb), "risparmi": mul_bp(personal, sb),
                "libero": personal - mul_bp(personal, cb) - mul_bp(personal, sb)}
    return {"base": base, "simulated": simres,
            "base_split": split(base["total_personal"]), "simulated_split": split(simres["total_personal"])}


def breakeven(db: Session) -> dict:
    today = clock.today()
    from ..engine.pricing import compute_price
    from .sessions import integr_rate
    bp = integr_rate(db, today.year)
    since = max(today - timedelta(days=90), app_start(db))
    recent = _sessions_between(db, since, today) if since <= today else []
    mix: dict[int, list] = {}
    for s in recent:
        m = mix.setdefault(s.service_type_id, [0, 0, 0, 0])
        m[0] += 1
        m[1] += s.total
        m[2] += s.professional
        m[3] += mul_bp(s.total if s.commission_base == "total" else s.professional, s.commission_bp)
    rows = [(v[0], v[1] // v[0], v[2] // v[0], v[3] // v[0]) for v in mix.values() if v[0]]
    if not rows:
        for st in db.scalars(select(ServiceType).where(ServiceType.active.is_(True))):
            p = compute_price(st.rate, st.enpap_mode, bp, st.bollo)
            rows.append((1, p.total, p.professional,
                         mul_bp(p.total if st.commission_base == "total" else p.professional, st.commission_bp)))
    annual = 0
    for r in db.scalars(select(RecurringExpense).where(RecurringExpense.active.is_(True))):
        if r.end_date and r.end_date < today:
            continue
        per_year = {"monthly": 12, "annual": 1, "once": 0}.get(r.frequency, len(r.months or []))
        annual += OB.amount_at(r, today) * per_year
    monthly_fixed = annual // 12
    charges_bp = CL.reserve_bp(db, today.year)
    target = int(get_setting(db, "personal_target_monthly") or 0)
    be = fc.break_even(rows, monthly_fixed, charges_bp, target)
    out = {**be.__dict__, "annual_fixed": annual, "weekly_fixed": annual // 52, "mix_from_history": bool(recent)}
    # mese tipo: le altre prestazioni (Therapsy, valutazioni) in quantità mensile fissa, le sedute in studio variabili
    types = {t.code: t for t in db.scalars(select(ServiceType).where(ServiceType.active.is_(True)))}
    base = types.get("STUDIO")
    if base is not None:
        def unit(st: ServiceType) -> tuple[int, int]:
            p = compute_price(st.rate, st.enpap_mode, bp, st.bollo)
            return p.professional, mul_bp(p.total if st.commission_base == "total" else p.professional, st.commission_bp)
        typical = get_setting(db, "typical_mix") or {}
        others, mix_out = [], []
        for code, st in sorted(types.items(), key=lambda kv: (kv[1].sort, kv[1].id)):
            if code == "STUDIO":
                continue
            q = int(typical.get(code) or 0)
            mix_out.append({"code": code, "name": st.name, "qty": q})
            if q > 0:
                others.append((q, *unit(st)))
        n1, n2, n3 = fc.break_even_mix(unit(base), others, monthly_fixed, charges_bp, target)
        out.update({"base_name": base.name, "mix": mix_out, "studio_expenses": n1, "studio_full": n2, "studio_target": n3})
        # alcune combinazioni alternative: più Therapsy, una valutazione in più, solo sedute in studio
        cur = {m["code"]: m["qty"] for m in mix_out}
        variants = [cur]
        for code, step in (("THERAPSY", 4), ("VALUTAZIONE", 1)):
            if code in cur:
                variants.append({**cur, code: cur[code] + step})
        variants.append({c: 0 for c in cur})
        combos, seen = [], []
        for v in variants:
            if v in seen:
                continue
            seen.append(v)
            oth = [(q, *unit(types[c])) for c, q in v.items() if q > 0]
            c1, c2, c3 = fc.break_even_mix(unit(base), oth, monthly_fixed, charges_bp, target)
            combos.append({"mix": [{"code": m["code"], "name": m["name"], "qty": v[m["code"]]}
                                   for m in mix_out if v[m["code"]] > 0],
                           "studio_expenses": c1, "studio_full": c2, "studio_target": c3})
        out["combos"] = combos
    return out


# --- riconciliazione --------------------------------------------------------

def reconciliation_check(db: Session, declared: dict[str, int], when: date) -> dict:
    cells = L.cells(db)
    bal = L.account_balances(cells)
    accounts = {a.code: a for a in db.scalars(select(BankAccount))}
    theo = {}
    for code, a in accounts.items():
        if a.kind in ("external", "family"):
            continue
        theo[code] = bal.get(code, 0)
    # se il Progetto è incluso nel saldo mostrato dalla banca, confronta il totale
    for code, a in accounts.items():
        if a.parent_id and a.included_in_parent:
            parent = next(c for c, x in accounts.items() if x.id == a.parent_id)
            theo[parent] = theo.get(parent, 0) + theo.get(code, 0)
    plan = CL.transfer_plan(db, when)
    pending = [(t["from"], t["to"], t["amount"]) for t in plan]
    names = {c: a.name for c, a in accounts.items()}
    checks = reconcile(theo, {k: v for k, v in declared.items() if k in theo}, pending, names, "CONTANTI")
    rec = Reconciliation(date=when, declared=declared, theoretical=theo,
                         resolved=all(c.difference == 0 for c in checks))
    db.add(rec)
    if rec.resolved:
        for t in db.scalars(select(BankTransfer).where(BankTransfer.status == "effettuato", BankTransfer.date <= when)):
            t.status = "riconciliato"
    db.flush()
    L.audit(db, "check", "reconciliation", rec.id, differenze=sum(1 for c in checks if c.difference))
    return {"id": rec.id, "accounts": [{"code": c.account, "name": names.get(c.account, c.account),
                                        "theoretical": c.theoretical, "declared": c.declared,
                                        "difference": c.difference, "hints": c.hints} for c in checks],
            "ok": rec.resolved}
