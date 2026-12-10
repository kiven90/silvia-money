import { useState } from "react";
import { CheckCircle2 } from "lucide-react";
import { api } from "../api";
import { Card, Field, Money, MoneyInput, Notice, PageHeader, Segmented, Sheet, toast } from "../components/ui";
import { eur } from "../format";
import { useBoot } from "../store";

export default function Reconciliation() {
  const { boot } = useBoot();
  const accounts = boot.accounts.filter((a) => a.kind !== "family" && a.active);
  const [vals, setVals] = useState<Record<string, number | null>>({});
  const [res, setRes] = useState<any | null>(null);
  const [fix, setFix] = useState<any | null>(null);
  async function check() {
    const balances = Object.fromEntries(Object.entries(vals).filter(([, v]) => v !== null)) as Record<string, number>;
    try { setRes(await api.post("/reconciliation/check", { balances })); } catch (e: any) { toast(e.message, "danger"); }
  }
  return (
    <div className="space-y-4">
      <PageHeader title="Verifica dei saldi" subtitle="Confronta i saldi delle app bancarie con quelli che risultano qui." />
      <Card>
        {accounts.map((a) => (
          <Field key={a.code} label={a.code === "ILLIMITY" ? "Illimity (saldo del conto, senza il Progetto)" : a.kind === "cash" ? "Contanti nel portafoglio" : a.name} id={`r${a.code}`}>
            <MoneyInput id={`r${a.code}`} value={vals[a.code] ?? null} onChange={(v) => setVals({ ...vals, [a.code]: v })} allowEmpty placeholder="Saldo attuale" />
          </Field>
        ))}
        <button className="btn-primary w-full" onClick={check}>Confronta</button>
      </Card>
      {res && (res.ok ? (
        <Notice tone="ok">Tutto torna: i saldi coincidono con i tuoi registri.</Notice>
      ) : (
        <div className="space-y-3">
          {res.accounts.map((a: any) => (
            <Card key={a.code}>
              <div className="flex justify-between items-baseline"><h2 className="h2">{a.name}</h2>{a.difference === 0 ? <CheckCircle2 className="h-6 w-6 text-ok-600" aria-label="Coincide" /> : <Money cents={a.difference} className={a.difference < 0 ? "text-warn-700" : ""} />}</div>
              <p className="text-sm muted">Registri {eur(a.theoretical)} · banca {eur(a.declared)}</p>
              {a.hints.map((h: string) => <p key={h} className="text-sm mt-1">• {h}</p>)}
              {a.difference !== 0 && <button className="btn-secondary w-full mt-3" onClick={() => setFix(a)}>Registra una rettifica</button>}
            </Card>
          ))}
          <p className="text-sm muted">Se la differenza dipende da un trasferimento già fatto, confermalo da Home → Movimenti da fare: non serve una rettifica.</p>
        </div>
      ))}
      <FixSheet a={fix} onClose={() => setFix(null)} onDone={() => { setFix(null); check(); }} />
    </div>
  );
}

function FixSheet({ a, onClose, onDone }: { a: any | null; onClose: () => void; onDone: () => void }) {
  const [kind, setKind] = useState("spesa_personale");
  const [reason, setReason] = useState("");
  if (!a) return null;
  return (
    <Sheet open onClose={onClose} title={`Rettifica ${a.name}`}
      footer={<button className="btn-primary w-full" disabled={!reason} onClick={async () => {
        try { await api.post("/reconciliation/adjust", { account: a.code, amount: a.difference, kind, reason }); toast("Rettifica registrata"); onDone(); } catch (e: any) { toast(e.message, "danger"); }
      }}>Registra {eur(a.difference)}</button>}>
      <p className="muted mb-3">La rettifica agisce sulla tua disponibilità personale e resta documentata. Un incasso dimenticato va invece registrato come incasso, per non sbagliare tasse e contributi.</p>
      <Field label="Che cos'è?" id="fk">
        <Segmented ariaLabel="Tipo" value={kind as any} onChange={setKind} options={[{ value: "spesa_personale", label: "Spesa mia" }, { value: "commissioni_bancarie", label: "Banca" }, { value: "rettifica", label: "Altro" }]} />
      </Field>
      <Field label="Descrizione" id="fr"><input id="fr" className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </Sheet>
  );
}
