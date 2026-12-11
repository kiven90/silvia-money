/** Rotte /api: port fedele di api/routes.py (stessi percorsi, stessi JSON). */
import { db, today, DomainError } from "./ctx";
import type { Row } from "./store";
import { route, parse, notFound, bad, HttpError, qInt, qBool, qDate, pInt, vDate, vDict, vInt, vStr, vNum, vList } from "./http";
import { addDays, weekStart, weekday, year, month, maxD, mk, type D } from "./engine/dates";
import { floorDiv } from "./engine/money";
import { sortBy } from "./engine/cmp";
import { LABELS } from "./engine/status";
import * as CL from "./services/closure";
import * as fiscal from "./services/fiscal";
import * as L from "./services/ledger";
import * as OB from "./services/obligations";
import * as ON from "./services/onboarding";
import * as PY from "./services/payments";
import * as RP from "./services/reports";
import * as S from "./services/sessions";
import * as EX from "./services/exports";
import { getSetting, setSetting } from "./services/catalog";

const EDITABLE_SETTINGS = ["default_receipt_account", "hide_names", "horizon_months", "advance_cap_bp", "forecast_advance_enabled",
  "min_transfer_cents", "personal_target_monthly", "typical_mix", "forfettario_threshold", "forfettario_exit_threshold", "enpap_installments",
  "auto_backup_days", "backup_keep", "theme"];

const accountJ = (a: Row) => ({ id: a.id, code: a.code, name: a.name, kind: a.kind, parent_id: a.parent_id, included_in_parent: a.included_in_parent,
  can_receive: a.can_receive, active: a.active });
const TYPE_KEYS = ["id", "code", "name", "rate", "billing_mode", "client_name", "collection_days", "invoice_day", "commission_bp", "commission_base",
  "commission_method", "commission_due_days", "enpap_mode", "bollo", "default_account_id", "studio_id", "active"];
const typeJ = (t: Row) => Object.fromEntries(TYPE_KEYS.map((k) => [k, t[k]]));
const patientJ = (p: Row) => ({ id: p.id, name: p.display_name, alias: p.alias, service_type_id: p.service_type_id, custom_rate: p.custom_rate,
  studio_id: p.studio_id, payment_account_id: p.payment_account_id, enpap_mode: p.enpap_mode, frequency: p.frequency,
  usual_weekday: p.usual_weekday, archived: p.archived, anonymized: p.anonymized });
const byCode = (table: string, code: string) => db.by(table, "code", code);
/** Ordinamento come SQLite (stabile su rowid per i pari merito). */
const ordered = (table: string, key: (r: Row) => unknown, desc = false) =>
  sortBy(db.rows(table), (r) => [key(r) as string, desc ? -r.id : r.id], desc).map((x) => x);

// --- configurazione ---------------------------------------------------------
route("GET", "/api/bootstrap", () => {
  const t = today();
  const rule = CL.distributionRule(t);
  const keys = [...EDITABLE_SETTINGS, "profile", "confirmations", "app_start"];
  return {
    accounts: sortBy(db.rows("bank_accounts"), (a) => [a.sort, a.id]).filter((a) => a.kind !== "external").map(accountJ),
    envelopes: sortBy(db.rows("savings_containers"), (e) => [e.sort, e.id]).map((e) => ({ code: e.code, name: e.name, kind: e.kind, active: e.active,
      icon: e.icon, accepted_accounts: e.accepted_accounts })),
    studios: db.rows("studios").map((s) => ({ id: s.id, name: s.name, active: s.active })),
    service_types: sortBy(db.rows("service_types"), (x) => [x.sort, x.id]).map(typeJ),
    patients: sortBy(db.rows("patients"), (p) => [p.display_name, p.id]).map(patientJ),
    settings: Object.fromEntries(keys.map((k) => [k, getSetting(k)])),
    onboarding: ON.state(),
    status_labels: LABELS,
    today: t,
    distribution: { casa_bp: rule.casaBp, risparmi_bp: rule.risparmiBp, libero_bp: rule.liberoBp },
  };
});

route("PUT", "/api/settings", ({ body }) => {
  const b = vDict(body, "body");
  for (const [k, v] of Object.entries(b)) {
    if (!EDITABLE_SETTINGS.includes(k)) throw bad(`impostazione non modificabile: ${k}`);
    setSetting(k, v);
  }
  L.audit("update", "settings", null, { chiavi: Object.keys(b).sort() });
  return { ok: true };
});

const ACCOUNT_IN = { name: ["str", true, undefined, { max: 80 }], kind: ["str", false, "bank"], code: ["str?", false], included_in_parent: ["bool?", false],
  active: ["bool", false, true] } as const;

route("POST", "/api/accounts", ({ body }) => {
  const b = parse(body, ACCOUNT_IN as any);
  if (!["bank", "cash", "savings"].includes(b.kind)) throw bad("tipo conto non valido");
  const code = String(b.code || b.name).toUpperCase().replace(/ /g, "_").slice(0, 30);
  if (byCode("bank_accounts", code)) throw bad("codice già esistente");
  const a = db.insert("bank_accounts", { code, name: b.name, kind: b.kind, sort: 60 });
  L.audit("create", "account", code);
  return accountJ(a);
});

