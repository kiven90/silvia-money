/** Motore previdenziale ENPAP (port di engine/pension.py). */
import { mk, type D } from "./dates";
import { mulBp, sum } from "./money";

export const RED_NONE = "nessuna", RED_NEW = "neoiscritto", RED_HALF = "riduzione_50", RED_LOW = "reddito_basso";
export const REDUCTION_LABELS: Record<string, string> = {
  [RED_NONE]: "Nessuna riduzione", [RED_NEW]: "Neoiscritta (primi 3 anni)", [RED_HALF]: "Riduzione del 50%", [RED_LOW]: "Reddito sotto soglia",
};
export type PensionParams = {
  year: number; soggRateBp: number; integrRateBp: number; minSogg: number; minSoggNew: number; minSoggHalf: number; minSoggLow: number;
  minIntegr: number; maternita: number; accontoPctBp: number; accontoDue: D | null; saldoDue: D | null;
};
export function pensionParams(year: number, soggRateBp: number, integrRateBp: number, o: Partial<PensionParams> = {}): PensionParams {
  return { year, soggRateBp, integrRateBp, minSogg: 85600, minSoggNew: 28600, minSoggHalf: 42800, minSoggLow: 17200,
    minIntegr: 6600, maternita: 13000, accontoPctBp: 7000, accontoDue: null, saldoDue: null, ...o };
}
export function minSoggettivo(p: PensionParams, red: string): number {
  return ({ [RED_NONE]: p.minSogg, [RED_NEW]: p.minSoggNew, [RED_HALF]: p.minSoggHalf, [RED_LOW]: p.minSoggLow } as Record<string, number>)[red] ?? p.minSogg;
}
export const accontoDate = (p: PensionParams) => p.accontoDue || mk(p.year + 1, 3, 1);
export const pSaldoDate = (p: PensionParams) => p.saldoDue || mk(p.year + 1, 10, 1);

export const DEFAULT_SOGG_RATES: Record<number, number> = { 2025: 1000, 2026: 1100, 2027: 1200, 2028: 1300, 2029: 1400 };
export const DEFAULT_INTEGR_RATES: Record<number, number> = { 2025: 200, 2026: 200 };
export function defaultParams(year: number): PensionParams {
  const sogg = DEFAULT_SOGG_RATES[year] ?? (year >= 2030 ? 1500 : 1000);
  const integr = DEFAULT_INTEGR_RATES[year] ?? (year >= 2027 ? 400 : 200);
  return pensionParams(year, sogg, integr);
}
export const integrRateForInvoice = (y: number) => defaultParams(y).integrRateBp;

export type PensionYearData = {
  year: number; compensi: number | null; integrDue: number | null; coefficientBp: number; reduction: string;
  officialBase: number | null; officialVolume: number | null; confirmedSogg: number | null; confirmedIntegr: number | null;
  accontoOfficial: number | null; accontoPaid: number; saldoPaid: number;
};
export function pensionYearData(year: number, compensi: number | null, o: Partial<PensionYearData> = {}): PensionYearData {
  return { year, compensi, integrDue: null, coefficientBp: 7800, reduction: RED_NONE, officialBase: null, officialVolume: null,
    confirmedSogg: null, confirmedIntegr: null, accontoOfficial: null, accontoPaid: 0, saldoPaid: 0, ...o };
}
export type PensionResult = { year: number; base: number; soggPct: number; soggMin: number; soggettivo: number; integrativo: number; maternita: number; missing: string[] };
export const pTotal = (r: PensionResult) => r.soggettivo + r.integrativo + r.maternita;
export const pDeductible = (r: PensionResult) => r.soggettivo + r.maternita;

