/** Aritmetica monetaria esatta in centesimi interi (port di engine/money.py).
 * Importi in centesimi (numeri interi, sicuri fino a 2^53), percentuali in punti base. */
export const BP_ONE = 10000;

function assertInt(n: number) {
  if (!Number.isSafeInteger(n)) throw new Error(`valore non intero: ${n}`);
}

/** Divisione intera con arrotondamento half-up simmetrico. */
export function divRound(num: number, den: number): number {
  assertInt(num); assertInt(den);
  if (den === 0) throw new Error("denominatore nullo");
  if (den < 0) { num = -num; den = -den; }
  const sign = num < 0 ? -1 : 1;
  const a = Math.abs(num);
  let q = Math.floor(a / den);
  const r = a - q * den;
  if (r * 2 >= den) q += 1;
  return sign * q;
}

export function divCeil(num: number, den: number): number {
  if (num <= 0) return 0;
  return Math.floor((num + den - 1) / den);
}

/** Divisione con resto alla Python (floor). */
export function floorDiv(a: number, b: number): number { return Math.floor(a / b); }

export function mulBp(cents: number, bp: number): number { return divRound(cents * bp, BP_ONE); }

export function fmtEur(cents: number, symbol = true): string {
  const sign = cents < 0 ? "-" : "";
  const c = Math.abs(cents);
  const euros = Math.floor(c / 100), rest = c % 100;
  const e = String(euros).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
  const out = `${sign}${e},${String(rest).padStart(2, "0")}`;
  return symbol ? `${out} €` : out;
}

export function splitByBp(total: number, shares: number[]): number[] {
  if (shares.reduce((a, b) => a + b, 0) !== BP_ONE) throw new Error("le percentuali devono sommare a 100%");
  if (!shares.length) return [];
  const parts = shares.slice(0, -1).map((bp) => mulBp(total, bp));
  const last = total - parts.reduce((a, b) => a + b, 0);
  if (last < 0) throw new Error("ripartizione incoerente");
  return [...parts, last];
}

export function prorate(total: number, part: number, whole: number): number {
  if (whole === 0) return 0;
  return divRound(total * part, whole);
}

export const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
