/** Confronti "alla Python": tuple confrontate elemento per elemento, ordinamenti stabili. */
export type Key = (string | number | null | undefined | boolean)[] | string | number;

export function cmp(a: Key, b: Key): number {
  if (Array.isArray(a) && Array.isArray(b)) {
    const n = Math.min(a.length, b.length);
    for (let i = 0; i < n; i++) {
      const c = cmp(a[i] as Key, b[i] as Key);
      if (c) return c;
    }
    return a.length - b.length;
  }
  if (typeof a === "boolean") a = a ? 1 : 0;
  if (typeof b === "boolean") b = b ? 1 : 0;
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortBy<T>(xs: Iterable<T>, key: (x: T) => Key, reverse = false): T[] {
  const arr = [...xs];
  return arr.sort((x, y) => (reverse ? -1 : 1) * cmp(key(x), key(y)));
}

export const DATE_MAX = "9999-12-31";
