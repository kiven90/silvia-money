/** Mini-router con validazione dei dati in ingresso (equivalente a FastAPI + Pydantic). */
import { DomainError } from "./ctx";

export class HttpError extends Error {
  constructor(public status: number, public detail: unknown) { super(typeof detail === "string" ? detail : "errore di validazione"); }
}
export const notFound = (msg: string) => new HttpError(404, msg);
export const bad = (msg: string) => new HttpError(400, msg);

export type Req = { params: Record<string, string>; query: URLSearchParams; body: any };
export type Out = { json?: unknown; raw?: { type: string; text?: string; bytes?: Uint8Array; filename?: string } };
type Handler = (r: Req) => unknown;
type Route = { method: string; re: RegExp; keys: string[]; h: Handler; commit: boolean };
export const routes: Route[] = [];

/** commit=false: le modifiche fatte durante la richiesta vengono annullate (come una sessione senza commit). */
export function route(method: string, path: string, h: Handler, commit = method !== "GET") {
  const keys: string[] = [];
  const re = new RegExp("^" + path.replace(/\{(\w+)\}/g, (_, k) => { keys.push(k); return "([^/]+)"; }) + "$");
  routes.push({ method, re, keys, h, commit });
}

export function match(method: string, path: string): [Route, Record<string, string>] | null {
  for (const r of routes) {
    if (r.method !== method) continue;
    const m = r.re.exec(path);
    if (m) return [r, Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]))];
  }
  return null;
}

// --- validazione (stessa semantica "lax" di Pydantic) ---
const v422 = (field: string, msg: string) => new HttpError(422, [{ loc: ["body", field], msg }]);

export function vInt(v: unknown, field: string): number {
  if (typeof v === "number" && Number.isInteger(v)) return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "string" && /^\s*[-+]?\d+\s*$/.test(v)) return Number(v);
  throw v422(field, "Input should be a valid integer");
}
export function vNum(v: unknown, field: string): number {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  throw v422(field, "Input should be a valid number");
}
export function vStr(v: unknown, field: string, min = 0, max = Infinity): string {
  if (typeof v !== "string") throw v422(field, "Input should be a valid string");
  if (v.length < min || v.length > max) throw v422(field, "String length not valid");
  return v;
}
export function vBool(v: unknown, field: string): boolean {
  if (typeof v === "boolean") return v;
  if (v === 0 || v === 1) return !!v;
  if (typeof v === "string") {
    const s = v.toLowerCase();
    if (["true", "1", "yes", "on", "y", "t"].includes(s)) return true;
    if (["false", "0", "no", "off", "n", "f"].includes(s)) return false;
  }
  throw v422(field, "Input should be a valid boolean");
}
export function vDate(v: unknown, field: string): string {
  if (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v)) {
    const d = new Date(v + "T00:00:00Z");
    if (!isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v) return v;
  }
  throw v422(field, "Input should be a valid date");
}
export function vList(v: unknown, field: string): unknown[] {
  if (!Array.isArray(v)) throw v422(field, "Input should be a valid list");
  return v;
}
export function vDict(v: unknown, field: string): Record<string, unknown> {
  if (v == null || typeof v !== "object" || Array.isArray(v)) throw v422(field, "Input should be a valid dictionary");
  return v as Record<string, unknown>;
}

type Spec = Record<string, [kind: string, required: boolean, def?: unknown, extra?: { min?: number; max?: number }]>;
/** Valida un oggetto secondo uno schema: tipo "int" | "num" | "str" | "bool" | "date" | "list" | "dict" | "any", con "?" per i nullable. */
export function parse(body: unknown, spec: Spec): Record<string, any> {
  const b = vDict(body ?? {}, "body");
  const out: Record<string, any> = {};
  for (const [k, [kindRaw, required, def, extra]] of Object.entries(spec)) {
    const nullable = kindRaw.endsWith("?");
    const kind = kindRaw.replace("?", "");
    if (!(k in b) || b[k] === undefined) {
      if (required) throw v422(k, "Field required");
      out[k] = def === undefined ? null : JSON.parse(JSON.stringify(def));
      continue;
    }
    const v = b[k];
    if (v === null) {
      if (!nullable) throw v422(k, "Input should not be null");
      out[k] = null;
      continue;
    }
    out[k] = kind === "int" ? vInt(v, k) : kind === "num" ? vNum(v, k) : kind === "str" ? vStr(v, k, extra?.min, extra?.max)
      : kind === "bool" ? vBool(v, k) : kind === "date" ? vDate(v, k) : kind === "list" ? vList(v, k) : kind === "dict" ? vDict(v, k) : v;
  }
  return out;
}

export function qInt(q: URLSearchParams, k: string, def: number | null = null): number | null {
  const v = q.get(k);
  if (v == null || v === "") return def;
  return vInt(v, k);
}
export function qBool(q: URLSearchParams, k: string, def = false): boolean {
  const v = q.get(k);
  if (v == null) return def;
  return vBool(v, k);
}
export function qDate(q: URLSearchParams, k: string): string | null {
  const v = q.get(k);
  if (v == null || v === "") return null;
  return vDate(v, k);
}
export function pInt(v: string, k: string) { return vInt(v, k); }

export function errorOut(e: unknown): { status: number; body: unknown } {
  if (e instanceof HttpError) return { status: e.status, body: { detail: e.detail } };
  if (e instanceof DomainError) return { status: 400, body: { detail: e.message } };
  console.error(e);
  return { status: 500, body: { detail: "Errore interno" } };
}
