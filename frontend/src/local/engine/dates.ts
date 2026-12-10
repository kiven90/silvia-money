/** Date come stringhe "YYYY-MM-DD" (port di engine/dates.py). Calcoli su giorni interi in UTC. */
export type D = string;
export const MESI = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio",
  "agosto", "settembre", "ottobre", "novembre", "dicembre"];

const DAY = 86400000;
export function toNum(d: D): number {
  const [y, m, dd] = d.split("-").map(Number);
  return Math.round(Date.UTC(y, m - 1, dd) / DAY);
}
export function fromNum(n: number): D {
  return new Date(n * DAY).toISOString().slice(0, 10);
}
export function mk(y: number, m: number, d: number): D {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
export const year = (d: D) => Number(d.slice(0, 4));
export const month = (d: D) => Number(d.slice(5, 7));
export const day = (d: D) => Number(d.slice(8, 10));
export function addDays(d: D, n: number): D { return fromNum(toNum(d) + n); }
export function diffDays(a: D, b: D): number { return toNum(a) - toNum(b); }
/** Lunedì = 0 … domenica = 6, come Python. */
export function weekday(d: D): number { return (((toNum(d) + 3) % 7) + 7) % 7; }
export function weekStart(d: D): D { return addDays(d, -weekday(d)); }
export function weekEnd(d: D): D { return addDays(weekStart(d), 6); }
export function nextSundayOnOrAfter(d: D): D { return addDays(d, (6 - weekday(d) + 7) % 7); }
export function closuresBetween(start: D, end: D): number {
  if (end <= start) return 0;
  const first = nextSundayOnOrAfter(start);
  if (first >= end) return 0;
  return Math.floor((diffDays(end, first) - 1) / 7) + 1;
}
export function daysInMonth(y: number, m: number): number { return new Date(Date.UTC(y, m, 0)).getUTCDate(); }
export function addMonths(d: D, months: number, dayOf?: number | null): D {
  const m0 = month(d) - 1 + months;
  const y = year(d) + Math.floor(m0 / 12);
  const m = ((m0 % 12) + 12) % 12 + 1;
  const target = dayOf ?? day(d);
  return mk(y, m, Math.min(target, daysInMonth(y, m)));
}
export function monthEnd(d: D): D { return mk(year(d), month(d), daysInMonth(year(d), month(d))); }
export function safeDate(y: number, m: number, d: number): D { return mk(y, m, Math.min(d, daysInMonth(y, m))); }
export function fmtIt(d: D): string { return `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}`; }
export function fmtMonth(d: D): string { return `${MESI[month(d) - 1]} ${year(d)}`; }
export const minD = (...ds: D[]) => ds.reduce((a, b) => (b < a ? b : a));
export const maxD = (...ds: D[]) => ds.reduce((a, b) => (b > a ? b : a));
/** ISO: [anno, settimana]. */
export function isoWeek(d: D): [number, number] {
  const n = toNum(d);
  const thursday = n - weekday(d) + 3;
  const y = year(fromNum(thursday));
  const jan4 = toNum(mk(y, 1, 4));
  const week1Mon = jan4 - weekday(mk(y, 1, 4));
  return [y, Math.floor((n - week1Mon) / 7) + 1];
}
