/** Imposta sostitutiva forfettario (port di engine/tax.py). */
import { mk, type D } from "./dates";
import { mulBp, sum } from "./money";

export const EST = "stimato", CONFIRMED = "confermato", PAID = "pagato";

export type TaxParams = {
  year: number; coefficientBp: number; rateBp: number; accontoPctBp: number; exemptThreshold: number;
  singleThreshold: number; firstSplitBp: number; saldoDue: D | null; acc2Due: D | null;
};
export function taxParams(year: number, o: Partial<TaxParams> = {}): TaxParams {
  return { year, coefficientBp: 7800, rateBp: 500, accontoPctBp: 10000, exemptThreshold: 5165, singleThreshold: 25752,
    firstSplitBp: 5000, saldoDue: null, acc2Due: null, ...o };
}
export const saldoDate = (p: TaxParams) => p.saldoDue || mk(p.year + 1, 6, 30);
export const acc2Date = (p: TaxParams) => p.acc2Due || mk(p.year, 11, 30);

export type TaxYearData = {
  year: number; income: number | null; deductiblePaid: number | null; declaredTax: number | null;
  accontiPaid: number; saldoPaid: number; isCurrent: boolean; accontiFinal: boolean;
};
export function taxYearData(year: number, income: number | null, o: Partial<TaxYearData> = {}): TaxYearData {
  return { year, income, deductiblePaid: 0, declaredTax: null, accontiPaid: 0, saldoPaid: 0, isCurrent: false, accontiFinal: false, ...o };
}
export type TaxResult = { year: number; grossIncome: number; taxable: number; estimatedTax: number; effectiveTax: number; reliability: string; missing: string[] };

export function computeTax(income: number, deductible: number, coefBp: number, rateBp: number): [number, number, number] {
  const gross = mulBp(Math.max(0, income), coefBp);
  const taxable = Math.max(0, gross - Math.max(0, deductible));
  return [gross, taxable, mulBp(taxable, rateBp)];
}

export function taxForYear(d: TaxYearData, p: TaxParams, fallbackIncome: number | null = null): TaxResult {
  const missing: string[] = [];
  let income = d.income;
  if (income == null) { missing.push(`compensi incassati ${d.year}`); income = fallbackIncome || 0; }
  let ded = d.deductiblePaid;
  if (ded == null) { missing.push(`contributi deducibili ${d.year}`); ded = 0; }
  const [gross, taxable, est] = computeTax(income, ded, p.coefficientBp, p.rateBp);
  if (d.declaredTax != null) return { year: d.year, grossIncome: gross, taxable, estimatedTax: est, effectiveTax: d.declaredTax, reliability: CONFIRMED, missing };
  return { year: d.year, grossIncome: gross, taxable, estimatedTax: est, effectiveTax: est, reliability: EST, missing };
}

export function accontiStorico(prevTax: number, p: TaxParams): [number, number] {
  const total = mulBp(Math.max(0, prevTax), p.accontoPctBp);
  if (total <= p.exemptThreshold) return [0, 0];
  if (total < p.singleThreshold) return [0, total];
  const first = mulBp(total, p.firstSplitBp);
  return [first, total - first];
}

export type DuePayment = { key: string; due: D; label: string; components: Record<string, number>; reliability: string };
export const dueAmount = (x: { components: Record<string, number> }) => Math.max(0, sum(Object.values(x.components)));

export function buildSchedule(years: Map<number, TaxYearData>, params: Map<number, TaxParams>, firstYear: number, lastYear: number,
  accontiOverride: Map<number, [number, number]> = new Map()): [DuePayment[], Map<number, TaxResult>] {
  const results = new Map<number, TaxResult>();
  let prevIncome: number | null = null;
  for (const y of [...years.keys()].sort((a, b) => a - b)) {
    const p = params.get(y) || taxParams(y);
    const d = years.get(y)!;
    results.set(y, taxForYear(d, p, prevIncome));
    if (d.income != null) prevIncome = d.income;
  }
  const acconti = (y: number): [number, number] => {
    if (accontiOverride.has(y)) return accontiOverride.get(y)!;
    const prev = results.get(y - 1);
    if (!prev) return [0, 0];
    return accontiStorico(prev.effectiveTax, params.get(y) || taxParams(y));
  };
  const out: DuePayment[] = [];
  for (let y = firstYear - 1; y <= lastYear; y++) {
    const p = params.get(y) || taxParams(y), pn = params.get(y + 1) || taxParams(y + 1);
    const r = results.get(y), d = years.get(y);
    const [a1, a2] = acconti(y);
    const credited = d && d.accontiFinal ? d.accontiPaid : Math.max(a1 + a2, d ? d.accontiPaid : 0);
    const saldo = r ? r.effectiveTax - credited : 0;
    const [n1, n2] = acconti(y + 1);
    const credit = Math.min(0, saldo + n1);
    out.push({ key: `tax:${saldoDate(p)}`, due: saldoDate(p), label: `Tasse: saldo ${y} e 1° acconto ${y + 1}`,
      components: { [`saldo:${y}`]: saldo, [`acconto1:${y + 1}`]: n1 }, reliability: r ? r.reliability : EST });
    out.push({ key: `tax:${acc2Date(pn)}`, due: acc2Date(pn), label: n1 ? `Tasse: 2° acconto ${y + 1}` : `Tasse: acconto ${y + 1}`,
      components: { [`acconto2:${y + 1}`]: Math.max(0, n2 + credit) }, reliability: EST });
  }
  return [out.sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0)), results];
}

export function accruedTaxTarget(years: Map<number, TaxYearData>, params: Map<number, TaxParams>, paidByYear: Map<number, number>): number {
  let total = 0;
  for (const y of [...years.keys()].sort((a, b) => a - b)) {
    const r = taxForYear(years.get(y)!, params.get(y) || taxParams(y));
    total += Math.max(0, r.effectiveTax - (paidByYear.get(y) || 0));
  }
  return total;
}