route("PUT", "/api/accounts/{code}", ({ params, body }) => {
  const b = parse(body, ACCOUNT_IN as any);
  const a = byCode("bank_accounts", params.code);
  if (!a || a.kind === "external") throw notFound("conto inesistente");
  a.name = b.name;
  a.active = b.active;
  if (b.included_in_parent != null) a.included_in_parent = b.included_in_parent;
  L.audit("update", "account", params.code);
  return accountJ(a);
});

const STUDIO_IN = { name: ["str", true, undefined, { max: 80 }], active: ["bool", false, true], monthly_rent: ["int?", false], rent_day: ["int?", false] } as const;

route("POST", "/api/studios", ({ body }) => {
  const b = parse(body, STUDIO_IN as any);
  if (db.by("studios", "name", b.name)) throw new HttpError(500, "Errore interno");
  const st = db.insert("studios", { name: b.name, active: b.active });
  if (b.monthly_rent) {
    const env = byCode("savings_containers", "STUDI")!;
    const cat = db.by("expense_categories", "envelope_id", env.id)!;
    db.insert("recurring_expenses", { name: `Studio ${b.name}`, category_id: cat.id, envelope_id: env.id, account_id: byCode("bank_accounts", "SELLA")!.id,
      studio_id: st.id, frequency: "monthly", day: b.rent_day, amount: b.monthly_rent, start_date: maxD(today(), "2027-01-01"), priority: 3,
      date_confirmed: !!b.rent_day });
  }
  L.audit("create", "studio", st.id);
  return { id: st.id };
});

route("PUT", "/api/studios/{sid}", ({ params, body }) => {
  const sid = pInt(params.sid, "sid");
  const b = parse(body, STUDIO_IN as any);
  const st = db.get("studios", sid);
  if (!st) throw notFound("studio inesistente");
  st.name = b.name; st.active = b.active;
  if (!b.active) for (const r of db.filter("recurring_expenses", (r) => r.studio_id === sid)) r.end_date = r.end_date || today();
  L.audit("update", "studio", sid, { attivo: b.active });
  return { ok: true };
});

const TYPE_IN = { name: ["str", true], rate: ["int", true], billing_mode: ["str", false, "individual"], client_name: ["str?", false],
  collection_days: ["int", false, 7], invoice_day: ["int", false, 5], commission_bp: ["int", false, 0], commission_base: ["str", false, "total"],
  commission_method: ["str", false, "contanti"], commission_due_days: ["int", false, 21], enpap_mode: ["str", false, "included"], bollo: ["int", false, 0],
  default_account_id: ["int?", false], studio_id: ["int?", false], active: ["bool", false, true] } as const;

route("POST", "/api/service-types", ({ body }) => {
  const b = parse(body, TYPE_IN as any);
  const t = db.insert("service_types", { code: `T${db.rows("service_types").length + 1}_${String(b.name).slice(0, 10).toUpperCase()}`, ...b });
  L.audit("create", "service_type", t.code);
  return typeJ(t);
});

route("PUT", "/api/service-types/{tid}", ({ params, body }) => {
  const tid = pInt(params.tid, "tid");
  const b = parse(body, TYPE_IN as any);
  const t = db.get("service_types", tid);
  if (!t) throw notFound("tipologia inesistente");
  Object.assign(t, b);
  L.audit("update", "service_type", tid);
  return typeJ(t);
});

// --- pazienti ---------------------------------------------------------------
const PATIENT_IN = { name: ["str", true, undefined, { min: 1, max: 120 }], alias: ["str?", false, null, { max: 40 }], service_type_id: ["int", true],
  custom_rate: ["int?", false], studio_id: ["int?", false], payment_account_id: ["int?", false], enpap_mode: ["str?", false],
  frequency: ["str", false, "settimanale"], usual_weekday: ["int?", false], archived: ["bool", false, false] } as const;

route("POST", "/api/patients", ({ body }) => {
  const { name, ...rest } = parse(body, PATIENT_IN as any);
  const p = db.insert("patients", { display_name: String(name).trim(), ...rest });
  L.audit("create", "patient", p.id);
  return patientJ(p);
});

route("PUT", "/api/patients/{pid}", ({ params, body }) => {
  const pid = pInt(params.pid, "pid");
  const { name, ...rest } = parse(body, PATIENT_IN as any);
  const p = db.get("patients", pid);
  if (!p) throw notFound("paziente inesistente");
  p.display_name = String(name).trim();
  Object.assign(p, rest);
  L.audit("update", "patient", pid);
  return patientJ(p);
});

route("POST", "/api/patients/{pid}/anonymize", ({ params }) => {
  const pid = pInt(params.pid, "pid");
  const p = db.get("patients", pid);
  if (!p) throw notFound("paziente inesistente");
  p.display_name = p.alias || `Paziente P${String(p.id).padStart(4, "0")}`;
  p.anonymized = true;
  p.archived = true;
  L.audit("anonymize", "patient", pid);
  return patientJ(p);
});

