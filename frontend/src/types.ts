export type Account = { id: number; code: string; name: string; kind: string; parent_id: number | null; included_in_parent: boolean; can_receive: boolean; active: boolean };
export type Envelope = { code: string; name: string; kind: string; active: boolean; icon: string; accepted_accounts: string[] };
export type ServiceType = { id: number; code: string; name: string; rate: number; billing_mode: string; client_name: string | null; collection_days: number; invoice_day: number; commission_bp: number; commission_base: string; commission_method: string; commission_due_days: number; enpap_mode: string; bollo: number; default_account_id: number | null; studio_id: number | null; active: boolean };
export type Patient = { id: number; name: string; alias: string | null; service_type_id: number; custom_rate: number | null; studio_id: number | null; payment_account_id: number | null; enpap_mode: string | null; frequency: string; usual_weekday: number | null; archived: boolean; anonymized: boolean };
export type Studio = { id: number; name: string; active: boolean };
export type Bootstrap = {
  accounts: Account[]; envelopes: Envelope[]; studios: Studio[]; service_types: ServiceType[]; patients: Patient[];
  settings: Record<string, any>; onboarding: Onboarding; status_labels: Record<string, string>; today: string;
  distribution: { casa_bp: number; risparmi_bp: number; libero_bp: number };
};
export type Onboarding = { step: number; completed: boolean; data: Record<string, any>; steps: number; missing: string[] };
export type Session = { id: number; uid: string; date: string; patient_id: number | null; patient: string; alias: string | null; service_type_id: number; type: string; studio_id: number | null; rate: number; enpap_mode: string; professional: number; integrativo: number; bollo: number; total: number; collected: number; due: number; status: string; expected_collection: string | null; expected_invoice: string | null; invoice_id: number | null; monthly_billing: boolean; commission_bp: number; default_account_id: number | null; cancelled: boolean; note: string | null };
export type Obligation = { id: number; name: string; kind: string; envelope: string; due: string; amount: number; estimated: number; confirmed: number | null; paid: number; open: number; reliability: string; date_confirmed: boolean; components: Record<string, number>; payment_account_id: number | null };
export type Transfer = { key: string; from: string; to: string; from_name: string; to_name: string; amount: number; verb: string; text: string; breakdown: Record<string, number>; reason: string; causale: string; status: string };
export type Invoice = { id: number; number: string | null; date: string; client: string; period_month: string | null; total: number; collected: number; due: number; expected_collection: string | null; sessions: number };
export type Preview = {
  week_start: string; week_end: string; available: number; week_receipts: number; pool_negative: number; required_total: number; professional: number; uncovered: number; reserve: number; reserve_cover: number; net: number; casa: number; risparmi: number; libero: number;
  rule: { casa_bp: number; risparmi_bp: number; libero_bp: number }; advance: number; advance_reason: string | null;
  by_envelope: { code: string; name: string; amount: number }[];
  lines: { envelope: string; name: string; amount: number; required: number; priority: number; label: string }[];
  uncovered_items: { envelope: string; name: string; amount: number; label: string; due: string | null; priority: number }[];
  explanation: string[];
};
export type Closure = { id: number; week_start: string; week_end: string; status: string; version: number; summary: Preview | null; sessions: Session[]; previous_week: Session[]; unpaid: Session[]; open_invoices: Invoice[]; due: Obligation[]; transfers: Transfer[] };
export type EnvelopeView = { code: string; name: string; kind: string; icon: string; balance: number; by_account: Record<string, number>; next_due: string | null; next_amount: number | null; next_name: string | null; next_funded: number | null; weekly_quota: number; obligations: { id: number; name: string; due: string; amount: number; paid: number; funded: number; residual: number; weekly_quota: number; risk: string; reliability: string; date_confirmed: boolean }[] };
export type Home = {
  today: string; libero: number; da_distribuire: number; risparmi: number; accantonato: number;
  week: { start: string; end: string; received: number; earned: number };
  receivable: number; overdue_total: number; overdue_count: number;
  upcoming: { id: number; name: string; due: string; amount: number; funded: number; residual: number; risk: string; envelope: string }[];
  transfers: Transfer[]; closure: { week_start: string; week_end: string; status: string };
  month: { label: string; received: number; earned: number; paid: number; net: number };
  messages: { tone: string; text: string }[]; onboarding_completed: boolean; alerts: string[];
};
