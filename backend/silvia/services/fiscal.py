"""Collegamento tra database e motori fiscale/previdenziale."""
from __future__ import annotations

from collections import defaultdict
from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..engine import pension as pe
from ..engine import tax as tx
from ..models import PensionPayment, PensionYear, TaxPayment, TaxYear
from .catalog import app_start, ensure_year_rows, get_setting
from .sessions import receipts_by_year


def tax_params(row: TaxYear) -> tx.TaxParams:
    return tx.TaxParams(year=row.year, coefficient_bp=row.coefficient_bp, rate_bp=row.rate_bp,
                        acconto_pct_bp=row.acconto_pct_bp, exempt_threshold=row.exempt_threshold,
                        single_threshold=row.single_threshold, first_split_bp=row.first_split_bp,
                        saldo_due=row.saldo_due, acc2_due=row.acc2_due)


def pension_params(row: PensionYear) -> pe.PensionParams:
    return pe.PensionParams(year=row.year, sogg_rate_bp=row.sogg_rate_bp, integr_rate_bp=row.integr_rate_bp,
                            min_sogg=row.min_sogg, min_sogg_new=row.min_sogg_new, min_sogg_half=row.min_sogg_half,
                            min_sogg_low=row.min_sogg_low, min_integr=row.min_integr, maternita=row.maternita,
                            acconto_pct_bp=row.acconto_pct_bp)


def _sum_or_none(*vals: int | None) -> int | None:
    known = [v for v in vals if v is not None]
    return sum(known) if known else None


def pension_paid(db: Session) -> tuple[dict[int, int], dict[int, int], dict[int, int]]:
    """(versato per anno reddito, acconti per anno reddito, deducibile per anno di pagamento)."""
    by_income: dict[int, int] = defaultdict(int)
    acconti: dict[int, int] = defaultdict(int)
    deductible: dict[int, int] = defaultdict(int)
    for p in db.scalars(select(PensionPayment).where(PensionPayment.voided.is_(False))):
        by_income[p.income_year] += p.amount
        if p.kind == "acconto":
            acconti[p.income_year] += p.amount
        deductible[p.date.year] += p.deductible
    return by_income, acconti, deductible


def tax_paid(db: Session) -> tuple[dict[int, int], dict[int, int]]:
    total: dict[int, int] = defaultdict(int)
    acconti: dict[int, int] = defaultdict(int)
    for p in db.scalars(select(TaxPayment).where(TaxPayment.voided.is_(False))):
        total[p.tax_year] += p.amount
        if p.kind.startswith("acconto"):
            acconti[p.tax_year] += p.amount
    return total, acconti


def build_data(db: Session, today: date):
    start_year = app_start(db).year
    last_year = today.year + 2
    for y in range(start_year - 2, last_year + 2):
        ensure_year_rows(db, y)
    rby = receipts_by_year(db)
    pen_paid, pen_acc, pen_ded = pension_paid(db)
    tax_tot, tax_acc = tax_paid(db)
    tax_rows = {r.year: r for r in db.scalars(select(TaxYear))}
    pen_rows = {r.year: r for r in db.scalars(select(PensionYear))}
    reduction_default = (get_setting(db, "profile") or {}).get("enpap_reduction", "nessuna")
    tyears: dict[int, tx.TaxYearData] = {}
    pyears: dict[int, pe.PensionYearData] = {}
    for y in range(start_year - 2, today.year + 1):
        tr, pr = tax_rows[y], pen_rows[y]
        r = rby.get(y, {})
        in_app = y >= start_year
        fiscal_income = (r.get("professional", 0) + r.get("bollo", 0)) if in_app else None
        income = _sum_or_none(fiscal_income, tr.income_manual) if in_app else tr.income_manual
        deductible = _sum_or_none(pen_ded.get(y) if in_app else None, tr.deductible_manual)
        if in_app and deductible is None:
            deductible = 0
        tyears[y] = tx.TaxYearData(y, income, deductible, declared_tax=tr.declared_tax,
                                   acconti_paid=tax_acc.get(y, 0) + (tr.acconti_paid_manual or 0),
                                   is_current=(y == today.year), acconti_final=not in_app)
        compensi = (_sum_or_none(r.get("professional", 0) if in_app else None, pr.compensi_manual)
                    if in_app else pr.compensi_manual)
        if compensi is None and tr.income_manual is not None:
            compensi = tr.income_manual  # compensi noti solo come incasso annuale
        integr_due = r.get("integr_due") if in_app else None
        pyears[y] = pe.PensionYearData(
            y, compensi, integr_due, coefficient_bp=tr.coefficient_bp,
            reduction=pr.reduction if pr.reduction != "nessuna" else reduction_default,
            official_base=pr.official_base, official_volume=pr.official_volume,
            confirmed_sogg=pr.confirmed_sogg, confirmed_integr=pr.confirmed_integr,
            acconto_official=pr.acconto_official,
            acconto_paid=pen_acc.get(y, 0) + (pr.acconto_paid_manual or 0),
            saldo_paid=(pr.saldo_paid_manual or 0))
    tparams = {y: tax_params(r) for y, r in tax_rows.items()}
    pparams = {y: pension_params(r) for y, r in pen_rows.items()}
    return tyears, pyears, tparams, pparams, (tax_tot, pen_paid)