// --- prestazioni ------------------------------------------------------------
function sessionJ(s: Row, t: D | null = null) {
  const p = s.patient_id ? db.get("patients", s.patient_id) : undefined;
  const il = S.invoiceLine(s);
  return { id: s.id, uid: s.uid, date: s.date, patient_id: s.patient_id, patient: p ? p.display_name : (s.client_label || ""),
    alias: p ? p.alias : null, service_type_id: s.service_type_id, type: S.serviceType(s).name, studio_id: s.studio_id, rate: s.rate,
    enpap_mode: s.enpap_mode, professional: s.professional, integrativo: s.integrativo, bollo: s.bollo, total: s.total, collected: s.collected,
    due: s.total - s.collected, status: S.statusOf(s, t), expected_collection: s.expected_collection ?? null, expected_invoice: s.expected_invoice_date ?? null,
    invoice_id: il ? il.invoice_id : null, monthly_billing: s.monthly_billing, commission_bp: s.commission_bp, default_account_id: s.default_account_id,
    cancelled: s.cancelled, note: s.note };
}

const ilike = (v: unknown, q: string) => v != null && String(v).toLowerCase().includes(q.toLowerCase());

route("GET", "/api/sessions", ({ query }) => {
  const start = qDate(query, "start"), end = qDate(query, "end");
  const patientId = qInt(query, "patient_id"), typeId = qInt(query, "type_id");
  const status = query.get("status"), q = query.get("q");
  const openOnly = qBool(query, "open_only"), limit = qInt(query, "limit", 300)!;
  let rows = sortBy(db.rows("service_sessions"), (s) => [s.date, s.id], true);
  if (start) rows = rows.filter((s) => s.date >= start);
  if (end) rows = rows.filter((s) => s.date <= end);
  if (patientId) rows = rows.filter((s) => s.patient_id === patientId);
  if (typeId) rows = rows.filter((s) => s.service_type_id === typeId);
  if (openOnly) rows = rows.filter((s) => !s.cancelled && s.collected < s.total);
  if (q) rows = rows.filter((s) => { const p = s.patient_id ? db.get("patients", s.patient_id) : undefined;
    return (p && (ilike(p.display_name, q) || ilike(p.alias, q))) || ilike(s.client_label, q); });
  let out = rows.slice(0, Math.max(0, Math.min(limit, 2000))).map((s) => sessionJ(s));
  if (status) out = out.filter((r) => r.status === status);
  return out;
});

const SESSION_IN = { service_type_id: ["int", true], date: ["date", true], patient_id: ["int?", false], rate: ["int?", false], enpap_mode: ["str?", false],
  studio_id: ["int?", false], client_label: ["str?", false], note: ["str?", false] } as const;

route("POST", "/api/sessions", ({ body }) => {
  const items = vList(body, "body").map((x) => parse(x, SESSION_IN as any));
  const out = items.map((b) => S.createSession({ service_type_id: b.service_type_id, when: b.date, patient_id: b.patient_id, rate: b.rate,
    enpap_mode: b.enpap_mode, studio_id: b.studio_id, client_label: b.client_label, note: b.note }));
  return out.map((s) => sessionJ(s));
});

route("PUT", "/api/sessions/{sid}", ({ params, body }) => {
  const b = parse(body, { date: ["date?", false], rate: ["int?", false], enpap_mode: ["str?", false], studio_id: ["int?", false], note: ["str?", false] });
  const s = db.get("service_sessions", pInt(params.sid, "sid"));
  if (!s) throw notFound("prestazione inesistente");
  S.updateSession(s, { when: b.date, rate: b.rate, enpap_mode: b.enpap_mode, studio_id: b.studio_id, note: b.note });
  return sessionJ(s);
});

const REASON_IN = { reason: ["str", true, undefined, { min: 1, max: 200 }] } as const;

route("POST", "/api/sessions/{sid}/cancel", ({ params, body }) => {
  const b = parse(body, REASON_IN as any);
  const s = db.get("service_sessions", pInt(params.sid, "sid"));
  if (!s) throw notFound("prestazione inesistente");
  S.cancelSession(s, b.reason);
  return sessionJ(s);
});

route("POST", "/api/sessions/duplicate-week", ({ body }) => {
  const b = parse(body, { source_week: ["date", true], target_week: ["date", true] });
  return S.duplicateWeek(weekStart(b.source_week), weekStart(b.target_week)).map((s) => sessionJ(s));
});

// --- fatture e incassi ------------------------------------------------------
function invoiceJ(i: Row) {
  const collected = S.invoiceCollected(i);
  return { id: i.id, number: i.number, date: i.date, client: i.client, period_month: i.period_month, total: i.total, professional: i.professional,
    integrativo: i.integrativo, collected, due: i.total - collected, expected_collection: i.expected_collection ?? null,
    sessions: S.invoiceLines(i).length, cancelled: i.cancelled };
}

route("GET", "/api/invoices", ({ query }) => {
  const rows = sortBy(db.rows("invoices"), (i) => [i.date, -i.id], true).map(invoiceJ);
  return qBool(query, "open_only") ? rows.filter((r) => r.due > 0) : rows;
});

