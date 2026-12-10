/** Registro a partita doppia immutabile (port di services/ledger.py). */
import { db, DomainError } from "../ctx";
import type { Row } from "../store";
import type { D } from "../engine/dates";

export const DA_DISTRIBUIRE = "DA_DISTRIBUIRE", RISERVA = "RISERVA";
export const LIBERO = "LIBERO", CASA = "CASA", RISPARMI = "RISPARMI";
export const EXT_CLIENTI = "EXT_CLIENTI", EXT_FORNITORI = "EXT_FORNITORI", EXT_FISCO = "EXT_FISCO", EXT_ENPAP = "EXT_ENPAP";
export const EXT_PERSONALE = "EXT_PERSONALE", EXT_RETTIFICHE = "EXT_RETTIFICHE", EXT_APERTURA = "EXT_APERTURA", EXT_CENTRO = "EXT_CENTRO";

export class LedgerError extends DomainError {}

export type Line = [string, string | null, number];
export type CellMap = Map<string, number>; // "ACC|ENV"

export const accByCode = (code: string) => db.by("bank_accounts", "code", code);
export const envByCode = (code: string) => db.by("savings_containers", "code", code);
export const accCode = (id: number | null | undefined) => (id == null ? null : db.get("bank_accounts", id)?.code ?? null);
export const envCode = (id: number | null | undefined) => (id == null ? null : db.get("savings_containers", id)?.code ?? null);

export function txLines(tx: Row): Row[] { return db.filter("ledger_lines", (l) => l.tx_id === tx.id); }

export function post(when: D, kind: string, description: string, lines: Line[], o: {
  ref_type?: string | null; ref_id?: number | null; closure_id?: number | null; idem?: string | null; note?: string | null; reversal_of?: number | null;
} = {}): Row {
  if (o.idem) {
    const ex = db.by("ledger_transactions", "idempotency_key", o.idem);
    if (ex) return ex;
  }
  lines = lines.filter((l) => l[2] !== 0);
  if (lines.reduce((a, l) => a + l[2], 0) !== 0) throw new LedgerError("transazione non bilanciata");
  const resolved = lines.map(([acct, env, amount]) => {
    const a = accByCode(acct);
    if (!a) throw new LedgerError(`conto sconosciuto: ${acct}`);
    if (a.kind !== "external" && env == null) throw new LedgerError("le righe su conti reali richiedono un salvadanaio");
    let eid: number | null = null;
    if (env != null) {
      const e = envByCode(env);
      if (!e) throw new LedgerError(`salvadanaio sconosciuto: ${env}`);
      eid = e.id;
    }
    return { account_id: a.id, envelope_id: eid, amount };
  });
  const tx = db.insert("ledger_transactions", { date: when, kind, description, ref_type: o.ref_type ?? null, ref_id: o.ref_id ?? null,
    closure_id: o.closure_id ?? null, idempotency_key: o.idem ?? null, note: o.note ?? null, reversal_of: o.reversal_of ?? null });
  for (const l of resolved) db.insert("ledger_lines", { tx_id: tx.id, ...l });
  invalidateCells();
  return tx;
}

export function reverse(txId: number, when: D, description: string, idem: string | null = null): Row {
  const tx = db.get("ledger_transactions", txId);
  if (!tx) throw new LedgerError("transazione inesistente");
  if (tx.reversed_by) return db.get("ledger_transactions", tx.reversed_by)!;
  const lines: Line[] = txLines(tx).map((l) => [accCode(l.account_id)!, envCode(l.envelope_id), -l.amount]);
  const rev = post(when, `storno_${tx.kind}`.slice(0, 30), description, lines, { ref_type: tx.ref_type, ref_id: tx.ref_id,
    closure_id: tx.closure_id, idem: idem || `reverse:${tx.id}`, reversal_of: tx.id });
  tx.reversed_by = rev.id;
  return rev;
}

let cache: { s: unknown; n: number; asOf: string | null; m: CellMap } | null = null;
function invalidateCells() { cache = null; }

/** Saldo per (conto reale, salvadanaio). Chiave "ACC|ENV", in ordine di prima comparsa (come GROUP BY di SQLite: per id). */
export function cells(asOf: D | null = null): CellMap {
  const n = db.rows("ledger_lines").length;
  if (cache && cache.s === db.s && cache.n === n && cache.asOf === asOf) return new Map(cache.m);
  const txDate = new Map<number, string>();
  for (const t of db.rows("ledger_transactions")) txDate.set(t.id, t.date);
  const sums = new Map<string, number>();
  const keyOf = new Map<string, [number, number]>();
  for (const l of db.rows("ledger_lines")) {
    if (asOf != null && (txDate.get(l.tx_id) ?? "") > asOf) continue;
    const k = `${l.account_id}|${l.envelope_id}`;
    sums.set(k, (sums.get(k) ?? 0) + l.amount);
    if (!keyOf.has(k)) keyOf.set(k, [l.account_id, l.envelope_id]);
  }
  // SQLite GROUP BY account_id, envelope_id restituisce i gruppi ordinati per chiave
  const keys = [...keyOf.entries()].sort((a, b) => a[1][0] - b[1][0] || (a[1][1] ?? -1) - (b[1][1] ?? -1));
  const out: CellMap = new Map();
  for (const [k, [aid, eid]] of keys) {
    const a = db.get("bank_accounts", aid)!;
    const total = sums.get(k)!;
    if (a.kind === "external" || eid == null || !total) continue;
    out.set(`${a.code}|${envCode(eid)}`, total);
  }
  cache = { s: db.s, n, asOf, m: out };
  return new Map(out);
}

export function accountBalances(c: CellMap): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of c) { const a = k.split("|")[0]; out[a] = (out[a] ?? 0) + v; }
  return out;
}
export function envelopeBalances(c: CellMap): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of c) { const e = k.split("|")[1]; out[e] = (out[e] ?? 0) + v; }
  return out;
}

export function audit(action: string, entity: string, entityId: unknown = null, details: Record<string, unknown> = {}) {
  db.insert("audit_events", { action, entity, entity_id: entityId == null ? null : String(entityId), user_id: 1, details });
}

export function checkIntegrity(): string[] {
  const problems: string[] = [];
  const byTx = new Map<number, number>();
  for (const l of db.rows("ledger_lines")) byTx.set(l.tx_id, (byTx.get(l.tx_id) ?? 0) + l.amount);
  const unb = [...byTx.values()].filter((v) => v !== 0).length;
  if (unb) problems.push(`${unb} transazioni non bilanciate`);
  const c = cells();
  const ta = Object.values(accountBalances(c)).reduce((a, b) => a + b, 0);
  const te = Object.values(envelopeBalances(c)).reduce((a, b) => a + b, 0);
  if (ta !== te) problems.push("saldi conti e salvadanai non coincidono");
  return problems;
}
