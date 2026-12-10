/** Archivio dati in memoria, serializzabile in JSON. Sostituisce SQLite nella versione artifact.
 * Tabelle e colonne hanno gli stessi nomi del modello Python (models.py). */
export type Row = Record<string, any>;

const PK: Record<string, string> = { app_settings: "key", tax_years: "year", pension_years: "year" };
const TS = ["users", "auth_sessions", "patients", "invoices", "service_sessions", "receipts", "recurring_expenses",
  "expense_obligations", "expense_payments", "distribution_rules", "weekly_closures", "bank_transfers", "tax_payments",
  "pension_payments", "reconciliations", "ledger_transactions"];

/** Valori predefiniti come nelle colonne SQLAlchemy (default=...). */
const DEFAULTS: Record<string, Row> = {
  bank_accounts: { parent_id: null, included_in_parent: false, can_receive: true, active: true, sort: 50, note: null },
  savings_containers: { accepted_accounts: [], cash_for_payments: false, accrual: null, active: true, sort: 50, icon: null },
  ledger_transactions: { ref_type: null, ref_id: null, closure_id: null, reversal_of: null, reversed_by: null, idempotency_key: null, note: null },
  ledger_lines: { envelope_id: null },
  studios: { active: true },
  service_types: { billing_mode: "individual", client_name: null, collection_days: 7, invoice_day: 5, commission_bp: 0,
    commission_base: "total", commission_method: "contanti", commission_due_days: 21, enpap_mode: "included", bollo: 0,
    default_account_id: null, studio_id: null, active: true, sort: 50 },
  patients: { alias: null, custom_rate: null, studio_id: null, payment_account_id: null, enpap_mode: null, frequency: "settimanale",
    usual_weekday: null, archived: false, anonymized: false },
  invoices: { number: null, period_month: null, service_type_id: null, professional: 0, integrativo: 0, bollo: 0, total: 0,
    expected_collection: null, cancelled: false },
  service_sessions: { patient_id: null, client_label: null, studio_id: null, bollo: 0, monthly_billing: false, expected_invoice_date: null,
    expected_collection: null, default_account_id: null, commission_bp: 0, commission_base: "total", commission_due_days: 21,
    collected: 0, cancelled: false, cancel_reason: null, note: null },
  receipts: { kind: "incasso", note: null, voided: false, void_reason: null, ledger_tx_id: null, idempotency_key: null },
  receipt_allocations: { commission: 0 },
  recurring_expenses: { account_id: null, studio_id: null, months: [], day: null, month: null, end_date: null, suspended_from: null,
    suspended_to: null, priority: 5, date_confirmed: false, active: true },
  expense_obligations: { recurring_id: null, session_id: null, confirmed_amount: null, components: {}, reliability: "stimato", priority: 5,
    payment_account_id: null, date_confirmed: true, cancelled: false, note: null },
  expense_payments: { document_ref: null, kind: "spesa", voided: false, ledger_tx_id: null, idempotency_key: null },
  weekly_closures: { status: "aperta", version: 0, closed_at: null, allocation_tx_id: null, summary: {}, personal_spending_done: false },
  container_allocations: { obligation_id: null, active: true },
  bank_transfers: { planned_amount: null, breakdown: {}, causale: null, status: "effettuato", closure_id: null, ledger_tx_id: null, idempotency_key: null },
  tax_years: { regime: "forfettario", coefficient_bp: 7800, rate_bp: 500, income_manual: null, deductible_manual: null, declared_tax: null,
    acconti_paid_manual: null, acconto_pct_bp: 10000, exempt_threshold: 5165, single_threshold: 25752, first_split_bp: 5000,
    saldo_due: null, acc2_due: null, note: null },
  tax_payments: { expense_payment_id: null, voided: false },
  pension_years: { min_sogg: 85600, min_sogg_new: 28600, min_sogg_half: 42800, min_sogg_low: 17200, min_integr: 6600, maternita: 13000,
    acconto_pct_bp: 7000, reduction: "nessuna", compensi_manual: null, official_base: null, official_volume: null, confirmed_sogg: null,
    confirmed_integr: null, acconto_official: null, acconto_paid_manual: null, saldo_paid_manual: null, deductible_paid_manual: null, note: null },
  pension_payments: { expense_payment_id: null, voided: false },
  regulatory_parameters: { year: null, last_verified: null, status: "provvisorio" },
  forecast_scenarios: { params: {} },
  reconciliations: { resolved: false, note: null },
  users: { failed_attempts: 0, locked_until: null },
  audit_events: { user_id: null, entity_id: null, details: {} },
};