export function computeYear(d: PensionYearData, p: PensionParams, applyMinimums = true): PensionResult {
  const missing: string[] = [];
  let compensi = d.compensi;
  if (compensi == null) { missing.push(`compensi ${d.year}`); compensi = 0; }
  const base = d.officialBase != null ? d.officialBase : mulBp(compensi, d.coefficientBp);
  const soggPct = mulBp(base, p.soggRateBp);
  const soggMin = applyMinimums ? minSoggettivo(p, d.reduction) : 0;
  const sogg = d.confirmedSogg != null ? d.confirmedSogg : Math.max(soggPct, soggMin);
  let integr: number;
  if (d.confirmedIntegr != null) integr = d.confirmedIntegr;
  else {
    let raw: number;
    if (d.officialVolume != null) raw = mulBp(d.officialVolume, p.integrRateBp);
    else if (d.integrDue != null) raw = d.integrDue;
    else raw = mulBp(compensi, p.integrRateBp);
    integr = Math.max(raw, applyMinimums ? p.minIntegr : 0);
  }
  const mat = applyMinimums ? p.maternita : 0;
  return { year: d.year, base, soggPct, soggMin, soggettivo: sogg, integrativo: integr, maternita: mat, missing };
}

export function accontoFor(prev: PensionResult | undefined, p: PensionParams, reduction: string): [number, Record<string, number>] {
  const ps = prev ? prev.soggettivo : 0, pi = prev ? prev.integrativo : 0;
  const comp = {
    soggettivo: Math.max(mulBp(ps, p.accontoPctBp), minSoggettivo(p, reduction)),
    integrativo: Math.max(mulBp(pi, p.accontoPctBp), p.minIntegr),
    maternita: p.maternita,
  };
  return [sum(Object.values(comp)), comp];
}

export type PensionDue = { key: string; due: D; label: string; year: number; kind: string; components: Record<string, number>; reliability: string };

export function buildPensionSchedule(years: Map<number, PensionYearData>, params: Map<number, PensionParams>,
  firstIncomeYear: number, lastIncomeYear: number, installments = 1): [PensionDue[], Map<number, PensionResult>] {
  const results = new Map<number, PensionResult>();
  for (const [y, d] of years) results.set(y, computeYear(d, params.get(y) || defaultParams(y)));
  const out: PensionDue[] = [];
  for (let y = firstIncomeYear; y <= lastIncomeYear; y++) {
    const p = params.get(y) || defaultParams(y);
    const d = years.get(y) || pensionYearData(y, null);
    let accTotal: number, accComp: Record<string, number>, rel: string;
    if (d.accontoOfficial != null) { accTotal = d.accontoOfficial; accComp = { acconto: accTotal }; rel = "confermato"; }
    else { [accTotal, accComp] = accontoFor(results.get(y - 1), p, d.reduction); rel = "stimato"; }
    out.push({ key: `enpap:acconto:${y}`, due: accontoDate(p), label: `ENPAP: acconto redditi ${y}`, year: y, kind: "acconto", components: accComp, reliability: rel });
    const r = results.get(y) || computeYear(d, p);
    const accCredit = Math.max(accTotal, d.accontoPaid);
    const saldoComp = { soggettivo: r.soggettivo, integrativo: r.integrativo, maternita: r.maternita, acconto_versato: -accCredit };
    const relS = d.confirmedSogg != null && d.confirmedIntegr != null ? "confermato" : "stimato";
    if (installments <= 1) {
      out.push({ key: `enpap:saldo:${y}`, due: pSaldoDate(p), label: `ENPAP: saldo redditi ${y}`, year: y, kind: "saldo", components: saldoComp, reliability: relS });
    } else {
      const total = Math.max(0, sum(Object.values(saldoComp)));
      const baseQ = Math.floor(total / installments), rem = total % installments;
      const sd = pSaldoDate(p);
      for (let i = 0; i < installments; i++) {
        const m = Number(sd.slice(5, 7)) - 1 + i;
        const due = mk(Number(sd.slice(0, 4)) + Math.floor(m / 12), (m % 12) + 1, 1);
        out.push({ key: `enpap:saldo:${y}:rata${i + 1}`, due, label: `ENPAP: saldo redditi ${y} (rata ${i + 1}/${installments})`,
          year: y, kind: "saldo", components: { rata: baseQ + (i === installments - 1 ? rem : 0) }, reliability: relS });
      }
    }
  }
  return [out.sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0)), results];
}

export function pensionAccruedTarget(years: Map<number, PensionYearData>, params: Map<number, PensionParams>, paidByYear: Map<number, number>): number {
  let total = 0;
  for (const [y, d] of years) {
    const r = computeYear(d, params.get(y) || defaultParams(y), false);
    total += Math.max(0, r.soggettivo + r.integrativo - (paidByYear.get(y) || 0));
  }
  return total;
}