route("GET", "/api/invoices/monthly-candidates", () => {
  const t = today();
  const out = [];
  for (const st of db.filter("service_types", (x) => x.billing_mode === "monthly")) {
    const months = new Map<string, Row[]>();
    for (const s of db.filter("service_sessions", (s) => s.service_type_id === st.id && !s.cancelled)) {
      if (!S.invoiceLine(s)) {
        const m = s.date.slice(0, 7);
        if (!months.has(m)) months.set(m, []);
        months.get(m)!.push(s);
      }
    }
    for (const [m, ss] of sortBy(months.entries(), ([k]) => k))
      out.push({ service_type_id: st.id, name: st.name, month: m, sessions: ss.length, total: ss.reduce((a, s) => a + s.total, 0), closed: m < t.slice(0, 7) });
  }
  return out;
});

route("POST", "/api/invoices", ({ body }) => {
  const b = parse(body, { date: ["date", true], number: ["str?", false], session_ids: ["list?", false], service_type_id: ["int?", false], month: ["str?", false] });
  let inv: Row | null = null;
  if (b.month && b.service_type_id) {
    const [y, m] = String(b.month).split("-").map(Number);
    inv = S.createMonthlyInvoice(b.service_type_id, mk(y, m, 1), b.date, b.number);
  } else {
    const ids = (b.session_ids || []).map((x: unknown, i: number) => vInt(x, `session_ids.${i}`));
    for (const sid of ids) inv = S.createInvoice([sid], b.date, b.number);
  }
  return inv ? invoiceJ(inv) : {};
});

route("POST", "/api/receipts", ({ body }) => {
  const b = parse(body, { date: ["date", true], account: ["str", true], items: ["list", true], note: ["str?", false], idem: ["str?", false, null, { max: 100 }] });
  const items: [number, number][] = [];
  for (const raw of b.items) {
    const it = parse(raw, { session_id: ["int?", false], invoice_id: ["int?", false], amount: ["int", true] });
    if (it.invoice_id) {
      const inv = db.get("invoices", it.invoice_id);
      if (!inv) throw new HttpError(500, "Errore interno");
      let left = it.amount;
      const ss = sortBy(S.invoiceLines(inv).map((l) => db.get("service_sessions", l.session_id)!), (s) => [s.date, s.id]);
      for (const s of ss) {
        const take = Math.min(s.total - s.collected, left);
        if (take > 0) { items.push([s.id, take]); left -= take; }
      }
      if (left) throw new DomainError("importo superiore al residuo della fattura");
    } else if (it.session_id) items.push([it.session_id, it.amount]);
  }
  const rec = S.registerReceipt({ when: b.date, account_code: b.account, items, note: b.note, idem: b.idem });
  return { id: rec.id, amount: rec.amount };
});

route("GET", "/api/receipts", ({ query }) => {
  const start = qDate(query, "start"), end = qDate(query, "end");
  let rows = sortBy(db.rows("receipts"), (r) => [r.date, r.id], true);
  if (start) rows = rows.filter((r) => r.date >= start);
  if (end) rows = rows.filter((r) => r.date <= end);
  return rows.slice(0, 500).map((r) => ({ id: r.id, date: r.date, amount: r.amount, account: db.get("bank_accounts", r.account_id)!.name, kind: r.kind,
    voided: r.voided, note: r.note, items: S.allocationsOf(r).map((a) => {
      const s = db.get("service_sessions", a.session_id)!;
      const p = s.patient_id ? db.get("patients", s.patient_id) : undefined;
      return { session_id: a.session_id, amount: a.amount, patient: p ? p.display_name : (s.client_label || ""), date: s.date };
    }) }));
});

route("POST", "/api/receipts/{rid}/void", ({ params, body }) => {
  const b = parse(body, REASON_IN as any);
  const r = db.get("receipts", pInt(params.rid, "rid"));
  if (!r) throw notFound("incasso inesistente");
  S.voidReceipt(r, b.reason);
  return { ok: true };
});

route("POST", "/api/refunds", ({ body }) => {
  const b = parse(body, { session_id: ["int", true], amount: ["int", true], date: ["date", true], account: ["str", true], reason: ["str", true] });
  const s = db.get("service_sessions", b.session_id);
  if (!s) throw new HttpError(500, "Errore interno");
  const r = S.refundSession(s, { when: b.date, account_code: b.account, amount: b.amount, reason: b.reason });
  return { id: r.id };
});

// --- scadenze, spese, pagamenti --------------------------------------------
function obligationJ(o: Row, paid: number) {
  const amount = OB.obAmount(o);
  return { id: o.id, name: o.name, kind: o.kind, envelope: L.envCode(o.envelope_id), due: o.due_date, amount, estimated: o.estimated_amount,
    confirmed: o.confirmed_amount, paid, open: Math.max(0, amount - paid), reliability: paid >= amount && amount ? "pagato" : o.reliability,
    date_confirmed: o.date_confirmed, components: o.components, payment_account_id: o.payment_account_id };
}

route("GET", "/api/obligations", ({ query }) => {
  const until = qDate(query, "until"), openOnly = qBool(query, "open_only", true), kind = query.get("kind");
  OB.regenerate(today());
  const paid = OB.paidByObligation();
  let rows = sortBy(db.filter("expense_obligations", (o) => !o.cancelled), (o) => [o.due_date, o.id]);
  if (until) rows = rows.filter((o) => o.due_date <= until);
  if (kind) rows = rows.filter((o) => o.kind === kind);
  const out = rows.map((o) => obligationJ(o, paid.get(o.id) ?? 0));
  return openOnly ? out.filter((r) => r.open > 0) : out;
}, true);

