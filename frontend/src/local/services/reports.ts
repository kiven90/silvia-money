/** Home, indicatori, assistente, previsioni, riconciliazione (port di services/reports.py). */
import { db, today as clockToday } from "../ctx";
import type { Row } from "../store";
import * as fc from "../engine/forecast";
import { MESI, addDays, addMonths, fmtIt, weekStart, weekday, year, month, mk, diffDays, type D } from "../engine/dates";
import { divRound, floorDiv, fmtEur, mulBp } from "../engine/money";
import { openAmount } from "../engine/allocation";
import { reconcile } from "../engine/reconciliation";
import { computePrice } from "../engine/pricing";
import { sortBy } from "../engine/cmp";
import * as CL from "./closure";
import * as fiscal from "./fiscal";
import * as L from "./ledger";
import * as OB from "./obligations";
import { appStart, getSetting } from "./catalog";
import { integrRate, invoiceLine } from "./sessions";

export const SAVINGS_MILESTONES = [50000, 100000, 250000, 500000, 1000000, 2000000, 5000000];
const sessionsBetween = (a: D, b: D) => db.filter("service_sessions", (s) => s.date >= a && s.date <= b && !s.cancelled);
const receiptsBetween = (a: D, b: D) => db.filter("receipts", (r) => r.date >= a && r.date <= b && !r.voided);
const openSessions = () => db.filter("service_sessions", (s) => !s.cancelled && s.collected < s.total);
const sumBy = <T,>(xs: T[], f: (x: T) => number) => xs.reduce((a, x) => a + f(x), 0);
const PERSONAL = [L.LIBERO, L.CASA, L.RISPARMI];

export function home() {
  const t = clockToday();
  OB.regenerate(t);
  const cells = L.cells();
  const env = L.envelopeBalances(cells);
  const ws = weekStart(t), we = addDays(ws, 6);
  const weekRec = sumBy(receiptsBetween(ws, we), (r) => r.amount);
  const weekEarned = sumBy(sessionsBetween(ws, we), (s) => s.total);
  const openS = openSessions();
  const receivable = sumBy(openS.filter((s) => s.date <= t), (s) => s.total - s.collected);
  const overdue = openS.filter((s) => s.expected_collection && s.expected_collection < t);
  const [sts] = OB.statuses(we, cells);
  const lim = addDays(t, -60);
  const upcoming = [...sts.filter((s) => s.obligation.due >= lim)].sort((a, b) => (a.obligation.due < b.obligation.due ? -1 : a.obligation.due > b.obligation.due ? 1 : 0)).slice(0, 6);
  const plan = CL.transferPlan(t);
  const cw = CL.closureWeekFor(t);
  const cur = db.by("weekly_closures", "week_start", cw);
  const ms = mk(year(t), month(t), 1);
  const monthRec = sumBy(receiptsBetween(ms, t), (r) => r.amount);
  const monthEarned = sumBy(sessionsBetween(ms, addDays(addMonths(ms, 1, 1), -1)), (s) => s.total);
  const monthPaid = sumBy(db.filter("expense_payments", (p) => p.date >= ms && p.date <= t && !p.voided && p.kind !== "personale"), (p) => p.amount);
  const monthNet = sumBy(db.filter("weekly_closures", (c) => c.week_end >= ms && c.status === "chiusa"), (c) => (c.summary || {}).net ?? 0);
  const professionalTotal = sumBy(Object.entries(env).filter(([k]) => ![...PERSONAL, L.DA_DISTRIBUIRE].includes(k)), ([, v]) => v);
  return {
    today: t, libero: env[L.LIBERO] ?? 0, da_distribuire: env[L.DA_DISTRIBUIRE] ?? 0, risparmi: env[L.RISPARMI] ?? 0, accantonato: professionalTotal,
    week: { start: ws, end: we, received: weekRec, earned: weekEarned },
    receivable, overdue_total: sumBy(overdue, (s) => s.total - s.collected), overdue_count: overdue.length,
    upcoming: upcoming.map((s) => ({ id: Number(s.obligation.id), name: s.obligation.name, due: s.obligation.due, amount: openAmount(s.obligation),
      funded: s.funded, residual: s.residual, risk: s.risk, envelope: s.obligation.envelope })),
    transfers: plan,
    closure: { week_start: cw, week_end: addDays(cw, 6), status: cur ? cur.status : "aperta" },
    month: { label: `${MESI[month(t) - 1]} ${year(t)}`, received: monthRec, earned: monthEarned, paid: monthPaid, net: monthNet },
    messages: assistant(t, env, sts, plan, openS),
    onboarding_completed: !!(getSetting("onboarding") || {}).completed,
    alerts: fiscal.fiscalOverview(t).alerts,
  };
}

