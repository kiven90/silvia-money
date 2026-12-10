/** Esportazioni (port della parte esportazioni di services/backup.py). */
import { db, today, nowRome } from "../ctx";
import { TABLES, type Row } from "../store";
import { year, month } from "../engine/dates";
import { sortBy } from "../engine/cmp";
import * as fiscal from "./fiscal";
import * as L from "./ledger";
import { receiptsByYear } from "./sessions";

export type Raw = { __raw: { type: string; bytes?: Uint8Array; text?: string; filename: string } };

export function exportJson() {
  const tables: Record<string, Row[]> = {};
  for (const t of TABLES) {
    if (t === "auth_sessions" || t === "users") continue;
    tables[t] = db.rows(t).map((r) => ({ ...r }));
  }
  const data = { format: "silvia-money-export", version: 1, exported_at: nowRome(), tables };
  L.audit("export", "json", null);
  return data;
}

function patientLabel(p: Row | undefined, includeNames: boolean): string {
  if (!p) return "";
  if (includeNames && !p.anonymized) return p.display_name;
  return p.alias || `P${String(p.id).padStart(4, "0")}`;
}

const pyStr = (v: unknown) => (v === true ? "True" : v === false ? "False" : v == null ? "" : String(v));
function csv(header: string[], rows: unknown[][]): string {
  const cell = (v: unknown) => {
    const s = pyStr(v);
    return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [header, ...rows].map((r) => r.map(cell).join(";") + "\r\n").join("");
}
const e = (c: number) => (c / 100).toFixed(2).replace(".", ",");

// --- zip (metodo "stored", senza compressione) ---
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
export function zip(files: [string, string][]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nb = enc.encode(name), data = enc.encode(content), crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true); h.setUint16(4, 20, true); h.setUint16(6, 0x0800, true); h.setUint16(8, 0, true);
    h.setUint16(10, 0, true); h.setUint16(12, 0x21, true); h.setUint32(14, crc, true); h.setUint32(18, data.length, true);
    h.setUint32(22, data.length, true); h.setUint16(26, nb.length, true); h.setUint16(28, 0, true);
    parts.push(new Uint8Array(h.buffer), nb, data);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true); c.setUint16(4, 20, true); c.setUint16(6, 20, true); c.setUint16(8, 0x0800, true); c.setUint16(10, 0, true);
    c.setUint16(12, 0, true); c.setUint16(14, 0x21, true); c.setUint32(16, crc, true); c.setUint32(20, data.length, true); c.setUint32(24, data.length, true);
    c.setUint16(28, nb.length, true); c.setUint32(42, offset, true);
    central.push(new Uint8Array(c.buffer), nb);
    offset += 30 + nb.length + data.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true); end.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(end.buffer)];
  const out = new Uint8Array(all.reduce((a, b) => a + b.length, 0));
  let p = 0;
  for (const b of all) { out.set(b, p); p += b.length; }
  return out;
}

export function exportCsvZip(includeNames: boolean): Raw {
  const byDate = (t: string) => sortBy(db.rows(t), (r) => [r.date, r.id]);
  const files: [string, string][] = [
    ["prestazioni.csv", csv(["id", "data", "paziente", "tipologia", "compenso", "integrativo", "bollo", "totale", "incassato", "annullata"],
      byDate("service_sessions").map((s) => [s.uid, s.date, patientLabel(s.patient_id ? db.get("patients", s.patient_id) : undefined, includeNames),
        db.get("service_types", s.service_type_id)!.name, e(s.professional), e(s.integrativo), e(s.bollo), e(s.total), e(s.collected), s.cancelled]))],
    ["incassi.csv", csv(["id", "data", "importo", "conto", "tipo", "annullato"],
      byDate("receipts").map((r) => [r.id, r.date, e(r.amount), r.account_id, r.kind, r.voided]))],
    ["pagamenti.csv", csv(["id", "data", "importo", "descrizione", "documento", "tipo", "annullato"],
      byDate("expense_payments").map((p) => [p.id, p.date, e(p.amount), p.description, p.document_ref || "", p.kind, p.voided]))],
    ["trasferimenti.csv", csv(["id", "data", "da", "a", "importo", "causale", "stato"],
      byDate("bank_transfers").map((t) => [t.id, t.date, t.from_account_id, t.to_account_id, e(t.amount), t.causale || "", t.status]))],
  ];
  L.audit("export", "csv", null, { nomi: includeNames });
  return { __raw: { type: "application/zip", bytes: zip(files), filename: "silvia-money-csv.zip" } };
}

export function accountantSummary(y: number) {
  const r = receiptsByYear().get(y) ?? {};
  const ov = fiscal.fiscalOverview(today());
  const yrow: Record<string, any> = ov.years.find((x) => x.year === y) ?? {};
  const monthly: Record<number, number> = {};
  for (const rec of db.filter("receipts", (x) => !x.voided)) if (year(rec.date) === y) monthly[month(rec.date)] = (monthly[month(rec.date)] ?? 0) + rec.amount;
  const taxes = db.filter("tax_payments", (t) => !t.voided && year(t.date) === y).map((t) => ({ data: t.date, anno_imposta: t.tax_year, tipo: t.kind, importo: t.amount }));
  const pens = db.filter("pension_payments", (p) => !p.voided && year(p.date) === y).map((p) => ({ data: p.date, anno_reddito: p.income_year, tipo: p.kind,
    importo: p.amount, deducibile: p.deductible }));
  L.audit("export", "accountant_summary", y);
  return {
    anno: y, compensi_incassati: r.professional ?? 0, bolli_addebitati: r.bollo ?? 0, contributo_integrativo_incassato: r.integrativo ?? 0,
    contributo_integrativo_dovuto_stimato: r.integr_due ?? 0, totale_incassato: r.total ?? 0, compensi_al_centro_maturati: r.commission ?? 0,
    incassi_mensili: Array.from({ length: 12 }, (_, i) => ({ mese: i + 1, importo: monthly[i + 1] ?? 0 })),
    contributi_previdenziali_versati: pens, contributi_deducibili_versati: pens.reduce((a, p) => a + p.deducibile, 0),
    versamenti_imposta: taxes, stima_imposta_anno: yrow.tax_effective ?? null, affidabilita_stima: yrow.tax_reliability ?? null,
    dati_mancanti: yrow.missing ?? [], nota: "Strumento di pianificazione: non sostituisce la dichiarazione dei redditi.",
  };
}