route("POST", "/api/obligations/{oid}/confirm", ({ params, body }) => {
  const b = parse(body, { amount: ["int?", true], note: ["str?", false] });
  const oid = pInt(params.oid, "oid");
  const o = db.get("expense_obligations", oid);
  if (!o) throw notFound("scadenza inesistente");
  o.confirmed_amount = b.amount;
  o.reliability = b.amount != null ? "confermato" : "stimato";
  o.note = b.note;
  L.audit("confirm", "obligation", oid, { stima: o.estimated_amount, confermato: b.amount });
  return { ok: true };
});

route("POST", "/api/obligations", ({ body }) => {
  const b = parse(body, { name: ["str", true], envelope: ["str", false, "ALTRE"], due: ["date", true], amount: ["int", true] });
  if (!byCode("savings_containers", b.envelope)) throw new HttpError(500, "Errore interno");
  const o = OB.addManualObligation({ name: b.name, envelope_code: b.envelope, due: b.due, amount: b.amount, funding_start: today() });
  return { id: o.id };
});

route("POST", "/api/payments", ({ body }) => {
  const b = parse(body, { date: ["date", true], account: ["str", true], items: ["list", true], document_ref: ["str?", false], idem: ["str?", false] });
  const items = b.items.map((x: unknown) => { const i = parse(x, { obligation_id: ["int", true], amount: ["int", true] }); return [i.obligation_id, i.amount] as [number, number]; });
  const p = PY.payObligations({ when: b.date, account_code: b.account, items, document_ref: b.document_ref, idem: b.idem });
  return { id: p.id };
});

route("POST", "/api/expenses/extra", ({ body }) => {
  const b = parse(body, { date: ["date", true], account: ["str", true], amount: ["int", true], description: ["str", true, undefined, { min: 1, max: 200 }],
    envelope: ["str", false, "ALTRE"], personal: ["bool", false, false], document_ref: ["str?", false], idem: ["str?", false] });
  const p = PY.extraExpense({ when: b.date, account_code: b.account, amount: b.amount, description: b.description, envelope_code: b.envelope,
    personal: b.personal, document_ref: b.document_ref, idem: b.idem });
  return { id: p.id };
});

route("GET", "/api/payments", () =>
  sortBy(db.rows("expense_payments"), (p) => [p.date, p.id], true).slice(0, 500).map((p) => ({ id: p.id, date: p.date, amount: p.amount,
    account: db.get("bank_accounts", p.account_id)!.name, description: p.description, document_ref: p.document_ref, kind: p.kind, voided: p.voided,
    items: db.filter("expense_payment_items", (i) => i.payment_id === p.id).length })));

route("POST", "/api/payments/{pid}/void", ({ params, body }) => {
  const b = parse(body, REASON_IN as any);
  const p = db.get("expense_payments", pInt(params.pid, "pid"));
  if (!p) throw notFound("pagamento inesistente");
  PY.voidPayment(p, b.reason, today());
  return { ok: true };
});

function recurringJ(r: Row) {
  return { id: r.id, name: r.name, envelope: L.envCode(r.envelope_id), frequency: r.frequency, months: r.months, day: r.day, month: r.month,
    amount: r.amount, start_date: r.start_date, end_date: r.end_date ?? null, suspended_from: r.suspended_from ?? null, suspended_to: r.suspended_to ?? null,
    priority: r.priority, date_confirmed: r.date_confirmed, active: r.active, studio_id: r.studio_id, account_id: r.account_id,
    versions: OB.versionsOf(r).map((v) => ({ valid_from: v.valid_from, amount: v.amount })) };
}

route("GET", "/api/recurring", () => sortBy(db.rows("recurring_expenses"), (r) => [r.name, r.id]).map(recurringJ));

const RECURRING_IN = { name: ["str", true], envelope: ["str", false, "ALTRE"], frequency: ["str", false, "monthly"], months: ["list", false, []],
  day: ["int?", false], month: ["int?", false], amount: ["int", true], start_date: ["date", true], end_date: ["date?", false],
  suspended_from: ["date?", false], suspended_to: ["date?", false], priority: ["int", false, 5], active: ["bool", false, true] } as const;
function parseRecurring(body: unknown) {
  const b = parse(body, RECURRING_IN as any);
  b.months = b.months.map((m: unknown, i: number) => vInt(m, `months.${i}`));
  return b;
}
const dateConfirmed = (b: Record<string, any>) => !!b.day && (b.frequency !== "annual" || !!b.month);

route("POST", "/api/recurring", ({ body }) => {
  const b = parseRecurring(body);
  const env = byCode("savings_containers", b.envelope);
  if (!env) throw new HttpError(500, "Errore interno");
  let cat = db.by("expense_categories", "envelope_id", env.id);
  if (!cat) cat = db.insert("expense_categories", { name: env.name, envelope_id: env.id });
  const r = db.insert("recurring_expenses", { name: b.name, category_id: cat.id, envelope_id: env.id, account_id: byCode("bank_accounts", "SELLA")!.id,
    frequency: b.frequency, months: b.months, day: b.day, month: b.month, amount: b.amount, start_date: b.start_date, end_date: b.end_date,
    suspended_from: b.suspended_from, suspended_to: b.suspended_to, priority: b.priority, active: b.active, date_confirmed: dateConfirmed(b) });
  L.audit("create", "recurring", r.id);
  OB.regenerate(today());
  return recurringJ(r);
});

