/** Motore di allocazione (port di engine/allocation.py). */
import { closuresBetween, addDays, diffDays, type D } from "./dates";
import { divCeil, floorDiv, splitByBp } from "./money";
import { sortBy, DATE_MAX } from "./cmp";

export const P_OVERDUE = 1, P_ACCRUED = 2, P_IMMINENT = 3, P_REGULAR = 4, P_RECOVERY = 5, P_ADVANCE = 5;
export const PRIORITY_LABELS: Record<number, string> = {
  1: "Scadenze passate da coprire",
  2: "Commissioni al centro e integrativo ENPAP",
  3: "Scadenze entro la prossima settimana",
  4: "Accantonamento regolare",
  5: "Recupero arretrati",
};
export const KIND_COMMISSION = "commissione", KIND_EXPENSE = "spesa", KIND_TAX = "tasse", KIND_PENSION = "enpap";

export type Obligation = {
  id: string; envelope: string; name: string; due: D; amount: number; paid: number; fundingStart: D;
  kind: string; rank: number;
};
export function obligation(o: Omit<Obligation, "kind" | "rank"> & Partial<Pick<Obligation, "kind" | "rank">>): Obligation {
  return { kind: KIND_EXPENSE, rank: 5, ...o };
}
export const openAmount = (o: Obligation) => Math.max(0, o.amount - o.paid);

export type ObligationStatus = {
  obligation: Obligation; funded: number; residual: number; closuresLeft: number; weeklyQuota: number;
  regularPart: number; recoveryPart: number; priority: number | null; risk: string;
};
export function coverageBp(s: ObligationStatus): number {
  const o = openAmount(s.obligation);
  return o === 0 ? 10000 : floorDiv(s.funded * 10000, o);
}

export type Requirement = {
  envelope: string; obligationId: string | null; priority: number; amount: number; label: string; due: D | null; rank: number;
};
const req = (envelope: string, obligationId: string | null, priority: number, amount: number, label: string,
  due: D | null, rank = 5): Requirement => ({ envelope, obligationId, priority, amount, label, due, rank });

export function fundObligations(closureDate: D, obligations: Obligation[], balances: Record<string, number>): ObligationStatus[] {
  const byEnv = new Map<string, Obligation[]>();
  for (const o of obligations) {
    if (!byEnv.has(o.envelope)) byEnv.set(o.envelope, []);
    byEnv.get(o.envelope)!.push(o);
  }
  const out: ObligationStatus[] = [];
  const nextClosure = addDays(closureDate, 7);
  for (const [env, obs] of sortBy(byEnv.entries(), ([e]) => e)) {
    let remaining = Math.max(0, balances[env] ?? 0);
    for (const o of sortBy(obs, (x) => [x.due, x.rank, x.id])) {
      const open = openAmount(o);
      const funded = Math.min(open, remaining);
      remaining -= funded;
      const residual = open - funded;
      const closuresLeft = closuresBetween(closureDate, o.due);
      let quota = 0, regular = 0, recovery = 0;
      let priority: number | null = null;
      if (residual > 0) {
        if (o.due <= closureDate) { priority = P_OVERDUE; quota = regular = residual; }
        else if (o.kind === KIND_COMMISSION) { priority = P_ACCRUED; quota = regular = residual; }
        else if (o.due <= nextClosure) { priority = P_IMMINENT; quota = regular = residual; }
        else if (closureDate >= o.fundingStart || closuresLeft <= 1) {
          quota = divCeil(residual, Math.max(1, closuresLeft));
          const total = Math.max(1, closuresBetween(o.fundingStart, o.due));
          regular = Math.min(quota, divCeil(o.amount, total));
          recovery = quota - regular;
          priority = P_REGULAR;
        }
      }
      out.push({ obligation: o, funded, residual, closuresLeft, weeklyQuota: quota, regularPart: regular,
        recoveryPart: recovery, priority, risk: risk(o, residual, quota, closureDate) });
    }
  }
  return out;
}

function risk(o: Obligation, residual: number, quota: number, today: D): string {
  if (residual === 0) return "ok";
  if (o.due <= today) return "scaduta";
  const days = diffDays(o.due, today);
  if (days <= 14) return "rischio";
  if (quota * 2 > openAmount(o) && days < 60) return "attenzione";
  return days > 30 ? "ok" : "attenzione";
}

export const reqKey = (r: Requirement) => [r.priority, r.due ?? DATE_MAX, r.rank, r.envelope, r.obligationId ?? ""];

