/** Configurazione iniziale e impostazioni (port di services/catalog.py). */
import { db } from "../ctx";
import { defaultParams } from "../engine/pension";
import type { D } from "../engine/dates";

const clone = <T,>(x: T): T => (x == null || typeof x !== "object" ? x : JSON.parse(JSON.stringify(x)));

export const ACCOUNTS: [string, string, string, number, string | null, boolean][] = [
  ["ILLIMITY", "Illimity", "bank", 10, null, true],
  ["SELLA", "Banca Sella", "bank", 20, null, true],
  ["PROGETTO", "Progetto Risparmi Silvia", "savings", 30, "ILLIMITY", false],
  ["MPS", "MPS conto comune", "family", 40, null, false],
  ["CONTANTI", "Contanti", "cash", 50, null, true],
  ["EXT_CLIENTI", "Pazienti e committenti", "external", 90, null, false],
  ["EXT_FORNITORI", "Fornitori", "external", 91, null, false],
  ["EXT_CENTRO", "Centro (commissioni)", "external", 92, null, false],
  ["EXT_FISCO", "Agenzia delle Entrate", "external", 93, null, false],
  ["EXT_ENPAP", "ENPAP", "external", 94, null, false],
  ["EXT_PERSONALE", "Spese personali", "external", 95, null, false],
  ["EXT_RETTIFICHE", "Rettifiche", "external", 96, null, false],
  ["EXT_APERTURA", "Saldi iniziali", "external", 97, null, false],
];

export const ENVELOPES: [string, string, string, string[], boolean, string | null, boolean, number, string][] = [
  ["DA_DISTRIBUIRE", "Da distribuire", "system", [], false, null, true, 0, "inbox"],
  ["CENTRO", "Compensi al centro", "professional", ["SELLA", "CONTANTI"], true, null, true, 10, "handshake"],
  ["TASSE", "Tasse", "professional", ["SELLA"], false, "tax", true, 20, "landmark"],
  ["ENPAP", "ENPAP", "professional", ["SELLA"], false, "pension", true, 30, "shield"],
  ["SCUOLA", "Scuola di psicoterapia", "professional", ["SELLA"], false, null, true, 40, "graduation-cap"],
  ["STUDI", "Affitti studi", "professional", ["SELLA", "CONTANTI"], true, null, true, 50, "building"],
  ["MIODOTTORE", "MioDottore", "professional", ["SELLA"], false, null, true, 60, "stethoscope"],
  ["ASSICURAZIONE", "Assicurazione auto", "professional", ["SELLA"], false, null, true, 70, "car"],
  ["BOLLO_AUTO", "Bollo auto", "professional", ["SELLA"], false, null, true, 80, "car"],
  ["ALTRE", "Altre spese programmate", "professional", ["SELLA"], false, null, true, 90, "calendar"],
  ["RISERVA", "Fondi non assegnati", "professional", ["SELLA"], false, null, true, 95, "archive"],
  ["SICUREZZA", "Fondo di sicurezza", "professional", ["SELLA"], false, null, false, 96, "life-buoy"],
  ["CASA", "Casa (conto comune)", "personal", ["MPS"], false, null, true, 100, "home"],
  ["RISPARMI", "Progetto Risparmi", "personal", ["PROGETTO"], false, null, true, 110, "piggy-bank"],
  ["LIBERO", "Disponibile per te", "personal", ["ILLIMITY", "CONTANTI"], false, null, true, 120, "wallet"],
];

export const STUDIOS = ["Luce Ostia", "Integra Ostia", "Luce Roma"];
export const CATEGORIES: [string, string][] = [["Scuola di psicoterapia", "SCUOLA"], ["Affitti studi", "STUDI"], ["MioDottore", "MIODOTTORE"],
  ["Assicurazione auto", "ASSICURAZIONE"], ["Bollo auto", "BOLLO_AUTO"], ["Altre spese professionali", "ALTRE"]];