function assistant(t: D, env: Record<string, number>, sts: ReturnType<typeof OB.statuses>[0], plan: CL.PlanItem[], openS: Row[]) {
  const msgs: { tone: string; text: string }[] = [];
  if (weekday(t) === 6) {
    const cur = db.by("weekly_closures", "week_start", weekStart(t));
    if (!cur || cur.status !== "chiusa") msgs.push({ tone: "info", text: "È domenica: bastano pochi minuti per chiudere la settimana." });
  }
  const lastWs = addDays(weekStart(t), -7), lastWe = addDays(lastWs, 6);
  const lastDue = sumBy(openS.filter((s) => lastWs <= s.date && s.date <= lastWe), (s) => s.total - s.collected);
  if (lastDue) msgs.push({ tone: "info", text: `Hai ancora ${fmtEur(lastDue)} da ricevere per le prestazioni della scorsa settimana.` });
  const lateLim = addDays(t, -7);
  const late = openS.filter((s) => s.expected_collection && s.expected_collection < lateLim);
  if (late.length) msgs.push({ tone: "warn", text: `${late.length} pagamenti risultano in ritardo di oltre una settimana (${fmtEur(sumBy(late, (s) => s.total - s.collected))}).` });
  const ym = t.slice(0, 7);
  for (const st of db.filter("service_types", (x) => x.billing_mode === "monthly" && x.active)) {
    const pend = openS.filter((s) => s.service_type_id === st.id && !invoiceLine(s) && s.date.slice(0, 7) < ym);
    if (pend.length) {
      const m = pend[0].date;
      msgs.push({ tone: "info", text: `Ricorda la fattura ${st.name} di ${MESI[month(m) - 1]}: ${pend.length} sedute, ${fmtEur(sumBy(pend, (s) => s.total))}, entro il ${st.invoice_day}.` });
    }
  }
  const wk = addDays(t, 7);
  const comm = sts.filter((s) => s.obligation.kind === "commissione" && s.obligation.due <= wk);
  if (comm.length) {
    const tot = sumBy(comm, (s) => openAmount(s.obligation));
    const minDue = comm.map((s) => s.obligation.due).reduce((a, b) => (b < a ? b : a));
    msgs.push({ tone: "info", text: `Devi consegnare ${fmtEur(tot)} al centro entro il ${fmtIt(minDue)}.` });
  }
  const h120 = addDays(t, 120);
  const prof = sts.filter((s) => s.residual > 0 && s.obligation.kind !== "commissione" && s.obligation.due <= h120);
  if (prof.length) {
    const s = prof.reduce((a, b) => (b.obligation.due < a.obligation.due ? b : a));
    msgs.push({ tone: s.risk === "rischio" || s.risk === "scaduta" ? "warn" : "info",
      text: `Ti mancano ${fmtEur(s.residual)} per completare l'accantonamento di «${s.obligation.name}» (scadenza ${fmtIt(s.obligation.due)}).` });
  } else if (sts.length) msgs.push({ tone: "ok", text: "Le prossime scadenze sono coperte." });
  const sella = sumBy(plan.filter((x) => x.to === "SELLA"), (x) => x.amount);
  if (sella) msgs.push({ tone: "info", text: `Questa settimana devi trasferire ${fmtEur(sella)} su Banca Sella.` });
  const closed = db.filter("weekly_closures", (w) => w.status === "chiusa").sort((a, b) => (a.week_start < b.week_start ? 1 : -1));
  if (closed[0] && (closed[0].summary || {}).uncovered)
    msgs.push({ tone: "warn", text: "L'ultima settimana gli incassi non sono stati sufficienti a coprire tutti gli accantonamenti programmati." });
  const risp = env[L.RISPARMI] ?? 0;
  const reached = SAVINGS_MILESTONES.filter((m) => risp >= m);
  if (reached.length) msgs.push({ tone: "ok", text: `Hai raggiunto ${fmtEur(reached[reached.length - 1])} di risparmi personali.` });
  const unconf = db.filter("recurring_expenses", (r) => r.active && !r.date_confirmed);
  if (unconf.length) msgs.push({ tone: "info", text: `Conferma le date di pagamento di ${unconf.length} spese (per ora uso date prudenziali).` });
  return msgs;
}

