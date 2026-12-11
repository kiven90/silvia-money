/** Procedura guidata di primo avvio (port di services/onboarding.py). */
import { db, DomainError } from "../ctx";
import { BP_ONE } from "../engine/money";
import { year, mk, type D } from "../engine/dates";
import * as L from "./ledger";
import * as OB from "./obligations";
import * as S from "./sessions";
import { appStart, getSetting, setSetting } from "./catalog";

export const STEPS = 7;
type Dict = Record<string, any>;

export function state() {
  const st = getSetting("onboarding") || {};
  return { step: st.step ?? 1, completed: !!st.completed, data: st.data ?? {}, steps: STEPS, missing: missingData() };
}

function save(step: number, data: Dict, completed: boolean | null = null) {
  const st = { ...(getSetting("onboarding") || {}) };
  const all = { ...(st.data ?? {}) };
  all[String(step)] = data;
  st.data = all;
  st.step = Math.max(Number(st.step ?? 1), Math.min(step + 1, STEPS));
  if (completed != null) st.completed = completed;
  setSetting("onboarding", st);
}

export function saveStep(step: number, data: Dict, apply = true) {
  if (!(step >= 1 && step <= STEPS)) throw new DomainError("passaggio non valido");
  if (apply) ({ 1: profile, 2: history, 3: balances, 4: openItems, 5: calendar, 6: services, 7: distribution } as Record<number, (d: Dict) => void>)[step](data);
  save(step, data);
  L.audit("onboarding", "step", step);
  return state();
}

export function complete() {
  const st = { ...(getSetting("onboarding") || {}) };
  st.completed = true;
  setSetting("onboarding", st);
  return state();
}

export function toInt(v: unknown): number | null {
  if (v == null || v === "") return null;
  const n = typeof v === "number" ? v : Number(String(v).trim());
  if (!Number.isFinite(n) || (typeof v === "string" && !/^\s*[-+]?\d+\s*$/.test(v))) throw new DomainError(`valore non valido: ${v}`);
  return Math.trunc(n);
}

function profile(d: Dict) {
  const prof = { ...(getSetting("profile") || {}) };
  for (const k of ["piva_year", "regime", "ateco", "enpap_enrollment", "enpap_reduction", "rate_bp", "coefficient_bp", "rate_5_until"])
    if (k in d) prof[k] = d[k];
  setSetting("profile", prof);
  const coeff = toInt(d.coefficient_bp);
  const piva = toInt(d.piva_year);
  const rate = toInt(d.rate_bp) || 500;
  const until = toInt(d.rate_5_until) || (piva ? piva + 4 : null);
  for (const row of db.rows("tax_years")) {
    if (coeff) row.coefficient_bp = coeff;
    if (rate === 500 && until) row.rate_bp = row.year <= until ? 500 : 1500;
    else if (rate) row.rate_bp = rate;
  }
  const red = d.enpap_reduction, enroll = d.enpap_enrollment;
  for (const row of db.rows("pension_years")) {
    if (red && red !== "auto") row.reduction = red;
    else if (enroll) row.reduction = row.year <= year(enroll) + 2 ? "neoiscritto" : "nessuna";
  }
  const conf = { ...(getSetting("confirmations") || {}) };
  conf.coefficient = !!coeff;
  setSetting("confirmations", conf);
}

function history(d: Dict) {
  for (const y of [2025, 2026]) {
    const t = db.get("tax_years", y)!, p = db.get("pension_years", y)!;
    const yd = d[String(y)] || {};
    t.income_manual = toInt(yd.income);
    t.deductible_manual = toInt(yd.deductible);
    t.declared_tax = toInt(yd.declared_tax);
    t.acconti_paid_manual = toInt(yd.acconti_paid);
    p.compensi_manual = yd.compensi != null && yd.compensi !== "" ? toInt(yd.compensi) : t.income_manual;
    p.confirmed_sogg = toInt(yd.enpap_sogg);
    p.confirmed_integr = toInt(yd.enpap_integr);
    p.acconto_paid_manual = toInt(yd.enpap_acconto_paid);
  }
}