route("PUT", "/api/recurring/{rid}", ({ params, body }) => {
  const b = parseRecurring(body);
  const rid = pInt(params.rid, "rid");
  const r = db.get("recurring_expenses", rid);
  if (!r) throw notFound("spesa inesistente");
  if (b.amount !== OB.amountAt(r, today())) db.insert("recurring_expense_versions", { expense_id: r.id, valid_from: maxD(today(), r.start_date), amount: b.amount });
  const env = byCode("savings_containers", b.envelope);
  if (!env) throw new HttpError(500, "Errore interno");
  Object.assign(r, { name: b.name, envelope_id: env.id, frequency: b.frequency, months: b.months, day: b.day, month: b.month, end_date: b.end_date,
    priority: b.priority, active: b.active, suspended_from: b.suspended_from, suspended_to: b.suspended_to, date_confirmed: dateConfirmed(b) });
  L.audit("update", "recurring", rid);
  OB.regenerate(today());
  return recurringJ(r);
});

// --- salvadanai -------------------------------------------------------------
route("GET", "/api/envelopes", () => {
  const t = today();
  OB.regenerate(t);
  return OB.envelopeView(addDays(t, 6 - weekday(t)));
}, true);

route("POST", "/api/envelopes/reassign", ({ body }) => {
  const b = parse(body, { account: ["str", true], from_env: ["str", true], to_env: ["str", true], amount: ["int", true], reason: ["str", true],
    confirm_savings: ["bool", false, false] });
  PY.reassign({ when: today(), account_code: b.account, from_env: b.from_env, to_env: b.to_env, amount: b.amount, reason: b.reason, confirm_savings: b.confirm_savings });
  return { ok: true };
});

route("POST", "/api/savings/withdraw", ({ body }) => {
  const b = parse(body, { amount: ["int", true], reason: ["str", true], confirm: ["bool", true] });
  PY.savingsWithdrawal({ when: today(), amount: b.amount, reason: b.reason, confirm: b.confirm });
  return { ok: true };
});

// --- trasferimenti ----------------------------------------------------------
route("GET", "/api/transfers/plan", () => CL.transferPlan());

route("POST", "/api/transfers/confirm", ({ body }) => {
  const b = parse(body, { from_account: ["str", true], to_account: ["str", true], amount: ["int?", false], date: ["date?", false], idem: ["str?", false],
    closure_id: ["int?", false] });
  const bt = CL.confirmTransfer({ from_code: b.from_account, to_code: b.to_account, amount: b.amount, when: b.date, idem: b.idem, closure_id: b.closure_id });
  return { id: bt.id, amount: bt.amount };
});

route("POST", "/api/transfers/manual", ({ body }) => {
  const b = parse(body, { from_account: ["str", true], to_account: ["str", true], amount: ["int", true], envelope: ["str", false, "LIBERO"], date: ["date", true],
    description: ["str", false, "Giroconto"] });
  PY.moveMoney({ when: b.date, from_code: b.from_account, to_code: b.to_account, amount: b.amount, envelope_code: b.envelope, description: b.description });
  return { ok: true };
});

route("GET", "/api/transfers", () =>
  sortBy(db.rows("bank_transfers"), (t) => [t.date, t.id], true).slice(0, 300).map((t) => ({ id: t.id, date: t.date,
    from: db.get("bank_accounts", t.from_account_id)!.name, to: db.get("bank_accounts", t.to_account_id)!.name, amount: t.amount, planned: t.planned_amount,
    status: t.status, causale: t.causale, reason: t.reason })));

route("POST", "/api/transfers/{tid}/cancel", ({ params, body }) => {
  const b = parse(body, REASON_IN as any);
  const t = db.get("bank_transfers", pInt(params.tid, "tid"));
  if (!t) throw notFound("trasferimento inesistente");
  CL.cancelTransfer(t, b.reason);
  return { ok: true };
});

// --- chiusura settimanale ---------------------------------------------------
function closurePayload(c: Row) {
  const t = today();
  const ws = c.week_start, we = c.week_end, prevWs = addDays(ws, -7);
  const weekSessions = sortBy(db.filter("service_sessions", (s) => s.date >= ws && s.date <= we), (s) => [s.date, s.id]);
  const prevSessions = db.filter("service_sessions", (s) => s.date >= prevWs && s.date < ws && !s.cancelled);
  const unpaid = sortBy(db.filter("service_sessions", (s) => !s.cancelled && s.collected < s.total && s.date <= we), (s) => [s.date, s.id]);
  OB.regenerate(t);
  const paid = OB.paidByObligation();
  const lim = addDays(we, 7);
  const due = sortBy(db.filter("expense_obligations", (o) => !o.cancelled && o.due_date <= lim), (o) => [o.due_date, o.id]);
  const openInvoices = db.filter("invoices", (i) => !i.cancelled).filter((i) => S.invoiceCollected(i) < i.total).map(invoiceJ);
  return {
    id: c.id, week_start: ws, week_end: we, status: c.status, version: c.version,
    summary: c.summary && Object.keys(c.summary).length ? c.summary : null,
    sessions: weekSessions.map((s) => sessionJ(s, t)),
    previous_week: prevSessions.map((s) => sessionJ(s, t)),
    unpaid: unpaid.filter((s) => !s.monthly_billing || !S.invoiceLine(s)).map((s) => sessionJ(s, t)),
    open_invoices: openInvoices,
    due: due.map((o) => obligationJ(o, paid.get(o.id) ?? 0)).filter((r) => r.open > 0),
    transfers: c.status === "chiusa" ? CL.transferPlan(t) : [],
  };
}

