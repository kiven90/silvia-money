import { EMBEDDED } from "./env";

/** Client API: cookie di sessione HttpOnly + token CSRF in header per le modifiche. */
let csrf = "";
export function setCsrf(t: string) { csrf = t; }

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

function b64ToBlob(b64: string, type: string): Blob {
  const bin = atob(b64);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return new Blob([u], { type });
}

async function embReq<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (path === "/auth/status") return { authenticated: true, setup_needed: false, csrf: "" } as T;
  const [p, q = ""] = path.split("?");
  const r = await window.silvia!.request(method, `/api${p}`, q, body === undefined ? null : JSON.stringify(body));
  if (r.status >= 400) {
    let msg = "Qualcosa non ha funzionato. Riprova.";
    try {
      const j = JSON.parse(r.text || "{}");
      if (typeof j.detail === "string") msg = j.detail;
      else if (Array.isArray(j.detail)) msg = "Controlla i dati inseriti.";
    } catch { /* non JSON */ }
    throw new ApiError(r.status, msg.charAt(0).toUpperCase() + msg.slice(1));
  }
  if (r.text !== undefined) return (r.type.includes("json") ? JSON.parse(r.text) : new Blob([r.text], { type: r.type })) as T;
  return b64ToBlob(r.b64 || "", r.type) as T;
}

async function req<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (EMBEDDED) return embReq<T>(method, path, body);
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (method !== "GET") headers["X-CSRF-Token"] = csrf;
  const res = await fetch(`/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), credentials: "same-origin", cache: "no-store" });
  if (res.status === 401 && !path.startsWith("/auth")) {
    window.dispatchEvent(new Event("silvia:logout"));
  }
  if (!res.ok) {
    let msg = "Qualcosa non ha funzionato. Riprova.";
    try {
      const j = await res.json();
      if (typeof j.detail === "string") msg = j.detail;
      else if (Array.isArray(j.detail)) msg = "Controlla i dati inseriti.";
    } catch { /* risposta non JSON */ }
    throw new ApiError(res.status, msg.charAt(0).toUpperCase() + msg.slice(1));
  }
  const ct = res.headers.get("content-type") || "";
  return (ct.includes("application/json") ? res.json() : res.blob()) as Promise<T>;
}

export const api = {
  get: <T,>(p: string) => req<T>("GET", p),
  post: <T,>(p: string, b: unknown = {}) => req<T>("POST", p, b),
  put: <T,>(p: string, b: unknown = {}) => req<T>("PUT", p, b),
  async upload<T>(p: string, file: File): Promise<T> {
    if (EMBEDDED) throw new ApiError(400, "Non disponibile nell'app online: usa Ripristina copia completa.");
    const fd = new FormData();
    fd.append("file", file);
    const res = await fetch(`/api${p}`, { method: "POST", body: fd, headers: { "X-CSRF-Token": csrf }, credentials: "same-origin" });
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))).detail || "Caricamento non riuscito");
    return res.json();
  },
};

export async function download(path: string, filename: string) {
  if (EMBEDDED) {
    const blob = await embReq<Blob | object>("GET", path);
    const b = blob instanceof Blob ? blob : new Blob([JSON.stringify(blob, null, 2)], { type: "application/json" });
    await window.silvia!.saveFile(filename, b);
    return;
  }
  const res = await fetch(`/api${path}`, { credentials: "same-origin" });
  if (!res.ok) {
    const j = await res.json().catch(() => ({}));
    throw new ApiError(res.status, j.detail || "Download non riuscito");
  }
  const blob = await res.blob();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
