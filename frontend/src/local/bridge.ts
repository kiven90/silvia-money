/** Versione artifact: il backend gira nel browser (TypeScript) e i dati stanno nello spazio dati dell'artifact su Claude.
 * I dati sono un unico documento JSON compresso, diviso in pezzi da 150 KB identificati dal loro hash:
 * a ogni salvataggio si scrivono solo i pezzi nuovi, poi il "manifest" con la nuova versione.
 * Due dispositivi: prima di salvare si controlla che nessun altro abbia salvato nel frattempo. */
import type { Bridge } from "../env";
import { db } from "./ctx";
import { SCHEMA, TABLES, type State } from "./store";
import { init, handle } from "./server";

declare global {
  interface Window { claude?: { use(cap: string): Promise<any> } }
}

const CHUNK = 150000;
const MANIFEST = "silvia/manifest";
const st = { saving: false, error: null as string | null, lastSaved: null as number | null };
let store: any = null, version = 0, chunks: string[] = [], dirty = false, timer: any = null, saving: Promise<void> | null = null;
const device = crypto.randomUUID ? crypto.randomUUID() : String(Math.random()).slice(2);

const bootEl = document.getElementById("boot");
function say(text: string, pct?: number) {
  if (!bootEl) return;
  bootEl.querySelector("[data-msg]")!.textContent = text;
  if (pct != null) (bootEl.querySelector("[data-bar]") as HTMLElement).style.width = pct + "%";
}
const pill = document.createElement("div");
pill.className = "sync-pill";
pill.setAttribute("role", "status");
document.body.appendChild(pill);
function showSync() {
  if (st.error) { pill.textContent = st.error; pill.className = "sync-pill sync-err"; }
  else if (st.saving || dirty) { pill.textContent = "Salvataggio…"; pill.className = "sync-pill sync-on"; }
  else pill.className = "sync-pill";
}
pill.addEventListener("click", () => { if (st.error) { st.error = null; showSync(); schedule(0); } });

function applyTheme() {
  let saved: string | null = null;
  try { saved = localStorage.getItem("silvia.theme"); } catch { /* niente */ }
  const t = document.documentElement.getAttribute("data-theme");
  const dark = saved ? saved === "dark" : t ? t === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
  document.documentElement.classList.toggle("dark", dark);
}
applyTheme();
new MutationObserver(applyTheme).observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

