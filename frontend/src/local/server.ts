/** Punto d'ingresso del backend locale: esegue una richiesta /api come farebbe il server. */
import { db, setDb } from "./ctx";
import { Store, type State } from "./store";
import { match, errorOut, type Req } from "./http";
import { seed } from "./services/catalog";
import "./api";

export type LocalResponse = { status: number; type: string; text?: string; b64?: string; filename?: string };

export function init(state?: State | null) {
  setDb(new Store(state ?? undefined));
  seed();
  db.rows("users");
}

function b64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Esegue la richiesta in modo transazionale: in caso di errore (o di rotta di sola lettura) i dati tornano come prima. */
export function handle(method: string, path: string, query: string, body: string | null): { res: LocalResponse; changed: boolean } {
  const m = match(method, path);
  if (!m) return { res: { status: 404, type: "application/json", text: JSON.stringify({ detail: "Not Found" }) }, changed: false };
  const [r, params] = m;
  const before = db.snapshot();
  const req: Req = { params, query: new URLSearchParams(query), body: null };
  try {
    req.body = body ? JSON.parse(body) : null;
    const out = r.h(req) as any;
    if (!r.commit) db.restore(before);
    const changed = r.commit && db.snapshot() !== before;
    if (out && out.__raw) {
      const raw = out.__raw;
      return { res: raw.bytes ? { status: 200, type: raw.type, b64: b64(raw.bytes), filename: raw.filename }
        : { status: 200, type: raw.type, text: raw.text, filename: raw.filename }, changed };
    }
    return { res: { status: 200, type: "application/json", text: JSON.stringify(out ?? null) }, changed };
  } catch (e) {
    db.restore(before);
    const { status, body: b } = errorOut(e);
    return { res: { status, type: "application/json", text: JSON.stringify(b) }, changed: false };
  }
}
