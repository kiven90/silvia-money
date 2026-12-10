/** Collegamento tra dati e motori fiscale/previdenziale (port di services/fiscal.py). */
import { db } from "../ctx";
import type { Row } from "../store";
import * as pe from "../engine/pension";
import * as tx from "../engine/tax";
import { floorDiv } from "../engine/money";
import { year, type D } from "../engine/dates";
import { appStart, ensureYearRows, getSetting } from "./catalog";
import { receiptsByYear } from "./sessions";

export function taxParamsOf(r: Row): tx.TaxParams {
  return tx.taxParams(r.year, { coefficientBp: r.coefficient_bp, rateBp: r.rate_bp, accontoPctBp: r.acconto_pct_bp, exemptThreshold: r.exempt_threshold,
    singleThreshold: r.single_threshold, firstSplitBp: r.first_split_bp, saldoDue: r.saldo_due, acc2Due: r.acc2_due });
}
export function pensionParamsOf(r: Row): pe.PensionParams {
  return pe.pensionParams(r.year, r.sogg_rate_bp, r.integr_rate_bp, { minSogg: r.min_sogg, minSoggNew: r.min_sogg_new, minSoggHalf: r.min_sogg_half,
    minSoggLow: r.min_sogg_low, minIntegr: r.min_integr, maternita: r.maternita, accontoPctBp: r.acconto_pct_bp });
}

function sumOrNone(...vals: (number | null | undefined)[]): number | null {
  const k = vals.filter((v) => v != null) as number[];
  return k.length ? k.reduce((a, b) => a + b, 0) : null;
}
const inc = (m: Map<number, number>, k: number, v: number) => m.set(k, (m.get(k) ?? 0) + v);

export function pensionPaid(): [Map<number, number>, Map<number, number>, Map<number, number>] {
  const byIncome = new Map<number, number>(), acconti = new Map<number, number>(), ded = new Map<number, number>();
  for (const p of db.filter("pension_payments", (p) => !p.voided)) {
    inc(byIncome, p.income_year, p.amount);
    if (p.kind === "acconto") inc(acconti, p.income_year, p.amount);
    inc(ded, year(p.date), p.deductible);
  }
  return [byIncome, acconti, ded];
}

export function taxPaid(): [Map<number, number>, Map<number, number>] {
  const total = new Map<number, number>(), acconti = new Map<number, number>();
  for (const p of db.filter("tax_payments", (p) => !p.voided)) {
    inc(total, p.tax_year, p.amount);
    if (String(p.kind).startsWith("acconto")) inc(acconti, p.tax_year, p.amount);
  }
  return [total, acconti];
}

export type FiscalData = {
  tyears: Map<number, tx.TaxYearData>; pyears: Map<number, pe.PensionYearData>; tparams: Map<number, tx.TaxParams>;
  pparams: Map<number, pe.PensionParams>; taxTot: Map<number, number>; penPaid: Map<number, number>;
};

export function buildData(t: D): FiscalData {
  const startYear = year(appStart());
  const lastYear = year(t) + 2;
  for (let y = startYear - 2; y < lastYear + 2; y++) ensureYearRows(y);
  const rby = receiptsByYear();
  const [penPaid, penAcc, penDed] = pensionPaid();
  const [taxTot, taxAcc] = taxPaid();
  const taxRows = new Map(db.rows("tax_years").map((r) => [r.year as number, r]));
  const penRows = new Map(db.rows("pension_years").map((r) => [r.year as number, r]));
  const reductionDefault = (getSetting("profile") || {}).enpap_reduction ?? "nessuna";
  const tyears = new Map<number, tx.TaxYearData>(), pyears = new Map<number, pe.PensionYearData>();
  for (let y = startYear - 2; y <= year(t); y++) {
    const tr = taxRows.get(y)!, pr = penRows.get(y)!;
    const r = rby.get(y) ?? {};
    const inApp = y >= startYear;
    const fiscalIncome = inApp ? (r.professional ?? 0) + (r.bollo ?? 0) : null;
    const income = inApp ? sumOrNone(fiscalIncome, tr.income_manual) : tr.income_manual;
    let deductible = sumOrNone(inApp ? penDed.get(y) : null, tr.deductible_manual);
    if (inApp && deductible == null) deductible = 0;
    tyears.set(y, tx.taxYearData(y, income, { deductiblePaid: deductible, declaredTax: tr.declared_tax,
      accontiPaid: (taxAcc.get(y) ?? 0) + (tr.acconti_paid_manual || 0), isCurrent: y === year(t), accontiFinal: !inApp }));
    let compensi = inApp ? sumOrNone(r.professional ?? 0, pr.compensi_manual) : pr.compensi_manual;
    if (compensi == null && tr.income_manual != null) compensi = tr.income_manual;
    const integrDue = inApp ? (r.integr_due ?? null) : null;
    pyears.set(y, pe.pensionYearData(y, compensi, { integrDue, coefficientBp: tr.coefficient_bp,
      reduction: pr.reduction !== "nessuna" ? pr.reduction : reductionDefault, officialBase: pr.official_base, officialVolume: pr.official_volume,
      confirmedSogg: pr.confirmed_sogg, confirmedIntegr: pr.confirmed_integr, accontoOfficial: pr.acconto_official,
      accontoPaid: (penAcc.get(y) ?? 0) + (pr.acconto_paid_manual || 0), saldoPaid: pr.saldo_paid_manual || 0 }));
  }
  const tparams = new Map([...taxRows].map(([y, r]) => [y, taxParamsOf(r)]));
  const pparams = new Map([...penRows].map(([y, r]) => [y, pensionParamsOf(r)]));
  return { tyears, pyears, tparams, pparams, taxTot, penPaid };
}

