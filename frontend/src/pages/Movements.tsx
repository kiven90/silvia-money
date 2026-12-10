import { useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Search } from "lucide-react";
import { api } from "../api";
import { askText, Badge, Card, Empty, Field, Money, MoneyInput, PageHeader, Sheet, Spinner, cx, toast } from "../components/ui";
import { addDays, eur, fmtDate } from "../format";
import { useBoot, useLoad } from "../store";
import type { Session } from "../types";
import { ExtraExpense } from "./Closure";

const TABS = [
  { k: "prestazioni", l: "Prestazioni" }, { k: "crediti", l: "Da incassare" }, { k: "incassi", l: "Incassi" },
  { k: "spese", l: "Spese" }, { k: "trasferimenti", l: "Trasferimenti" },
];
const PERIODS = [{ k: "30", l: "Ultimi 30 giorni" }, { k: "90", l: "Ultimi 3 mesi" }, { k: "365", l: "Ultimo anno" }, { k: "all", l: "Tutto" }];

function statusTone(s: string): "ok" | "warn" | "info" | "neutral" | "danger" {
  return s === "incassata" ? "ok" : s === "scaduta" ? "warn" : s === "annullata" ? "neutral" : "info";
}

export default function Movements() {
  const [params, setParams] = useSearchParams();
  const tab = params.get("vista") || "prestazioni";
  const [q, setQ] = useState("");
  const [period, setPeriod] = useState("90");
  const { boot } = useBoot();
  const start = period === "all" ? "" : addDays(boot.today, -Number(period));
  return (
    <div>
      <PageHeader title="Movimenti" />
      <div className="flex gap-2 overflow-x-auto pb-2 -mx-4 px-4 mb-3" role="tablist">
        {TABS.map((t) => (
          <button key={t.k} role="tab" aria-selected={tab === t.k} onClick={() => setParams({ vista: t.k })}
            className={cx("shrink-0 rounded-full px-4 min-h-[44px] font-semibold text-sm", tab === t.k ? "bg-petrol-700 text-white" : "bg-white dark:bg-night-800 border border-sand-200 dark:border-night-700")}>{t.l}</button>
        ))}
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-4">
        {(tab === "prestazioni" || tab === "crediti") && (
          <label className="relative block">
            <span className="sr-only">Cerca paziente</span>
            <Search className="h-5 w-5 absolute left-3 top-1/2 -translate-y-1/2 muted" aria-hidden />
            <input className="input pl-10" placeholder="Cerca paziente" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
        )}
        {tab !== "crediti" && (
          <select className="input" value={period} onChange={(e) => setPeriod(e.target.value)} aria-label="Periodo">
            {PERIODS.map((p) => <option key={p.k} value={p.k}>{p.l}</option>)}
          </select>
        )}
      </div>
      {tab === "prestazioni" && <SessionsList q={q} start={start} />}
      {tab === "crediti" && <SessionsList q={q} start="" openOnly />}
      {tab === "incassi" && <Receipts start={start} />}
      {tab === "spese" && <Payments start={start} />}
      {tab === "trasferimenti" && <Transfers start={start} />}
    </div>
  );
}

function SessionsList({ q, start, openOnly }: { q: string; start: string; openOnly?: boolean }) {
  const { boot, patientLabel } = useBoot();
  const path = `/sessions?limit=1000${start ? `&start=${start}` : ""}${openOnly ? "&open_only=true" : ""}${q ? `&q=${encodeURIComponent(q)}` : ""}`;
  const { data, reload } = useLoad<Session[]>(path);
  const [sel, setSel] = useState<Session | null>(null);
  if (!data) return <Spinner />;
  const total = data.filter((s) => !s.cancelled).reduce((a, s) => a + (openOnly ? s.due : s.total), 0);
  return (
    <>
      <p className="muted mb-2">{data.length} prestazioni · {openOnly ? "da incassare" : "totale"} <strong className="num">{eur(total)}</strong></p>
      <Card className="!p-2">
        {data.length === 0 && <Empty>Nessuna prestazione nel periodo.</Empty>}
        <ul className="divide-y divide-sand-200 dark:divide-night-700">
          {data.map((s) => (
            <li key={s.id}>
              <button className="w-full flex items-center gap-3 px-2 py-3 text-left min-h-[56px]" onClick={() => setSel(s)}>
                <div className="min-w-0 flex-1">
                  <p className="font-medium truncate">{patientLabel(s)}</p>
                  <p className="text-sm muted truncate">{fmtDate(s.date)} · {s.type}</p>
                </div>
                <div className="text-right shrink-0">
                  <Money cents={openOnly ? s.due : s.total} />
                  <div><Badge tone={statusTone(s.status)}>{boot.status_labels[s.status] || s.status}</Badge></div>
                </div>
              </button>
            </li>
          ))}
        </ul>
      </Card>
      <SessionDetail s={sel} onClose={() => setSel(null)} onChanged={() => { setSel(null); reload(); }} />
    </>
  );
}