export const DEFAULT_SETTINGS: Record<string, unknown> = {
  app_start: "2027-01-01",
  default_receipt_account: "ILLIMITY",
  hide_names: false,
  horizon_months: 24,
  advance_cap_bp: 5000,
  forecast_advance_enabled: true,
  min_transfer_cents: 0,
  personal_target_monthly: 0,
  typical_mix: { THERAPSY: 4, VALUTAZIONE: 1 },
  forfettario_threshold: 8500000,
  forfettario_exit_threshold: 10000000,
  enpap_installments: 1,
  auto_backup_days: 1,
  backup_keep: 10,
  profile: { piva_year: null, regime: "forfettario", rate_bp: 500, ateco: null, enpap_enrollment: null, enpap_reduction: "nessuna", rate_5_until: null },
  confirmations: { commission_base: false, school_last_year: false, expense_dates: false, enpap_mode: false, coefficient: false },
};

const ENPAP_URL_S = "https://www.enpap.it/riforma-previdenza-domande-risposte-nuovo-contributo-soggettivo/";
const ENPAP_URL_I = "https://www.enpap.it/riforma-previdenza-domande-risposte-contributo-integrativo/";
const ENPAP_URL_V = "https://www.enpap.it/come-fare-per/versare-i-contributi/";
const AE = "https://www.agenziaentrate.gov.it/";
export const REGULATORY: [string, number | null, string, string, string, string, string, string | null][] = [
  ["forfettario_coefficiente", null, "Coefficiente di redditività (ATECO 86.90.30 psicologi)", "78", "%", "https://www.agenziaentrate.gov.it/ (Legge 190/2014, allegato 4)", "provvisorio", null],
  ["forfettario_aliquota_start", null, "Aliquota sostitutiva start-up (primi 5 anni)", "5", "%", "Legge 190/2014 art. 1 c. 65", "provvisorio", null],
  ["forfettario_aliquota", null, "Aliquota sostitutiva ordinaria", "15", "%", "Legge 190/2014 art. 1 c. 64", "provvisorio", null],
  ["forfettario_soglia", null, "Soglia ricavi per accesso/permanenza", "85000", "EUR", "Legge 190/2014 art. 1 c. 54 (mod. L. 197/2022)", "provvisorio", null],
  ["forfettario_uscita_immediata", null, "Soglia uscita immediata dal regime", "100000", "EUR", "Legge 190/2014 art. 1 c. 71", "provvisorio", null],
  ["acconti_percentuale", null, "Acconto imposta (metodo storico)", "100", "%", AE, "provvisorio", null],
  ["acconti_soglia_esenzione", null, "Acconto non dovuto fino a", "51,65", "EUR", AE, "provvisorio", null],
  ["acconti_soglia_unica", null, "Acconto in unica soluzione sotto", "257,52", "EUR", AE, "provvisorio", null],
  ["acconti_ripartizione", null, "Ripartizione primo/secondo acconto (soggetti ISA)", "50/50", "%", "https://infoprecompilata.agenziaentrate.gov.it/portale/web/guest/quadro-lm", "provvisorio", null],
  ["enpap_soggettivo", 2025, "Aliquota soggettivo minima redditi 2025", "10", "%", ENPAP_URL_S, "verificato", "2026-12-10"],
  ["enpap_soggettivo", 2026, "Aliquota soggettivo minima redditi 2026 (saldo 1/10/2027)", "11", "%", ENPAP_URL_S, "verificato", "2026-12-10"],
  ["enpap_soggettivo", 2027, "Aliquota soggettivo minima redditi 2027", "12", "%", ENPAP_URL_S, "verificato", "2026-12-10"],
  ["enpap_soggettivo", 2028, "Aliquota soggettivo minima redditi 2028", "13", "%", ENPAP_URL_S, "verificato", "2026-12-10"],
  ["enpap_soggettivo", 2029, "Aliquota soggettivo minima redditi 2029", "14", "%", ENPAP_URL_S, "verificato", "2026-12-10"],
  ["enpap_soggettivo", 2030, "Aliquota soggettivo minima redditi dal 2030", "15", "%", ENPAP_URL_S, "verificato", "2026-12-10"],
  ["enpap_integrativo", 2026, "Integrativo su fatture fino al 31/12/2026", "2", "%", ENPAP_URL_I, "verificato", "2026-12-10"],
  ["enpap_integrativo", 2027, "Integrativo dal 1/1/2027 (anche su incassi 2027 di fatture 2026)", "4", "%", ENPAP_URL_I, "verificato", "2026-12-10"],
  ["enpap_min_soggettivo", null, "Soggettivo minimo ordinario", "856", "EUR", "https://www.enpap.it/come-fare-per/versare-i-contributi/ (ultimo valore pre-riforma)", "provvisorio", null],
  ["enpap_min_soggettivo_neo", null, "Soggettivo minimo neoiscritti (<=3 anni)", "286", "EUR", ENPAP_URL_V, "provvisorio", null],
  ["enpap_min_soggettivo_50", null, "Soggettivo minimo ridotto 50%", "428", "EUR", ENPAP_URL_V, "provvisorio", null],
  ["enpap_min_soggettivo_basso", null, "Soggettivo minimo reddito sotto soglia", "172", "EUR", ENPAP_URL_V, "provvisorio", null],
  ["enpap_min_integrativo", null, "Integrativo minimo", "66", "EUR", ENPAP_URL_V, "provvisorio", null],
  ["enpap_maternita", 2025, "Contributo di maternità 2025", "130", "EUR", ENPAP_URL_V, "provvisorio", null],
  ["enpap_acconto_pct", null, "Acconto ENPAP (storico) su soggettivo e integrativo anno precedente", "70", "%", ENPAP_URL_V, "provvisorio", null],
  ["enpap_scadenze", null, "Scadenze ENPAP: acconto 1/3, saldo e comunicazione 1/10", "1/3 - 1/10", "data", ENPAP_URL_V, "provvisorio", null],
];

