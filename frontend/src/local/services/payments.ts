/** Pagamenti, spese personali, giroconti, rettifiche (port di services/payments.py). */
import { db, DomainError } from "../ctx";
import type { Row } from "../store";
import { prorate } from "../engine/money";
import { year, type D } from "../engine/dates";
import { sortBy } from "../engine/cmp";
import * as L from "./ledger";
import { paidByObligation, obAmount } from "./obligations";

export const EXT_BY_KIND: Record<string, string> = { tasse: L.EXT_FISCO, enpap: L.EXT_ENPAP, commissione: L.EXT_CENTRO, spesa: L.EXT_FORNITORI };

function account(code: string): Row {
  const a = L.accByCode(code);
  if (!a || a.kind === "external") throw new DomainError("conto non valido");
  return a;
}

export function draw(envBal: Record<string, number>, acct: string, env: string, amount: number, allowPersonal = true): L.Line[] {
  const lines: L.Line[] = [];
  let left = amount;
  for (const e of [...new Set([env, L.RISERVA, L.DA_DISTRIBUIRE])]) {
    const take = Math.min(left, Math.max(0, envBal[e] ?? 0));
    if (take) { lines.push([acct, e, -take]); envBal[e] = (envBal[e] ?? 0) - take; left -= take; }
  }
  if (left) {
    if (!allowPersonal) throw new DomainError("fondi insufficienti nel salvadanaio");
    lines.push([acct, L.LIBERO, -left]);
    envBal[L.LIBERO] = (envBal[L.LIBERO] ?? 0) - left;
  }
  return lines;
}

export function payObligations(o: { when: D; account_code: string; items: [number, number][]; document_ref?: string | null;
  description?: string | null; idem?: string | null }): Row {
  if (o.idem) { const ex = db.by("expense_payments", "idempotency_key", o.idem); if (ex) return ex; }
  const acct = account(o.account_code);
  if (!o.items.length) throw new DomainError("nessuna voce selezionata");
  const paid = paidByObligation();
  const obs: [Row, number][] = [];
  for (const [oid, amount] of o.items) {
    const ob = db.get("expense_obligations", oid);
    if (!ob || ob.cancelled) throw new DomainError("scadenza non valida");
    if (amount <= 0) throw new DomainError("importo non valido");
    obs.push([ob, amount]);
  }
  const total = o.items.reduce((a, [, x]) => a + x, 0);
  const names = [...new Set(obs.map(([ob]) => ob.name as string))].sort().join(", ").slice(0, 180);
  const pay = db.insert("expense_payments", { date: o.when, amount: total, account_id: acct.id, description: o.description || names,
    document_ref: o.document_ref ?? null, kind: "spesa", idempotency_key: o.idem ?? null });
  const envBal = L.envelopeBalances(L.cells());
  const lines: L.Line[] = [];
  for (const [ob, amount] of obs) {
    db.insert("expense_payment_items", { payment_id: pay.id, obligation_id: ob.id, amount });
    lines.push(...draw(envBal, acct.code, L.envCode(ob.envelope_id)!, amount));
    lines.push([EXT_BY_KIND[ob.kind] ?? L.EXT_FORNITORI, null, amount]);
    if (ob.kind === "tasse") recordTaxPayment(ob, amount, paid.get(ob.id) ?? 0, o.when, pay.id);
    else if (ob.kind === "enpap") recordPensionPayment(ob, amount, o.when, pay.id);
  }
  const tx = L.post(o.when, "pagamento", `Pagamento: ${names}`.slice(0, 200), lines, { ref_type: "expense_payment", ref_id: pay.id, idem: `payment:${pay.id}` });
  pay.ledger_tx_id = tx.id;
  L.audit("create", "expense_payment", pay.id, { importo: total, conto: acct.code, voci: o.items.length });
  return pay;
}

function recordTaxPayment(o: Row, amount: number, already: number, when: D, payId: number) {
  const comps = sortBy(Object.entries(o.components || {}).filter(([, v]) => (v as number) > 0) as [string, number][],
    ([k]) => [k.startsWith("saldo") ? 0 : 1, k]);
  let skip = already, left = amount;
  if (!comps.length) {
    db.insert("tax_payments", { tax_year: year(when), kind: "altro", date: when, amount, expense_payment_id: payId });
    return;
  }
  for (const [k, v] of comps) {
    const avail = v - Math.min(v, skip);
    skip -= Math.min(v, skip);
    const take = Math.min(avail, left);
    if (take > 0) {
      const [kind, y] = k.split(":");
      db.insert("tax_payments", { tax_year: Number(y), kind, date: when, amount: take, expense_payment_id: payId });
      left -= take;
    }
  }
  if (left > 0) {
    const [kind, y] = comps[comps.length - 1][0].split(":");
    db.insert("tax_payments", { tax_year: Number(y), kind, date: when, amount: left, expense_payment_id: payId });
  }
}

function recordPensionPayment(o: Row, amount: number, when: D, payId: number) {
  const parts = String(o.source_key).split(":");
  const kind = parts[1], y = Number(parts[2]);
  const c = o.components || {};
  const gross = (c.soggettivo ?? 0) + (c.integrativo ?? 0) + (c.maternita ?? 0);
  const ded = (c.soggettivo ?? 0) + (c.maternita ?? 0);
  const deductible = gross > 0 ? prorate(amount, ded, gross) : prorate(amount, 85, 100);
  db.insert("pension_payments", { income_year: y, kind: kind === "acconto" ? "acconto" : "saldo", date: when, amount,
    deductible: Math.min(amount, deductible), expense_payment_id: payId });
}