export function kpis(y: number) {
  const t = clockToday();
  const a = mk(y, 1, 1), b = mk(y, 12, 31);
  const sessions = sessionsBetween(a, b);
  const receipts = receiptsBetween(a, b);
  const recIds = new Set(receipts.map((r) => r.id));
  const allocs = db.filter("receipt_allocations", (x) => recIds.has(x.receipt_id));
  const byType: Record<string, number> = {}, byStudio: Record<string, number> = {};
  for (const s of sessions) {
    const tn = db.get("service_types", s.service_type_id)?.name ?? "?";
    const sn = db.get("studios", s.studio_id)?.name ?? "Senza studio";
    byType[tn] = (byType[tn] ?? 0) + s.total;
    byStudio[sn] = (byStudio[sn] ?? 0) + s.total;
  }
  let delays = 0, weights = 0;
  for (const x of allocs) {
    if (x.amount > 0) {
      const d = diffDays(db.get("receipts", x.receipt_id)!.date, db.get("service_sessions", x.session_id)!.date);
      delays += d * x.amount; weights += x.amount;
    }
  }
  const payments = db.filter("expense_payments", (p) => p.date >= a && p.date <= b && !p.voided);
  const paidByKind: Record<string, number> = {};
  for (const p of payments) {
    const items = db.filter("expense_payment_items", (i) => i.payment_id === p.id);
    for (const it of items) { const k = db.get("expense_obligations", it.obligation_id)!.kind; paidByKind[k] = (paidByKind[k] ?? 0) + it.amount; }
    if (!items.length) paidByKind[p.kind] = (paidByKind[p.kind] ?? 0) + p.amount;
  }
  const obligations = db.filter("expense_obligations", (o) => o.due_date >= a && o.due_date <= b && !o.cancelled);
  let accruedExp = sumBy(obligations.filter((o) => o.kind === "spesa"), OB.obAmount);
  const inYear = a <= t && t < b;
  const span = diffDays(b, a) + 1, elapsed = diffDays(t, a) + 1;
  if (inYear) accruedExp = divRound(accruedExp * elapsed, span);
  const commissions = sumBy(allocs, (x) => x.commission);
  const ov = fiscal.fiscalOverview(t);
  const yrow = ov.years.find((r) => r.year === y);
  const taxEst = yrow ? yrow.tax_effective : 0;
  let penEst = yrow && yrow.pension ? yrow.pension.soggettivo + yrow.pension.maternita : 0;
  if (inYear && yrow && yrow.pension) {
    const pp = yrow.pension;
    const fixed = Math.max(0, pp.soggettivo - pp.sogg_pct) + pp.maternita;
    penEst = pp.sogg_pct + divRound(fixed * elapsed, span);
  }
  const earnedProf = sumBy(sessions, (s) => s.professional);
  const closures = db.filter("weekly_closures", (c) => c.week_end >= a && c.week_end <= b && c.status === "chiusa");
  const net: Record<string, number> = {};
  for (const k of ["net", "casa", "risparmi", "libero"]) net[k] = sumBy(closures, (c) => (c.summary || {})[k] ?? 0);
  const toFamily = sumBy(db.filter("bank_transfers", (x) => x.date >= a && x.date <= b && x.status !== "annullato" &&
    db.get("bank_accounts", x.to_account_id)!.kind === "family"), (x) => x.amount);
  const openS = openSessions();
  const env = L.envelopeBalances(L.cells());
  const months = [];
  for (let m = 1; m <= 12; m++) {
    const ms = mk(y, m, 1), me = addDays(addMonths(ms, 1, 1), -1);
    months.push({ month: m, label: MESI[m - 1].slice(0, 3),
      earned: sumBy(sessions.filter((s) => ms <= s.date && s.date <= me), (s) => s.total),
      received: sumBy(receipts.filter((r) => ms <= r.date && r.date <= me), (r) => r.amount),
      paid: sumBy(payments.filter((p) => ms <= p.date && p.date <= me && p.kind !== "personale"), (p) => p.amount),
      net: sumBy(closures.filter((c) => ms <= c.week_end && c.week_end <= me), (c) => (c.summary || {}).net ?? 0) });
  }
  const [sts] = OB.statuses(t);
  const h90 = addDays(t, 90);
  const soon = sts.filter((s) => s.obligation.due <= h90);
  const coverOpen = sumBy(soon, (s) => openAmount(s.obligation)), coverFunded = sumBy(soon, (s) => s.funded);
  const receivedTotal = sumBy(receipts, (r) => r.amount);
  return {
    year: y, earned: sumBy(sessions, (s) => s.total), earned_professional: earnedProf,
    received: receivedTotal, received_professional: sumBy(allocs, (x) => x.professional),
    received_integrativo: sumBy(allocs, (x) => x.integrativo), received_bollo: sumBy(allocs, (x) => x.bollo),
    integr_due: sumBy(allocs, (x) => x.integr_due),
    receivable_open: sumBy(openS, (s) => s.total - s.collected),
    receivable_overdue: sumBy(openS.filter((s) => s.expected_collection && s.expected_collection < t), (s) => s.total - s.collected),
    avg_delay_days: weights ? Math.round((delays / weights) * 10) / 10 : null,
    by_type: byType, by_studio: byStudio,
    paid: paidByKind, paid_total: sumBy(payments.filter((p) => p.kind !== "personale"), (p) => p.amount),
    personal_spent: sumBy(payments.filter((p) => p.kind === "personale"), (p) => p.amount),
    accrued_expenses: accruedExp, commissions, tax_estimated: taxEst, pension_estimated: penEst,
    economic_result: earnedProf - commissions - accruedExp - taxEst - penEst,
    cash_flow: receivedTotal - sumBy(payments, (p) => p.amount),
    distributed: net, to_family: toFamily, libero: env[L.LIBERO] ?? 0, risparmi: env[L.RISPARMI] ?? 0,
    coverage_bp: coverOpen ? floorDiv(coverFunded * 10000, coverOpen) : 10000,
    months,
  };
}

