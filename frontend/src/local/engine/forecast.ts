/** Previsione rolling, scenari, pareggio (port di engine/forecast.py). */
import { addDays, addMonths, safeDate, weekday, mk, year, month, maxD, type D } from "./dates";
import { divCeil, divRound, floorDiv, mulBp, sum } from "./money";
import { sortBy } from "./cmp";

export const FREQ_PER_100_WEEKS: Record<string, number> = { settimanale: 100, quindicinale: 50, mensile: 23, occasionale: 0 };

export type IncomeSource = {
  key: string; weeklySessionsX100: number; total: number; professional: number; integrativo: number; commission: number;
  delayDays: number; monthlyBilling: boolean; invoiceDay: number;
};
export function incomeSource(o: Omit<IncomeSource, "delayDays" | "monthlyBilling" | "invoiceDay"> & Partial<IncomeSource>): IncomeSource {
  return { delayDays: 7, monthlyBilling: false, invoiceDay: 5, ...o };
}

export type Scenario = {
  key: string; name: string; volumeBp: number; extraDelayDays: number; receivablesBp: number; holidayWeeks: D[];
  rateIncreaseBp: number; newWeeklySessionsX100: number; newSessionTotal: number; extraMonthlyCosts: number;
  removedObligationPrefixes: string[]; removedFrom: D | null; savingsBp: number | null;
};
export function scenario(key: string, name: string, o: Partial<Scenario> = {}): Scenario {
  return { key, name, volumeBp: 10000, extraDelayDays: 0, receivablesBp: 10000, holidayWeeks: [], rateIncreaseBp: 0,
    newWeeklySessionsX100: 0, newSessionTotal: 6000, extraMonthlyCosts: 0, removedObligationPrefixes: [], removedFrom: null,
    savingsBp: null, ...o };
}

export function defaultHolidays(start: D, months: number, augustWeeks: number, christmasWeeks: number): D[] {
  const out: D[] = [];
  const y0 = year(start);
  for (let y = y0; y < y0 + floorDiv(months, 12) + 2; y++) {
    let d = mk(y, 8, 1);
    d = addDays(d, (7 - weekday(d)) % 7);
    d = addDays(d, 7);
    for (let i = 0; i < augustWeeks; i++) out.push(addDays(d, 7 * i));
    let c = mk(y, 12, 22);
    c = addDays(c, -weekday(c));
    for (let i = 0; i < christmasWeeks; i++) out.push(addDays(c, 7 * i));
  }
  return out;
}

export function defaultScenarios(start: D, months = 24): Scenario[] {
  return [
    scenario("prudenziale", "Prudenziale", { volumeBp: 8500, extraDelayDays: 14, receivablesBp: 9000, holidayWeeks: defaultHolidays(start, months, 4, 2) }),
    scenario("base", "Base", { holidayWeeks: defaultHolidays(start, months, 3, 1) }),
    scenario("ottimistico", "Ottimistico", { volumeBp: 11000, extraDelayDays: 0, holidayWeeks: defaultHolidays(start, months, 2, 1) }),
  ];
}

export type ScheduledOutflow = { key: string; due: D; amount: number; envelope: string; label: string };
export type Receivable = { expected: D; amount: number; commission: number };
export type MonthRow = { month: D; receipts: number; outflows: number; commissions: number; taxReserve: number; personal: number;
  bufferEnd: number; shortfall: number; sessionsX100: number };
export type ForecastResult = { scenario: string; months: MonthRow[]; firstShortfall: D | null; totalPersonal: number; totalReceipts: number };

function weeksInMonth(m: D, holidays: Set<D>): number {
  let d = addDays(m, (7 - weekday(m)) % 7);
  let n = 0;
  while (month(d) === month(m)) {
    if (!holidays.has(d)) n++;
    d = addDays(d, 7);
  }
  return n;
}

type NumKey = "receipts" | "outflows" | "commissions" | "taxReserve";

