/** Prestazioni, fatture e incassi (port di services/sessions.py). */
import { db, today, DomainError } from "../ctx";
import type { Row } from "../store";
import { addDays, addMonths, monthEnd, safeDate, weekStart, year, month, mk, diffDays, type D } from "../engine/dates";
import { mulBp } from "../engine/money";
import { defaultParams } from "../engine/pension";
import { commissionOn, computePrice, cumulativeParts, receiptParts, type Price } from "../engine/pricing";
import { deriveStatus } from "../engine/status";
import { sortBy } from "../engine/cmp";
import * as L from "./ledger";
import { getSetting } from "./catalog";

export { DomainError };

export const serviceType = (s: Row) => db.get("service_types", s.service_type_id)!;
export const invoiceLine = (s: Row) => db.by("invoice_lines", "session_id", s.id);
export const invoiceLines = (inv: Row) => db.filter("invoice_lines", (l) => l.invoice_id === inv.id);
export const allocationsOf = (rec: Row) => db.filter("receipt_allocations", (a) => a.receipt_id === rec.id);

export function integrRate(y: number): number {
  const row = db.get("pension_years", y);
  return row ? row.integr_rate_bp : defaultParams(y).integrRateBp;
}
export const sessionPrice = (s: Row): Price => ({ professional: s.professional, integrativo: s.integrativo, bollo: s.bollo, total: s.total });

export function expectedDates(st: Row, d: D): [D | null, D | null, boolean] {
  if (st.billing_mode === "monthly") {
    const n = addMonths(mk(year(d), month(d), 1), 1, 1);
    const inv = safeDate(year(n), month(n), st.invoice_day);
    return [inv, addDays(inv, st.collection_days), true];
  }
  return [d, addDays(d, st.collection_days), false];
}

