import { BP_ONE, divRound, mulBp, prorate } from "./money";

export const ENPAP_INCLUDED = "included";
export const ENPAP_ADDED = "added";
export type Price = { professional: number; integrativo: number; bollo: number; total: number };
export type Parts = { professional: number; integrativo: number; bollo: number };
export const partsTotal = (p: Parts) => p.professional + p.integrativo + p.bollo;

export function computePrice(rate: number, enpapMode: string, integrBp: number, bollo = 0): Price {
  if (rate < 0) throw new Error("tariffa negativa");
  let professional: number, integrativo: number;
  if (enpapMode === ENPAP_INCLUDED) {
    professional = divRound(rate * BP_ONE, BP_ONE + integrBp);
    integrativo = rate - professional;
  } else if (enpapMode === ENPAP_ADDED) {
    professional = rate;
    integrativo = mulBp(rate, integrBp);
  } else throw new Error(`modalità integrativo sconosciuta: ${enpapMode}`);
  return { professional, integrativo, bollo, total: professional + integrativo + bollo };
}

export function cumulativeParts(price: Price, collected: number): Parts {
  if (price.total === 0) return { professional: 0, integrativo: 0, bollo: 0 };
  const c = Math.max(0, Math.min(collected, price.total));
  const bollo = prorate(price.bollo, c, price.total);
  const integr = prorate(price.integrativo, c, price.total);
  return { professional: c - bollo - integr, integrativo: integr, bollo };
}

export function receiptParts(price: Price, before: number, amount: number): Parts {
  const a = cumulativeParts(price, before), b = cumulativeParts(price, before + amount);
  return { professional: b.professional - a.professional, integrativo: b.integrativo - a.integrativo, bollo: b.bollo - a.bollo };
}

export const COMMISSION_BASE_TOTAL = "total";
export const COMMISSION_BASE_PROFESSIONAL = "professional";

export function commissionOn(parts: Parts, collectedTotal: number, pctBp: number, base: string): number {
  if (pctBp <= 0) return 0;
  if (base === COMMISSION_BASE_TOTAL) return mulBp(collectedTotal, pctBp);
  if (base === COMMISSION_BASE_PROFESSIONAL) return mulBp(parts.professional, pctBp);
  throw new Error(`base commissione sconosciuta: ${base}`);
}
