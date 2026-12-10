/** Chiusura settimanale e piano dei trasferimenti (port di services/closure.py). */
import { db, today as clockToday, nowRome, DomainError } from "../ctx";
import type { Row } from "../store";
import * as al from "../engine/allocation";
import { shortfallAdvance } from "../engine/forecast";
import { fmtEur, floorDiv, mulBp } from "../engine/money";
import { applyPartial, planTransfers, type EnvelopeTarget } from "../engine/transfers";
import { addDays, weekday, year, mk, minD, isoWeek, fmtIt, type D } from "../engine/dates";
import { sortBy } from "../engine/cmp";
import * as fiscal from "./fiscal";
import * as L from "./ledger";
import * as OB from "./obligations";
import { getSetting } from "./catalog";
import * as PY from "./payments";

export function closureWeekFor(t: D): D {
  const ws = addDays(t, -weekday(t));
  if (weekday(t) <= 2) {
    const prev = db.by("weekly_closures", "week_start", addDays(ws, -7));
    if (!prev || prev.status !== "chiusa") return addDays(ws, -7);
  }
  return ws;
}

export function getOrCreate(weekStart: D): Row {
  if (weekday(weekStart) !== 0) throw new DomainError("la settimana deve iniziare di lunedì");
  return db.by("weekly_closures", "week_start", weekStart) ?? db.insert("weekly_closures", { week_start: weekStart, week_end: addDays(weekStart, 6) });
}

export function distributionRule(when: D): al.DistributionRule {
  const rows = sortBy(db.filter("distribution_rules", (r) => r.valid_from <= when), (r) => r.valid_from, true);
  if (!rows.length) return al.defaultRule();
  return { casaBp: rows[0].casa_bp, risparmiBp: rows[0].risparmi_bp, liberoBp: rows[0].libero_bp };
}

const preferences = (): Record<string, string[]> =>
  Object.fromEntries(db.rows("savings_containers").map((e) => [e.code, [...(e.accepted_accounts || [])]]));

export function reserveBp(y: number): number {
  const t = clockToday();
  const d = fiscal.buildData(y < year(t) ? mk(y, 12, 31) : t);
  const tp = d.tparams.get(y), pp = d.pparams.get(y);
  if (!tp || !pp) return 0;
  const sogg = mulBp(tp.coefficientBp, pp.soggRateBp);
  return sogg + mulBp(tp.coefficientBp - sogg, tp.rateBp);
}

const envNames = (): Record<string, string> => Object.fromEntries(db.rows("savings_containers").map((e) => [e.code, e.name]));

export type Preview = Record<string, any> & { _result: al.AllocationResult; _pool: Record<string, number> };

export function preview(closure: Row, extraAdvance: [string, number][] | null = null): Preview {
  const d = closure.week_end;
  const t = clockToday();
  OB.regenerate(t);
  const cells = L.cells();
  const [sts] = OB.statuses(d, cells);
  const envBal = L.envelopeBalances(cells);
  const targets = fiscal.accrualTargets(year(d) === year(t) ? minD(t, d) : d);
  const reqs = al.buildRequirements(sts, targets, envBal);
  const pool: Record<string, number> = {};
  for (const [k, v] of cells) { const [a, e] = k.split("|"); if (e === L.DA_DISTRIBUIRE) pool[a] = v; }
  const available = Object.values(pool).reduce((a, b) => a + b, 0);
  let adv: [string, number, string][] | null = null;
  if (getSetting("forecast_advance_enabled")) adv = forecastAdvance(sts, d);
  if (extraAdvance && extraAdvance.length) adv = [...(adv ?? []), ...extraAdvance.map(([e, a]) => [e, a, "anticipo scelto da te"] as [string, number, string])];
  const rule = distributionRule(d);
  const res = al.allocate(available, reqs, rule, adv, Number(getSetting("advance_cap_bp") || 5000));
  const weekReceipts = weekReceiptsOf(closure);
  const prev = sortBy(db.filter("weekly_closures", (w) => w.week_start < closure.week_start && w.status === "chiusa"), (w) => w.week_start, true)[0];
  const names = envNames();
  const byEnv: Record<string, number> = {};
  for (const l of res.lines) byEnv[l.envelope] = (byEnv[l.envelope] ?? 0) + l.amount;
  let reserve = 0;
  for (const [k, v] of cells) if (k.split("|")[1] === L.RISERVA && v > 0) reserve += v;
  return {
    week_start: closure.week_start, week_end: d, available: res.available, week_receipts: weekReceipts,
    pool_negative: Math.min(0, available), required_total: res.requiredTotal, professional: res.allocatedProfessional,
    uncovered: res.uncovered, net: res.netDistributable, casa: res.casa, risparmi: res.risparmi, libero: res.libero,
    rule: { casa_bp: rule.casaBp, risparmi_bp: rule.risparmiBp, libero_bp: rule.liberoBp },
    advance: res.advance, advance_reason: res.advanceReason,
    by_envelope: Object.entries(byEnv).map(([k, v]) => ({ code: k, name: names[k] ?? k, amount: v })),
    lines: res.lines.map((l) => ({ envelope: l.envelope, name: names[l.envelope] ?? l.envelope, amount: l.amount, required: l.required,
      priority: l.priority, label: l.label, obligation_id: l.obligationId ? Number(l.obligationId) : null })),
    uncovered_items: res.uncoveredItems.map((r) => ({ envelope: r.envelope, name: names[r.envelope] ?? r.envelope, amount: r.amount,
      label: r.label, due: r.due ?? null, priority: r.priority })),
    explanation: explain(res, prev, weekReceipts),
    reserve,
    reserve_cover: reservePlan(closure, cells).reduce((a, x) => a + x[2], 0),
    _result: res, _pool: pool,
  };
}