function SessionDetail({ s, onClose, onChanged }: { s: Session | null; onClose: () => void; onChanged: () => void }) {
  const { boot, patientLabel } = useBoot();
  const [refund, setRefund] = useState<number | null>(null);
  const [reason, setReason] = useState("");
  if (!s) return null;
  async function doRefund() {
    try {
      await api.post("/refunds", { session_id: s!.id, amount: refund, date: boot.today, account: boot.settings.default_receipt_account || "ILLIMITY", reason });
      toast("Rimborso registrato");
      onChanged();
    } catch (e: any) { toast(e.message, "danger"); }
  }
  async function cancel() {
    try { await api.post(`/sessions/${s!.id}/cancel`, { reason: reason || "Annullata" }); toast("Prestazione annullata"); onChanged(); } catch (e: any) { toast(e.message, "danger"); }
  }
  return (
    <Sheet open onClose={onClose} title={patientLabel(s)}>
      <dl className="grid grid-cols-2 gap-y-2 text-[15px]">
        <dt className="muted">Data</dt><dd className="text-right">{fmtDate(s.date)}</dd>
        <dt className="muted">Tipo</dt><dd className="text-right">{s.type}</dd>
        <dt className="muted">Compenso</dt><dd className="text-right num">{eur(s.professional)}</dd>
        <dt className="muted">Integrativo ENPAP</dt><dd className="text-right num">{eur(s.integrativo)}</dd>
        {s.bollo > 0 && <><dt className="muted">Bollo</dt><dd className="text-right num">{eur(s.bollo)}</dd></>}
        <dt className="muted font-semibold">Totale</dt><dd className="text-right num font-semibold">{eur(s.total)}</dd>
        <dt className="muted">Incassato</dt><dd className="text-right num">{eur(s.collected)}</dd>
        <dt className="muted">Incasso previsto</dt><dd className="text-right">{fmtDate(s.expected_collection)}</dd>
        <dt className="muted">Stato</dt><dd className="text-right">{boot.status_labels[s.status]}</dd>
      </dl>
      {!s.cancelled && (
        <div className="mt-5 space-y-3">
          <Field label="Motivo (per annullamento o rimborso)" id="mr"><input id="mr" className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          {s.collected > 0 ? (
            <div className="flex gap-2 items-end">
              <div className="flex-1"><MoneyInput value={refund} onChange={setRefund} allowEmpty ariaLabel="Importo da rimborsare" placeholder="Importo rimborso" /></div>
              <button className="btn-danger" disabled={!refund || !reason} onClick={doRefund}>Rimborsa</button>
            </div>
          ) : (
            <button className="btn-danger w-full" onClick={cancel}>Annulla prestazione</button>
          )}
        </div>
      )}
    </Sheet>
  );
}

