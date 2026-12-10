/** Pianificazione dei trasferimenti (port di engine/transfers.py). Celle: chiave "account|envelope". */
import { sortBy } from "./cmp";

export type Cells = Map<string, number>; // `${account}|${envelope}` -> importo
export const cellKey = (a: string, e: string) => `${a}|${e}`;
export const splitKey = (k: string) => k.split("|") as [string, string];

export type EnvelopeTarget = { accepted: string[]; stay?: boolean; cashAccount?: string | null; cashNeeded?: number };
export type PlannedTransfer = { fromAccount: string; toAccount: string; amount: number; breakdown: Record<string, number> };

function envCurrent(cells: Cells, env: string): Map<string, number> {
  const m = new Map<string, number>();
  for (const [k, v] of cells) { const [a, e] = splitKey(k); if (e === env) m.set(a, v); }
  return m;
}

export function desiredCells(cells: Cells, env: string, t: EnvelopeTarget): Map<string, number> {
  const current = envCurrent(cells, env);
  let total = 0;
  for (const v of current.values()) total += v;
  if (t.stay || total <= 0 || !t.accepted.length) return new Map(current);
  const desired = new Map<string, number>();
  let left = total;
  if (t.cashAccount && (t.cashNeeded ?? 0) > 0) {
    const c = Math.min(left, t.cashNeeded!);
    desired.set(t.cashAccount, c);
    left -= c;
  }
  for (const a of t.accepted) {
    if (left === 0) break;
    const have = Math.max(0, current.get(a) ?? 0) - (desired.get(a) ?? 0);
    if (have > 0) {
      const keep = Math.min(left, have);
      desired.set(a, (desired.get(a) ?? 0) + keep);
      left -= keep;
    }
  }
  if (left) { const p = t.accepted[0]; desired.set(p, (desired.get(p) ?? 0) + left); }
  return desired;
}

export function planTransfers(cells: Cells, targets: Record<string, EnvelopeTarget>, accountOrder: string[], minAmount = 0): PlannedTransfer[] {
  const order = new Map(accountOrder.map((a, i) => [a, i]));
  const ord = (a: string) => order.get(a) ?? 99;
  const flows = new Map<string, Record<string, number>>(); // "from|to"
  const envSet = new Set<string>(Object.keys(targets));
  for (const k of cells.keys()) envSet.add(splitKey(k)[1]);
  for (const env of [...envSet].sort(cmpStr)) {
    const t = targets[env];
    if (!t) continue;
    const current = envCurrent(cells, env);
    const want = desiredCells(cells, env, t);
    const accts = sortBy(new Set([...current.keys(), ...want.keys()]), (a) => [ord(a), a]);
    const g = (m: Map<string, number>, a: string) => m.get(a) ?? 0;
    const surplus = accts.filter((a) => g(current, a) > g(want, a)).map((a) => [a, g(current, a) - g(want, a)] as [string, number]);
    const deficit = accts.filter((a) => g(want, a) > g(current, a)).map((a) => [a, g(want, a) - g(current, a)] as [string, number]);
    let si = 0, di = 0;
    while (si < surplus.length && di < deficit.length) {
      const amt = Math.min(surplus[si][1], deficit[di][1]);
      const key = cellKey(surplus[si][0], deficit[di][0]);
      if (!flows.has(key)) flows.set(key, {});
      const f = flows.get(key)!;
      f[env] = (f[env] ?? 0) + amt;
      surplus[si][1] -= amt; deficit[di][1] -= amt;
      if (surplus[si][1] === 0) si++;
      if (deficit[di][1] === 0) di++;
    }
  }
  const result: PlannedTransfer[] = [];
  const done = new Set<string>();
  for (const [k, bd] of sortBy(flows.entries(), ([k]) => { const [a, b] = splitKey(k); return [ord(a), ord(b)]; })) {
    if (done.has(k)) continue;
    let [a, b] = splitKey(k);
    done.add(k);
    const rk = cellKey(b, a);
    const rev = flows.get(rk) ?? {};
    done.add(rk);
    let net: Record<string, number> = { ...bd };
    for (const [e, v] of Object.entries(rev)) net[e] = (net[e] ?? 0) - v;
    let amount = Object.values(net).reduce((x, y) => x + y, 0);
    if (amount < 0) {
      [a, b] = [b, a];
      net = Object.fromEntries(Object.entries(net).map(([e, v]) => [e, -v]));
      amount = -amount;
    }
    net = Object.fromEntries(Object.entries(net).filter(([, v]) => v));
    if (amount > 0 && amount >= minAmount) result.push({ fromAccount: a, toAccount: b, amount, breakdown: net });
  }
  return sortBy(result, (t) => [ord(t.fromAccount), ord(t.toAccount)]);
}

const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

export function applyPartial(t: PlannedTransfer, amount: number, envOrder: string[]): Record<string, number> {
  if (amount >= t.amount) return { ...t.breakdown };
  const pos = new Map(envOrder.map((e, i) => [e, i]));
  let left = amount;
  const out: Record<string, number> = {};
  for (const [e, v] of Object.entries(t.breakdown)) if (v < 0) { out[e] = v; left -= v; }
  for (const [e, v] of sortBy(Object.entries(t.breakdown).filter(([, v]) => v > 0), ([e]) => pos.get(e) ?? 99)) {
    const take = Math.min(v, Math.max(0, left));
    if (take) { out[e] = take; left -= take; }
  }
  return out;
}