export function getSetting(key: string, def: unknown = null): any {
  const row = db.get("app_settings", key);
  if (!row) return clone(key in DEFAULT_SETTINGS ? DEFAULT_SETTINGS[key] : def);
  return row.value;
}
export function setSetting(key: string, value: unknown) {
  const row = db.get("app_settings", key);
  if (!row) db.insert("app_settings", { key, value });
  else row.value = value;
}
export const appStart = (): D => getSetting("app_start");

export function seed() {
  if (db.rows("bank_accounts").length) return;
  const codes: Record<string, number> = {};
  for (const [code, name, kind, sort, parent, recv] of ACCOUNTS)
    codes[code] = db.insert("bank_accounts", { code, name, kind, sort, can_receive: recv, parent_id: parent ? codes[parent] : null }).id;
  const envs: Record<string, number> = {};
  for (const [code, name, kind, accepted, cash, accrual, active, sort, icon] of ENVELOPES)
    envs[code] = db.insert("savings_containers", { code, name, kind, accepted_accounts: [...accepted], cash_for_payments: cash, accrual, active, sort, icon }).id;
  const studios: Record<string, number> = {};
  for (const s of STUDIOS) studios[s] = db.insert("studios", { name: s }).id;
  db.insert("service_types", { code: "STUDIO", name: "Paziente in studio", rate: 6000, billing_mode: "individual", collection_days: 7,
    enpap_mode: "included", default_account_id: codes.ILLIMITY, sort: 10 });
  db.insert("service_types", { code: "VALUTAZIONE", name: "Valutazione neurodiagnostica", rate: 18000, billing_mode: "individual",
    collection_days: 7, commission_bp: 3000, commission_base: "total", commission_method: "contanti", commission_due_days: 21,
    enpap_mode: "included", default_account_id: codes.ILLIMITY, sort: 20 });
  db.insert("service_types", { code: "THERAPSY", name: "Therapsy", rate: 5000, billing_mode: "monthly", client_name: "Therapsy",
    collection_days: 7, invoice_day: 5, enpap_mode: "included", default_account_id: codes.ILLIMITY, sort: 30 });
  const cats: Record<string, number> = {};
  for (const [name, env] of CATEGORIES) cats[env] = db.insert("expense_categories", { name, envelope_id: envs[env] }).id;
  const start = "2027-01-01";
  const rec = (name: string, env: string, freq: string, amount: number,
    o: { months?: number[]; studio?: string; end?: D; prio?: number; day?: number; month?: number; account?: string } = {}) =>
    db.insert("recurring_expenses", { name, category_id: cats[env], envelope_id: envs[env], account_id: codes[o.account ?? "SELLA"],
      studio_id: o.studio ? studios[o.studio] : null, frequency: freq, months: o.months ?? [], day: o.day ?? null,
      month: o.month ?? null, amount, start_date: start, end_date: o.end ?? null, priority: o.prio ?? 5,
      date_confirmed: o.day != null });
  rec("Scuola di psicoterapia", "SCUOLA", "months", 87500, { months: [3, 6, 9, 12], end: "2027-12-31", prio: 2 });
  rec("Studio Luce Ostia", "STUDI", "monthly", 10000, { studio: "Luce Ostia", prio: 3, day: 5, account: "CONTANTI" });
  rec("Studio Integra Ostia", "STUDI", "monthly", 8000, { studio: "Integra Ostia", prio: 3, day: 5, account: "CONTANTI" });
  rec("Studio Luce Roma", "STUDI", "monthly", 18000, { studio: "Luce Roma", prio: 3, day: 5, account: "CONTANTI" });
  rec("MioDottore", "MIODOTTORE", "monthly", 28000, { prio: 4 });
  rec("Assicurazione auto", "ASSICURAZIONE", "annual", 35000, { prio: 4 });
  rec("Bollo auto", "BOLLO_AUTO", "annual", 15000, { prio: 4 });
  rec("Fiscozen", "ALTRE", "annual", 50000, { prio: 4, month: 12 });
  db.insert("distribution_rules", { valid_from: "2000-01-01", casa_bp: 2500, risparmi_bp: 2000, libero_bp: 5500 });
  for (let y = 2025; y < 2031; y++) {
    db.insert("tax_years", { year: y });
    const p = defaultParams(y);
    db.insert("pension_years", { year: y, sogg_rate_bp: p.soggRateBp, integr_rate_bp: p.integrRateBp });
  }
  for (const [key, year, label, value, unit, source, status, verified] of REGULATORY)
    db.insert("regulatory_parameters", { key, year, label, value, unit, source, status, last_verified: verified });
  db.insert("forecast_scenarios", { key: "prudenziale", name: "Prudenziale", params: { volume_bp: 8500, extra_delay_days: 14, receivables_bp: 9000 } });
  db.insert("forecast_scenarios", { key: "base", name: "Base", params: {} });
  db.insert("forecast_scenarios", { key: "ottimistico", name: "Ottimistico", params: { volume_bp: 11000 } });
  for (const [k, v] of Object.entries(DEFAULT_SETTINGS)) db.insert("app_settings", { key: k, value: clone(v) });
}

export function ensureYearRows(year: number) {
  if (!db.get("tax_years", year)) {
    const prev = db.get("tax_years", year - 1);
    db.insert("tax_years", { year, coefficient_bp: prev ? prev.coefficient_bp : 7800, rate_bp: prev ? prev.rate_bp : 500 });
  }
  if (!db.get("pension_years", year)) {
    const p = defaultParams(year);
    const prev = db.get("pension_years", year - 1);
    const row: Record<string, unknown> = { year, sogg_rate_bp: p.soggRateBp, integr_rate_bp: p.integrRateBp };
    if (prev) for (const f of ["min_sogg", "min_sogg_new", "min_sogg_half", "min_sogg_low", "min_integr", "maternita", "acconto_pct_bp"]) row[f] = prev[f];
    db.insert("pension_years", row);
  }
}