export type Schedules = FiscalData & { tsched: tx.DuePayment[]; tres: Map<number, tx.TaxResult>; psched: pe.PensionDue[]; pres: Map<number, pe.PensionResult> };

export function schedules(t: D): Schedules {
  const d = buildData(t);
  const startYear = year(appStart());
  const horizonYear = year(t) + 1;
  const [tsched, tres] = tx.buildSchedule(d.tyears, d.tparams, startYear, horizonYear);
  const installments = Number(getSetting("enpap_installments") || 1);
  const [psched, pres] = pe.buildPensionSchedule(d.pyears, d.pparams, startYear - 1, horizonYear, installments);
  return { ...d, tsched, tres, psched, pres };
}

export function accrualTargets(t: D): Record<string, number> {
  const d = buildData(t);
  const y = year(t);
  const out: Record<string, number> = {};
  if (d.tyears.has(y)) out.TASSE = tx.accruedTaxTarget(new Map([[y, d.tyears.get(y)!]]), d.tparams, d.taxTot);
  if (d.pyears.has(y)) out.ENPAP = pe.pensionAccruedTarget(new Map([[y, d.pyears.get(y)!]]), d.pparams, d.penPaid);
  return out;
}

const dueJson = (d: { key: string; due: D; label: string; components: Record<string, number>; reliability: string }) =>
  ({ key: d.key, due: d.due, label: d.label, amount: tx.dueAmount(d), components: d.components, reliability: d.reliability });

export function fiscalOverview(t: D) {
  const s = schedules(t);
  const years = [];
  for (const y of [...s.tres.keys()].sort((a, b) => a - b)) {
    const r = s.tres.get(y)!;
    const p = s.pres.get(y);
    years.push({
      year: y, income: s.tyears.get(y)!.income, taxable: r.taxable, tax_estimated: r.estimatedTax, tax_effective: r.effectiveTax,
      tax_reliability: r.reliability, tax_paid: s.taxTot.get(y) ?? 0, acconti_paid: s.tyears.get(y)!.accontiPaid,
      missing: [...r.missing, ...(p ? p.missing : [])], rate_bp: s.tparams.get(y)!.rateBp, coefficient_bp: s.tparams.get(y)!.coefficientBp,
      pension: p == null ? null : { base: p.base, soggettivo: p.soggettivo, sogg_pct: p.soggPct, sogg_min: p.soggMin, integrativo: p.integrativo,
        maternita: p.maternita, total: pe.pTotal(p), paid: s.penPaid.get(y) ?? 0, sogg_rate_bp: s.pparams.get(y)!.soggRateBp,
        integr_rate_bp: s.pparams.get(y)!.integrRateBp, reduction: s.pyears.get(y)!.reduction },
    });
  }
  const threshold = Number(getSetting("forfettario_threshold"));
  const exitT = Number(getSetting("forfettario_exit_threshold"));
  const cur = s.tyears.get(year(t));
  const incomeNow = cur ? cur.income || 0 : 0;
  const alerts: string[] = [];
  if (incomeNow >= exitT) alerts.push("Hai superato la soglia di uscita immediata dal regime forfettario: contatta subito il commercialista.");
  else if (incomeNow >= threshold) alerts.push("Hai superato la soglia dei ricavi del forfettario: dal prossimo anno il regime cambia.");
  else if (incomeNow >= floorDiv(threshold * 8, 10)) alerts.push("Gli incassi dell'anno si avvicinano all'80% della soglia del forfettario.");
  return { years, alerts, tax_schedule: s.tsched.map(dueJson), pension_schedule: s.psched.map(dueJson) };
}
