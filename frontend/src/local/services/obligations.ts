/** Generazione idempotente delle obbligazioni (port di services/obligations.py). */
import { db, today } from "../ctx";
import type { Row } from "../store";
import * as al from "../engine/allocation";
import { addDays, addMonths, safeDate, year, month, mk, maxD, minD, type D } from "../engine/dates";
import { dueAmount } from "../engine/tax";
import { sortBy, DATE_MAX } from "../engine/cmp";
import * as fiscal from "./fiscal";
import * as L from "./ledger";
import { appStart, getSetting } from "./catalog";

export const obAmount = (o: Row): number => (o.confirmed_amount != null ? o.confirmed_amount : o.estimated_amount);

export function versionsOf(rec: Row): Row[] {
  return sortBy(db.filter("recurring_expense_versions", (v) => v.expense_id === rec.id), (v) => [v.valid_from, v.id]);
}

export function amountAt(rec: Row, when: D): number {
  let amount = rec.amount;
  for (const v of versionsOf(rec)) if (v.valid_from <= when) amount = v.amount;
  return amount;
}

export function occurrences(rec: Row, start: D, end: D): [D, D, boolean][] {
  const out: [D, D, boolean][] = [];
  const first = maxD(rec.start_date, start);
  const last = minD(rec.end_date || end, end);
  const confirmed = !!rec.date_confirmed && rec.day != null;
  const day = rec.day || 1;
  if (rec.frequency === "once") {
    const d = rec.month ? safeDate(year(rec.start_date), rec.month || month(rec.start_date), day) : rec.start_date;
    if ((first <= d && d <= last) || (d < first && rec.start_date >= addDays(start, -366))) out.push([d, addDays(d, -90), confirmed]);
    return out;
  }
  let months: number[];
  if (rec.frequency === "monthly") months = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];
  else if (rec.frequency === "annual") months = [rec.month || ((month(first) + 1) % 12) + 1];
  else months = [...(rec.months || [])].sort((a: number, b: number) => a - b);
  if (!months.length) return out;
  let cur = mk(year(first), month(first), 1);
  let prevDue: D | null = null;
  while (cur <= last) {
    if (months.includes(month(cur))) {
      const due = safeDate(year(cur), month(cur), day);
      if ((first <= due && due <= last) || (due < first && month(due) === month(first) && year(due) === year(first))) {
        if (prevDue == null) {
          const idx = months.indexOf(month(cur));
          const pm = months[(idx - 1 + months.length) % months.length];
          const py = pm < month(cur) ? year(cur) : year(cur) - 1;
          prevDue = safeDate(py, pm, day);
        }
        out.push([due, prevDue, confirmed]);
        prevDue = due;
      }
    }
    cur = addMonths(cur, 1, 1);
  }
  return out.filter(([d]) => !(rec.suspended_from && rec.suspended_from <= d && d <= (rec.suspended_to || DATE_MAX)));
}

export function regenerate(t: D) {
  const start = appStart();
  const horizon = addMonths(t > start ? t : start, Number(getSetting("horizon_months") || 24));
  const paid = paidByObligation();
  const existing = new Map<string, Row>(db.rows("expense_obligations").map((o) => [o.source_key, o]));
  const seen = new Set<string>();
  const upsert = (key: string, kw: Row) => {
    seen.add(key);
    const o = existing.get(key);
    if (!o) { existing.set(key, db.insert("expense_obligations", { source_key: key, ...kw })); return; }
    const p = paid.get(o.id) ?? 0;
    if (p >= obAmount(o) && obAmount(o) > 0) return;
    for (let [k, v] of Object.entries(kw)) {
      if (k === "estimated_amount" && p > 0 && v < p) v = p;
      o[k] = v;
    }
    o.cancelled = false;
  };
  for (const rec of [...db.rows("recurring_expenses")]) {
    if (!rec.active) continue;
    for (const [due, fstart, confirmed] of occurrences(rec, start, horizon)) {
      upsert(`exp:${rec.id}:${due.slice(0, 7)}`, { kind: "spesa", name: rec.name, envelope_id: rec.envelope_id, recurring_id: rec.id,
        due_date: due, funding_start: fstart, estimated_amount: amountAt(rec, due), priority: rec.priority,
        payment_account_id: rec.account_id, date_confirmed: confirmed, reliability: "confermato" });
    }
  }
  const s = fiscal.schedules(t);
  let prev = addDays(start, -183);
  for (const d of s.tsched) {
    if (d.due < start || d.due > horizon) continue;
    upsert(d.key, { kind: "tasse", name: d.label, envelope_id: L.envByCode("TASSE")!.id, due_date: d.due, funding_start: prev,
      estimated_amount: dueAmount(d), components: d.components, reliability: d.reliability, priority: 1 });
    prev = d.due;
  }
  prev = addDays(start, -153);
  for (const d of s.psched) {
    if (d.due < start || d.due > horizon) continue;
    upsert(d.key, { kind: "enpap", name: d.label, envelope_id: L.envByCode("ENPAP")!.id, due_date: d.due, funding_start: prev,
      estimated_amount: dueAmount(d), components: d.components, reliability: d.reliability, priority: 1 });
    prev = d.due;
  }
  for (const [key, o] of existing) {
    if (seen.has(key) || o.kind === "commissione" || key.startsWith("manual:") || o.cancelled) continue;
    if ((paid.get(o.id) ?? 0) === 0 && o.due_date >= t) o.cancelled = true;
  }
}

