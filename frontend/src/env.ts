/** Modalità artifact: il backend (port TypeScript in src/local) gira nel browser e i dati stanno sullo spazio dati di Claude. */
export const EMBEDDED = import.meta.env.VITE_EMBEDDED === "1";

export type BridgeResponse = { status: number; type: string; text?: string; b64?: string; filename?: string };
export type Bridge = {
  request(method: string, path: string, query: string, body: string | null): Promise<BridgeResponse>;
  saveFile(filename: string, blob: Blob): Promise<void>;
  exportDb(): Promise<void>;
  importDb(file: File): Promise<void>;
  syncState(): { saving: boolean; error: string | null; lastSaved: number | null };
};
declare global {
  interface Window { silvia?: Bridge; silviaReady?: Promise<void> }
}

export const ls = {
  get(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } },
  set(k: string, v: string) { try { localStorage.setItem(k, v); } catch { /* non disponibile */ } },
};