export const TABLES = Object.keys(DEFAULTS).concat(["app_settings", "auth_sessions", "expense_categories", "recurring_expense_versions",
  "invoice_lines", "expense_payment_items"]);

export type State = { schema: number; seq: Record<string, number>; t: Record<string, Row[]> };
export const SCHEMA = 1;

const clone = <T,>(x: T): T => (x == null || typeof x !== "object" ? x : JSON.parse(JSON.stringify(x)));

export function nowStamp(): string {
  return new Date().toISOString().slice(0, 19).replace("T", " ");
}

export class ConstraintError extends Error {}

/** Vincoli di unicità come nel modello. */
const UNIQUE: Record<string, string[]> = {
  bank_accounts: ["code"], savings_containers: ["code"], ledger_transactions: ["idempotency_key"], studios: ["name"],
  service_types: ["code"], service_sessions: ["uid"], invoice_lines: ["session_id"], receipts: ["idempotency_key"],
  expense_categories: ["name"], expense_obligations: ["source_key"], expense_payments: ["idempotency_key"],
  distribution_rules: ["valid_from"], weekly_closures: ["week_start"], bank_transfers: ["idempotency_key"],
  forecast_scenarios: ["key"], users: ["username"],
};

export class Store {
  s: State;
  constructor(s?: State) {
    this.s = s ?? { schema: SCHEMA, seq: {}, t: {} };
    for (const t of TABLES) this.s.t[t] ??= [];
  }
  rows(table: string): Row[] { return (this.s.t[table] ??= []); }
  insert<T extends Row>(table: string, row: T): T & Row {
    const r: Row = { ...clone(DEFAULTS[table] ?? {}), ...row };
    const pk = PK[table] ?? "id";
    if (pk === "id" && r.id == null) {
      const next = Math.max(this.s.seq[table] ?? 0, ...this.rows(table).map((x) => x.id ?? 0)) + 1;
      this.s.seq[table] = next;
      r.id = next;
    }
    if (TS.includes(table) && r.created_at == null) r.created_at = nowStamp();
    if (table === "audit_events" && r.ts == null) r.ts = nowStamp();
    for (const col of UNIQUE[table] ?? []) {
      if (r[col] != null && this.rows(table).some((x) => x[col] === r[col]))
        throw new ConstraintError(`UNIQUE constraint failed: ${table}.${col}`);
    }
    if (this.rows(table).some((x) => x[pk] === r[pk])) throw new ConstraintError(`UNIQUE constraint failed: ${table}.${pk}`);
    this.rows(table).push(r);
    return r as T & Row;
  }
  get(table: string, id: any): Row | undefined {
    const pk = PK[table] ?? "id";
    if (id == null) return undefined;
    return this.rows(table).find((x) => x[pk] === id);
  }
  find(table: string, pred: (r: Row) => boolean): Row | undefined { return this.rows(table).find(pred); }
  filter(table: string, pred: (r: Row) => boolean = () => true): Row[] { return this.rows(table).filter(pred); }
  by(table: string, col: string, val: any): Row | undefined { return this.rows(table).find((x) => x[col] === val); }
  remove(table: string, row: Row) { const a = this.rows(table); const i = a.indexOf(row); if (i >= 0) a.splice(i, 1); }
  removeWhere(table: string, pred: (r: Row) => boolean) { this.s.t[table] = this.rows(table).filter((r) => !pred(r)); }
  snapshot(): string { return JSON.stringify(this.s); }
  restore(json: string) { this.s = JSON.parse(json); for (const t of TABLES) this.s.t[t] ??= []; }
}