function sources(): fc.IncomeSource[] {
  const t = clockToday();
  const out: fc.IncomeSource[] = [];
  const bp = integrRate(year(t));
  for (const p of db.filter("patients", (p) => !p.archived)) {
    const st = db.get("service_types", p.service_type_id)!;
    const rate = p.custom_rate != null ? p.custom_rate : st.rate;
    const price = computePrice(rate, p.enpap_mode || st.enpap_mode, bp, st.bollo);
    const comm = mulBp(st.commission_base === "total" ? price.total : price.professional, st.commission_bp);
    out.push({ key: `p${p.id}`, weeklySessionsX100: fc.FREQ_PER_100_WEEKS[p.frequency] ?? 100, total: price.total, professional: price.professional,
      integrativo: price.integrativo, commission: comm, delayDays: st.collection_days, monthlyBilling: st.billing_mode === "monthly", invoiceDay: st.invoice_day });
  }
  if (!out.length) {
    const avg = floorDiv(sumBy(receiptsBetween(addDays(t, -84), t), (r) => r.amount), 12);
    if (avg > 0) {
      const prof = floorDiv(avg * 100, 104);
      out.push(fc.incomeSource({ key: "storico", weeklySessionsX100: 100, total: avg, professional: prof, integrativo: avg - prof, commission: 0 }));
    }
  }
  return out;
}