export function extraExpense(o: { when: D; account_code: string; amount: number; description: string; envelope_code?: string;
  document_ref?: string | null; personal?: boolean; idem?: string | null }): Row {
  if (o.idem) { const ex = db.by("expense_payments", "idempotency_key", o.idem); if (ex) return ex; }
  if (o.amount <= 0) throw new DomainError("importo non valido");
  const acct = account(o.account_code);
  const personal = !!o.personal;
  const pay = db.insert("expense_payments", { date: o.when, amount: o.amount, account_id: acct.id, description: o.description,
    document_ref: o.document_ref ?? null, kind: personal ? "personale" : "straordinaria", idempotency_key: o.idem ?? null });
  let lines: L.Line[];
  if (personal) lines = [[acct.code, L.LIBERO, -o.amount], [L.EXT_PERSONALE, null, o.amount]];
  else lines = [...draw(L.envelopeBalances(L.cells()), acct.code, o.envelope_code ?? "ALTRE", o.amount), [L.EXT_FORNITORI, null, o.amount]];
  const tx = L.post(o.when, personal ? "spesa_personale" : "spesa", o.description.slice(0, 200), lines,
    { ref_type: "expense_payment", ref_id: pay.id, idem: `payment:${pay.id}` });
  pay.ledger_tx_id = tx.id;
  L.audit("create", "expense_payment", pay.id, { importo: o.amount, personale: personal });
  return pay;
}

export function voidPayment(pay: Row, reason: string, when: D) {
  if (pay.voided) return;
  pay.voided = true;
  for (const t of db.filter("tax_payments", (t) => t.expense_payment_id === pay.id)) t.voided = true;
  for (const p of db.filter("pension_payments", (p) => p.expense_payment_id === pay.id)) p.voided = true;
  if (pay.ledger_tx_id) L.reverse(pay.ledger_tx_id, when, `Storno pagamento: ${reason}`);
  L.audit("void", "expense_payment", pay.id, { motivo: reason });
}

export function moveMoney(o: { when: D; from_code: string; to_code: string; amount: number; envelope_code: string; description: string; idem?: string | null }) {
  if (o.amount <= 0) throw new DomainError("importo non valido");
  account(o.from_code); account(o.to_code);
  L.post(o.when, "giroconto", o.description, [[o.from_code, o.envelope_code, -o.amount], [o.to_code, o.envelope_code, o.amount]], { idem: o.idem });
  L.audit("create", "transfer_manual", null, { importo: o.amount, da: o.from_code, a: o.to_code });
}

export function reassign(o: { when: D; account_code: string; from_env: string; to_env: string; amount: number; reason: string;
  confirm_savings?: boolean; idem?: string | null }) {
  if (o.amount <= 0) throw new DomainError("importo non valido");
  if (o.from_env === L.RISPARMI && !o.confirm_savings) throw new DomainError("il prelievo dai risparmi richiede una conferma esplicita");
  const c = L.cells();
  if ((c.get(`${o.account_code}|${o.from_env}`) ?? 0) < o.amount) throw new DomainError("fondi insufficienti nel salvadanaio su questo conto");
  L.post(o.when, "riassegnazione", `Riassegnazione: ${o.reason}`.slice(0, 200),
    [[o.account_code, o.from_env, -o.amount], [o.account_code, o.to_env, o.amount]], { note: o.reason, idem: o.idem });
  L.audit("reassign", "envelope", o.from_env, { a: o.to_env, importo: o.amount, motivo: o.reason });
}

export function savingsWithdrawal(o: { when: D; amount: number; reason: string; confirm: boolean }) {
  if (!o.confirm) throw new DomainError("conferma richiesta per il prelievo dai risparmi");
  const c = L.cells();
  let acct: string | null = null, best = -Infinity;
  for (const [k, v] of c) {
    const [a, e] = k.split("|");
    if (e === L.RISPARMI && v > best) { best = v; acct = a; }
  }
  if (acct == null) throw new DomainError("nessun risparmio disponibile");
  reassign({ when: o.when, account_code: acct, from_env: L.RISPARMI, to_env: L.LIBERO, amount: o.amount,
    reason: `Prelievo dai risparmi: ${o.reason}`, confirm_savings: true });
}

export function adjustment(o: { when: D; account_code: string; amount: number; envelope_code: string; reason: string; kind?: string }) {
  if (!o.reason.trim()) throw new DomainError("indica il motivo della rettifica");
  const ext = ({ spesa_personale: L.EXT_PERSONALE, incasso_non_registrato: L.EXT_CLIENTI } as Record<string, string>)[o.kind ?? "rettifica"] ?? L.EXT_RETTIFICHE;
  L.post(o.when, "rettifica", `Rettifica: ${o.reason}`.slice(0, 200), [[o.account_code, o.envelope_code, o.amount], [ext, null, -o.amount]], { note: o.reason });
  L.audit("adjust", "account", o.account_code, { importo: o.amount, tipo: o.kind ?? "rettifica" });
}

export { obAmount };