function uid(): string {
  const b = new Uint8Array(6);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

export function createSession(o: { service_type_id: number; when: D; patient_id?: number | null; rate?: number | null; enpap_mode?: string | null;
  studio_id?: number | null; client_label?: string | null; note?: string | null; bollo?: number | null; account_id?: number | null }): Row {
  const st = db.get("service_types", o.service_type_id);
  if (!st) throw new DomainError("tipologia inesistente");
  const patient = o.patient_id ? db.get("patients", o.patient_id) : undefined;
  if (o.patient_id && !patient) throw new DomainError("paziente inesistente");
  const r = o.rate != null ? o.rate : (patient && patient.custom_rate != null ? patient.custom_rate : st.rate);
  const mode = o.enpap_mode || (patient && patient.enpap_mode ? patient.enpap_mode : st.enpap_mode);
  const [invDate, collDate, monthly] = expectedDates(st, o.when);
  const bp = integrRate(year(invDate || o.when));
  const price = computePrice(r, mode, bp, o.bollo == null ? st.bollo : o.bollo);
  const s = db.insert("service_sessions", {
    uid: uid(), patient_id: o.patient_id ?? null, client_label: o.client_label || st.client_name, date: o.when, service_type_id: st.id,
    studio_id: o.studio_id != null ? o.studio_id : (patient ? patient.studio_id : st.studio_id),
    rate: r, enpap_mode: mode, integr_bp: bp, professional: price.professional, integrativo: price.integrativo, bollo: price.bollo,
    total: price.total, monthly_billing: monthly, expected_invoice_date: invDate, expected_collection: collDate,
    default_account_id: o.account_id || (patient ? patient.payment_account_id : null) || st.default_account_id,
    commission_bp: st.commission_bp, commission_base: st.commission_base, commission_due_days: st.commission_due_days, note: o.note ?? null,
  });
  L.audit("create", "session", s.id, { tipo: st.code, totale: s.total });
  return s;
}

export function reprice(s: Row, o: { rate?: number | null; enpap_mode?: string | null; invoice_date?: D | null } = {}) {
  if (s.collected) throw new DomainError("la prestazione ha già incassi: registra un rimborso o una rettifica");
  if (o.rate != null) s.rate = o.rate;
  if (o.enpap_mode != null) s.enpap_mode = o.enpap_mode;
  const bp = integrRate(year(o.invoice_date || s.expected_invoice_date || s.date));
  const p = computePrice(s.rate, s.enpap_mode, bp, s.bollo);
  s.integr_bp = bp; s.professional = p.professional; s.integrativo = p.integrativo; s.total = p.total;
}

export function updateSession(s: Row, o: { when?: D | null; rate?: number | null; enpap_mode?: string | null; studio_id?: number | null; note?: string | null }) {
  if (s.cancelled) throw new DomainError("prestazione annullata");
  const before = { data: s.date, totale: s.total };
  if (o.when != null && o.when !== s.date) {
    const st = serviceType(s);
    s.date = o.when;
    if (!invoiceLine(s)) [s.expected_invoice_date, s.expected_collection] = expectedDates(st, o.when);
  }
  if (o.rate != null || o.enpap_mode != null) reprice(s, { rate: o.rate, enpap_mode: o.enpap_mode });
  if (o.studio_id != null) s.studio_id = o.studio_id;
  if (o.note != null) s.note = o.note;
  L.audit("update", "session", s.id, { prima: before, dopo: { data: s.date, totale: s.total } });
}

export function cancelSession(s: Row, reason: string) {
  if (s.collected) throw new DomainError("prima annulla o rimborsa gli incassi collegati");
  s.cancelled = true;
  s.cancel_reason = reason;
  L.audit("cancel", "session", s.id, { motivo: reason });
}

export function duplicateWeek(sourceWeek: D, targetWeek: D): Row[] {
  const srcEnd = addDays(sourceWeek, 6), tgtEnd = addDays(targetWeek, 6);
  const src = db.filter("service_sessions", (s) => s.date >= sourceWeek && s.date <= srcEnd && !s.cancelled);
  const existing = new Set(db.filter("service_sessions", (s) => s.date >= targetWeek && s.date <= tgtEnd && !s.cancelled)
    .map((s) => `${s.patient_id}|${s.date}`));
  const out: Row[] = [];
  for (const s of src) {
    const nd = addDays(targetWeek, diffDays(s.date, sourceWeek));
    if (existing.has(`${s.patient_id}|${nd}`)) continue;
    out.push(createSession({ service_type_id: s.service_type_id, when: nd, patient_id: s.patient_id, rate: s.rate, enpap_mode: s.enpap_mode,
      studio_id: s.studio_id, client_label: s.client_label }));
  }
  return out;
}

export function statusOf(s: Row, t: D | null = null): string {
  return deriveStatus({ sessionDate: s.date, total: s.total, collected: s.collected, cancelled: s.cancelled, monthlyBilling: s.monthly_billing,
    invoiced: !!invoiceLine(s), expectedCollection: s.expected_collection }, t || today());
}

export function monthlyCandidates(serviceTypeId: number, m: D): Row[] {
  const start = mk(year(m), month(m), 1), end = monthEnd(start);
  return sortBy(db.filter("service_sessions", (s) => s.service_type_id === serviceTypeId && s.date >= start && s.date <= end && !s.cancelled),
    (s) => [s.date, s.id]);
}

export function createInvoice(sessionIds: number[], when: D, number: string | null = null, client: string | null = null, periodMonth: string | null = null): Row {
  const sessions = sessionIds.map((i) => db.get("service_sessions", i));
  if (!sessions.length || sessions.some((s) => !s)) throw new DomainError("prestazioni non valide");
  const ss = sessions as Row[];
  if (ss.some((s) => invoiceLine(s))) throw new DomainError("una o più prestazioni risultano già fatturate");
  if (ss.some((s) => s.cancelled)) throw new DomainError("prestazione annullata");
  const st = serviceType(ss[0]);
  const bp = integrRate(year(when));
  for (const s of ss) if (!s.collected && s.integr_bp !== bp) reprice(s, { invoice_date: when });
  const sm = (k: string) => ss.reduce((a, s) => a + s[k], 0);
  const inv = db.insert("invoices", { number, date: when, client: client || st.client_name || "Paziente", period_month: periodMonth,
    service_type_id: st.id, integr_bp: bp, professional: sm("professional"), integrativo: sm("integrativo"), bollo: sm("bollo"),
    total: sm("total"), expected_collection: addDays(when, st.collection_days) });
  for (const s of ss) {
    db.insert("invoice_lines", { invoice_id: inv.id, session_id: s.id, amount: s.total });
    s.expected_collection = inv.expected_collection;
    s.expected_invoice_date = when;
  }
  L.audit("create", "invoice", inv.id, { totale: inv.total, prestazioni: ss.length });
  return inv;
}

export function createMonthlyInvoice(serviceTypeId: number, m: D, when: D, number: string | null = null): Row {
  const cands = monthlyCandidates(serviceTypeId, m).filter((s) => !invoiceLine(s));
  if (!cands.length) throw new DomainError("nessuna seduta da fatturare nel mese");
  return createInvoice(cands.map((s) => s.id), when, number, null, `${year(m)}-${String(month(m)).padStart(2, "0")}`);
}

export const invoiceCollected = (inv: Row) => invoiceLines(inv).reduce((a, l) => a + db.get("service_sessions", l.session_id)!.collected, 0);

function commissionObligation(s: Row, receiptDate: D) {
  let totalComm = 0;
  for (const a of db.rows("receipt_allocations")) {
    if (a.session_id !== s.id) continue;
    const r = db.get("receipts", a.receipt_id);
    if (r && !r.voided) totalComm += a.commission;
  }
  const key = `comm:session:${s.uid}`;
  const ob = db.by("expense_obligations", "source_key", key);
  const env = L.envByCode("CENTRO")!;
  const contanti = L.accByCode("CONTANTI")!;
  const st = serviceType(s);
  if (!ob) {
    if (totalComm === 0) return;
    db.insert("expense_obligations", { source_key: key, kind: "commissione", name: `Compenso al centro (${st.name})`, envelope_id: env.id,
      session_id: s.id, due_date: addDays(receiptDate, s.commission_due_days), funding_start: receiptDate, estimated_amount: totalComm,
      priority: 1, payment_account_id: st.commission_method === "contanti" ? contanti.id : null, reliability: "confermato" });
  } else {
    ob.estimated_amount = totalComm;
    ob.cancelled = totalComm === 0;
  }
}

export function registerReceipt(o: { when: D; account_code: string; items: [number, number][]; note?: string | null; idem?: string | null; kind?: string }): Row {
  if (o.idem) {
    const ex = db.by("receipts", "idempotency_key", o.idem);
    if (ex) return ex;
  }
  const acct = L.accByCode(o.account_code);
  if (!acct || acct.kind === "external" || acct.kind === "family") throw new DomainError("conto di incasso non valido");
  if (!o.items.length) throw new DomainError("nessuna prestazione selezionata");
  const total = o.items.reduce((a, [, x]) => a + x, 0);
  if (total === 0) throw new DomainError("importo nullo");
  const rec = db.insert("receipts", { date: o.when, amount: total, account_id: acct.id, note: o.note ?? null, idempotency_key: o.idem ?? null, kind: o.kind ?? "incasso" });
  const dueRate = integrRate(year(o.when));
  let commTotal = 0, integrTotal = 0;
  for (const [sid, amount] of o.items) {
    const s = db.get("service_sessions", sid);
    if (!s || s.cancelled) throw new DomainError("prestazione non valida");
    if (amount > 0 && s.collected + amount > s.total) throw new DomainError("importo superiore al residuo da incassare");
    if (amount < 0 && s.collected + amount < 0) throw new DomainError("rimborso superiore all'incassato");
    const price = sessionPrice(s);
    const parts = receiptParts(price, s.collected, amount);
    const integrDue = s.integr_bp === dueRate ? parts.integrativo : mulBp(parts.professional, dueRate);
    const before = commissionOn(cumulativeParts(price, s.collected), s.collected, s.commission_bp, s.commission_base);
    const after = commissionOn(cumulativeParts(price, s.collected + amount), s.collected + amount, s.commission_bp, s.commission_base);
    db.insert("receipt_allocations", { receipt_id: rec.id, session_id: s.id, amount, professional: parts.professional, integrativo: parts.integrativo,
      bollo: parts.bollo, integr_due: integrDue, commission: after - before });
    s.collected += amount;
    if (s.commission_bp) commissionObligation(s, o.when);
    commTotal += after - before;
    integrTotal += integrDue;
  }
  let lines: L.Line[] = [[acct.code, L.DA_DISTRIBUIRE, total], [L.EXT_CLIENTI, null, -total]];
  if (total > 0) lines.push([acct.code, L.DA_DISTRIBUIRE, -commTotal], [acct.code, "CENTRO", commTotal],
    [acct.code, L.DA_DISTRIBUIRE, -integrTotal], [acct.code, "ENPAP", integrTotal]);
  else lines = refundLines(acct.code, -total, commTotal, integrTotal);
  const tx = L.post(o.when, total > 0 ? "incasso" : "rimborso", total > 0 ? "Incasso prestazioni" : "Rimborso a paziente", lines,
    { ref_type: "receipt", ref_id: rec.id, idem: `receipt:${rec.id}` });
  rec.ledger_tx_id = tx.id;
  L.audit("create", "receipt", rec.id, { importo: total, conto: acct.code, prestazioni: o.items.length });
  return rec;
}

function refundLines(acct: string, refund: number, commDelta: number, integrDelta: number): L.Line[] {
  const envBal = L.envelopeBalances(L.cells());
  const lines: L.Line[] = [[L.EXT_CLIENTI, null, refund]];
  let left = refund;
  for (const [env, amt] of [["CENTRO", -commDelta], ["ENPAP", -integrDelta]] as [string, number][]) {
    const take = Math.min(left, Math.max(0, amt), Math.max(0, envBal[env] ?? 0));
    if (take) { lines.push([acct, env, -take]); left -= take; }
  }
  const take = Math.min(left, Math.max(0, envBal[L.DA_DISTRIBUIRE] ?? 0));
  if (take) { lines.push([acct, L.DA_DISTRIBUIRE, -take]); left -= take; }
  if (left) lines.push([acct, L.LIBERO, -left]);
  return lines;
}

export function payInvoice(inv: Row, o: { when: D; account_code: string; amount: number; idem?: string | null }): Row {
  let left = o.amount;
  const items: [number, number][] = [];
  const lines = sortBy(invoiceLines(inv).map((l) => db.get("service_sessions", l.session_id)!), (s) => [s.date, s.id]);
  for (const s of lines) {
    const take = Math.min(s.total - s.collected, left);
    if (take > 0) { items.push([s.id, take]); left -= take; }
  }
  if (left > 0) throw new DomainError("importo superiore al residuo della fattura");
  return registerReceipt({ when: o.when, account_code: o.account_code, items, idem: o.idem, note: `Fattura ${inv.number || inv.id}` });
}

export function voidReceipt(rec: Row, reason: string) {
  if (rec.voided) return;
  rec.voided = true;
  rec.void_reason = reason;
  const allocs = allocationsOf(rec);
  for (const a of allocs) db.get("service_sessions", a.session_id)!.collected -= a.amount;
  for (const a of allocs) {
    const s = db.get("service_sessions", a.session_id)!;
    if (s.commission_bp) commissionObligation(s, rec.date);
  }
  if (rec.ledger_tx_id) L.reverse(rec.ledger_tx_id, today(), `Storno incasso: ${reason}`);
  L.audit("void", "receipt", rec.id, { motivo: reason });
}

export function refundSession(s: Row, o: { when: D; account_code: string; amount: number; reason: string }): Row {
  if (o.amount <= 0) throw new DomainError("importo rimborso non valido");
  return registerReceipt({ when: o.when, account_code: o.account_code, items: [[s.id, -o.amount]], note: `Rimborso: ${o.reason}`, kind: "rimborso" });
}

export function openReceivables(): Row[] {
  return sortBy(db.filter("service_sessions", (s) => !s.cancelled && s.collected < s.total), (s) => [s.date, s.id]);
}

export type YearReceipts = Record<string, number>;
export function receiptsByYear(): Map<number, YearReceipts> {
  const out = new Map<number, YearReceipts>();
  for (const a of db.rows("receipt_allocations")) {
    const r = db.get("receipts", a.receipt_id);
    if (!r || r.voided) continue;
    const y = year(r.date);
    if (!out.has(y)) out.set(y, { professional: 0, integrativo: 0, bollo: 0, integr_due: 0, commission: 0, total: 0 });
    const o = out.get(y)!;
    o.professional += a.professional; o.integrativo += a.integrativo; o.bollo += a.bollo;
    o.integr_due += a.integr_due; o.commission += a.commission; o.total += a.amount;
  }
  return out;
}

export const defaultReceiptAccount = (): string => getSetting("default_receipt_account") || "ILLIMITY";
export const weekOf = (d: D) => weekStart(d);