const camel = (k: string) => k.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
function withOverrides(sc: fc.Scenario, kw: Record<string, unknown>): fc.Scenario {
  const out: Record<string, unknown> = { ...sc };
  for (const [k, v] of Object.entries(kw)) { const ck = camel(k); if (ck in sc) out[ck] = v; }
  return out as fc.Scenario;
}

export function forecast(months = 12, overrides: Record<string, unknown> | null = null) {
  const t = clockToday();
  OB.regenerate(t);
  const [sts, idx, cells] = OB.statuses(t);
  const env = L.envelopeBalances(cells);
  const profFunds = sumBy(Object.entries(env).filter(([k]) => !PERSONAL.includes(k)), ([, v]) => v);
  const outflows: fc.ScheduledOutflow[] = sts.map((s) => ({ key: idx.get(s.obligation.id)!.source_key, due: s.obligation.due,
    amount: openAmount(s.obligation), envelope: s.obligation.envelope, label: s.obligation.name }));
  const recv: fc.Receivable[] = openSessions().filter((s) => s.date <= t).map((s) => ({ expected: s.expected_collection || t,
    amount: s.total - s.collected, commission: s.commission_bp ? mulBp(s.total, s.commission_bp) : 0 }));
  const srcs = sources();
  const rbp = CL.reserveBp(year(t));
  const rows = new Map(db.rows("forecast_scenarios").map((r) => [r.key as string, r.params as Record<string, unknown>]));
  const results: Record<string, unknown> = {};
  for (let sc of fc.defaultScenarios(t, months)) {
    const params = { ...(rows.get(sc.key) ?? {}) };
    delete params.holiday_weeks;
    sc = withOverrides(sc, params);
    if (overrides) sc = withOverrides(sc, overrides);
    const r = fc.runForecast(t, months, srcs, recv, outflows, profFunds, sc, rbp);
    results[sc.key] = {
      first_shortfall: r.firstShortfall, total_personal: r.totalPersonal, total_receipts: r.totalReceipts,
      months: r.months.map((m) => ({ month: m.month, label: `${MESI[month(m.month) - 1].slice(0, 3)} ${year(m.month) % 100}`, receipts: m.receipts,
        outflows: m.outflows + m.commissions, reserve: m.taxReserve, personal: m.personal, buffer: m.bufferEnd, shortfall: m.shortfall,
        sessions: floorDiv(m.sessionsX100, 100) })),
    };
  }
  const rule = CL.distributionRule(t);
  return { months, scenarios: results as Record<string, any>, reserve_bp: rbp,
    rule: { casa_bp: rule.casaBp, risparmi_bp: rule.risparmiBp, libero_bp: rule.liberoBp }, sources: srcs.length };
}