function Receipts({ start }: { start: string }) {
  const { patientLabel } = useBoot();
  const { data, reload } = useLoad<any[]>(`/receipts${start ? `?start=${start}` : ""}`);
  const [voiding, setVoiding] = useState<any | null>(null);
  const [reason, setReason] = useState("");
  if (!data) return <Spinner />;
  return (
    <Card className="!p-2">
      {data.length === 0 && <Empty>Nessun incasso nel periodo.</Empty>}
      <ul className="divide-y divide-sand-200 dark:divide-night-700">
        {data.map((r) => (
          <li key={r.id} className="px-2 py-3">
            <div className="flex justify-between gap-3">
              <div className="min-w-0">
                <p className={cx("font-medium", r.voided && "line-through muted")}>{fmtDate(r.date)} · {r.account}</p>
                <p className="text-sm muted truncate">{r.items.map((i: any) => patientLabel({ patient: i.patient, patient_id: i.session_id })).join(", ")}</p>
              </div>
              <div className="text-right shrink-0">
                <Money cents={r.amount} className={r.voided ? "muted line-through" : r.amount < 0 ? "text-danger-700" : ""} />
                {r.voided ? <div><Badge>Annullato</Badge></div> : <div><button className="text-sm text-danger-700 font-semibold min-h-[36px]" onClick={() => setVoiding(r)}>Annulla</button></div>}
              </div>
            </div>
          </li>
        ))}
      </ul>
      <Sheet open={!!voiding} onClose={() => setVoiding(null)} title="Annulla incasso"
        footer={<button className="btn-danger w-full" disabled={!reason} onClick={async () => { try { await api.post(`/receipts/${voiding.id}/void`, { reason }); toast("Incasso annullato"); setVoiding(null); reload(); } catch (e: any) { toast(e.message, "danger"); } }}>Annulla incasso di {voiding && eur(voiding.amount)}</button>}>
        <p className="muted mb-3">Usalo per un incasso registrato per errore. Viene creata una scrittura di storno: lo storico resta tracciato.</p>
        <Field label="Motivo" id="vr"><input id="vr" className="input" value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </Sheet>
    </Card>
  );
}

function Payments({ start }: { start: string }) {
  const { boot } = useBoot();
  const { data, reload } = useLoad<any[]>("/payments");
  const [extra, setExtra] = useState(false);
  const rows = useMemo(() => (data || []).filter((p) => !start || p.date >= start), [data, start]);
  if (!data) return <Spinner />;
  return (
    <>
      <button className="btn-secondary w-full mb-3" onClick={() => setExtra(true)}>Registra una spesa</button>
      <Card className="!p-2">
        {rows.length === 0 && <Empty>Nessuna spesa nel periodo.</Empty>}
        <ul className="divide-y divide-sand-200 dark:divide-night-700">
          {rows.map((p) => (
            <li key={p.id} className="px-2 py-3 flex justify-between gap-3">
              <div className="min-w-0">
                <p className={cx("font-medium truncate", p.voided && "line-through muted")}>{p.description}</p>
                <p className="text-sm muted truncate">{fmtDate(p.date)} · {p.account}{p.document_ref ? ` · ${p.document_ref}` : ""}{p.kind === "personale" ? " · personale" : ""}</p>
              </div>
              <div className="text-right shrink-0">
                <Money cents={p.amount} className={p.voided ? "muted line-through" : ""} />
                {!p.voided && <div><button className="text-sm text-danger-700 font-semibold min-h-[36px]" onClick={async () => { const r = await askText("Motivo dell'annullamento"); if (!r) return; try { await api.post(`/payments/${p.id}/void`, { reason: r }); reload(); } catch (e: any) { toast(e.message, "danger"); } }}>Annulla</button></div>}
              </div>
            </li>
          ))}
        </ul>
      </Card>
      <ExtraExpense open={extra} onClose={() => setExtra(false)} date={boot.today} onDone={async () => { setExtra(false); reload(); }} />
    </>
  );
}

function Transfers({ start }: { start: string }) {
  const { data } = useLoad<any[]>("/transfers");
  const rows = (data || []).filter((t) => !start || t.date >= start);
  if (!data) return <Spinner />;
  return (
    <Card className="!p-2">
      {rows.length === 0 && <Empty>Nessun trasferimento confermato nel periodo.</Empty>}
      <ul className="divide-y divide-sand-200 dark:divide-night-700">
        {rows.map((t) => (
          <li key={t.id} className="px-2 py-3 flex justify-between gap-3">
            <div className="min-w-0">
              <p className="font-medium truncate">{t.from} → {t.to}</p>
              <p className="text-sm muted truncate">{fmtDate(t.date)} · {t.causale}</p>
            </div>
            <div className="text-right shrink-0">
              <Money cents={t.amount} />
              <div><Badge tone={t.status === "riconciliato" ? "ok" : t.status === "annullato" ? "neutral" : "info"}>{t.status === "effettuato" ? "Effettuato" : t.status === "riconciliato" ? "Riconciliato" : "Annullato"}</Badge></div>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