function balances(d: Dict) {
  const start = appStart();
  const prev = db.filter("ledger_transactions", (t) => t.kind === "apertura" && t.reversed_by == null);
  const closed = db.find("weekly_closures", (w) => w.status === "chiusa");
  if (prev.length && closed) throw new DomainError("i saldi iniziali non sono modificabili dopo la prima chiusura: usa la riconciliazione");
  for (const tx of prev) L.reverse(tx.id, start, "Sostituzione saldi iniziali");
  const lines: L.Line[] = [];
  const defaultEnv: Record<string, string> = { SELLA: "RISERVA", PROGETTO: L.RISPARMI };
  for (const [code, info] of Object.entries((d.accounts || {}) as Dict)) {
    const acct = L.accByCode(code);
    if (!acct || acct.kind === "external" || acct.kind === "family") continue;
    const bal = toInt(info.balance);
    if (bal == null) continue;
    const allocs: Record<string, number> = {};
    for (const [k, v] of Object.entries(info.allocations || {})) allocs[k] = toInt(v) || 0;
    const allocSum = Object.values(allocs).reduce((a, b) => a + b, 0);
    if (allocSum > bal) throw new DomainError(`le somme destinate superano il saldo di ${acct.name}`);
    for (const [env, amt] of Object.entries(allocs)) if (amt) lines.push([code, env, amt]);
    const rest = bal - allocSum;
    if (rest) lines.push([code, defaultEnv[code] ?? L.LIBERO, rest]);
  }
  const total = lines.reduce((a, l) => a + l[2], 0);
  if (lines.length) {
    const n = prev.length + 1;
    L.post(start, "apertura", "Saldi iniziali", [...lines, [L.EXT_APERTURA, null, -total]], { idem: `opening:${n}:${db.rows("ledger_transactions").length}` });
  }
}

function openItems(d: Dict) {
  const st = getSetting("onboarding") || {};
  const done = ((st.data || {})["4"] || {})._created || {};
  const created = { sessions: [...(done.sessions || [])], obligations: [...(done.obligations || [])] };
  const types = Object.fromEntries(db.rows("service_types").map((t) => [t.code, t]));
  if (!(done.sessions && done.sessions.length)) {
    for (const item of d.receivables || []) {
      const t = types[item.type || "STUDIO"];
      let amount = toInt(item.amount);
      if (amount != null && t.bollo && amount > t.bollo) amount -= t.bollo; // l'importo indicato è il totale da ricevere, marca da bollo compresa
      const s = S.createSession({ service_type_id: t.id, when: item.date, rate: amount, client_label: item.label || null });
      created.sessions.push(s.id);
    }
    const th = d.therapsy_december || {};
    if (toInt(th.sessions)) {
      const t = types.THERAPSY;
      const ids: number[] = [];
      for (let i = 0; i < toInt(th.sessions)!; i++) {
        const s = S.createSession({ service_type_id: t.id, when: mk(2026, 12, Math.min(28, 1 + i * 3)), rate: toInt(th.rate) || t.rate });
        ids.push(s.id); created.sessions.push(s.id);
      }
      if (th.invoice_date) S.createInvoice(ids, th.invoice_date, th.invoice_number ?? null, null, "2026-12");
    }
  }
  if (!(done.obligations && done.obligations.length)) {
    for (const c of d.commissions || []) {
      const o = OB.addManualObligation({ name: "Compenso al centro (2026)", envelope_code: "CENTRO", due: c.due, amount: toInt(c.amount)!, kind: "commissione", priority: 1 });
      created.obligations.push(o.id);
    }
    for (const e of d.arrears || []) {
      const o = OB.addManualObligation({ name: e.name || "Spesa arretrata", envelope_code: e.envelope || "ALTRE", due: e.due, amount: toInt(e.amount)!, priority: 1 });
      created.obligations.push(o.id);
    }
  }
  d._created = created;
}