export function simulate(months: number, sim: Record<string, any>) {
  const t = clockToday();
  const ov: Record<string, unknown> = {};
  if (sim.rate_increase_pct) ov.rate_increase_bp = Math.trunc(sim.rate_increase_pct * 100);
  if (sim.new_weekly_sessions) {
    ov.new_weekly_sessions_x100 = Math.trunc(sim.new_weekly_sessions * 100);
    ov.new_session_total = Math.trunc(sim.new_session_price ?? 6000);
  }
  const extra = Math.trunc(sim.new_studio_monthly_cost ?? 0);
  if (extra) ov.extra_monthly_costs = extra;
  const removed: string[] = [];
  const named = (s: string) => db.filter("recurring_expenses", (r) => String(r.name).toLowerCase().includes(s)).map((r) => `exp:${r.id}:`);
  if (sim.stop_miodottore) removed.push(...named("miodottore"));
  if (sim.end_school) removed.push(...named("scuola"));
  if (removed.length) { ov.removed_obligation_prefixes = removed; ov.removed_from = t; }
  if (sim.holiday_weeks) {
    const baseH = fc.defaultHolidays(t, months, 3, 1);
    const extraH: D[] = [];
    for (let i = 0; i < Math.trunc(sim.holiday_weeks); i++) extraH.push(addDays(weekStart(t), 7 * (4 + i)));
    ov.holiday_weeks = [...baseH, ...extraH];
  }
  const base = forecast(months).scenarios.base;
  const simres = forecast(months, ov).scenarios.base;
  const savingsBp = sim.savings_pct;
  const rule = CL.distributionRule(t);
  const split = (personal: number) => {
    const sb = savingsBp != null ? Math.trunc(savingsBp * 100) : rule.risparmiBp;
    const cb = rule.casaBp;
    return { casa: mulBp(personal, cb), risparmi: mulBp(personal, sb), libero: personal - mulBp(personal, cb) - mulBp(personal, sb) };
  };
  return { base, simulated: simres, base_split: split(base.total_personal), simulated_split: split(simres.total_personal) };
}

export function breakeven() {
  const t = clockToday();
  const bp = integrRate(year(t));
  const since = addDays(t, -90) > appStart() ? addDays(t, -90) : appStart();
  const recent = since <= t ? sessionsBetween(since, t) : [];
  const mix = new Map<number, number[]>();
  for (const s of recent) {
    if (!mix.has(s.service_type_id)) mix.set(s.service_type_id, [0, 0, 0, 0]);
    const m = mix.get(s.service_type_id)!;
    m[0] += 1; m[1] += s.total; m[2] += s.professional;
    m[3] += mulBp(s.commission_base === "total" ? s.total : s.professional, s.commission_bp);
  }
  const rows: [number, number, number, number][] = [...mix.values()].filter((v) => v[0]).map((v) => [v[0], floorDiv(v[1], v[0]), floorDiv(v[2], v[0]), floorDiv(v[3], v[0])]);
  if (!rows.length) {
    for (const st of db.filter("service_types", (x) => x.active)) {
      const p = computePrice(st.rate, st.enpap_mode, bp, st.bollo);
      rows.push([1, p.total, p.professional, mulBp(st.commission_base === "total" ? p.total : p.professional, st.commission_bp)]);
    }
  }
  let annual = 0;
  for (const r of db.filter("recurring_expenses", (r) => r.active)) {
    if (r.end_date && r.end_date < t) continue;
    const perYear = ({ monthly: 12, annual: 1, once: 0 } as Record<string, number>)[r.frequency] ?? (r.months || []).length;
    annual += OB.amountAt(r, t) * perYear;
  }
  const monthlyFixed = floorDiv(annual, 12), chargesBp = CL.reserveBp(year(t)), target = Number(getSetting("personal_target_monthly") || 0);
  const be = fc.breakEven(rows, monthlyFixed, chargesBp, target);
  // mese tipo: Therapsy e valutazioni in quantità mensile fissa, le sedute in studio variabili
  const types = sortBy(db.filter("service_types", (x) => x.active), (x) => [x.sort, x.id]);
  const baseT = types.find((x) => x.code === "STUDIO");
  let extra: Record<string, unknown> = {};
  if (baseT) {
    const unit = (st: Row): [number, number] => {
      const p = computePrice(st.rate, st.enpap_mode, bp, st.bollo);
      return [p.professional, mulBp(st.commission_base === "total" ? p.total : p.professional, st.commission_bp)];
    };
    const typical = getSetting("typical_mix") || {};
    const others: [number, number, number][] = [], mixOut: { code: string; name: string; qty: number }[] = [];
    for (const st of types) {
      if (st.code === "STUDIO") continue;
      const q = Math.trunc(Number(typical[st.code] || 0));
      mixOut.push({ code: st.code, name: st.name, qty: q });
      if (q > 0) others.push([q, ...unit(st)]);
    }
    const [n1, n2, n3] = fc.breakEvenMix(unit(baseT), others, monthlyFixed, chargesBp, target);
    extra = { base_name: baseT.name, mix: mixOut, studio_expenses: n1, studio_full: n2, studio_target: n3 };
    // alcune combinazioni alternative: più Therapsy, una valutazione in più, solo sedute in studio
    const cur: Record<string, number> = Object.fromEntries(mixOut.map((m) => [m.code, m.qty]));
    const variants: Record<string, number>[] = [cur];
    for (const [code, step] of [["THERAPSY", 4], ["VALUTAZIONE", 1]] as [string, number][])
      if (code in cur) variants.push({ ...cur, [code]: cur[code] + step });
    variants.push(Object.fromEntries(Object.keys(cur).map((c) => [c, 0])));
    const byCode = Object.fromEntries(types.map((x) => [x.code, x]));
    const seen: string[] = [], combos: unknown[] = [];
    for (const v of variants) {
      const key = JSON.stringify(mixOut.map((m) => v[m.code]));
      if (seen.includes(key)) continue;
      seen.push(key);
      const oth: [number, number, number][] = mixOut.filter((m) => v[m.code] > 0).map((m) => [v[m.code], ...unit(byCode[m.code])]);
      const [c1, c2, c3] = fc.breakEvenMix(unit(baseT), oth, monthlyFixed, chargesBp, target);
      combos.push({ mix: mixOut.filter((m) => v[m.code] > 0).map((m) => ({ code: m.code, name: m.name, qty: v[m.code] })),
        studio_expenses: c1, studio_full: c2, studio_target: c3 });
    }
    extra.combos = combos;
  }
  return { avg_total: be.avgTotal, avg_professional: be.avgProfessional, avg_commission: be.avgCommission, avg_charges: be.avgCharges,
    contribution_expenses: be.contributionExpenses, contribution_full: be.contributionFull, sessions_expenses: be.sessionsExpenses,
    sessions_full: be.sessionsFull, sessions_target: be.sessionsTarget, monthly_fixed: be.monthlyFixed, target: be.target,
    annual_fixed: annual, weekly_fixed: floorDiv(annual, 52), mix_from_history: recent.length > 0, ...extra };
}