def schedules(db: Session, today: date):
    tyears, pyears, tparams, pparams, paid = build_data(db, today)
    start_year = app_start(db).year
    horizon_year = today.year + 1
    tsched, tres = tx.build_schedule(tyears, tparams, start_year, horizon_year)
    installments = int(get_setting(db, "enpap_installments") or 1)
    psched, pres = pe.build_schedule(pyears, pparams, start_year - 1, horizon_year, installments)
    return tsched, tres, psched, pres, tyears, pyears, tparams, pparams, paid


def accrual_targets(db: Session, today: date) -> dict[str, int]:
    tyears, pyears, tparams, pparams, (tax_tot, pen_paid) = build_data(db, today)
    y = today.year
    t = {}
    if y in tyears:
        t["TASSE"] = tx.accrued_tax_target({y: tyears[y]}, tparams, tax_tot)
    if y in pyears:
        t["ENPAP"] = pe.accrued_target({y: pyears[y]}, pparams, pen_paid)
    return t


def fiscal_overview(db: Session, today: date) -> dict:
    tsched, tres, psched, pres, tyears, pyears, tparams, pparams, (tax_tot, pen_paid) = schedules(db, today)
    years = []
    for y in sorted(tres):
        r = tres[y]
        p = pres.get(y)
        years.append({
            "year": y, "income": tyears[y].income, "taxable": r.taxable, "tax_estimated": r.estimated_tax,
            "tax_effective": r.effective_tax, "tax_reliability": r.reliability, "tax_paid": tax_tot.get(y, 0),
            "acconti_paid": tyears[y].acconti_paid, "missing": list(r.missing) + (list(p.missing) if p else []),
            "rate_bp": tparams[y].rate_bp, "coefficient_bp": tparams[y].coefficient_bp,
            "pension": None if p is None else {
                "base": p.base, "soggettivo": p.soggettivo, "sogg_pct": p.sogg_pct, "sogg_min": p.sogg_min,
                "integrativo": p.integrativo, "maternita": p.maternita, "total": p.total,
                "paid": pen_paid.get(y, 0), "sogg_rate_bp": pparams[y].sogg_rate_bp,
                "integr_rate_bp": pparams[y].integr_rate_bp, "reduction": pyears[y].reduction},
        })
    threshold = int(get_setting(db, "forfettario_threshold"))
    exit_t = int(get_setting(db, "forfettario_exit_threshold"))
    cur = tyears.get(today.year)
    income_now = cur.income or 0 if cur else 0
    alerts = []
    if income_now >= exit_t:
        alerts.append("Hai superato la soglia di uscita immediata dal regime forfettario: contatta subito il commercialista.")
    elif income_now >= threshold:
        alerts.append("Hai superato la soglia dei ricavi del forfettario: dal prossimo anno il regime cambia.")
    elif income_now >= threshold * 8 // 10:
        alerts.append("Gli incassi dell'anno si avvicinano all'80% della soglia del forfettario.")
    return {"years": years, "alerts": alerts,
            "tax_schedule": [{"key": d.key, "due": d.due.isoformat(), "label": d.label, "amount": d.amount,
                              "components": d.components, "reliability": d.reliability} for d in tsched],
            "pension_schedule": [{"key": d.key, "due": d.due.isoformat(), "label": d.label, "amount": d.amount,
                                  "components": d.components, "reliability": d.reliability} for d in psched]}