function weekReceiptsOf(closure: Row): number {
  return db.filter("receipts", (r) => r.date >= closure.week_start && r.date <= closure.week_end && !r.voided).reduce((a, r) => a + r.amount, 0);
}

function forecastAdvance(sts: al.ObligationStatus[], d: D): [string, number, string][] | null {
  const horizon = addDays(d, 56), next = addDays(d, 7);
  const due: [string, D, number, string][] = sts.filter((s) => next < s.obligation.due && s.obligation.due <= horizon &&
    s.residual - s.weeklyQuota > 0 && s.obligation.kind !== al.KIND_COMMISSION)
    .map((s) => [s.obligation.envelope, s.obligation.due, s.residual - s.weeklyQuota, s.obligation.name]);
  if (!due.length) return null;
  const openSum = db.filter("service_sessions", (s) => !s.cancelled && s.collected < s.total).reduce((a, s) => a + s.total - s.collected, 0);
  let expected = floorDiv(openSum * 9, 10);
  const from = addDays(d, -56);
  const recent = db.filter("receipts", (r) => r.date > from && r.date <= d && !r.voided).reduce((a, r) => a + r.amount, 0);
  expected += floorDiv(recent * 8, 10);
  const adv = shortfallAdvance(due, expected, reserveBp(year(d)) + 1500);
  return adv.length ? adv : null;
}

function explain(res: al.AllocationResult, prev: Row | undefined, weekReceipts: number): string[] {
  const msgs: string[] = [];
  if (res.available <= 0 && weekReceipts > 0)
    msgs.push(`Gli incassi della settimana (${fmtEur(weekReceipts)}) sono serviti a pagare spese che non avevano ancora un accantonamento sufficiente.`);
  else if (res.available <= 0) msgs.push("Questa settimana non ci sono incassi da distribuire.");
  if (res.uncovered)
    msgs.push(`Gli incassi non bastano a coprire tutti gli accantonamenti: mancano ${fmtEur(res.uncovered)}. ` +
      "Per questo non c'è nulla da distribuire a casa, risparmi e spese libere; il fabbisogno verrà ripartito sulle prossime settimane.");
  if (res.advance) msgs.push(`Accantono ${fmtEur(res.advance)} in anticipo: ${res.advanceReason}.`);
  if (prev && prev.summary && Object.keys(prev.summary).length) {
    const pn = prev.summary.net ?? 0;
    if (res.netDistributable && pn && Math.abs(res.netDistributable - pn) * 100 > 30 * Math.max(pn, 1)) {
      const more = res.netDistributable > pn;
      const [word, why] = more ? ["più", "hai incassato di più"] : ["meno", "ci sono più accantonamenti o meno incassi"];
      msgs.push(`Il netto da distribuire è ${word} alto della settimana scorsa (${fmtEur(pn)}): ${why}.`);
    }
  }
  if (!msgs.length && res.netDistributable) msgs.push("Tutte le quote della settimana sono coperte.");
  return msgs;
}