route("GET", "/api/closures/current", () => closurePayload(CL.getOrCreate(CL.closureWeekFor(today()))), true);

route("GET", "/api/closures", () =>
  sortBy(db.rows("weekly_closures"), (c) => c.week_start, true).slice(0, 104).map((c) => ({ id: c.id, week_start: c.week_start, week_end: c.week_end,
    status: c.status, summary: c.summary })));

const wsParam = (p: Record<string, string>) => weekStart(vDate(p.ws, "ws"));

route("GET", "/api/closures/{ws}", ({ params }) => closurePayload(CL.getOrCreate(wsParam(params))), true);

function advances(body: unknown): [string, number][] | null {
  const b = parse(body ?? {}, { advances: ["list", false, []] });
  const out = b.advances.map((x: unknown, i: number) => {
    const t = vList(x, `advances.${i}`);
    if (t.length !== 2) throw new HttpError(422, [{ msg: "tuple" }]);
    return [vStr(t[0], `advances.${i}.0`), vInt(t[1], `advances.${i}.1`)] as [string, number];
  });
  return out.length ? out : null;
}

route("POST", "/api/closures/{ws}/preview", ({ params, body }) => {
  const adv = advances(body);
  const c = CL.getOrCreate(wsParam(params));
  if (c.status === "chiusa") return c.summary;
  const p = CL.preview(c, adv);
  return Object.fromEntries(Object.entries(p).filter(([k]) => !k.startsWith("_")));
});

route("POST", "/api/closures/{ws}/close", ({ params, body }) => {
  const adv = advances(body);
  return CL.close(CL.getOrCreate(wsParam(params)), adv);
});

route("POST", "/api/closures/{ws}/use-reserve", ({ params }) => ({ moved: CL.useReserve(CL.getOrCreate(wsParam(params))) }));

route("POST", "/api/closures/{ws}/reopen", ({ params, body }) => {
  const b = parse(body, REASON_IN as any);
  CL.reopen(CL.getOrCreate(wsParam(params)), b.reason);
  return { ok: true };
});

// --- home, report, forecast -------------------------------------------------
route("GET", "/api/home", () => RP.home(), true);
route("GET", "/api/reports/kpis", ({ query }) => RP.kpis(qInt(query, "year") || year(today())), true);
route("GET", "/api/reports/forecast", ({ query }) => RP.forecast(Math.max(1, Math.min(qInt(query, "months", 12)!, 24))), true);
route("POST", "/api/reports/simulate", ({ query, body }) => {
  const sim = vDict(body, "body");
  return RP.simulate(Math.max(1, Math.min(qInt(query, "months", 12)!, 24)), sim);
}, false);

route("POST", "/api/reports/simulate/apply", ({ body }) => {
  const b = parse(body, { action: ["str", true], value: ["any", false, null] });
  const t = today();
  if (b.action === "savings_pct") {
    const rule = CL.distributionRule(t);
    const r = Math.trunc(vNum(b.value, "value") * 100);
    ON.setDistribution(t, rule.casaBp, r, 10000 - rule.casaBp - r);
  } else if (b.action === "stop_miodottore" || b.action === "end_school") {
    const pat = b.action === "stop_miodottore" ? "miodottore" : "scuola";
    for (const r of db.filter("recurring_expenses", (r) => ilike(r.name, pat))) {
      r.end_date = t;
      L.audit("update", "recurring", r.id, { fine: t });
    }
    OB.regenerate(t);
  } else if (b.action === "rate_increase_pct") {
    const inc = Math.trunc(vNum(b.value, "value") * 100);
    for (const st of db.filter("service_types", (x) => x.active)) st.rate = st.rate + floorDiv(st.rate * inc, 10000);
  } else throw bad("azione non supportata");
  return { ok: true };
});

route("GET", "/api/reports/breakeven", () => RP.breakeven());
route("GET", "/api/fiscal", () => fiscal.fiscalOverview(today()), true);

const TAX_ALLOWED = ["coefficient_bp", "rate_bp", "income_manual", "deductible_manual", "declared_tax", "acconti_paid_manual", "acconto_pct_bp",
  "exempt_threshold", "single_threshold", "first_split_bp", "saldo_due", "acc2_due", "note"];
const PENSION_COLS = ["sogg_rate_bp", "integr_rate_bp", "min_sogg", "min_sogg_new", "min_sogg_half", "min_sogg_low", "min_integr", "maternita",
  "acconto_pct_bp", "reduction", "compensi_manual", "official_base", "official_volume", "confirmed_sogg", "confirmed_integr", "acconto_official",
  "acconto_paid_manual", "saldo_paid_manual", "deductible_paid_manual", "note"];