function toB64(u8: Uint8Array) { let s = ""; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); }
function fromB64(b64: string) { const bin = atob(b64), u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u; }
async function hash(u8: Uint8Array) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", u8 as BufferSource));
  return [...h.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function withTimeout<T>(p: Promise<T>, ms: number, msg: string): Promise<T> {
  return Promise.race([p, new Promise<T>((_, rej) => setTimeout(() => rej(new Error(msg)), ms))]);
}
async function pipe(u8: Uint8Array, stream: any): Promise<Uint8Array> {
  return new Uint8Array(await new Response(new Blob([u8 as BlobPart]).stream().pipeThrough(stream)).arrayBuffer());
}
const canZip = typeof CompressionStream !== "undefined";
const pack = async (s: string) => { const u = new TextEncoder().encode(s); return canZip ? pipe(u, new CompressionStream("gzip")) : u; };
async function unpack(u: Uint8Array): Promise<string> {
  const gz = u[0] === 0x1f && u[1] === 0x8b;
  return new TextDecoder().decode(gz ? await pipe(u, new DecompressionStream("gzip")) : u);
}

async function readRemote(): Promise<{ state: State; version: number; chunks: string[] } | null> {
  const snap = await store.doc(MANIFEST).get();
  const m = snap.exists ? snap.data() : null;
  if (!m || !Array.isArray(m.chunks) || !m.chunks.length) return null;
  if (m.format !== "json") throw new Error("I dati salvati sono della versione precedente dell'app: ripristina una copia completa da Impostazioni.");
  const parts = await Promise.all(m.chunks.map((id: string) => store.doc("silvia_chunks/" + id).get()));
  const bufs = parts.map((p: any) => { if (!p.exists) throw new Error("Un pezzo dei dati manca: riprova tra poco."); return fromB64(p.data().d); });
  const size = bufs.reduce((a: number, b: Uint8Array) => a + b.length, 0);
  if (size !== m.size) throw new Error("Dati incompleti: riprova tra poco.");
  const out = new Uint8Array(size);
  let off = 0;
  for (const b of bufs) { out.set(b, off); off += b.length; }
  return { state: JSON.parse(await unpack(out)), version: m.version || 0, chunks: m.chunks };
}

async function save(): Promise<void> {
  if (saving) { await saving; if (dirty) return save(); return; }
  saving = (async () => {
    dirty = false; st.saving = true; showSync();
    const bytes = await pack(db.snapshot());
    const ids: string[] = [], pieces: Uint8Array[] = [];
    for (let off = 0; off < bytes.length; off += CHUNK) {
      const piece = bytes.subarray(off, Math.min(off + CHUNK, bytes.length));
      pieces.push(piece);
      ids.push(await hash(piece));
    }
    const have = new Set(chunks);
    for (let i = 0; i < ids.length; i++) if (!have.has(ids[i])) await store.doc("silvia_chunks/" + ids[i]).set({ d: toB64(pieces[i]) });
    const mref = store.doc(MANIFEST);
    let got = false;
    for (let k = 0; k < 20 && !got; k++) {
      const r = await mref.acquire({ holder: device, ttlMs: 20000 });
      got = r.acquired;
      if (!got) await sleep(800);
    }
    if (!got) throw new Error("Un altro dispositivo sta salvando: riprovo.");
    const cur = await mref.get();
    const cv = cur.exists && Array.isArray(cur.data().chunks) ? (cur.data().version || 0) : 0;
    if (cv !== version) {
      st.error = "Un altro dispositivo ha salvato nello stesso momento: ho caricato i suoi dati. Controlla l'ultima operazione.";
      await applyRemote();
      return;
    }
    await mref.set({ version: version + 1, chunks: ids, size: bytes.length, savedAt: new Date().toISOString(), schema: SCHEMA, format: "json" });
    const old = chunks;
    version += 1; chunks = ids; st.lastSaved = Date.now(); st.error = null;
    const keep = new Set(ids);
    for (const id of old) if (!keep.has(id)) await store.doc("silvia_chunks/" + id).delete().catch(() => undefined);
  })().catch((e) => {
    console.error(e);
    dirty = true;
    st.error = e && e.code === "quota_exceeded" ? "Spazio dati pieno: scarica una copia completa da Impostazioni → Dati."
      : "Salvataggio non riuscito, riprovo tra poco. Tocca qui per riprovare subito.";
    setTimeout(() => { if (dirty) schedule(0); }, 15000);
  }).finally(() => { saving = null; st.saving = false; showSync(); });
  return saving;
}
function schedule(ms = 1200) {
  dirty = true; showSync();
  clearTimeout(timer);
  timer = setTimeout(save, ms);
}
document.addEventListener("visibilitychange", () => { if (document.hidden && dirty) { clearTimeout(timer); save(); } });
window.addEventListener("pagehide", () => { if (dirty) { clearTimeout(timer); save(); } });

async function applyRemote() {
  const remote = await readRemote();
  if (!remote) return;
  init(remote.state);
  version = remote.version; chunks = remote.chunks;
  window.dispatchEvent(new Event("silvia:data-changed"));
}

/** Converte un'esportazione completa (di questa app o della versione installata sul computer) nello stato interno. */
export function stateFromExport(obj: any): State {
  if (!obj || obj.format !== "silvia-money-export" || typeof obj.tables !== "object") throw new Error("Il file non è una copia completa di Silvia Money.");
  for (const k of ["ledger_lines", "app_settings", "patients"]) if (!Array.isArray(obj.tables[k])) throw new Error("Il file non è una copia completa di Silvia Money.");
  const t: Record<string, any[]> = {};
  const isDT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/;
  for (const name of TABLES) {
    t[name] = (obj.tables[name] || []).map((r: any) => {
      const row = { ...r };
      for (const c of ["created_at", "ts"]) if (typeof row[c] === "string" && isDT.test(row[c])) row[c] = row[c].slice(0, 19).replace("T", " ");
      return row;
    });
  }
  return { schema: SCHEMA, seq: {}, t };
}

function exportFile(): Blob {
  const tables: Record<string, any[]> = {};
  for (const n of TABLES) if (n !== "users" && n !== "auth_sessions") tables[n] = db.rows(n);
  return new Blob([JSON.stringify({ format: "silvia-money-export", version: 1, exported_at: new Date().toISOString(), tables })], { type: "application/json" });
}

async function saveFile(filename: string, blob: Blob) {
  const dl = await window.claude!.use("downloads");
  if (!dl) throw new Error("Il download non è disponibile in questa vista.");
  await dl.save({ filename, data: blob });
}

const bridge: Bridge = {
  async request(method, path, query, body) {
    const { res, changed } = handle(method, path, query || "", body);
    if (changed) schedule();
    return res;
  },
  saveFile,
  async exportDb() {
    if (dirty || saving) { clearTimeout(timer); await save(); }
    const d = new Date(), pad = (n: number) => String(n).padStart(2, "0");
    await saveFile(`silvia-money-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}.json`, exportFile());
  },
  async importDb(file) {
    let obj: unknown;
    try { obj = JSON.parse(await file.text()); } catch { throw new Error("Il file non è una copia completa di Silvia Money (serve il file .json)."); }
    init(stateFromExport(obj));
    clearTimeout(timer);
    dirty = true;
    await save();
    window.dispatchEvent(new Event("silvia:data-changed"));
  },
  syncState: () => ({ saving: st.saving, error: st.error, lastSaved: st.lastSaved }),
};

export async function startArtifact(): Promise<void> {
  window.silvia = bridge;
  try {
    say("Apro lo spazio dati…", 10);
    for (let w = 0; w < 50 && !(window.claude && window.claude.use); w++) await sleep(100);
    if (!window.claude || !window.claude.use) throw new Error("Apri l'app da claude.ai con il tuo account: i dati sono salvati lì.");
    store = await withTimeout(window.claude.use("db"), 60000, "Lo spazio dati non risponde. Ricarica la pagina.");
    if (!store) throw new Error("Lo spazio dati non è disponibile in questa vista. Apri l'app da claude.ai con il tuo account.");
    say("Leggo i tuoi dati…", 50);
    const remote = await withTimeout(readRemote(), 45000, "I dati non arrivano. Controlla la connessione e ricarica.");
    init(remote ? remote.state : null);
    if (remote) { version = remote.version; chunks = remote.chunks; }
    else await save();
    store.doc(MANIFEST).onSnapshot((snap: any) => {
      if (snap.metadata?.fromCache || !snap.exists) return;
      const m = snap.data();
      if (Array.isArray(m.chunks) && (m.version || 0) > version && !dirty && !saving) applyRemote().catch(() => undefined);
    }, () => undefined);
    say("Pronto", 100);
    bootEl?.remove();
  } catch (e: any) {
    console.error(e);
    say("Avvio non riuscito: " + (e?.message || e) + " Ricarica la pagina.", 100);
    bootEl?.classList.add("boot-error");
    throw e;
  }
}
