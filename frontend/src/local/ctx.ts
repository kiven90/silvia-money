/** Stato globale del backend locale: archivio dati e orologio (Europe/Rome). */
import { Store } from "./store";
import type { D } from "./engine/dates";

export let db = new Store();
export function setDb(s: Store) { db = s; }

let override: D | null = null;
export function setToday(d: D | null) { override = d; }
export function today(): D {
  if (override) return override;
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}
export function nowRome(): string {
  const f = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Rome", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit" });
  return f.format(new Date()).replace(" ", "T");
}

export class DomainError extends Error {}
export class NotFound extends Error {}
