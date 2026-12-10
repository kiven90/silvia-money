import { FormEvent, useState } from "react";
import { Lock } from "lucide-react";
import { api, setCsrf } from "../api";
import { Field, Notice } from "../components/ui";

export default function Login({ setup, onDone }: { setup: boolean; onDone: () => void }) {
  const [username, setUser] = useState("");
  const [password, setPw] = useState("");
  const [code, setCode] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      const r = await api.post<{ csrf: string }>(setup ? "/auth/setup" : "/auth/login", setup ? { username, password, code } : { username, password });
      setCsrf(r.csrf);
      onDone();
    } catch (x: any) {
      setErr(x.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="min-h-screen flex items-center justify-center px-4 py-10">
      <form onSubmit={submit} className="card w-full max-w-sm p-6" aria-labelledby="t">
        <div className="flex flex-col items-center mb-6">
          <img src="/icon.svg" alt="" className="h-16 w-16 mb-3" />
          <h1 id="t" className="h1">Silvia Money</h1>
          <p className="muted text-center mt-1">{setup ? "Crea il tuo accesso personale" : "Accedi per vedere le tue finanze"}</p>
        </div>
        {setup && <Notice>Inserisci il codice di attivazione mostrato all'avvio del server (file SETUP_CODE.txt).</Notice>}
        <div className="h-4" />
        {setup && (
          <Field label="Codice di attivazione" id="code">
            <input id="code" className="input uppercase" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" required />
          </Field>
        )}
        <Field label="Nome utente" id="u">
          <input id="u" className="input" value={username} onChange={(e) => setUser(e.target.value)} autoComplete="username" autoCapitalize="none" required />
        </Field>
        <Field label="Password" id="p" hint={setup ? "Almeno 10 caratteri." : undefined}>
          <input id="p" type="password" className="input" value={password} onChange={(e) => setPw(e.target.value)} autoComplete={setup ? "new-password" : "current-password"} required minLength={setup ? 10 : 1} />
        </Field>
        {err && <div className="mb-4"><Notice tone="danger">{err}</Notice></div>}
        <button className="btn-primary w-full" disabled={busy}><Lock className="h-5 w-5" />{setup ? "Crea accesso" : "Entra"}</button>
      </form>
    </div>
  );
}