export function close(closure: Row, extraAdvance: [string, number][] | null = null): Record<string, any> {
  if (closure.status === "chiusa") return closure.summary;
  const p = preview(closure, extraAdvance);
  const res = p._result;
  let pairs: [string, number][] = res.lines.map((l) => [l.envelope, l.amount]);
  pairs.push([L.CASA, res.casa], [L.RISPARMI, res.risparmi], [L.LIBERO, res.libero]);
  pairs = pairs.filter(([, a]) => a > 0);
  let assigned: [string, string, number][];
  try { assigned = al.assignCells(p._pool, pairs, preferences()); }
  catch (e) { if (e instanceof al.ValueError) throw new DomainError(e.message); throw e; }
  const lines: L.Line[] = [];
  for (const [acct, env, amt] of assigned) lines.push([acct, L.DA_DISTRIBUIRE, -amt], [acct, env, amt]);
  const version = closure.version + 1;
  const tx = lines.length ? L.post(closure.week_end, "allocazione", `Chiusura settimana ${fmtIt(closure.week_start)}`, lines,
    { closure_id: closure.id, idem: `closure:${closure.id}:v${version}` }) : null;
  for (const l of res.lines) {
    db.insert("container_allocations", { closure_id: closure.id, version, envelope_id: L.envByCode(l.envelope)!.id,
      obligation_id: l.obligationId ? Number(l.obligationId) : null, priority: l.priority, required: l.required, allocated: l.amount,
      label: l.label.slice(0, 160) });
  }
  const summary = Object.fromEntries(Object.entries(p).filter(([k]) => !k.startsWith("_")));
  closure.summary = summary;
  closure.version = version;
  closure.status = "chiusa";
  closure.closed_at = nowRome();
  closure.allocation_tx_id = tx ? tx.id : null;
  L.audit("close", "weekly_closure", closure.id, { versione: version, netto: res.netDistributable, scoperto: res.uncovered });
  return summary;
}

export function reopen(closure: Row, reason: string) {
  if (closure.status !== "chiusa") throw new DomainError("la settimana non è chiusa");
  if (db.find("weekly_closures", (w) => w.week_start > closure.week_start && w.status === "chiusa")) throw new DomainError("riapri prima le settimane successive");
  if (closure.allocation_tx_id) L.reverse(closure.allocation_tx_id, clockToday(), `Riapertura settimana: ${reason}`, `reopen:${closure.id}:v${closure.version}`);
  for (const a of db.filter("container_allocations", (a) => a.closure_id === closure.id && a.version === closure.version)) a.active = false;
  closure.status = "riaperta";
  closure.allocation_tx_id = null;
  L.audit("reopen", "weekly_closure", closure.id, { versione: closure.version, motivo: reason });
}

function targets(t: D): Record<string, EnvelopeTarget> {
  const paid = OB.paidByObligation();
  const soon = addDays(t, 7);
  const cash: Record<string, number> = {};
  for (const o of db.filter("expense_obligations", (o) => !o.cancelled && o.due_date <= soon)) {
    const e = db.get("savings_containers", o.envelope_id)!;
    if (e.cash_for_payments) cash[e.code] = (cash[e.code] ?? 0) + Math.max(0, OB.obAmount(o) - (paid.get(o.id) ?? 0));
  }
  const out: Record<string, EnvelopeTarget> = {};
  for (const e of db.rows("savings_containers")) {
    if (e.code === L.DA_DISTRIBUIRE) out[e.code] = { accepted: [], stay: true };
    else out[e.code] = { accepted: [...(e.accepted_accounts || [])], cashAccount: e.cash_for_payments ? "CONTANTI" : null, cashNeeded: cash[e.code] ?? 0 };
  }
  return out;
}

export type PlanItem = { key: string; from: string; to: string; from_name: string; to_name: string; amount: number; verb: string; text: string;
  breakdown: Record<string, number>; reason: string; causale: string; status: string };

export function transferPlan(t: D | null = null): PlanItem[] {
  const td = t || clockToday();
  const cells = L.cells();
  const accs = sortBy(db.rows("bank_accounts"), (a) => [a.sort, a.id]);
  const accounts = new Map(accs.map((a) => [a.code as string, a]));
  const order = accs.filter((a) => a.kind !== "external").map((a) => a.code as string);
  const plan = planTransfers(cells, targets(td), order, Number(getSetting("min_transfer_cents") || 0));
  const names = envNames();
  const week = isoWeek(td);
  return plan.map((tr) => {
    const fa = accounts.get(tr.fromAccount)!, ta = accounts.get(tr.toAccount)!;
    let verb: string, text: string;
    if (ta.kind === "cash") { verb = "Preleva"; text = `Preleva ${fmtEur(tr.amount)} da ${fa.name}`; }
    else if (fa.kind === "cash") { verb = "Versa"; text = `Versa ${fmtEur(tr.amount)} in contanti su ${ta.name}`; }
    else if (ta.parent_id === fa.id) { verb = "Sposta"; text = `Sposta ${fmtEur(tr.amount)} nel ${ta.name}`; }
    else { verb = "Trasferisci"; text = `Trasferisci ${fmtEur(tr.amount)} da ${fa.name} a ${ta.name}`; }
    const nm = (e: string) => {
      if (e === L.LIBERO && ta.kind !== "personal" && ta.kind !== "cash") return "spese pagate con la tua disponibilità";
      if (e === L.DA_DISTRIBUIRE) return "incassi da distribuire";
      return names[e] ?? e;
    };
    const parts = sortBy(Object.entries(tr.breakdown), ([, v]) => -v).filter(([, v]) => v > 0).map(([e, v]) => `${nm(e)} ${fmtEur(v)}`);
    return { key: `${tr.fromAccount}>${tr.toAccount}`, from: tr.fromAccount, to: tr.toAccount, from_name: fa.name, to_name: ta.name,
      amount: tr.amount, verb, text, breakdown: tr.breakdown, reason: "Per: " + parts.join(", "), causale: causale(ta, week), status: "da_effettuare" };
  });
}