export function buildRequirements(statuses: ObligationStatus[], accrualTargets: Record<string, number>,
  balances: Record<string, number>, accruedThisWeek: Record<string, number> = {}): Requirement[] {
  let reqs: Requirement[] = [];
  const schedTotal: Record<string, number> = {};
  for (const s of statuses) {
    if (s.priority == null || s.weeklyQuota === 0) continue;
    const o = s.obligation;
    schedTotal[o.envelope] = (schedTotal[o.envelope] ?? 0) + s.weeklyQuota;
    if (s.priority === P_REGULAR) {
      if (s.regularPart) reqs.push(req(o.envelope, o.id, P_REGULAR, s.regularPart, o.name, o.due, o.rank));
      if (s.recoveryPart) reqs.push(req(o.envelope, o.id, P_RECOVERY, s.recoveryPart, `${o.name} (recupero)`, o.due, o.rank));
    } else reqs.push(req(o.envelope, o.id, s.priority, s.weeklyQuota, o.name, o.due, o.rank));
  }
  for (const [env, target] of sortBy(Object.entries(accrualTargets), ([e]) => e)) {
    const need = Math.max(0, target - Math.max(0, balances[env] ?? 0));
    const extra = need - (schedTotal[env] ?? 0);
    if (extra > 0) reqs.push(req(env, null, P_REGULAR, extra, "Debito maturato sugli incassi", null, 3));
  }
  const out: Requirement[] = [];
  for (const [env, amount] of sortBy(Object.entries(accruedThisWeek), ([e]) => e)) {
    let left = amount;
    for (const r of sortBy(reqs.filter((r) => r.envelope === env && r.priority >= P_REGULAR), reqKey)) {
      if (left <= 0) break;
      const take = Math.min(left, r.amount);
      reqs = reqs.filter((x) => x !== r);
      out.push(req(env, r.obligationId, P_ACCRUED, take, "Integrativo ENPAP sugli incassi", r.due, r.rank));
      if (r.amount - take) reqs.push(req(r.envelope, r.obligationId, r.priority, r.amount - take, r.label, r.due, r.rank));
      left -= take;
    }
  }
  return sortBy([...reqs, ...out], reqKey);
}

export type DistributionRule = { casaBp: number; risparmiBp: number; liberoBp: number };
export const defaultRule = (): DistributionRule => ({ casaBp: 2500, risparmiBp: 2000, liberoBp: 5500 });
export function validateRule(r: DistributionRule) {
  if (Math.min(r.casaBp, r.risparmiBp, r.liberoBp) < 0) throw new Error("percentuali negative");
  if (r.casaBp + r.risparmiBp + r.liberoBp !== 10000) throw new Error("le percentuali devono sommare a 100%");
}

export type AllocationLine = { envelope: string; amount: number; priority: number; label: string; obligationId: string | null; required: number };
export type AllocationResult = {
  available: number; requiredTotal: number; allocatedProfessional: number; uncovered: number; netDistributable: number;
  casa: number; risparmi: number; libero: number; lines: AllocationLine[]; uncoveredItems: Requirement[];
  advance: number; advanceReason: string | null;
};
export const distributed = (r: AllocationResult) => r.casa + r.risparmi + r.libero;
export const ENV_CASA = "CASA", ENV_RISPARMI = "RISPARMI", ENV_LIBERO = "LIBERO";

export function allocate(available: number, requirements: Requirement[], rule: DistributionRule,
  advanceTargets: [string, number, string][] | null = null, advanceCapBp = 5000): AllocationResult {
  validateRule(rule);
  let remaining = Math.max(0, available);
  const lines: AllocationLine[] = [];
  const uncoveredItems: Requirement[] = [];
  let requiredTotal = 0;
  for (const r of sortBy(requirements, reqKey)) {
    requiredTotal += r.amount;
    const take = Math.min(r.amount, remaining);
    remaining -= take;
    if (take) lines.push({ envelope: r.envelope, amount: take, priority: r.priority, label: r.label, obligationId: r.obligationId, required: r.amount });
    if (take < r.amount) uncoveredItems.push({ ...r, amount: r.amount - take });
  }
  const uncovered = uncoveredItems.reduce((a, r) => a + r.amount, 0);
  let allocatedProf = lines.reduce((a, l) => a + l.amount, 0);
  let advance = 0;
  let reason: string | null = null;
  let casa = 0, risp = 0, lib = 0;
  if (uncovered === 0 && remaining > 0) {
    if (advanceTargets && advanceTargets.length) {
      const cap = floorDiv(remaining * advanceCapBp, 10000);
      for (const [env, amt, why] of advanceTargets) {
        const take = Math.min(amt, cap - advance);
        if (take <= 0) break;
        lines.push({ envelope: env, amount: take, priority: P_ADVANCE, label: `Anticipo: ${why}`, obligationId: null, required: amt });
        advance += take;
        reason = why;
      }
      remaining -= advance;
      allocatedProf += advance;
    }
    [casa, risp, lib] = splitByBp(remaining, [rule.casaBp, rule.risparmiBp, rule.liberoBp]);
    remaining = 0;
  }
  return { available: Math.max(0, available), requiredTotal, allocatedProfessional: allocatedProf, uncovered,
    netDistributable: casa + risp + lib, casa, risparmi: risp, libero: lib, lines, uncoveredItems, advance, advanceReason: reason };
}

/** Ritorna [account, envelope, amount]. Lancia errore se la liquidità non basta. */
export function assignCells(poolCells: Record<string, number>, allocations: [string, number][],
  preferences: Record<string, string[]>): [string, string, number][] {
  const cells = new Map<string, number>();
  for (const [a, v] of Object.entries(poolCells)) if (v > 0) cells.set(a, v);
  const out: [string, string, number][] = [];
  for (const [env, amount] of allocations) {
    let left = amount;
    const prefs = preferences[env] ?? [];
    const order = [...prefs.filter((a) => cells.has(a)),
      ...sortBy([...cells.keys()].filter((a) => !prefs.includes(a)), (a) => [-(cells.get(a) ?? 0), a])];
    for (const acct of order) {
      if (left === 0) break;
      const take = Math.min(left, cells.get(acct) ?? 0);
      if (take > 0) { cells.set(acct, cells.get(acct)! - take); left -= take; out.push([acct, env, take]); }
    }
    if (left) throw new ValueError("liquidità insufficiente per l'assegnazione ai conti");
  }
  return out;
}

export class ValueError extends Error {}