function calendar(d: Dict) {
  const recs = new Map<string, Dict>();
  for (const r of db.rows("recurring_expenses")) recs.set(r.name, r); // l'ultimo con lo stesso nome vince, come in Python
  for (const [name, info] of Object.entries((d.expenses || {}) as Dict)) {
    const r = recs.get(name);
    if (!r) continue;
    if (toInt(info.day)) r.day = toInt(info.day);
    if (toInt(info.month)) r.month = toInt(info.month);
    if ("months" in info && info.months && info.months.length) r.months = info.months.map((m: unknown) => toInt(m));
    if (info.end_date != null) r.end_date = info.end_date ? info.end_date : null;
    if ("amount" in info && toInt(info.amount)) r.amount = toInt(info.amount);
    r.date_confirmed = !!r.day && (r.frequency !== "annual" || !!r.month);
  }
  const conf = { ...(getSetting("confirmations") || {}) };
  if ("school_last_year" in d) {
    conf.school_last_year = true;
    const school = recs.get("Scuola di psicoterapia");
    if (school) school.end_date = d.school_last_year ? "2027-12-31" : null;
  }
  conf.expense_dates = true;
  setSetting("confirmations", conf);
  OB.regenerate(appStart());
}

function services(d: Dict) {
  for (const [code, info] of Object.entries((d.types || {}) as Dict)) {
    const t = db.by("service_types", "code", code);
    if (!t) continue;
    for (const f of ["rate", "collection_days", "commission_bp", "invoice_day", "commission_due_days", "bollo"]) if (toInt(info[f]) != null) t[f] = toInt(info[f]);
    for (const f of ["enpap_mode", "commission_base"]) if (info[f]) t[f] = info[f];
  }
  if (d.default_account) {
    setSetting("default_receipt_account", d.default_account);
    const acct = L.accByCode(d.default_account);
    for (const t of db.rows("service_types")) t.default_account_id = acct ? acct.id : null;
  }
  const conf = { ...(getSetting("confirmations") || {}) };
  conf.commission_base = true;
  conf.enpap_mode = true;
  setSetting("confirmations", conf);
}

function distribution(d: Dict) {
  const c = toInt(d.casa_bp ?? 2500)!, r = toInt(d.risparmi_bp ?? 2000)!, l = toInt(d.libero_bp ?? 5500)!;
  if (c + r + l !== BP_ONE || Math.min(c, r, l) < 0) throw new DomainError("le percentuali devono sommare a 100%");
  setDistribution(appStart(), c, r, l);
}

export function setDistribution(validFrom: D, c: number, r: number, l: number) {
  if (c + r + l !== BP_ONE || Math.min(c, r, l) < 0) throw new DomainError("le percentuali devono sommare a 100%");
  const row = db.by("distribution_rules", "valid_from", validFrom);
  if (!row) db.insert("distribution_rules", { valid_from: validFrom, casa_bp: c, risparmi_bp: r, libero_bp: l });
  else { row.casa_bp = c; row.risparmi_bp = r; row.libero_bp = l; }
  L.audit("update", "distribution_rule", validFrom, { casa: c, risparmi: r, libero: l });
}

export function missingData(): string[] {
  const out: string[] = [];
  const prof = getSetting("profile") || {};
  if (!prof.piva_year) out.push("Anno di apertura della partita IVA");
  if (!prof.enpap_enrollment) out.push("Data di iscrizione ENPAP");
  for (const y of [2025, 2026]) { const t = db.get("tax_years", y); if (t && t.income_manual == null) out.push(`Compensi incassati nel ${y}`); }
  const t26 = db.get("tax_years", 2026);
  if (t26 && t26.acconti_paid_manual == null) out.push("Acconti fiscali 2026 già versati");
  const t25 = db.get("tax_years", 2025);
  if (t25 && t25.declared_tax == null) out.push("Imposta dichiarata per il 2025");
  if (!db.find("ledger_transactions", (t) => t.kind === "apertura")) out.push("Saldi dei conti al 1° gennaio 2027");
  const conf = getSetting("confirmations") || {};
  if (!conf.expense_dates) out.push("Date di pagamento delle spese fisse");
  if (!conf.commission_base) out.push("Base di calcolo della commissione al centro");
  return out;
}