const STR_COLS = ["note", "reduction", "saldo_due", "acc2_due"];

function editYear(table: string, allowed: string[], y: number, body: unknown, entity: string) {
  const row = db.get(table, y);
  if (!row) throw notFound("anno inesistente");
  const b = vDict(body, "body");
  for (const [k, v] of Object.entries(b)) {
    if (!allowed.includes(k)) throw bad(`campo non modificabile: ${k}`);
    if (k.endsWith("_due")) row[k] = v ? vDate(v, k) : v;
    else if (v == null || STR_COLS.includes(k)) row[k] = v;
    else row[k] = vInt(v, k);
  }
  L.audit("update", entity, y, { campi: Object.keys(b).sort() });
  OB.regenerate(today());
  return { ok: true };
}
route("PUT", "/api/fiscal/tax-year/{year}", ({ params, body }) => editYear("tax_years", TAX_ALLOWED, pInt(params.year, "year"), body, "tax_year"));
route("PUT", "/api/fiscal/pension-year/{year}", ({ params, body }) => editYear("pension_years", PENSION_COLS, pInt(params.year, "year"), body, "pension_year"));

const TAX_COLS = ["year", "regime", "coefficient_bp", "rate_bp", "income_manual", "deductible_manual", "declared_tax", "acconti_paid_manual", "acconto_pct_bp",
  "exempt_threshold", "single_threshold", "first_split_bp", "saldo_due", "acc2_due", "note"];
route("GET", "/api/fiscal/years", () => {
  // come Python: build_data/ensure_year_rows non viene chiamato qui, ma le righe vengono lette in ordine di anno (chiave primaria)
  const pick = (r: Row, cols: string[]) => Object.fromEntries(cols.map((c) => [c, r[c] ?? null]));
  return { tax: sortBy(db.rows("tax_years"), (r) => r.year).map((r) => pick(r, TAX_COLS)),
    pension: sortBy(db.rows("pension_years"), (r) => r.year).map((r) => pick(r, ["year", ...PENSION_COLS])) };
});

route("GET", "/api/regulatory", () =>
  sortBy(db.rows("regulatory_parameters"), (p) => [p.key, p.id]).map((p) => ({ id: p.id, key: p.key, year: p.year, label: p.label, value: p.value,
    unit: p.unit, source: p.source, last_verified: p.last_verified ?? null, status: p.status })));

route("PUT", "/api/regulatory/{pid}", ({ params, body }) => {
  const b = parse(body, { value: ["str", true], status: ["str", true], source: ["str?", false] });
  const pid = pInt(params.pid, "pid");
  const p = db.get("regulatory_parameters", pid);
  if (!p) throw new HttpError(500, "Errore interno");
  p.value = b.value; p.status = b.status;
  if (b.source) p.source = b.source;
  p.last_verified = today();
  L.audit("update", "regulatory", pid, { valore: b.value, stato: b.status });
  return { ok: true };
});

// --- riconciliazione --------------------------------------------------------
route("POST", "/api/reconciliation/check", ({ body }) => {
  const b = parse(body, { balances: ["dict", true], date: ["date?", false] });
  const bal: Record<string, number> = {};
  for (const [k, v] of Object.entries(b.balances)) bal[k] = vInt(v, `balances.${k}`);
  return RP.reconciliationCheck(bal, b.date || today());
});

route("POST", "/api/reconciliation/adjust", ({ body }) => {
  const b = parse(body, { account: ["str", true], amount: ["int", true], kind: ["str", false, "rettifica"], reason: ["str", true] });
  PY.adjustment({ when: today(), account_code: b.account, amount: b.amount, envelope_code: L.LIBERO, reason: b.reason, kind: b.kind });
  return { ok: true };
});

// --- onboarding -------------------------------------------------------------
route("GET", "/api/onboarding", () => ON.state());
route("PUT", "/api/onboarding/{step}", ({ params, body }) => ON.saveStep(pInt(params.step, "step"), vDict(body, "body")));
route("POST", "/api/onboarding/complete", () => ON.complete());

// --- copie ed esportazioni --------------------------------------------------
route("GET", "/api/backups", () => []);
route("POST", "/api/backups", () => { throw bad("Nell'app online i dati si salvano da soli: usa \"Scarica copia completa\"."); });

route("GET", "/api/export/json", ({ query }) => {
  if (!qBool(query, "confirm")) throw bad("L'esportazione completa contiene i nominativi: conferma richiesta.");
  return EX.exportJson();
}, true);
route("GET", "/api/export/csv", ({ query }) => EX.exportCsvZip(qBool(query, "include_names")), true);
route("GET", "/api/export/commercialista/{year}", ({ params }) => EX.accountantSummary(pInt(params.year, "year")), true);

route("GET", "/api/audit", ({ query }) => {
  const limit = Math.min(qInt(query, "limit", 100)!, 1000);
  return sortBy(db.rows("audit_events"), (a) => -a.id).slice(0, Math.max(0, limit)).map((a) => ({ ts: String(a.ts).replace(" ", "T"), action: a.action,
    entity: a.entity, entity_id: a.entity_id, details: a.details }));
});

export { ordered, vNum, month };
