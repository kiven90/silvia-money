import { useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { api } from "../api";
import { Badge, Card, Disclosure, Field, Money, MoneyInput, Notice, PageHeader, Progress, Sheet, Spinner, toast } from "../components/ui";
import { eur, fmtDate, fmtMonth } from "../format";
import { useBoot, useLoad } from "../store";
import type { EnvelopeView } from "../types";

export default function Envelopes() {
  const { data, reload } = useLoad<EnvelopeView[]>("/envelopes");
  const [move, setMove] = useState(false);
  const [withdraw, setWithdraw] = useState(false);
  if (!data) return <Spinner />;
  const pro = data.filter((e) => e.kind === "professional");
  const personal = data.filter((e) => e.kind === "personal");
  const pending = data.find((e) => e.code === "DA_DISTRIBUIRE");
  const proTotal = pro.reduce((a, e) => a + e.balance, 0);
  return (
    <div className="space-y-6">
      <PageHeader title="Salvadanai" subtitle="Soldi già destinati: non sono spese, sono messi da parte." />
      {pending && pending.balance !== 0 && <Notice>{eur(pending.balance)} incassati sono in attesa della chiusura settimanale.</Notice>}
      <section aria-labelledby="pro">
        <div className="flex items-baseline justify-between mb-2">
          <h2 id="pro" className="h2">Per il lavoro <span className="text-sm muted font-normal">(Banca Sella)</span></h2>
          <Money cents={proTotal} />
        </div>
        <div className="space-y-3">{pro.map((e) => <EnvelopeCard key={e.code} e={e} />)}</div>
        <button className="btn-ghost w-full mt-2" onClick={() => setMove(true)}><ArrowLeftRight className="h-4 w-4" /> Sposta fondi tra salvadanai</button>
      </section>
      <section aria-labelledby="pers">
        <h2 id="pers" className="h2 mb-2">Personali</h2>
        <div className="space-y-3">
          {personal.map((e) => (
            <Card key={e.code}>
              <div className="flex justify-between items-baseline gap-3">
                <h3 className="font-semibold">{e.name}</h3>
                <Money cents={e.balance} size="lg" />
              </div>
              <p className="text-sm muted mt-1">
                {e.code === "LIBERO" && "Spendibile liberamente. Si accumula di settimana in settimana."}
                {e.code === "RISPARMI" && "Risparmi personali: non spendibili e mai usati automaticamente per coprire ammanchi."}
                {e.code === "CASA" && "Totale versato al conto comune per le spese familiari."}
              </p>
              <AccountsLine e={e} />
              {e.code === "RISPARMI" && e.balance > 0 && <button className="btn-ghost mt-2 !min-h-[40px]" onClick={() => setWithdraw(true)}>Preleva dai risparmi</button>}
            </Card>
          ))}
        </div>
      </section>
      <MoveSheet open={move} onClose={() => setMove(false)} envs={data} onDone={() => { setMove(false); reload(); }} />
      <WithdrawSheet open={withdraw} onClose={() => setWithdraw(false)} onDone={() => { setWithdraw(false); reload(); }} />
    </div>
  );
}

function AccountsLine({ e }: { e: EnvelopeView }) {
  const { accountName } = useBoot();
  const parts = Object.entries(e.by_account).filter(([, v]) => v);
  if (parts.length <= 1) return null;
  return <p className="text-xs muted mt-1">Dove sono: {parts.map(([a, v]) => `${accountName(a)} ${eur(v)}`).join(" · ")}</p>;
}

function EnvelopeCard({ e }: { e: EnvelopeView }) {
  const next = e.obligations[0];
  const target = next ? next.amount - next.paid : 0;
  const funded = next ? next.funded : 0;
  const p = target ? Math.round((funded / target) * 100) : 100;
  const risk = next?.risk;
  return (
    <Card>
      <div className="flex justify-between items-baseline gap-3">
        <h3 className="font-semibold min-w-0 truncate">{e.name}</h3>
        <span className="text-right shrink-0"><Money cents={e.balance} />{target > 0 && <span className="muted text-sm num"> / {eur(target)}</span>}</span>
      </div>
      {next ? (
        <>
          <div className="mt-3"><Progress value={p} tone={risk === "rischio" || risk === "scaduta" ? "warn" : p >= 100 ? "ok" : "petrol"} label={`Copertura ${e.name}`} /></div>
          <div className="flex justify-between text-sm mt-2 gap-2">
            <span className="muted">{p}% finanziato · prossima {fmtMonth(next.due)}</span>
            {e.weekly_quota > 0 && <span className="muted shrink-0">{eur(e.weekly_quota)}/sett.</span>}
          </div>
          {(risk === "rischio" || risk === "scaduta") && <p className="text-sm text-warn-700 mt-1">Mancano {eur(next.residual)} entro il {fmtDate(next.due)}</p>}
          <Disclosure title={<span className="text-sm">Tutte le scadenze ({e.obligations.length})</span>}>
            <ul className="text-sm divide-y divide-sand-200 dark:divide-night-700">
              {e.obligations.map((o) => (
                <li key={o.id} className="py-2 flex justify-between gap-3">
                  <span className="min-w-0">
                    <span className="block truncate">{o.name}</span>
                    <span className="muted">{fmtDate(o.due)}{!o.date_confirmed && " · data da confermare"}{o.reliability === "stimato" && " · stima"}</span>
                  </span>
                  <span className="text-right shrink-0 num">{eur(o.amount - o.paid)}<span className="block text-xs muted">coperti {eur(o.funded)}</span></span>
                </li>
              ))}
            </ul>
          </Disclosure>
        </>
      ) : (
        <p className="text-sm muted mt-1">Nessuna scadenza collegata.</p>
      )}
      <AccountsLine e={e} />
    </Card>
  );
}

function MoveSheet({ open, onClose, envs, onDone }: { open: boolean; onClose: () => void; envs: EnvelopeView[]; onDone: () => void }) {
  const [from, setFrom] = useState("RISERVA");
  const [to, setTo] = useState("SCUOLA");
  const [amount, setAmount] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const src = envs.find((e) => e.code === from);
  const account = src ? Object.entries(src.by_account).sort((a, b) => b[1] - a[1])[0]?.[0] : undefined;
  return (
    <Sheet open={open} onClose={onClose} title="Sposta fondi tra salvadanai"
      footer={<button className="btn-primary w-full" disabled={!amount || !reason || !account} onClick={async () => {
        try { await api.post("/envelopes/reassign", { account, from_env: from, to_env: to, amount, reason }); toast("Fondi spostati"); onDone(); } catch (e: any) { toast(e.message, "danger"); }
      }}>Sposta</button>}>
      <p className="muted mb-3">È solo una nuova destinazione dei soldi, non un movimento bancario. Resta tracciato.</p>
      <Field label="Da" id="mf"><select id="mf" className="input" value={from} onChange={(e) => setFrom(e.target.value)}>{envs.filter((e) => e.balance > 0 && e.code !== "RISPARMI").map((e) => <option key={e.code} value={e.code}>{e.name} ({eur(e.balance)})</option>)}</select></Field>
      <Field label="A" id="mt"><select id="mt" className="input" value={to} onChange={(e) => setTo(e.target.value)}>{envs.filter((e) => e.code !== from && e.code !== "DA_DISTRIBUIRE").map((e) => <option key={e.code} value={e.code}>{e.name}</option>)}</select></Field>
      <Field label="Importo" id="ma"><MoneyInput id="ma" value={amount} onChange={setAmount} /></Field>
      <Field label="Motivo" id="mr"><input id="mr" className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
    </Sheet>
  );
}

function WithdrawSheet({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [amount, setAmount] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState(false);
  return (
    <Sheet open={open} onClose={onClose} title="Preleva dai risparmi"
      footer={<button className="btn-danger w-full" disabled={!amount || !reason || !confirm} onClick={async () => {
        try { await api.post("/savings/withdraw", { amount, reason, confirm }); toast("Prelievo registrato"); onDone(); } catch (e: any) { toast(e.message, "danger"); }
      }}>Conferma prelievo</button>}>
      <Notice tone="warn">I soldi passano dai risparmi alla tua disponibilità libera. L'operazione resta registrata.</Notice>
      <div className="h-3" />
      <Field label="Importo" id="wa"><MoneyInput id="wa" value={amount} onChange={setAmount} /></Field>
      <Field label="Motivo" id="wr"><input id="wr" className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      <label className="flex items-center gap-3 min-h-[48px]"><input type="checkbox" className="h-6 w-6" checked={confirm} onChange={(e) => setConfirm(e.target.checked)} /> Confermo di voler prelevare dai risparmi</label>
    </Sheet>
  );
}

export { Badge };