export function reconciliationCheck(declared: Record<string, number>, when: D) {
  const bal = L.accountBalances(L.cells());
  const accounts = db.rows("bank_accounts");
  const theo: Record<string, number> = {};
  for (const a of accounts) if (a.kind !== "external" && a.kind !== "family") theo[a.code] = bal[a.code] ?? 0;
  for (const a of accounts) {
    if (a.parent_id && a.included_in_parent) {
      const parent = accounts.find((x) => x.id === a.parent_id)!.code;
      theo[parent] = (theo[parent] ?? 0) + (theo[a.code] ?? 0);
    }
  }
  const plan = CL.transferPlan(when);
  const pending: [string, string, number][] = plan.map((x) => [x.from, x.to, x.amount]);
  const names = Object.fromEntries(accounts.map((a) => [a.code, a.name]));
  const checks = reconcile(theo, Object.entries(declared).filter(([k]) => k in theo), pending, names, "CONTANTI");
  const rec = db.insert("reconciliations", { date: when, declared, theoretical: theo, resolved: checks.every((c) => c.difference === 0) });
  if (rec.resolved) for (const x of db.filter("bank_transfers", (x) => x.status === "effettuato" && x.date <= when)) x.status = "riconciliato";
  L.audit("check", "reconciliation", rec.id, { differenze: checks.filter((c) => c.difference).length });
  return { id: rec.id, accounts: checks.map((c) => ({ code: c.account, name: names[c.account] ?? c.account, theoretical: c.theoretical,
    declared: c.declared, difference: c.difference, hints: c.hints })), ok: rec.resolved };
}
