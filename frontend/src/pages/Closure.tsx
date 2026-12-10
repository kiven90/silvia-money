import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { ArrowLeft, Check, CheckCircle2, ChevronRight, Copy, Minus, PartyPopper, Plus, Receipt, RotateCcw, Wallet, X } from "lucide-react";
import { api } from "../api";
import { Badge, Card, Checkbox, Field, Money, MoneyInput, Notice, Segmented, Sheet, Spinner, cx, toast } from "../components/ui";
import { addDays, daysBetween, eur, fmtDate, fmtLong, fmtShort, monthName, pct, uid } from "../format";
import { activePatients, useBoot } from "../store";
import type { Closure as ClosureT, Obligation, Preview, Session, Transfer } from "../types";

const STEPS = ["Cosa hai fatto", "Chi ti ha pagato", "Cosa hai pagato", "Distribuzione", "Movimenti"];

export default function Closure() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const [c, setC] = useState<ClosureT | null>(null);
  const [step, setStep] = useState<number>(Number(params.get("passo") || 0) || 1);
  const [done, setDone] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const reload = async () => {
    try {
      const x = await api.get<ClosureT>("/closures/current");
      setC(x);
      return x;
    } catch (e: any) {
      setErr(e.message);
      return null;
    }
  };
  useEffect(() => {
    reload().then((x) => { if (x && x.status === "chiusa" && !params.get("passo")) setStep(5); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  if (err) return <div className="p-4"><Notice tone="danger">{err}</Notice></div>;
  if (!c) return <Spinner />;
  const closed = c.status === "chiusa";
  if (done) return <Success c={c} onHome={() => nav("/")} />;
  return (
    <div className="min-h-screen flex flex-col">
      <header className="sticky top-0 z-30 bg-sand-50/95 dark:bg-night-950/95 backdrop-blur border-b border-sand-200 dark:border-night-700 pt-[env(safe-area-inset-top)]">
        <div className="max-w-2xl mx-auto px-4 py-2 flex items-center gap-2">
          <button className="btn-ghost !px-3 !min-h-[44px]" onClick={() => (step > 1 && !(closed && step === 5) ? setStep(step - 1) : nav("/"))} aria-label={step > 1 ? "Indietro" : "Esci"}>
            {step > 1 && !(closed && step === 5) ? <ArrowLeft className="h-5 w-5" /> : <X className="h-5 w-5" />}
          </button>
          <div className="flex-1 min-w-0">
            <p className="text-xs muted">Settimana {fmtShort(c.week_start)} – {fmtShort(c.week_end)} · passo {step} di 5</p>
            <p className="font-semibold truncate">{STEPS[step - 1]}</p>
          </div>
        </div>
        <div className="max-w-2xl mx-auto px-4 pb-2 flex gap-1" aria-hidden>
          {STEPS.map((_, i) => <div key={i} className={cx("h-1.5 flex-1 rounded-full", i < step ? "bg-petrol-600" : "bg-sand-200 dark:bg-night-700")} />)}
        </div>
      </header>
      <main className="flex-1 max-w-2xl w-full mx-auto px-4 pt-4 pb-36">
        {closed && step < 5 && <div className="mb-4"><Notice>Questa settimana è già chiusa. Puoi solo consultarla; per correggerla usa “Correggi la settimana” al passo 5.</Notice></div>}
        {step === 1 && <StepWork c={c} reload={reload} readOnly={closed} />}
        {step === 2 && <StepPaid c={c} reload={reload} readOnly={closed} />}
        {step === 3 && <StepExpenses c={c} reload={reload} readOnly={closed} />}
        {step === 4 && <StepDistribute c={c} onClosed={async () => { await reload(); setStep(5); }} />}
        {step === 5 && <StepTransfers c={c} reload={reload} onFinish={() => setDone(true)} onReopened={async () => { await reload(); setStep(1); }} />}
      </main>
      {step < 4 && (
        <footer className="fixed bottom-0 inset-x-0 z-30 bg-white/95 dark:bg-night-900/95 backdrop-blur border-t border-sand-200 dark:border-night-700 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="max-w-2xl mx-auto px-4 pt-3">
            <button className="btn-primary w-full !min-h-[56px] text-lg" onClick={() => { setStep(step + 1); window.scrollTo(0, 0); }}>
              Avanti <ChevronRight className="h-5 w-5" />
            </button>
          </div>
        </footer>
      )}
    </div>
  );
}

/* ---------------- Passo 1: prestazioni ---------------- */

function weekDays(ws: string) {
  return Array.from({ length: 7 }, (_, i) => addDays(ws, i));
}

function StepWork({ c, reload, readOnly }: { c: ClosureT; reload: () => Promise<any>; readOnly: boolean }) {
  const { boot, patientLabel } = useBoot();
  const days = weekDays(c.week_start);
  const today = boot.today;
  const [day, setDay] = useState(() => (today >= c.week_start && today <= c.week_end ? today : days[4]));
  const [busy, setBusy] = useState(false);
  const [edit, setEdit] = useState<Session | null>(null);
  const [other, setOther] = useState(false);
  const patients = activePatients(boot.patients);
  const active = c.sessions.filter((s) => !s.cancelled);
  const countFor = (pid: number) => active.filter((s) => s.patient_id === pid).length;
  async function add(body: any[]) {
    setBusy(true);
    try {
      await api.post("/sessions", body);
      await reload();
    } catch (e: any) { toast(e.message, "danger"); } finally { setBusy(false); }
  }
  async function removeLast(pid: number) {
    const s = [...active].reverse().find((x) => x.patient_id === pid && x.collected === 0);
    if (!s) return;
    try {
      await api.post(`/sessions/${s.id}/cancel`, { reason: "Rimossa durante la chiusura" });
      await reload();
    } catch (e: any) { toast(e.message, "danger"); }
  }
  async function copyPrev() {
    setBusy(true);
    try {
      const r = await api.post<Session[]>("/sessions/duplicate-week", { source_week: addDays(c.week_start, -7), target_week: c.week_start });
      toast(`${r.length} sedute copiate dalla settimana scorsa`);
      await reload();
    } catch (e: any) { toast(e.message, "danger"); } finally { setBusy(false); }
  }
  const total = active.reduce((a, s) => a + s.total, 0);
  return (
    <div className="space-y-4">
      <Card>
        <p className="muted">Questa settimana hai lavorato per</p>
        <Money cents={total} size="xl" />
        <p className="text-sm muted mt-1">{active.length} prestazioni registrate. Non sono ancora soldi disponibili: lo diventano quando ti pagano.</p>
        {!readOnly && active.length === 0 && c.previous_week.length > 0 && (
          <button className="btn-secondary w-full mt-4" onClick={copyPrev} disabled={busy}>
            <RotateCcw className="h-5 w-5" /> Copia le {c.previous_week.length} sedute della settimana scorsa
          </button>
        )}
      </Card>
      {!readOnly && (
        <>
          <div>
            <p className="label">Giorno delle sedute che aggiungi</p>
            <div className="grid grid-cols-7 gap-1" role="radiogroup" aria-label="Giorno">
              {days.map((dd) => (
                <button key={dd} role="radio" aria-checked={day === dd} onClick={() => setDay(dd)}
                  className={cx("rounded-xl min-h-[52px] text-sm font-semibold flex flex-col items-center justify-center", day === dd ? "bg-petrol-700 text-white" : "bg-white dark:bg-night-800 border border-sand-200 dark:border-night-700")}>
                  <span className="capitalize">{fmtLong(dd).slice(0, 3)}</span><span className="text-xs opacity-80">{Number(dd.slice(8))}</span>
                </button>
              ))}
            </div>
          </div>
          <Card className="!p-2">
            <ul className="divide-y divide-sand-200 dark:divide-night-700">
              {patients.length === 0 && <li className="p-3 muted">Nessun paziente in anagrafica: aggiungili da Impostazioni → Pazienti, oppure usa “Altra prestazione”.</li>}
              {patients.map((p) => {
                const n = countFor(p.id);
                const type = boot.service_types.find((t) => t.id === p.service_type_id);
                return (
                  <li key={p.id} className="flex items-center gap-3 px-2 py-2">
                    <div className="min-w-0 flex-1">
                      <p className="font-medium truncate">{patientLabel(p)}</p>
                      <p className="text-xs muted truncate">{type?.name} · {eur(p.custom_rate ?? type?.rate ?? 0)}</p>
                    </div>
                    <div className="flex items-center gap-1">
                      <button className="btn-ghost !min-h-[44px] !px-3" disabled={!n || busy} onClick={() => removeLast(p.id)} aria-label={`Togli una seduta a ${patientLabel(p)}`}><Minus className="h-5 w-5" /></button>
                      <span className="w-6 text-center font-bold num" aria-live="polite">{n}</span>
                      <button className="btn-secondary !min-h-[44px] !px-3" disabled={busy} onClick={() => add([{ service_type_id: p.service_type_id, patient_id: p.id, date: day }])} aria-label={`Aggiungi seduta a ${patientLabel(p)}`}><Plus className="h-5 w-5" /></button>
                    </div>
                  </li>
                );
              })}
            </ul>
          </Card>
          <button className="btn-secondary w-full" onClick={() => setOther(true)}><Plus className="h-5 w-5" /> Altra prestazione (Therapsy, valutazione, giorni passati)</button>
        </>
      )}
      {active.length > 0 && (
        <Card>
          <h2 className="h2 mb-2">Registrate</h2>
          <ul className="divide-y divide-sand-200 dark:divide-night-700">
            {active.map((s) => (
              <li key={s.id}>
                <button className="w-full flex justify-between gap-3 py-3 text-left min-h-[52px]" onClick={() => !readOnly && setEdit(s)} disabled={readOnly}>
                  <span className="min-w-0"><span className="block font-medium truncate">{patientLabel(s)}</span><span className="text-sm muted">{fmtLong(s.date)} · {s.type}</span></span>
                  <Money cents={s.total} />
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      <AddOther open={other} onClose={() => setOther(false)} defaultDate={day} onAdd={async (b) => { await add(b); setOther(false); }} />
      <EditSession s={edit} onClose={() => setEdit(null)} onSaved={async () => { setEdit(null); await reload(); }} />
    </div>
  );
}

function AddOther({ open, onClose, defaultDate, onAdd }: { open: boolean; onClose: () => void; defaultDate: string; onAdd: (b: any[]) => Promise<void> }) {
  const { boot, patientLabel } = useBoot();
  const [typeId, setType] = useState<number>(boot.service_types.find((t) => t.code === "THERAPSY")?.id ?? boot.service_types[0]?.id);
  const [date, setDate] = useState(defaultDate);
  const [count, setCount] = useState(1);
  const [pid, setPid] = useState<number | "">("");
  const type = boot.service_types.find((t) => t.id === typeId);
  const [rate, setRate] = useState<number | null>(null);
  useEffect(() => { setDate(defaultDate); }, [defaultDate, open]);
  useEffect(() => { setRate(type?.rate ?? null); }, [typeId]);
  return (
    <Sheet open={open} onClose={onClose} title="Aggiungi prestazione"
      footer={<button className="btn-primary w-full" onClick={() => onAdd(Array.from({ length: count }, () => ({ service_type_id: typeId, date, patient_id: pid || null, rate })))}>Aggiungi {count > 1 ? `${count} prestazioni` : ""}</button>}>
      <Field label="Tipo" id="t">
        <select id="t" className="input" value={typeId} onChange={(e) => setType(Number(e.target.value))}>
          {boot.service_types.filter((t) => t.active).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      </Field>
      <Field label="Paziente (facoltativo)" id="p">
        <select id="p" className="input" value={pid} onChange={(e) => setPid(e.target.value ? Number(e.target.value) : "")}>
          <option value="">—</option>
          {activePatients(boot.patients).map((p) => <option key={p.id} value={p.id}>{patientLabel(p)}</option>)}
        </select>
      </Field>
      <Field label="Data" id="d" hint="Puoi scegliere anche un giorno delle settimane passate per recuperare prestazioni dimenticate.">
        <input id="d" type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} />
      </Field>
      <Field label="Importo per prestazione" id="r"><MoneyInput id="r" value={rate} onChange={setRate} /></Field>
      <Field label="Quante" id="n">
        <div className="flex items-center gap-3">
          <button className="btn-secondary !px-4" onClick={() => setCount(Math.max(1, count - 1))} aria-label="Meno"><Minus className="h-5 w-5" /></button>
          <span className="text-xl font-bold num w-8 text-center">{count}</span>
          <button className="btn-secondary !px-4" onClick={() => setCount(Math.min(30, count + 1))} aria-label="Più"><Plus className="h-5 w-5" /></button>
        </div>
      </Field>
      {type?.billing_mode === "monthly" && <Notice>Le sedute {type.name} si fatturano a fine mese: le raggruppo io nella fattura mensile.</Notice>}
    </Sheet>
  );
}

function EditSession({ s, onClose, onSaved }: { s: Session | null; onClose: () => void; onSaved: () => Promise<void> }) {
  const [date, setDate] = useState("");
  const [rate, setRate] = useState<number | null>(null);
  const [mode, setMode] = useState("included");
  useEffect(() => { if (s) { setDate(s.date); setRate(s.rate); setMode(s.enpap_mode); } }, [s]);
  if (!s) return null;
  async function save() {
    try {
      await api.put(`/sessions/${s!.id}`, { date, rate, enpap_mode: mode });
      await onSaved();
    } catch (e: any) { toast(e.message, "danger"); }
  }
  async function cancel() {
    try {
      await api.post(`/sessions/${s!.id}/cancel`, { reason: "Annullata dall'utente" });
      await onSaved();
    } catch (e: any) { toast(e.message, "danger"); }
  }
  return (
    <Sheet open onClose={onClose} title="Modifica prestazione"
      footer={<div className="flex gap-2"><button className="btn-danger flex-1" onClick={cancel} disabled={s.collected > 0}>Annulla seduta</button><button className="btn-primary flex-1" onClick={save} disabled={s.collected > 0}>Salva</button></div>}>
      {s.collected > 0 && <div className="mb-3"><Notice tone="warn">Questa prestazione ha già incassi: per correggerla annulla prima l'incasso da Movimenti.</Notice></div>}
      <Field label="Data" id="ed"><input id="ed" type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      <Field label="Tariffa" id="er"><MoneyInput id="er" value={rate} onChange={setRate} /></Field>
      <Field label="Contributo integrativo ENPAP" id="em">
        <Segmented ariaLabel="Integrativo" value={mode as any} onChange={setMode} options={[{ value: "included", label: "Compreso nel prezzo" }, { value: "added", label: "In aggiunta" }]} />
      </Field>
      <p className="text-sm muted">Totale attuale: {eur(s.total)} (compenso {eur(s.professional)} + integrativo {eur(s.integrativo)})</p>
    </Sheet>
  );
}

/* ---------------- Passo 2: incassi ---------------- */

type Sel = { amount: number | null; account: string; date: string };

function StepPaid({ c, reload, readOnly }: { c: ClosureT; reload: () => Promise<any>; readOnly: boolean }) {
  const { boot, patientLabel, accountById } = useBoot();
  const defDate = boot.today >= c.week_start && boot.today <= c.week_end ? boot.today : c.week_end;
  const defAccount = boot.settings.default_receipt_account || "ILLIMITY";
  const [sel, setSel] = useState<Record<string, Sel>>({});
  const [busy, setBusy] = useState(false);
  const [invoiceSheet, setInvoiceSheet] = useState<any | null>(null);
  const [cands, setCands] = useState<any[]>([]);
  useEffect(() => { api.get<any[]>("/invoices/monthly-candidates").then(setCands).catch(() => undefined); }, [c]);
  const receivable = c.unpaid.filter((s) => !s.monthly_billing);
  const toggle = (key: string, due: number, account: string) => setSel((x) => {
    const n = { ...x };
    if (n[key]) delete n[key];
    else n[key] = { amount: due, account, date: defDate };
    return n;
  });
  const total = Object.values(sel).reduce((a, s) => a + (s.amount || 0), 0);
  async function save() {
    setBusy(true);
    try {
      const groups: Record<string, any[]> = {};
      for (const [k, v] of Object.entries(sel)) {
        if (!v.amount) continue;
        const g = `${v.account}|${v.date}`;
        (groups[g] ||= []).push(k.startsWith("i") ? { invoice_id: Number(k.slice(1)), amount: v.amount } : { session_id: Number(k.slice(1)), amount: v.amount });
      }
      for (const [g, items] of Object.entries(groups)) {
        const [account, date] = g.split("|");
        await api.post("/receipts", { date, account, items, idem: uid() });
      }
      toast(`Registrati ${eur(total)} di incassi`);
      setSel({});
      await reload();
    } catch (e: any) { toast(e.message, "danger"); } finally { setBusy(false); }
  }
  const pendingInvoices = cands.filter((x) => x.closed);
  return (
    <div className="space-y-4">
      <p className="muted">Spunta chi ti ha pagato. Puoi scegliere data, importo e conto: se più persone ti hanno pagato con un unico bonifico, registro un solo movimento.</p>
      {pendingInvoices.map((x) => (
        <Notice key={x.month}>
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span>Fattura {x.name} di {monthName(Number(x.month.slice(5)))}: {x.sessions} sedute, {eur(x.total)}.</span>
            {!readOnly && <button className="btn-secondary !min-h-[40px]" onClick={() => setInvoiceSheet(x)}><Receipt className="h-4 w-4" /> L'ho emessa</button>}
          </div>
        </Notice>
      ))}
      {c.open_invoices.length > 0 && (
        <Card className="!p-2">
          <h2 className="h2 px-2 pt-2">Fatture da incassare</h2>
          <ul>{c.open_invoices.map((i) => <PayRow key={`i${i.id}`} k={`i${i.id}`} title={`${i.client} ${i.period_month ? monthName(Number(i.period_month.slice(5))) : ""}`} sub={`Fattura ${i.number || ""} del ${fmtDate(i.date)}${i.collected ? ` · già incassati ${eur(i.collected)}` : ""}`} due={i.due} late={i.expected_collection && i.expected_collection < boot.today ? daysBetween(i.expected_collection, boot.today) : 0} sel={sel} setSel={setSel} toggle={() => toggle(`i${i.id}`, i.due, defAccount)} readOnly={readOnly} />)}</ul>
        </Card>
      )}
      <Card className="!p-2">
        <h2 className="h2 px-2 pt-2">Prestazioni da incassare</h2>
        {receivable.length === 0 && <p className="muted p-3">Nessun pagamento in sospeso. 🎉</p>}
        <ul>
          {receivable.map((s) => (
            <PayRow key={s.id} k={`s${s.id}`} title={patientLabel(s)} sub={`${fmtLong(s.date)} · ${s.type}${s.collected ? ` · già pagati ${eur(s.collected)}` : ""}`} due={s.due}
              late={s.expected_collection && s.expected_collection < boot.today ? daysBetween(s.expected_collection, boot.today) : 0}
              sel={sel} setSel={setSel} toggle={() => toggle(`s${s.id}`, s.due, accountById(s.default_account_id) || defAccount)} readOnly={readOnly} />
          ))}
        </ul>
      </Card>
      {total > 0 && (
        <div className="sticky bottom-28 z-20">
          <button className="btn-primary w-full !min-h-[56px] shadow-lg" onClick={save} disabled={busy}><Check className="h-5 w-5" /> Registra {eur(total)} incassati</button>
        </div>
      )}
      <InvoiceSheet x={invoiceSheet} onClose={() => setInvoiceSheet(null)} onDone={async () => { setInvoiceSheet(null); await reload(); setCands(await api.get("/invoices/monthly-candidates")); }} />
    </div>
  );
}

function PayRow({ k, title, sub, due, late, sel, setSel, toggle, readOnly }: { k: string; title: string; sub: string; due: number; late: number; sel: Record<string, Sel>; setSel: (f: (x: Record<string, Sel>) => Record<string, Sel>) => void; toggle: () => void; readOnly: boolean }) {
  const { boot } = useBoot();
  const s = sel[k];
  return (
    <li className={cx("rounded-xl px-2 py-2", s && "bg-petrol-50 dark:bg-night-700")}>
      <div className="flex items-center gap-3">
        {!readOnly && <Checkbox checked={!!s} onChange={toggle} label={`Pagato: ${title}`} />}
        <button className="min-w-0 flex-1 text-left" onClick={toggle} disabled={readOnly}>
          <p className="font-medium truncate">{title}</p>
          <p className="text-sm muted truncate">{sub}</p>
          {late > 0 && <p className="text-xs text-warn-700 mt-0.5">Attesa da {late} giorni oltre il previsto</p>}
        </button>
        <Money cents={due} />
      </div>
      {s && (
        <div className="grid grid-cols-2 gap-2 mt-2 pl-10">
          <MoneyInput value={s.amount} onChange={(v) => setSel((x) => ({ ...x, [k]: { ...x[k], amount: v } }))} ariaLabel="Importo ricevuto" />
          <input type="date" className="input" value={s.date} aria-label="Data pagamento" onChange={(e) => setSel((x) => ({ ...x, [k]: { ...x[k], date: e.target.value } }))} />
          <select className="input col-span-2" aria-label="Dove sono arrivati" value={s.account} onChange={(e) => setSel((x) => ({ ...x, [k]: { ...x[k], account: e.target.value } }))}>
            {boot.accounts.filter((a) => a.can_receive && a.active).map((a) => <option key={a.code} value={a.code}>{a.kind === "cash" ? "In contanti" : `Su ${a.name}`}</option>)}
          </select>
        </div>
      )}
    </li>
  );
}

function InvoiceSheet({ x, onClose, onDone }: { x: any | null; onClose: () => void; onDone: () => Promise<void> }) {
  const { boot } = useBoot();
  const [date, setDate] = useState(boot.today);
  const [number, setNumber] = useState("");
  if (!x) return null;
  return (
    <Sheet open onClose={onClose} title={`Fattura ${x.name}`}
      footer={<button className="btn-primary w-full" onClick={async () => {
        try { await api.post("/invoices", { date, number: number || null, service_type_id: x.service_type_id, month: x.month }); toast("Fattura registrata"); await onDone(); } catch (e: any) { toast(e.message, "danger"); }
      }}>Registra fattura di {eur(x.total)}</button>}>
      <p className="muted mb-4">{x.sessions} sedute di {monthName(Number(x.month.slice(5)))}. La fattura la emetti col tuo solito sistema: qui la registro solo per sapere quando aspettarti il pagamento.</p>
      <Field label="Data della fattura" id="fd"><input id="fd" type="date" className="input" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      <Field label="Numero (facoltativo)" id="fn"><input id="fn" className="input" value={number} onChange={(e) => setNumber(e.target.value)} /></Field>
    </Sheet>
  );
}

/* ---------------- Passo 3: spese ---------------- */

function StepExpenses({ c, reload, readOnly }: { c: ClosureT; reload: () => Promise<any>; readOnly: boolean }) {
  const { boot, accountById } = useBoot();
  const defDate = boot.today >= c.week_start && boot.today <= c.week_end ? boot.today : c.week_end;
  const [sel, setSel] = useState<Record<number, { amount: number | null; account: string }>>({});
  const [doc, setDoc] = useState("");
  const [personal, setPersonal] = useState<number | null>(null);
  const [extra, setExtra] = useState(false);
  const [busy, setBusy] = useState(false);
  const defAcc = (o: Obligation) => accountById(o.payment_account_id) || (o.kind === "commissione" ? "CONTANTI" : "SELLA");
  const total = Object.values(sel).reduce((a, s) => a + (s.amount || 0), 0);
  async function save() {
    setBusy(true);
    try {
      const groups: Record<string, any[]> = {};
      for (const [id, v] of Object.entries(sel)) if (v.amount) (groups[v.account] ||= []).push({ obligation_id: Number(id), amount: v.amount });
      for (const [account, items] of Object.entries(groups)) await api.post("/payments", { date: defDate, account, items, document_ref: doc || null, idem: uid() });
      if (personal) await api.post("/expenses/extra", { date: defDate, account: "ILLIMITY", amount: personal, description: `Spese personali settimana ${fmtShort(c.week_start)}`, personal: true, idem: uid() });
      toast("Pagamenti registrati");
      setSel({});
      setPersonal(null);
      await reload();
    } catch (e: any) { toast(e.message, "danger"); } finally { setBusy(false); }
  }
  return (
    <div className="space-y-4">
      <p className="muted">Spunta le spese che hai pagato. Un accantonamento non è una spesa: qui registri solo i pagamenti veri.</p>
      <Card className="!p-2">
        <h2 className="h2 px-2 pt-2">In scadenza</h2>
        {c.due.length === 0 && <p className="muted p-3">Nessuna spesa in scadenza questa settimana.</p>}
        <ul>
          {c.due.map((o) => {
            const s = sel[o.id];
            const overdue = o.due < c.week_start;
            return (
              <li key={o.id} className={cx("rounded-xl px-2 py-2", s && "bg-petrol-50 dark:bg-night-700")}>
                <div className="flex items-center gap-3">
                  {!readOnly && <Checkbox checked={!!s} onChange={() => setSel((x) => { const n = { ...x }; if (n[o.id]) delete n[o.id]; else n[o.id] = { amount: o.open, account: defAcc(o) }; return n; })} label={`Pagata: ${o.name}`} />}
                  <div className="min-w-0 flex-1">
                    <p className="font-medium truncate">{o.name}</p>
                    <p className={cx("text-sm", overdue ? "text-warn-700" : "muted")}>{overdue ? "Scaduta il " : "Entro il "}{fmtDate(o.due)}{!o.date_confirmed && " · data da confermare"}</p>
                  </div>
                  <Money cents={o.open} />
                </div>
                {s && (
                  <div className="grid grid-cols-2 gap-2 mt-2 pl-10">
                    <MoneyInput value={s.amount} onChange={(v) => setSel((x) => ({ ...x, [o.id]: { ...x[o.id], amount: v } }))} ariaLabel="Importo pagato" />
                    <select className="input" aria-label="Pagata da" value={s.account} onChange={(e) => setSel((x) => ({ ...x, [o.id]: { ...x[o.id], account: e.target.value } }))}>
                      {boot.accounts.filter((a) => a.kind !== "family" && a.active).map((a) => <option key={a.code} value={a.code}>{a.name}</option>)}
                    </select>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {Object.keys(sel).length > 0 && (
          <div className="px-2 pt-2"><Field label="Ricevuta o fattura (facoltativo)" id="doc"><input id="doc" className="input" value={doc} onChange={(e) => setDoc(e.target.value)} placeholder="Es. ricevuta centro n. 12" /></Field></div>
        )}
      </Card>
      {!readOnly && (
        <>
          <Card>
            <h2 className="h2">Spese personali della settimana</h2>
            <p className="text-sm muted mb-3">Facoltativo: un unico totale basta, non serve registrare ogni acquisto.</p>
            <MoneyInput value={personal} onChange={setPersonal} allowEmpty placeholder="0" ariaLabel="Spese personali" />
          </Card>
          <button className="btn-secondary w-full" onClick={() => setExtra(true)}><Plus className="h-5 w-5" /> Spesa non prevista</button>
          {(total > 0 || (personal ?? 0) > 0) && (
            <div className="sticky bottom-28 z-20"><button className="btn-primary w-full !min-h-[56px] shadow-lg" onClick={save} disabled={busy}><Check className="h-5 w-5" /> Registra {eur(total + (personal || 0))}</button></div>
          )}
        </>
      )}
      <ExtraExpense open={extra} onClose={() => setExtra(false)} date={defDate} onDone={async () => { setExtra(false); await reload(); }} />
    </div>
  );
}

export function ExtraExpense({ open, onClose, date, onDone }: { open: boolean; onClose: () => void; date: string; onDone: () => Promise<void> }) {
  const { boot } = useBoot();
  const [desc, setDesc] = useState("");
  const [amount, setAmount] = useState<number | null>(null);
  const [account, setAccount] = useState("SELLA");
  const [kind, setKind] = useState<"pro" | "personal">("pro");
  const [env, setEnv] = useState("ALTRE");
  const [doc, setDoc] = useState("");
  return (
    <Sheet open={open} onClose={onClose} title="Spesa non prevista"
      footer={<button className="btn-primary w-full" disabled={!amount || !desc} onClick={async () => {
        try { await api.post("/expenses/extra", { date, account, amount, description: desc, envelope: env, personal: kind === "personal", document_ref: doc || null, idem: uid() }); toast("Spesa registrata"); setDesc(""); setAmount(null); await onDone(); } catch (e: any) { toast(e.message, "danger"); }
      }}>Registra</button>}>
      <Field label="Di che spesa si tratta?" id="xk"><Segmented ariaLabel="Tipo spesa" value={kind} onChange={setKind} options={[{ value: "pro", label: "Lavoro" }, { value: "personal", label: "Personale" }]} /></Field>
      <Field label="Descrizione" id="xd"><input id="xd" className="input" value={desc} onChange={(e) => setDesc(e.target.value)} /></Field>
      <Field label="Importo" id="xa"><MoneyInput id="xa" value={amount} onChange={setAmount} /></Field>
      <Field label="Pagata da" id="xc">
        <select id="xc" className="input" value={account} onChange={(e) => setAccount(e.target.value)}>
          {boot.accounts.filter((a) => a.kind !== "family" && a.active).map((a) => <option key={a.code} value={a.code}>{a.name}</option>)}
        </select>
      </Field>
      {kind === "pro" && (
        <>
          <Field label="Da quale salvadanaio" id="xe" hint="Se il salvadanaio non basta uso prima i soldi non ancora distribuiti, poi la tua disponibilità.">
            <select id="xe" className="input" value={env} onChange={(e) => setEnv(e.target.value)}>
              {boot.envelopes.filter((e) => e.kind === "professional" && e.active).map((e) => <option key={e.code} value={e.code}>{e.name}</option>)}
            </select>
          </Field>
          <Field label="Documento (facoltativo)" id="xdoc"><input id="xdoc" className="input" value={doc} onChange={(e) => setDoc(e.target.value)} /></Field>
        </>
      )}
    </Sheet>
  );
}

/* ---------------- Passo 4: distribuzione ---------------- */

function StepDistribute({ c, onClosed }: { c: ClosureT; onClosed: () => Promise<void> }) {
  const { boot } = useBoot();
  const [p, setP] = useState<Preview | null>(null);
  const [advEnv, setAdvEnv] = useState("");
  const [advAmt, setAdvAmt] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const advances = useMemo(() => (advEnv && advAmt ? [[advEnv, advAmt]] : []), [advEnv, advAmt]);
  useEffect(() => {
    api.post<Preview>(`/closures/${c.week_start}/preview`, { advances }).then(setP).catch((e) => toast(e.message, "danger"));
  }, [c.week_start, advances]);
  if (!p) return <Spinner />;
  async function close() {
    setBusy(true);
    try {
      await api.post(`/closures/${c.week_start}/close`, { advances });
      await onClosed();
    } catch (e: any) { toast(e.message, "danger"); } finally { setBusy(false); }
  }
  async function useReserve() {
    setBusy(true);
    try {
      const r = await api.post<{ moved: number }>(`/closures/${c.week_start}/use-reserve`);
      toast(`Spostati ${eur(r.moved)} dai fondi non assegnati`);
      setP(await api.post<Preview>(`/closures/${c.week_start}/preview`, { advances }));
    } catch (e: any) { toast(e.message, "danger"); } finally { setBusy(false); }
  }
  const prof = p.by_envelope;
  const gmap = new Map<string, { label: string; amount: number; due: string | null }>();
  for (const u of p.uncovered_items) {
    const label = u.label.replace(/ \(recupero\)$/, "");
    const g = gmap.get(label);
    if (g) { g.amount += u.amount; if (u.due && (!g.due || u.due < g.due)) g.due = u.due; }
    else gmap.set(label, { label, amount: u.amount, due: u.due });
  }
  const grouped = [...gmap.values()].sort((a, b) => (a.due || "9").localeCompare(b.due || "9"));
  return (
    <div className="space-y-4">
      <Card>
        <div className="flex justify-between items-baseline"><span className="muted">Soldi da distribuire</span><Money cents={p.available} size="lg" /></div>
        {p.pool_negative < 0 && <p className="text-sm text-warn-700 mt-1">Un incasso annullato ha ridotto la cassa di {eur(-p.pool_negative)}: lo recupero dai nuovi incassi.</p>}
        <div className="flex justify-between items-baseline mt-3"><span className="muted">Da mettere da parte per il lavoro</span><Money cents={p.professional} className="text-ink-700 dark:text-sand-200" /></div>
        <div className="border-t border-sand-200 dark:border-night-700 my-3" />
        <div className="flex justify-between items-baseline"><span className="font-semibold">Netto per te e la famiglia</span><Money cents={p.net} size="xl" className="text-petrol-700 dark:text-petrol-300" /></div>
      </Card>
      {p.explanation.map((e) => <Notice key={e} tone={p.uncovered ? "warn" : "info"}>{e}</Notice>)}
      {p.net > 0 && (
        <div className="grid grid-cols-3 gap-2">
          {[["Casa (MPS)", p.casa, p.rule.casa_bp], ["Risparmi", p.risparmi, p.rule.risparmi_bp], ["Per te", p.libero, p.rule.libero_bp]].map(([l, v, bp]) => (
            <div key={l as string} className="card p-3 text-center">
              <p className="text-xs muted">{l as string} · {pct(bp as number)}</p>
              <Money cents={v as number} className="block mt-1 text-lg" />
            </div>
          ))}
        </div>
      )}
      {prof.length > 0 && (
        <Card>
          <h2 className="h2 mb-2">Accantonamenti della settimana</h2>
          <ul className="divide-y divide-sand-200 dark:divide-night-700">
            {prof.map((e) => <li key={e.code} className="flex justify-between py-2.5"><span>{e.name}</span><Money cents={e.amount} /></li>)}
          </ul>
        </Card>
      )}
      {p.uncovered > 0 && p.reserve_cover > 0 && (
        <Card className="border-petrol-200">
          <p className="font-semibold">Hai {eur(p.reserve)} di fondi non assegnati su Banca Sella</p>
          <p className="text-sm muted mt-1">Posso usarli per coprire per intero le scadenze dei prossimi 3 mesi, così le prossime settimane resta più netto per te. Restano soldi per il lavoro: non tocco risparmi né la tua disponibilità.</p>
          <button className="btn-secondary w-full mt-3" disabled={busy} onClick={useReserve}>Usa {eur(p.reserve_cover)} dei fondi non assegnati</button>
        </Card>
      )}
      {grouped.length > 0 && (
        <Card>
          <h2 className="h2 mb-2">Ancora da coprire</h2>
          <ul className="divide-y divide-sand-200 dark:divide-night-700">
            {(showAll ? grouped : grouped.slice(0, 5)).map((u) => <li key={u.label} className="flex justify-between py-2.5 gap-3"><span className="min-w-0"><span className="block truncate">{u.label}</span>{u.due && <span className="text-sm muted">scadenza {fmtDate(u.due)}</span>}</span><Money cents={u.amount} className="text-warn-700 shrink-0" /></li>)}
          </ul>
          {grouped.length > 5 && <button className="btn-ghost w-full" onClick={() => setShowAll(!showAll)}>{showAll ? "Mostra meno" : `Mostra tutte (${grouped.length})`}</button>}
          <p className="text-sm muted mt-2">I risparmi già accumulati non vengono toccati: il fabbisogno passa alle prossime settimane.</p>
        </Card>
      )}
      {p.net > 0 && (
        <details className="card p-4">
          <summary className="font-medium cursor-pointer min-h-[32px]">Settimana buona? Anticipa una spesa futura</summary>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-3">
            <select className="input" value={advEnv} onChange={(e) => setAdvEnv(e.target.value)} aria-label="Salvadanaio da anticipare">
              <option value="">Scegli il salvadanaio</option>
              {boot.envelopes.filter((e) => e.kind === "professional" && e.active && e.code !== "RISERVA").map((e) => <option key={e.code} value={e.code}>{e.name}</option>)}
            </select>
            <MoneyInput value={advAmt} onChange={setAdvAmt} allowEmpty placeholder="0" ariaLabel="Importo da anticipare" />
          </div>
          <p className="text-xs muted mt-2">Al massimo metà del netto della settimana, per non bloccare tutta la liquidità.</p>
        </details>
      )}
      <div className="fixed bottom-0 inset-x-0 z-30 bg-white/95 dark:bg-night-900/95 backdrop-blur border-t border-sand-200 dark:border-night-700 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="max-w-2xl mx-auto px-4 pt-3">
          <button className="btn-primary w-full !min-h-[56px] text-lg" onClick={close} disabled={busy}><Check className="h-5 w-5" /> Conferma e chiudi la settimana</button>
        </div>
      </div>
    </div>
  );
}

/* ---------------- Passo 5: trasferimenti ---------------- */

function StepTransfers({ c, reload, onFinish, onReopened }: { c: ClosureT; reload: () => Promise<any>; onFinish: () => void; onReopened: () => Promise<void> }) {
  const [plan, setPlan] = useState<Transfer[] | null>(null);
  const [partial, setPartial] = useState<Transfer | null>(null);
  const [reopen, setReopen] = useState(false);
  const load = () => api.get<Transfer[]>("/transfers/plan").then(setPlan);
  useEffect(() => { load(); }, [c]);
  async function doneT(t: Transfer, amount?: number | null) {
    try {
      await api.post("/transfers/confirm", { from_account: t.from, to_account: t.to, amount: amount ?? null, idem: uid(), closure_id: c.id });
      toast("Segnato come fatto");
      await load();
    } catch (e: any) { toast(e.message, "danger"); }
  }
  async function copy(text: string, what: string) {
    try { await navigator.clipboard.writeText(text); toast(`${what} copiato`); } catch { toast("Copia non disponibile su questo dispositivo", "danger"); }
  }
  if (!plan) return <Spinner />;
  const s = c.summary;
  return (
    <div className="space-y-4">
      {s && (
        <Card>
          <p className="muted text-sm">Settimana chiusa</p>
          <div className="grid grid-cols-3 gap-2 mt-2 text-center">
            <div><p className="text-xs muted">Casa</p><Money cents={s.casa} /></div>
            <div><p className="text-xs muted">Risparmi</p><Money cents={s.risparmi} /></div>
            <div><p className="text-xs muted">Per te</p><Money cents={s.libero} /></div>
          </div>
        </Card>
      )}
      {plan.length === 0 ? (
        <Notice tone="ok">Non devi spostare nulla: i soldi sono già sui conti giusti.</Notice>
      ) : (
        <>
          <p className="muted">Fai questi movimenti dall'app della banca, poi premi “Fatto”. Se non riesci adesso, restano in lista per la prossima volta.</p>
          {plan.map((t) => (
            <Card key={t.key}>
              <p className="text-sm muted">{t.verb === "Preleva" ? "Prelievo" : t.verb === "Versa" ? "Versamento" : "Bonifico / giroconto"}</p>
              <p className="font-semibold text-lg mt-0.5">{t.from_name} → {t.to_name}</p>
              <Money cents={t.amount} size="xl" className="block my-1" />
              <p className="text-sm muted">{t.reason}</p>
              <p className="text-sm mt-1"><span className="muted">Causale:</span> {t.causale}</p>
              <div className="grid grid-cols-2 gap-2 mt-3">
                <button className="btn-secondary" onClick={() => copy((t.amount / 100).toFixed(2).replace(".", ","), "Importo")}><Copy className="h-4 w-4" /> Copia importo</button>
                <button className="btn-secondary" onClick={() => copy(t.causale, "Causale")}><Copy className="h-4 w-4" /> Copia causale</button>
                <button className="btn-ghost" onClick={() => setPartial(t)}>Importo diverso</button>
                <button className="btn-primary" onClick={() => doneT(t)}><Check className="h-5 w-5" /> Fatto</button>
              </div>
            </Card>
          ))}
        </>
      )}
      <button className="btn-primary w-full !min-h-[56px] text-lg" onClick={onFinish}>{plan.length ? "Finisco dopo" : "Fine"}</button>
      {c.status === "chiusa" && <button className="btn-ghost w-full" onClick={() => setReopen(true)}><RotateCcw className="h-4 w-4" /> Correggi la settimana</button>}
      <PartialSheet t={partial} onClose={() => setPartial(null)} onDone={async (a) => { const t = partial!; setPartial(null); await doneT(t, a); }} />
      <ReopenSheet open={reopen} onClose={() => setReopen(false)} ws={c.week_start} onDone={async () => { setReopen(false); await onReopened(); }} />
    </div>
  );
}

function PartialSheet({ t, onClose, onDone }: { t: Transfer | null; onClose: () => void; onDone: (a: number) => Promise<void> }) {
  const [a, setA] = useState<number | null>(null);
  useEffect(() => { setA(t?.amount ?? null); }, [t]);
  if (!t) return null;
  return (
    <Sheet open onClose={onClose} title="Quanto hai trasferito?" footer={<button className="btn-primary w-full" disabled={!a || a > t.amount} onClick={() => a && onDone(a)}>Conferma</button>}>
      <p className="muted mb-3">{t.from_name} → {t.to_name}. Il resto ({eur(Math.max(0, t.amount - (a || 0)))}) rimane da fare.</p>
      <MoneyInput value={a} onChange={setA} ariaLabel="Importo trasferito" />
    </Sheet>
  );
}

function ReopenSheet({ open, onClose, ws, onDone }: { open: boolean; onClose: () => void; ws: string; onDone: () => Promise<void> }) {
  const [reason, setReason] = useState("");
  return (
    <Sheet open={open} onClose={onClose} title="Correggi la settimana"
      footer={<button className="btn-primary w-full" disabled={!reason} onClick={async () => { try { await api.post(`/closures/${ws}/reopen`, { reason }); await onDone(); } catch (e: any) { toast(e.message, "danger"); } }}>Riapri la settimana</button>}>
      <p className="muted mb-3">Annullo la distribuzione di questa settimana con una scrittura di rettifica (nulla viene cancellato). I movimenti bancari già fatti restano validi e il nuovo piano terrà conto di dove sono i soldi.</p>
      <Field label="Cosa devi correggere?" id="rr"><input id="rr" className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Es. incasso dimenticato" /></Field>
    </Sheet>
  );
}

function Success({ c, onHome }: { c: ClosureT; onHome: () => void }) {
  const s = c.summary;
  return (
    <div className="min-h-screen flex flex-col items-center justify-center px-6 text-center max-w-md mx-auto">
      <PartyPopper className="h-14 w-14 text-petrol-600 mb-4" aria-hidden />
      <h1 className="h1">Settimana chiusa</h1>
      {s && (
        <div className="card w-full p-5 mt-6 text-left space-y-2">
          <div className="flex justify-between"><span className="muted">Incassato e distribuito</span><Money cents={s.available} /></div>
          <div className="flex justify-between"><span className="muted">Messo da parte per il lavoro</span><Money cents={s.professional} /></div>
          <div className="flex justify-between"><span className="muted">Alla casa</span><Money cents={s.casa} /></div>
          <div className="flex justify-between"><span className="muted">Ai risparmi</span><Money cents={s.risparmi} /></div>
          <div className="flex justify-between font-semibold"><span className="flex items-center gap-2"><Wallet className="h-5 w-5" /> Per te</span><Money cents={s.libero} /></div>
          {s.uncovered > 0 && <Badge tone="warn">Da coprire nelle prossime settimane: {eur(s.uncovered)}</Badge>}
        </div>
      )}
      <button className="btn-primary w-full mt-6 !min-h-[56px]" onClick={onHome}><CheckCircle2 className="h-5 w-5" /> Torna alla Home</button>
    </div>
  );
}