function causale(to: Row, week: [number, number]): string {
  if (to.kind === "family") return `Contributo casa sett. ${week[1]}/${week[0]}`;
  if (to.kind === "savings") return `Risparmi sett. ${week[1]}/${week[0]}`;
  if (to.kind === "cash") return "Prelievo contanti";
  return `Accantonamento sett. ${week[1]}/${week[0]}`;
}

export function confirmTransfer(o: { from_code: string; to_code: string; amount?: number | null; when?: D | null; idem?: string | null; closure_id?: number | null }): Row {
  if (o.idem) { const ex = db.by("bank_transfers", "idempotency_key", o.idem); if (ex) return ex; }
  const when = o.when || clockToday();
  const p = transferPlan(when).find((x) => x.key === `${o.from_code}>${o.to_code}`);
  if (!p) throw new DomainError("questo trasferimento non è più necessario");
  const amt = o.amount == null ? p.amount : o.amount;
  if (amt <= 0 || amt > p.amount) throw new DomainError("importo non valido");
  const envOrder = sortBy(db.rows("savings_containers"), (e) => [e.sort, e.id]).map((e) => e.code as string);
  const bd = applyPartial({ fromAccount: o.from_code, toAccount: o.to_code, amount: p.amount, breakdown: p.breakdown }, amt, envOrder);
  const lines: L.Line[] = [];
  for (const [env, v] of Object.entries(bd)) lines.push([o.from_code, env, -v], [o.to_code, env, v]);
  const bt = db.insert("bank_transfers", { date: when, from_account_id: L.accByCode(o.from_code)!.id, to_account_id: L.accByCode(o.to_code)!.id,
    amount: amt, planned_amount: p.amount, breakdown: bd, reason: p.reason.slice(0, 300), causale: p.causale, status: "effettuato",
    closure_id: o.closure_id ?? null, idempotency_key: o.idem ?? null });
  const tx = L.post(when, "trasferimento", p.text.slice(0, 200), lines, { ref_type: "bank_transfer", ref_id: bt.id, idem: `transfer:${bt.id}` });
  bt.ledger_tx_id = tx.id;
  L.audit("confirm", "bank_transfer", bt.id, { importo: amt, da: o.from_code, a: o.to_code });
  return bt;
}

export function cancelTransfer(bt: Row, reason: string) {
  if (bt.status === "annullato") return;
  if (bt.ledger_tx_id) L.reverse(bt.ledger_tx_id, clockToday(), `Annullato trasferimento: ${reason}`);
  bt.status = "annullato";
  L.audit("cancel", "bank_transfer", bt.id, { motivo: reason });
}

export const RESERVE_HORIZON_DAYS = 92;

export function reservePlan(closure: Row, cells: L.CellMap | null = null): [string, string, number, string][] {
  const c = cells ?? L.cells();
  const [sts] = OB.statuses(closure.week_end, c);
  const pool = new Map<string, number>();
  for (const [k, v] of c) { const [a, e] = k.split("|"); if (e === L.RISERVA && v > 0) pool.set(a, v); }
  const horizon = addDays(closure.week_end, RESERVE_HORIZON_DAYS);
  const out: [string, string, number, string][] = [];
  for (const st of sortBy(sts, (x) => [x.obligation.due, x.obligation.rank])) {
    const o = st.obligation;
    if (st.residual <= 0 || o.due > horizon || o.kind === "commissione") continue;
    let need = st.residual;
    for (const acct of sortBy([...pool.keys()], (a) => -(pool.get(a) ?? 0))) {
      const take = Math.min(need, pool.get(acct)!);
      if (take <= 0) continue;
      out.push([acct, o.envelope, take, o.name]);
      pool.set(acct, pool.get(acct)! - take);
      need -= take;
      if (!need) break;
    }
  }
  return out;
}

export function useReserve(closure: Row): number {
  if (closure.status === "chiusa") throw new DomainError("settimana già chiusa");
  OB.regenerate(clockToday());
  let moved = 0;
  for (const [acct, env, amount, name] of reservePlan(closure)) {
    PY.reassign({ when: clockToday(), account_code: acct, from_env: L.RISERVA, to_env: env, amount, reason: `copertura ${name} con fondi non assegnati` });
    moved += amount;
  }
  return moved;
}
