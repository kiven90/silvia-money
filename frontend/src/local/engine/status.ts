import type { D } from "./dates";

export const REGISTRATA = "registrata", DA_FATTURARE = "da_fatturare", FATTURATA = "fatturata", DA_INCASSARE = "da_incassare",
  PARZIALE = "parzialmente_incassata", INCASSATA = "incassata", SCADUTA = "scaduta", ANNULLATA = "annullata";
export const LABELS: Record<string, string> = {
  [REGISTRATA]: "Registrata", [DA_FATTURARE]: "Da fatturare", [FATTURATA]: "Fatturata", [DA_INCASSARE]: "Da incassare",
  [PARZIALE]: "Pagata in parte", [INCASSATA]: "Pagata", [SCADUTA]: "In ritardo", [ANNULLATA]: "Annullata",
};
export type SessionFacts = { sessionDate: D; total: number; collected: number; cancelled: boolean; monthlyBilling: boolean; invoiced: boolean; expectedCollection: D | null };

export function deriveStatus(f: SessionFacts, today: D): string {
  if (f.cancelled) return ANNULLATA;
  if (f.total > 0 && f.collected >= f.total) return INCASSATA;
  const overdue = f.expectedCollection != null && today > f.expectedCollection;
  if (f.collected > 0) return overdue ? SCADUTA : PARZIALE;
  if (overdue) return SCADUTA;
  if (f.monthlyBilling && !f.invoiced) {
    const closed = today.slice(0, 7) > f.sessionDate.slice(0, 7);
    return closed ? DA_FATTURARE : REGISTRATA;
  }
  if (f.sessionDate > today) return REGISTRATA;
  return f.invoiced ? FATTURATA : DA_INCASSARE;
}