export function runForecast(start: D, months: number, sources: IncomeSource[], receivables: Receivable[],
  outflows: ScheduledOutflow[], professionalFunds: number, sc: Scenario, reserveBp: number,
  _monthlyFixedHint = 0, coverageMonths = 3): ForecastResult {
  const holidays = new Set(sc.holidayWeeks);
  const first = mk(year(start), month(start), 1);
  const rows: MonthRow[] = [];
  for (let i = 0; i < months; i++) rows.push({ month: addMonths(first, i, 1), receipts: 0, outflows: 0, commissions: 0,
    taxReserve: 0, personal: 0, bufferEnd: 0, shortfall: 0, sessionsX100: 0 });
  const idx = new Map(rows.map((r) => [r.month.slice(0, 7), r]));
  const add = (d: D, attr: NumKey, amount: number) => {
    const r = idx.get(d.slice(0, 7));
    if (r && d >= start) r[attr] += amount;
  };
  const srcs = [...sources];
  if (sc.newWeeklySessionsX100) {
    const prof = divRound(sc.newSessionTotal * 10000, 10400);
    srcs.push(incomeSource({ key: "nuovi", weeklySessionsX100: sc.newWeeklySessionsX100, total: sc.newSessionTotal,
      professional: prof, integrativo: sc.newSessionTotal - prof, commission: 0 }));
  }
  for (const r of rows) {
    const weeks = weeksInMonth(r.month, holidays);
    for (const s of srcs) {
      const n = mulBp(s.weeklySessionsX100 * weeks, sc.volumeBp);
      if (n <= 0) continue;
      const total = s.total + mulBp(s.total, sc.rateIncreaseBp);
      const prof = s.professional + mulBp(s.professional, sc.rateIncreaseBp);
      const receipts = floorDiv(n * total, 100);
      const commission = floorDiv(n * s.commission, 100);
      const profAmt = floorDiv(n * prof, 100);
      r.sessionsX100 += n;
      let pay: D;
      if (s.monthlyBilling) {
        const nm = addMonths(r.month, 1, 1);
        pay = addDays(safeDate(year(nm), month(nm), s.invoiceDay), s.delayDays + sc.extraDelayDays);
      } else pay = addDays(r.month, 14 + s.delayDays + sc.extraDelayDays);
      add(pay, "receipts", receipts);
      add(pay, "taxReserve", mulBp(profAmt, reserveBp) + (receipts - profAmt - 0));
      add(addDays(pay, 21), "commissions", commission);
    }
  }
  for (const rc of receivables) {
    const amt = mulBp(rc.amount, sc.receivablesBp);
    const when = addDays(maxD(rc.expected, start), sc.extraDelayDays);
    add(when, "receipts", amt);
    add(addDays(when, 21), "commissions", mulBp(rc.commission, sc.receivablesBp));
  }
  for (const o of outflows) {
    if (sc.removedFrom && sc.removedObligationPrefixes.some((p) => o.key.startsWith(p)) && o.due >= sc.removedFrom) continue;
    add(o.due, "outflows", o.amount);
  }
  if (sc.extraMonthlyCosts) for (const r of rows) r.outflows += sc.extraMonthlyCosts;
  let buffer = professionalFunds;
  const res: ForecastResult = { scenario: sc.key, months: rows, firstShortfall: null, totalPersonal: 0, totalReceipts: 0 };
  rows.forEach((r, i) => {
    buffer += r.receipts - r.outflows - r.commissions - r.taxReserve;
    if (buffer < 0) {
      r.shortfall = -buffer;
      if (res.firstShortfall == null) res.firstShortfall = r.month;
    }
    const nxt = rows.slice(i + 1, i + 1 + coverageMonths);
    const ahead = sum(nxt.map((x) => x.outflows + x.commissions));
    const aheadIn = sum(nxt.map((x) => x.receipts - x.taxReserve));
    const need = Math.max(0, ahead - aheadIn);
    const free = Math.max(0, buffer - need);
    r.personal = free;
    buffer -= free;
    r.bufferEnd = buffer;
    res.totalPersonal += r.personal;
    res.totalReceipts += r.receipts;
  });
  return res;
}

export function shortfallAdvance(statusesDue: [string, D, number, string][], expectedReceipts: number, reserveBp: number): [string, number, string][] {
  const usable = expectedReceipts - mulBp(expectedReceipts, reserveBp);
  const need = sum(statusesDue.map((x) => x[2]));
  let gap = need - Math.max(0, usable);
  const out: [string, number, string][] = [];
  if (gap <= 0) return out;
  for (const [env, , amt, name] of sortBy(statusesDue, (x) => x[1])) {
    if (gap <= 0) break;
    const take = Math.min(gap, amt);
    out.push([env, take, `${name}: gli incassi previsti non bastano a coprirla`]);
    gap -= take;
  }
  return out;
}

export type BreakEven = { avgTotal: number; avgProfessional: number; avgCommission: number; avgCharges: number;
  contributionExpenses: number; contributionFull: number; sessionsExpenses: number; sessionsFull: number;
  sessionsTarget: number; monthlyFixed: number; target: number };

export function breakEven(mix: [number, number, number, number][], monthlyFixed: number, chargesBp: number, monthlyTarget: number): BreakEven {
  const q = sum(mix.map((m) => m[0])) || 1;
  const avgTotal = floorDiv(sum(mix.map((m) => m[0] * m[1])), q);
  const avgProf = floorDiv(sum(mix.map((m) => m[0] * m[2])), q);
  const avgComm = floorDiv(sum(mix.map((m) => m[0] * m[3])), q);
  const charges = mulBp(avgProf, chargesBp);
  const c1 = avgProf - avgComm, c2 = c1 - charges;
  const n = (amount: number, c: number) => (c > 0 ? divCeil(amount, c) : 0);
  return { avgTotal, avgProfessional: avgProf, avgCommission: avgComm, avgCharges: charges, contributionExpenses: c1,
    contributionFull: c2, sessionsExpenses: n(monthlyFixed, c1), sessionsFull: n(monthlyFixed, c2),
    sessionsTarget: n(monthlyFixed + monthlyTarget, c2), monthlyFixed, target: monthlyTarget };
}

/** Sedute "base" (in studio) al mese che servono, dato un mese tipo con le altre prestazioni fisse (port di break_even_mix). */
export function breakEvenMix(base: [number, number], others: [number, number, number][], monthlyFixed: number, chargesBp: number,
  monthlyTarget: number): [number, number, number] {
  const margin = (prof: number, comm: number, charged: boolean) => prof - comm - (charged ? mulBp(prof, chargesBp) : 0);
  const out: number[] = [];
  for (const [need, charged] of [[monthlyFixed, false], [monthlyFixed, true], [monthlyFixed + monthlyTarget, true]] as [number, boolean][]) {
    const rest = need - sum(others.map(([q, p, c]) => q * margin(p, c, charged)));
    const unit = margin(base[0], base[1], charged);
    out.push(rest > 0 && unit > 0 ? divCeil(rest, unit) : 0);
  }
  return [out[0], out[1], out[2]];
}