export function paidByObligation(): Map<number, number> {
  const out = new Map<number, number>();
  for (const it of db.rows("expense_payment_items")) {
    const p = db.get("expense_payments", it.payment_id);
    if (!p || p.voided) continue;
    out.set(it.obligation_id, (out.get(it.obligation_id) ?? 0) + it.amount);
  }
  return out;
}

export function activeObligations(): Row[] {
  return sortBy(db.filter("expense_obligations", (o) => !o.cancelled), (o) => [o.due_date, o.id]);
}

const KIND_MAP: Record<string, string> = { commissione: al.KIND_COMMISSION, tasse: al.KIND_TAX, enpap: al.KIND_PENSION };

export function engineObligations(): [al.Obligation[], Map<string, Row>] {
  const paid = paidByObligation();
  const out: al.Obligation[] = [];
  const idx = new Map<string, Row>();
  for (const o of activeObligations()) {
    const p = paid.get(o.id) ?? 0;
    if (p >= obAmount(o)) continue;
    out.push({ id: String(o.id), envelope: L.envCode(o.envelope_id)!, name: o.name, due: o.due_date, amount: obAmount(o), paid: p,
      fundingStart: o.funding_start, kind: KIND_MAP[o.kind] ?? al.KIND_EXPENSE, rank: o.priority });
    idx.set(String(o.id), o);
  }
  return [out, idx];
}

export function statuses(closureDate: D, c: L.CellMap | null = null): [al.ObligationStatus[], Map<string, Row>, L.CellMap] {
  const cc = c ?? L.cells();
  const [obs, idx] = engineObligations();
  return [al.fundObligations(closureDate, obs, L.envelopeBalances(cc)), idx, cc];
}

export function addManualObligation(o: { name: string; envelope_code: string; due: D; amount: number; funding_start?: D | null; priority?: number; kind?: string }): Row {
  const env = L.envByCode(o.envelope_code)!;
  const n = db.rows("expense_obligations").length;
  const ob = db.insert("expense_obligations", { source_key: `manual:${n + 1}:${o.due}:${o.name.slice(0, 30)}`, kind: o.kind ?? "spesa", name: o.name,
    envelope_id: env.id, due_date: o.due, funding_start: o.funding_start || minD(o.due, today()), estimated_amount: o.amount,
    priority: o.priority ?? 5, reliability: "confermato" });
  L.audit("create", "obligation", ob.id, { importo: o.amount });
  return ob;
}

export function envelopeView(closureDate: D) {
  const [sts, idx, c] = statuses(closureDate);
  const bal = L.envelopeBalances(c);
  const byEnv = new Map<string, al.ObligationStatus[]>();
  for (const s of sts) {
    if (!byEnv.has(s.obligation.envelope)) byEnv.set(s.obligation.envelope, []);
    byEnv.get(s.obligation.envelope)!.push(s);
  }
  const out = [];
  for (const e of sortBy(db.rows("savings_containers"), (e) => [e.sort, e.id])) {
    if (!e.active && !bal[e.code]) continue;
    const items = sortBy(byEnv.get(e.code) ?? [], (s) => s.obligation.due);
    const nxt = items[0];
    const byAccount: Record<string, number> = {};
    for (const [k, v] of c) { const [a, en] = k.split("|"); if (en === e.code && v) byAccount[a] = v; }
    out.push({
      code: e.code, name: e.name, kind: e.kind, icon: e.icon, balance: bal[e.code] ?? 0, by_account: byAccount,
      next_due: nxt ? nxt.obligation.due : null, next_amount: nxt ? al.openAmount(nxt.obligation) : null,
      next_name: nxt ? nxt.obligation.name : null, next_funded: nxt ? nxt.funded : null,
      weekly_quota: items.reduce((a, s) => a + s.weeklyQuota, 0),
      obligations: items.map((s) => ({
        id: Number(s.obligation.id), name: s.obligation.name, due: s.obligation.due, amount: s.obligation.amount, paid: s.obligation.paid,
        funded: s.funded, residual: s.residual, weekly_quota: s.weeklyQuota, risk: s.risk,
        reliability: idx.get(s.obligation.id)!.reliability, date_confirmed: idx.get(s.obligation.id)!.date_confirmed,
      })),
    });
  }
  return out;
}
