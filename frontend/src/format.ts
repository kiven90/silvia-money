/** Formattazione italiana. Gli importi viaggiano sempre in centesimi interi. */

export function eur(cents: number | null | undefined, opts: { decimals?: boolean; sign?: boolean } = {}): string {
  if (cents === null || cents === undefined) return "—";
  // Formattazione su interi: niente float, separatore delle migliaia sempre presente (anche 1.234).
  const a = Math.abs(cents);
  const int = String(Math.floor(a / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const dec = String(a % 100).padStart(2, "0");
  const s = opts.decimals === false && a % 100 === 0 ? int : `${int},${dec}`;
  const sign = cents < 0 ? "−" : opts.sign && cents > 0 ? "+" : "";
  return `${sign}${s} €`;
}

/** "1.234,56" | "60" | "60.5" -> centesimi (senza float: parsing su stringa). */
export function parseEur(input: string): number | null {
  let s = input.replace(/[€\s]/g, "");
  if (!s) return null;
  if (s.includes(",")) s = s.replace(/\./g, "").replace(",", ".");
  else if (/^-?\d{1,3}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, ""); // "4.200" = quattromiladuecento
  if (!/^-?\d+(\.\d{0,2})?$/.test(s)) return null;
  const neg = s.startsWith("-");
  if (neg) s = s.slice(1);
  const [i, d = ""] = s.split(".");
  const cents = parseInt(i || "0", 10) * 100 + parseInt((d + "00").slice(0, 2), 10);
  return neg ? -cents : cents;
}

export function centsToInput(c: number | null | undefined): string {
  if (c === null || c === undefined) return "";
  const neg = c < 0;
  const a = Math.abs(c);
  const s = `${Math.floor(a / 100)},${String(a % 100).padStart(2, "0")}`;
  return (neg ? "-" : "") + s.replace(/,00$/, "");
}

const MESI = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];
const GIORNI = ["domenica", "lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato"];

export function d(iso: string): Date {
  const [y, m, dd] = iso.slice(0, 10).split("-").map(Number);
  return new Date(y, m - 1, dd);
}
export function iso(dt: Date): string {
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, "0")}-${String(dt.getDate()).padStart(2, "0")}`;
}
export function addDays(isoDate: string, n: number): string {
  const x = d(isoDate);
  x.setDate(x.getDate() + n);
  return iso(x);
}
export function fmtDate(isoDate?: string | null): string {
  if (!isoDate) return "—";
  const x = d(isoDate);
  return `${String(x.getDate()).padStart(2, "0")}/${String(x.getMonth() + 1).padStart(2, "0")}/${x.getFullYear()}`;
}
export function fmtShort(isoDate?: string | null): string {
  if (!isoDate) return "—";
  const x = d(isoDate);
  return `${x.getDate()} ${MESI[x.getMonth()].slice(0, 3)}`;
}
export function fmtLong(isoDate: string): string {
  const x = d(isoDate);
  return `${GIORNI[x.getDay()]} ${x.getDate()} ${MESI[x.getMonth()]}`;
}
export function fmtMonth(isoDate: string): string {
  const x = d(isoDate);
  return `${MESI[x.getMonth()]} ${x.getFullYear()}`;
}
export function monthName(m: number): string {
  return MESI[m - 1];
}
export function daysBetween(a: string, b: string): number {
  return Math.round((d(b).getTime() - d(a).getTime()) / 86400000);
}
export function pct(bp: number): string {
  return `${(bp / 100).toLocaleString("it-IT", { maximumFractionDigits: 2 })}%`;
}
export function uid(): string {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}
