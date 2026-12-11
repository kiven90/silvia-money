import { EMBEDDED, ls } from "../env";
import { useEffect, useState } from "react";
import { Link, Route, Routes, useNavigate } from "react-router-dom";
import { ArrowLeft, Building2, ChevronRight, Database, FileText, Landmark, ListChecks, LogOut, Percent, Scale, Shield, Stethoscope, Users, Wallet, CalendarClock, BookOpen, History, Sparkles } from "lucide-react";
import { api, download } from "../api";
import { askConfirm, Badge, Card, Disclosure, Empty, Field, Money, MoneyInput, Notice, PageHeader, Segmented, Sheet, Spinner, Toggle, cx, toast } from "../components/ui";
import { eur, fmtDate, monthName, pct } from "../format";
import { useBoot, useLoad } from "../store";
import type { Patient, ServiceType } from "../types";

const MENU = [
  { to: "pazienti", label: "Pazienti", icon: Users },
  { to: "prestazioni", label: "Prestazioni e tariffe", icon: Stethoscope },
  { to: "studi", label: "Studi", icon: Building2 },
  { to: "conti", label: "Conti", icon: Wallet },
  { to: "spese", label: "Spese fisse", icon: CalendarClock },
  { to: "fisco", label: "Tasse", icon: Landmark },
  { to: "enpap", label: "ENPAP", icon: Shield },
  { to: "distribuzione", label: "Percentuali di distribuzione", icon: Percent },
  { to: "parametri", label: "Parametri normativi", icon: BookOpen },
  { to: "/verifica-saldi", label: "Verifica dei saldi", icon: Scale },
  { to: "dati", label: "Backup ed esportazioni", icon: Database },
  { to: "sicurezza", label: "Sicurezza e aspetto", icon: Shield },
  { to: "registro", label: "Registro attività", icon: History },
  { to: "/benvenuta", label: "Procedura iniziale", icon: Sparkles },
];

export default function Settings() {
  return (
    <Routes>
      <Route index element={<Menu />} />
      <Route path="pazienti" element={<Sub title="Pazienti"><Patients /></Sub>} />
      <Route path="prestazioni" element={<Sub title="Prestazioni e tariffe"><Types /></Sub>} />
      <Route path="studi" element={<Sub title="Studi"><Studios /></Sub>} />
      <Route path="conti" element={<Sub title="Conti"><Accounts /></Sub>} />
      <Route path="spese" element={<Sub title="Spese fisse"><Recurring /></Sub>} />
      <Route path="fisco" element={<Sub title="Tasse"><Fiscal /></Sub>} />
      <Route path="enpap" element={<Sub title="ENPAP"><Enpap /></Sub>} />
      <Route path="distribuzione" element={<Sub title="Distribuzione del netto"><Distribution /></Sub>} />
      <Route path="parametri" element={<Sub title="Parametri normativi"><Regulatory /></Sub>} />
      <Route path="dati" element={<Sub title="Backup ed esportazioni"><Data /></Sub>} />
      <Route path="sicurezza" element={<Sub title="Sicurezza e aspetto"><Security /></Sub>} />
      <Route path="registro" element={<Sub title="Registro attività"><Audit /></Sub>} />
    </Routes>
  );
}

function Menu() {
  const { boot } = useBoot();
  const missing = boot.onboarding.missing;
  return (
    <div>
      <PageHeader title="Impostazioni" />
      {missing.length > 0 && <div className="mb-4"><Notice tone="warn">Dati da completare: {missing.join(", ")}.</Notice></div>}
      {missing.some((m) => m.startsWith("Saldi dei conti")) && <Link to="/benvenuta" className="btn-primary w-full mb-4">Inserisci i saldi dei conti</Link>}
      <Card className="!p-2">
        <ul>
          {MENU.map((m) => (
            <li key={m.to}>
              <Link to={m.to.startsWith("/") ? m.to : `/impostazioni/${m.to}`} className="flex items-center gap-3 px-3 min-h-[56px] rounded-xl hover:bg-sand-100 dark:hover:bg-night-700">
                <m.icon className="h-5 w-5 text-petrol-600" aria-hidden /><span className="flex-1 font-medium">{m.label}</span><ChevronRight className="h-5 w-5 muted" />
              </Link>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function Sub({ title, children }: { title: string; children: React.ReactNode }) {
  const nav = useNavigate();
  return (
    <div>
      <button className="btn-ghost !px-2 -ml-2 mb-1" onClick={() => nav("/impostazioni")}><ArrowLeft className="h-5 w-5" /> Impostazioni</button>
      <PageHeader title={title} />
      <div className="space-y-4">{children}</div>
    </div>
  );
}

/* ---- Pazienti ---- */
function Patients() {
  const { boot, reload, patientLabel } = useBoot();
  const [edit, setEdit] = useState<Partial<Patient> | null>(null);
  const [showArchived, setShowArchived] = useState(false);
  const list = boot.patients.filter((p) => showArchived || !p.archived);
  return (
    <>
      <Notice>Qui solo i dati utili per i conti: niente diagnosi, note cliniche o documenti sanitari. Puoi usare un alias o un codice.</Notice>
      <button className="btn-primary w-full" onClick={() => setEdit({ service_type_id: boot.service_types[0]?.id, frequency: "settimanale" })}>Aggiungi paziente</button>
      <Toggle checked={showArchived} onChange={setShowArchived} label="Mostra archiviati" />
      <Card className="!p-2">
        {list.length === 0 && <Empty>Nessun paziente.</Empty>}
        <ul className="divide-y divide-sand-200 dark:divide-night-700">
          {list.map((p) => {
            const t = boot.service_types.find((x) => x.id === p.service_type_id);
            return (
              <li key={p.id}><button className="w-full flex justify-between items-center gap-3 px-2 py-3 text-left min-h-[56px]" onClick={() => setEdit(p)}>
                <span className="min-w-0"><span className="block font-medium truncate">{patientLabel(p)}</span><span className="text-sm muted">{t?.name} · {eur(p.custom_rate ?? t?.rate ?? 0)} · {p.frequency}</span></span>
                {p.archived && <Badge>Archiviato</Badge>}
              </button></li>
            );
          })}
        </ul>
      </Card>
      <PatientSheet p={edit} onClose={() => setEdit(null)} onDone={async () => { setEdit(null); await reload(); }} />
    </>
  );
}

function PatientSheet({ p, onClose, onDone }: { p: Partial<Patient> | null; onClose: () => void; onDone: () => Promise<void> }) {
  const { boot } = useBoot();
  const [f, setF] = useState<any>({});
  useEffect(() => { setF(p || {}); }, [p]);
  if (!p) return null;
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  async function save() {
    try {
      const body = { name: f.name, alias: f.alias || null, service_type_id: f.service_type_id, custom_rate: f.custom_rate ?? null, studio_id: f.studio_id || null, payment_account_id: f.payment_account_id || null, enpap_mode: f.enpap_mode || null, frequency: f.frequency || "settimanale", archived: !!f.archived };
      if (p!.id) await api.put(`/patients/${p!.id}`, body); else await api.post("/patients", body);
      toast("Salvato");
      await onDone();
    } catch (e: any) { toast(e.message, "danger"); }
  }
  async function anonymize() {
    if (!(await askConfirm("Sostituire il nome con un codice? I dati economici restano per gli obblighi di conservazione.", true))) return;
    await api.post(`/patients/${p!.id}/anonymize`);
    await onDone();
  }
  return (
    <Sheet open onClose={onClose} title={p.id ? "Modifica paziente" : "Nuovo paziente"} footer={<button className="btn-primary w-full" onClick={save} disabled={!f.name}>Salva</button>}>
      <Field label="Nome e cognome (o alias)" id="pn"><input id="pn" className="input" value={f.name || ""} onChange={(e) => set("name", e.target.value)} autoComplete="off" /></Field>
      <Field label="Codice da mostrare quando nascondi i nomi (facoltativo)" id="pa"><input id="pa" className="input" value={f.alias || ""} onChange={(e) => set("alias", e.target.value)} /></Field>
      <Field label="Tipo di prestazione" id="pt"><select id="pt" className="input" value={f.service_type_id} onChange={(e) => set("service_type_id", Number(e.target.value))}>{boot.service_types.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select></Field>
      <Field label="Tariffa personalizzata" id="pr" hint="Vuoto = tariffa standard."><MoneyInput id="pr" value={f.custom_rate ?? null} onChange={(v) => set("custom_rate", v)} allowEmpty placeholder="Standard" /></Field>
      <Field label="Studio" id="ps"><select id="ps" className="input" value={f.studio_id || ""} onChange={(e) => set("studio_id", e.target.value ? Number(e.target.value) : null)}><option value="">—</option>{boot.studios.filter((s) => s.active).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
      <Field label="Di solito paga" id="pp"><select id="pp" className="input" value={f.payment_account_id || ""} onChange={(e) => set("payment_account_id", e.target.value ? Number(e.target.value) : null)}><option value="">Conto predefinito</option>{boot.accounts.filter((a) => a.can_receive).map((a) => <option key={a.id} value={a.id}>{a.kind === "cash" ? "In contanti" : a.name}</option>)}</select></Field>
      <Field label="Integrativo ENPAP" id="pe"><select id="pe" className="input" value={f.enpap_mode || ""} onChange={(e) => set("enpap_mode", e.target.value || null)}><option value="">Come la tipologia</option><option value="included">Compreso nella tariffa</option><option value="added">In aggiunta alla tariffa</option></select></Field>
      <Field label="Frequenza (per le previsioni)" id="pf"><select id="pf" className="input" value={f.frequency || "settimanale"} onChange={(e) => set("frequency", e.target.value)}><option value="settimanale">Settimanale</option><option value="quindicinale">Ogni due settimane</option><option value="mensile">Mensile</option><option value="occasionale">Occasionale</option></select></Field>
      <Toggle checked={!!f.archived} onChange={(v) => set("archived", v)} label="Archiviato" description="Non compare più nella chiusura settimanale." />
      {p.id && !f.anonymized && <button className="btn-ghost w-full mt-2" onClick={anonymize}>Anonimizza</button>}
    </Sheet>
  );
}

/* ---- Tipologie ---- */
function Types() {
  const { boot, reload } = useBoot();
  const [edit, setEdit] = useState<Partial<ServiceType> | null>(null);
  return (
    <>
      <Notice>Le nuove tariffe valgono per le prestazioni future: quelle già registrate conservano il loro prezzo.</Notice>
      {boot.service_types.map((t) => (
        <Card key={t.id}><button className="w-full text-left" onClick={() => setEdit(t)}>
          <div className="flex justify-between"><span className="font-semibold">{t.name}</span><Money cents={t.rate} /></div>
          <p className="text-sm muted">{t.billing_mode === "monthly" ? `Fattura mensile entro il ${t.invoice_day}` : "Fattura per seduta"} · incasso in {t.collection_days} giorni · integrativo {t.enpap_mode === "included" ? "compreso" : "in aggiunta"}{t.commission_bp ? ` · centro ${pct(t.commission_bp)} su ${t.commission_base === "total" ? "totale" : "compenso netto"}` : ""}{!t.active ? " · non attiva" : ""}</p>
        </button></Card>
      ))}
      <button className="btn-secondary w-full" onClick={() => setEdit({ name: "", rate: 6000, billing_mode: "individual", collection_days: 7, invoice_day: 5, commission_bp: 0, commission_base: "total", commission_method: "contanti", commission_due_days: 21, enpap_mode: "included", bollo: 0, active: true })}>Nuova tipologia</button>
      <TypeSheet t={edit} onClose={() => setEdit(null)} onDone={async () => { setEdit(null); await reload(); }} />
    </>
  );
}

function TypeSheet({ t, onClose, onDone }: { t: Partial<ServiceType> | null; onClose: () => void; onDone: () => Promise<void> }) {
  const { boot } = useBoot();
  const [f, setF] = useState<any>({});
  useEffect(() => { setF(t || {}); }, [t]);
  if (!t) return null;
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  const n = (k: string, label: string, scale = 1) => <Field label={label} id={k}><input id={k} className="input" inputMode="decimal" value={f[k] != null ? f[k] / scale : ""} onChange={(e) => set(k, Math.round(Number(e.target.value.replace(",", ".")) * scale) || 0)} /></Field>;
  async function save() {
    const { id, code, ...body } = f;
    try { if (t!.id) await api.put(`/service-types/${t!.id}`, body); else await api.post("/service-types", body); toast("Salvato"); await onDone(); } catch (e: any) { toast(e.message, "danger"); }
  }
  return (
    <Sheet open onClose={onClose} title={t.id ? t.name || "" : "Nuova tipologia"} footer={<button className="btn-primary w-full" onClick={save} disabled={!f.name}>Salva</button>}>
      <Field label="Nome" id="tn"><input id="tn" className="input" value={f.name || ""} onChange={(e) => set("name", e.target.value)} /></Field>
      <Field label="Tariffa" id="tr"><MoneyInput id="tr" value={f.rate ?? null} onChange={(v) => set("rate", v)} /></Field>
      <Field label="Fatturazione" id="tb"><Segmented ariaLabel="Fatturazione" value={f.billing_mode || "individual"} onChange={(v) => set("billing_mode", v)} options={[{ value: "individual", label: "Per seduta" }, { value: "monthly", label: "Mensile cumulativa" }]} /></Field>
      {f.billing_mode === "monthly" && <><Field label="Committente" id="tc"><input id="tc" className="input" value={f.client_name || ""} onChange={(e) => set("client_name", e.target.value)} /></Field>{n("invoice_day", "Giorno di emissione nel mese successivo")}</>}
      {n("collection_days", "Giorni attesi per l'incasso")}
      <Field label="Integrativo ENPAP" id="te"><Segmented ariaLabel="Integrativo" value={f.enpap_mode || "included"} onChange={(v) => set("enpap_mode", v)} options={[{ value: "included", label: "Compreso" }, { value: "added", label: "In aggiunta" }]} /></Field>
      {n("commission_bp", "Commissione al centro (%)", 100)}
      {f.commission_bp > 0 && <>
        <Field label="Base della commissione" id="tbb"><Segmented ariaLabel="Base" value={f.commission_base || "total"} onChange={(v) => set("commission_base", v)} options={[{ value: "total", label: "Totale" }, { value: "professional", label: "Compenso netto" }]} /></Field>
        {n("commission_due_days", "Da consegnare entro (giorni dall'incasso)")}
      </>}
      <Field label="Bollo addebitato al cliente" id="tbo" hint="Solo se lo riaddebiti (fatture sopra 77,47 €)."><MoneyInput id="tbo" value={f.bollo ?? 0} onChange={(v) => set("bollo", v ?? 0)} /></Field>
      <Field label="Studio associato" id="ts"><select id="ts" className="input" value={f.studio_id || ""} onChange={(e) => set("studio_id", e.target.value ? Number(e.target.value) : null)}><option value="">—</option>{boot.studios.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select></Field>
      <Field label="Conto di incasso predefinito" id="ta"><select id="ta" className="input" value={f.default_account_id || ""} onChange={(e) => set("default_account_id", e.target.value ? Number(e.target.value) : null)}><option value="">—</option>{boot.accounts.filter((a) => a.can_receive).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</select></Field>
      <Toggle checked={f.active !== false} onChange={(v) => set("active", v)} label="Attiva" />
    </Sheet>
  );
}

/* ---- Studi ---- */
function Studios() {
  const { boot, reload } = useBoot();
  const [name, setName] = useState("");
  const [rent, setRent] = useState<number | null>(null);
  const [day, setDay] = useState("");
  return (
    <>
      <Card className="!p-2">
        <ul className="divide-y divide-sand-200 dark:divide-night-700">
          {boot.studios.map((s) => (
            <li key={s.id} className="px-2"><Toggle checked={s.active} label={s.name} description={s.active ? "In uso" : "Non più in uso (affitto terminato)"} onChange={async (v) => { await api.put(`/studios/${s.id}`, { name: s.name, active: v }); await reload(); }} /></li>
          ))}
        </ul>
      </Card>
      <Card>
        <h2 className="h2 mb-3">Nuovo studio</h2>
        <Field label="Nome" id="sn"><input id="sn" className="input" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Affitto mensile" id="sr"><MoneyInput id="sr" value={rent} onChange={setRent} allowEmpty /></Field>
        <Field label="Giorno di pagamento" id="sd"><input id="sd" className="input" inputMode="numeric" value={day} onChange={(e) => setDay(e.target.value)} /></Field>
        <button className="btn-primary w-full" disabled={!name} onClick={async () => { try { await api.post("/studios", { name, monthly_rent: rent, rent_day: day ? Number(day) : null }); toast("Studio aggiunto"); setName(""); setRent(null); setDay(""); await reload(); } catch (e: any) { toast(e.message, "danger"); } }}>Aggiungi studio</button>
      </Card>
    </>
  );
}

/* ---- Conti ---- */
function Accounts() {
  const { boot, reload } = useBoot();
  const [names, setNames] = useState<Record<string, string>>(Object.fromEntries(boot.accounts.map((a) => [a.code, a.name])));
  const [newName, setNewName] = useState("");
  const progetto = boot.accounts.find((a) => a.code === "PROGETTO");
  async function save(code: string, extra: any = {}) {
    const a = boot.accounts.find((x) => x.code === code)!;
    try { await api.put(`/accounts/${code}`, { name: names[code], kind: a.kind, active: a.active, ...extra }); toast("Salvato"); await reload(); } catch (e: any) { toast(e.message, "danger"); }
  }
  return (
    <>
      <Card>
        {boot.accounts.map((a) => (
          <div key={a.code} className="flex gap-2 items-end mb-3">
            <div className="flex-1"><Field label={a.kind === "cash" ? "Portafoglio contanti" : a.kind === "family" ? "Conto familiare" : a.kind === "savings" ? "Salvadanaio reale" : "Conto"} id={`a${a.code}`}><input id={`a${a.code}`} className="input" value={names[a.code] || ""} onChange={(e) => setNames({ ...names, [a.code]: e.target.value })} /></Field></div>
            <button className="btn-secondary mb-4" onClick={() => save(a.code)}>Salva</button>
          </div>
        ))}
      </Card>
      {progetto && (
        <Card>
          <Toggle checked={progetto.included_in_parent} onChange={(v) => save("PROGETTO", { included_in_parent: v })} label="Il saldo Illimity mostrato dalla banca include il Progetto Risparmi" description="Serve alla verifica dei saldi per non contare due volte i risparmi." />
        </Card>
      )}
      <Card>
        <Field label="Conto di incasso predefinito" id="dr">
          <select id="dr" className="input" value={boot.settings.default_receipt_account} onChange={async (e) => { await api.put("/settings", { default_receipt_account: e.target.value }); await reload(); }}>
            {boot.accounts.filter((a) => a.can_receive).map((a) => <option key={a.code} value={a.code}>{a.name}</option>)}
          </select>
        </Field>
        <Field label="Nuovo conto" id="na"><input id="na" className="input" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="Es. PayPal" /></Field>
        <button className="btn-secondary w-full" disabled={!newName} onClick={async () => { try { await api.post("/accounts", { name: newName, kind: "bank" }); setNewName(""); await reload(); } catch (e: any) { toast(e.message, "danger"); } }}>Aggiungi conto</button>
      </Card>
    </>
  );
}

/* ---- Spese fisse ---- */
function Recurring() {
  const { data, reload } = useLoad<any[]>("/recurring");
  const [edit, setEdit] = useState<any | null>(null);
  if (!data) return <Spinner />;
  const freq = (r: any) => r.frequency === "monthly" ? `Mensile${r.day ? `, il ${r.day}` : ""}` : r.frequency === "annual" ? `Annuale${r.month ? `, ${r.day || ""} ${monthName(r.month)}` : ""}` : r.frequency === "once" ? "Una tantum" : `Mesi ${r.months.join(", ")}`;
  return (
    <>
      <button className="btn-primary w-full" onClick={() => setEdit({ name: "", envelope: "ALTRE", frequency: "annual", months: [], amount: 0, start_date: "2027-01-01", priority: 5, active: true })}>Aggiungi spesa (commercialista, Albo, RC…)</button>
      <Card className="!p-2">
        <ul className="divide-y divide-sand-200 dark:divide-night-700">
          {data.map((r) => (
            <li key={r.id}><button className="w-full flex justify-between gap-3 px-2 py-3 text-left min-h-[56px]" onClick={() => setEdit(r)}>
              <span className="min-w-0"><span className={cx("block font-medium truncate", !r.active && "line-through muted")}>{r.name}</span><span className="text-sm muted">{freq(r)}{!r.date_confirmed && " · data da confermare"}{r.end_date ? ` · fino al ${fmtDate(r.end_date)}` : ""}</span></span>
              <Money cents={r.amount} />
            </button></li>
          ))}
        </ul>
      </Card>
      <RecurringSheet r={edit} onClose={() => setEdit(null)} onDone={() => { setEdit(null); reload(); }} />
    </>
  );
}

function RecurringSheet({ r, onClose, onDone }: { r: any | null; onClose: () => void; onDone: () => void }) {
  const { boot } = useBoot();
  const [f, setF] = useState<any>({});
  useEffect(() => { setF(r || {}); }, [r]);
  if (!r) return null;
  const set = (k: string, v: any) => setF({ ...f, [k]: v });
  async function save() {
    try {
      const body = { ...f, end_date: f.end_date || null, suspended_from: f.suspended_from || null, suspended_to: f.suspended_to || null };
      if (r.id) await api.put(`/recurring/${r.id}`, body); else await api.post("/recurring", body);
      toast("Salvato");
      onDone();
    } catch (e: any) { toast(e.message, "danger"); }
  }
  return (
    <Sheet open onClose={onClose} title={r.id ? r.name : "Nuova spesa"} footer={<button className="btn-primary w-full" onClick={save} disabled={!f.name}>Salva</button>}>
      {r.id && <Notice>Se cambi l'importo, la variazione vale da oggi: le scadenze passate e già pagate non cambiano.</Notice>}
      <div className="h-3" />
      <Field label="Nome" id="rn"><input id="rn" className="input" value={f.name || ""} onChange={(e) => set("name", e.target.value)} /></Field>
      <Field label="Importo" id="ra"><MoneyInput id="ra" value={f.amount ?? 0} onChange={(v) => set("amount", v ?? 0)} /></Field>
      <Field label="Frequenza" id="rf"><select id="rf" className="input" value={f.frequency} onChange={(e) => set("frequency", e.target.value)}><option value="monthly">Mensile</option><option value="months">Mesi specifici</option><option value="annual">Annuale</option><option value="once">Una tantum</option></select></Field>
      {f.frequency === "months" && <Field label="Mesi (es. 3,6,9,12)" id="rm"><input id="rm" className="input" value={(f.months || []).join(",")} onChange={(e) => set("months", e.target.value.split(",").map((x) => Number(x.trim())).filter((x) => x >= 1 && x <= 12))} /></Field>}
      {(f.frequency === "annual" || f.frequency === "once") && <Field label="Mese" id="rmo"><select id="rmo" className="input" value={f.month || ""} onChange={(e) => set("month", e.target.value ? Number(e.target.value) : null)}><option value="">da confermare</option>{Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{monthName(i + 1)}</option>)}</select></Field>}
      <Field label="Giorno del mese" id="rd"><input id="rd" className="input" inputMode="numeric" value={f.day || ""} onChange={(e) => set("day", e.target.value ? Number(e.target.value) : null)} placeholder="da confermare" /></Field>
      <Field label="Salvadanaio" id="re"><select id="re" className="input" value={f.envelope} onChange={(e) => set("envelope", e.target.value)}>{boot.envelopes.filter((e) => e.kind === "professional").map((e) => <option key={e.code} value={e.code}>{e.name}</option>)}</select></Field>
      <Field label="Dal" id="rs"><input id="rs" type="date" className="input" value={f.start_date || ""} onChange={(e) => set("start_date", e.target.value)} /></Field>
      <Field label="Fino al (facoltativo)" id="ren"><input id="ren" type="date" className="input" value={f.end_date || ""} onChange={(e) => set("end_date", e.target.value)} /></Field>
      <Disclosure title="Sospendi temporaneamente">
        <div className="grid grid-cols-2 gap-2"><input type="date" className="input" aria-label="Sospesa dal" value={f.suspended_from || ""} onChange={(e) => set("suspended_from", e.target.value)} /><input type="date" className="input" aria-label="Sospesa fino al" value={f.suspended_to || ""} onChange={(e) => set("suspended_to", e.target.value)} /></div>
      </Disclosure>
      <Field label="Priorità (1 = massima)" id="rp"><input id="rp" className="input" inputMode="numeric" value={f.priority ?? 5} onChange={(e) => set("priority", Number(e.target.value) || 5)} /></Field>
      <Toggle checked={f.active !== false} onChange={(v) => set("active", v)} label="Attiva" />
    </Sheet>
  );
}

/* ---- Fisco ---- */
function Obligations({ kind }: { kind: string }) {
  const { data, reload } = useLoad<any[]>(`/obligations?kind=${kind}&open_only=false`);
  const [conf, setConf] = useState<any | null>(null);
  const [amt, setAmt] = useState<number | null>(null);
  if (!data) return <Spinner />;
  return (
    <Card>
      <h2 className="h2 mb-2">Scadenze</h2>
      <ul className="divide-y divide-sand-200 dark:divide-night-700">
        {data.map((o) => (
          <li key={o.id} className="py-3">
            <div className="flex justify-between gap-3"><span className="font-medium min-w-0">{o.name}</span><Money cents={o.amount} /></div>
            <div className="flex justify-between items-center text-sm mt-1">
              <span className="muted">{fmtDate(o.due)} · {o.paid ? `pagati ${eur(o.paid)}` : ""} <Badge tone={o.reliability === "pagato" ? "ok" : o.reliability === "confermato" ? "info" : "neutral"}>{o.reliability}</Badge></span>
              {o.reliability !== "pagato" && <button className="text-petrol-700 font-semibold min-h-[40px]" onClick={() => { setConf(o); setAmt(o.confirmed ?? o.estimated); }}>Importo ufficiale</button>}
            </div>
            {o.confirmed != null && <p className="text-xs muted">Stima del software: {eur(o.estimated)}</p>}
          </li>
        ))}
      </ul>
      <Sheet open={!!conf} onClose={() => setConf(null)} title="Importo confermato" footer={<div className="flex gap-2">
        <button className="btn-ghost flex-1" onClick={async () => { await api.post(`/obligations/${conf.id}/confirm`, { amount: null }); setConf(null); reload(); }}>Torna alla stima</button>
        <button className="btn-primary flex-1" onClick={async () => { await api.post(`/obligations/${conf.id}/confirm`, { amount: amt }); setConf(null); reload(); }}>Conferma</button></div>}>
        <p className="muted mb-3">Inserisci l'importo indicato dal commercialista o dall'area riservata ENPAP: prevale sulla stima, che resta registrata.</p>
        <MoneyInput value={amt} onChange={setAmt} ariaLabel="Importo confermato" />
      </Sheet>
    </Card>
  );
}

function Fiscal() {
  const { data, reload } = useLoad<any>("/fiscal");
  const yrs = useLoad<any>("/fiscal/years").data;
  if (!data || !yrs) return <Spinner />;
  return (
    <>
      <Notice>Strumento di pianificazione: le stime non sostituiscono la dichiarazione dei redditi.</Notice>
      {data.alerts.map((a: string) => <Notice key={a} tone="warn">{a}</Notice>)}
      {data.years.filter((y: any) => y.year >= 2025 && y.year <= new Date().getFullYear() + 1).map((y: any) => (
        <Card key={y.year}>
          <div className="flex justify-between items-baseline"><h2 className="h2">{y.year}</h2><Badge tone={y.tax_reliability === "confermato" ? "info" : "neutral"}>{y.tax_reliability}</Badge></div>
          <dl className="text-sm mt-2 space-y-1">
            <div className="flex justify-between"><dt className="muted">Compensi incassati</dt><dd className="num">{y.income == null ? "non noto" : eur(y.income)}</dd></div>
            <div className="flex justify-between"><dt className="muted">Imponibile ({pct(y.coefficient_bp)}, meno contributi)</dt><dd className="num">{eur(y.taxable)}</dd></div>
            <div className="flex justify-between"><dt className="muted">Imposta ({pct(y.rate_bp)})</dt><dd className="num font-semibold">{eur(y.tax_effective)}</dd></div>
            <div className="flex justify-between"><dt className="muted">Già versato</dt><dd className="num">{eur(y.tax_paid)}</dd></div>
          </dl>
          {y.missing.length > 0 && <p className="text-xs text-warn-700 mt-2">Manca: {y.missing.join(", ")}</p>}
          <TaxYearEdit year={y.year} row={yrs.tax.find((r: any) => r.year === y.year)} onDone={reload} />
        </Card>
      ))}
      <Obligations kind="tasse" />
    </>
  );
}

function TaxYearEdit({ year, row, onDone }: { year: number; row: any; onDone: () => void }) {
  const [f, setF] = useState<any>(row || {});
  if (!row) return null;
  const m = (k: string, label: string) => <Field label={label} id={`${k}${year}`}><MoneyInput id={`${k}${year}`} value={f[k] ?? null} onChange={(v) => setF({ ...f, [k]: v })} allowEmpty /></Field>;
  return (
    <Disclosure title={<span className="text-sm">Modifica parametri {year}</span>}>
      <div className="grid grid-cols-2 gap-2">
        <Field label="Aliquota %" id={`rt${year}`}><input id={`rt${year}`} className="input" inputMode="decimal" value={f.rate_bp / 100} onChange={(e) => setF({ ...f, rate_bp: Math.round(Number(e.target.value.replace(",", ".")) * 100) })} /></Field>
        <Field label="Coefficiente %" id={`cf${year}`}><input id={`cf${year}`} className="input" inputMode="decimal" value={f.coefficient_bp / 100} onChange={(e) => setF({ ...f, coefficient_bp: Math.round(Number(e.target.value.replace(",", ".")) * 100) })} /></Field>
      </div>
      {year < 2027 && <>{m("income_manual", "Compensi incassati")}{m("deductible_manual", "Contributi deducibili pagati")}{m("acconti_paid_manual", "Acconti versati")}</>}
      {m("declared_tax", "Imposta confermata dal commercialista")}
      <Field label="Scadenza saldo (proroga)" id={`sd${year}`}><input id={`sd${year}`} type="date" className="input" value={f.saldo_due || ""} onChange={(e) => setF({ ...f, saldo_due: e.target.value || null })} /></Field>
      <button className="btn-secondary w-full" onClick={async () => {
        const { year: _y, regime, note, ...body } = f;
        try { await api.put(`/fiscal/tax-year/${year}`, body); toast("Salvato"); onDone(); } catch (e: any) { toast(e.message, "danger"); }
      }}>Salva {year}</button>
    </Disclosure>
  );
}

function Enpap() {
  const { data, reload } = useLoad<any>("/fiscal");
  const yrs = useLoad<any>("/fiscal/years").data;
  const { boot, reload: rb } = useBoot();
  if (!data || !yrs) return <Spinner />;
  return (
    <>
      <Notice>Aliquote per anno di produzione del reddito: 11% sui redditi 2026 (saldo 1/10/2027), 12% sui 2027… L'acconto di marzo 2027 non cambia. Integrativo 4% dal 1/1/2027.</Notice>
      {data.years.filter((y: any) => y.pension && y.year >= 2025 && y.year <= new Date().getFullYear() + 1).map((y: any) => (
        <Card key={y.year}>
          <div className="flex justify-between items-baseline"><h2 className="h2">Redditi {y.year}</h2><span className="text-sm muted">soggettivo {pct(y.pension.sogg_rate_bp)} · integrativo {pct(y.pension.integr_rate_bp)}</span></div>
          <dl className="text-sm mt-2 space-y-1">
            <div className="flex justify-between"><dt className="muted">Base (compensi × coefficiente)</dt><dd className="num">{eur(y.pension.base)}</dd></div>
            <div className="flex justify-between"><dt className="muted">Soggettivo (minimo {eur(y.pension.sogg_min)})</dt><dd className="num">{eur(y.pension.soggettivo)}</dd></div>
            <div className="flex justify-between"><dt className="muted">Integrativo</dt><dd className="num">{eur(y.pension.integrativo)}</dd></div>
            <div className="flex justify-between"><dt className="muted">Maternità</dt><dd className="num">{eur(y.pension.maternita)}</dd></div>
            <div className="flex justify-between font-semibold"><dt>Totale</dt><dd className="num">{eur(y.pension.total)}</dd></div>
            <div className="flex justify-between"><dt className="muted">Già versato</dt><dd className="num">{eur(y.pension.paid)}</dd></div>
          </dl>
          <PensionYearEdit row={yrs.pension.find((r: any) => r.year === y.year)} onDone={reload} />
        </Card>
      ))}
      <Card>
        <Toggle checked={Number(boot.settings.enpap_installments) > 1} onChange={async (v) => { await api.put("/settings", { enpap_installments: v ? 10 : 1 }); await rb(); reload(); }} label="Saldo ENPAP in 10 rate mensili" description="Solo se hai attivato la rateizzazione con ENPAP." />
      </Card>
      <Obligations kind="enpap" />
    </>
  );
}

function PensionYearEdit({ row, onDone }: { row: any; onDone: () => void }) {
  const [f, setF] = useState<any>(row || {});
  if (!row) return null;
  const y = row.year;
  const m = (k: string, label: string, empty = true) => <Field label={label} id={`${k}${y}`}><MoneyInput id={`${k}${y}`} value={f[k] ?? null} onChange={(v) => setF({ ...f, [k]: v })} allowEmpty={empty} /></Field>;
  const p = (k: string, label: string) => <Field label={label} id={`${k}${y}`}><input id={`${k}${y}`} className="input" inputMode="decimal" value={f[k] / 100} onChange={(e) => setF({ ...f, [k]: Math.round(Number(e.target.value.replace(",", ".")) * 100) })} /></Field>;
  return (
    <Disclosure title={<span className="text-sm">Modifica parametri {y}</span>}>
      <div className="grid grid-cols-2 gap-2">{p("sogg_rate_bp", "Soggettivo %")}{p("integr_rate_bp", "Integrativo %")}</div>
      <Field label="Riduzione" id={`red${y}`}><select id={`red${y}`} className="input" value={f.reduction} onChange={(e) => setF({ ...f, reduction: e.target.value })}><option value="nessuna">Nessuna</option><option value="neoiscritto">Neoiscritta</option><option value="riduzione_50">Riduzione 50%</option><option value="reddito_basso">Reddito sotto soglia</option></select></Field>
      <div className="grid grid-cols-2 gap-2">{m("min_sogg", "Minimo soggettivo", false)}{m("min_integr", "Minimo integrativo", false)}{m("maternita", "Maternità", false)}{m("min_sogg_new", "Minimo neoiscritti", false)}</div>
      {m("official_base", "Reddito comunicato a ENPAP")}
      {m("acconto_official", "Acconto ufficiale (area riservata)")}
      {y < 2027 && <>{m("compensi_manual", "Compensi dell'anno")}{m("confirmed_sogg", "Soggettivo confermato")}{m("confirmed_integr", "Integrativo confermato")}{m("acconto_paid_manual", "Acconto già versato")}</>}
      <button className="btn-secondary w-full" onClick={async () => {
        const { year, note, ...body } = f;
        try { await api.put(`/fiscal/pension-year/${y}`, body); toast("Salvato"); onDone(); } catch (e: any) { toast(e.message, "danger"); }
      }}>Salva {y}</button>
    </Disclosure>
  );
}

/* ---- Distribuzione ---- */
function Distribution() {
  const { boot, reload } = useBoot();
  const [v, setV] = useState(boot.distribution);
  const sum = v.casa_bp + v.risparmi_bp + v.libero_bp;
  const row = (k: keyof typeof v, label: string) => (
    <div className="flex items-center gap-3 mb-3"><label className="flex-1" htmlFor={k}>{label}</label><input id={k} className="input !w-24 text-right" inputMode="decimal" value={v[k] / 100} onChange={(e) => setV({ ...v, [k]: Math.round(Number(e.target.value.replace(",", ".")) * 100) || 0 })} /><span>%</span></div>
  );
  return (
    <Card>
      <p className="muted mb-4">Le nuove percentuali valgono dalle prossime chiusure; quelle passate non cambiano.</p>
      {row("casa_bp", "Casa (MPS)")}{row("risparmi_bp", "Progetto Risparmi")}{row("libero_bp", "Spese libere")}
      {sum !== 10000 && <Notice tone="warn">La somma deve fare 100% (ora {sum / 100}%).</Notice>}
      <button className="btn-primary w-full mt-3" disabled={sum !== 10000} onClick={async () => { try { await api.put("/onboarding/7", v); toast("Percentuali aggiornate"); await reload(); } catch (e: any) { toast(e.message, "danger"); } }}>Salva</button>
    </Card>
  );
}

/* ---- Parametri normativi ---- */
function Regulatory() {
  const { data, reload } = useLoad<any[]>("/regulatory");
  if (!data) return <Spinner />;
  return (
    <>
      <Notice>I parametri non si aggiornano mai da soli: se cambia una norma, verifica la fonte e conferma qui.</Notice>
      <Card className="!p-2">
        <ul className="divide-y divide-sand-200 dark:divide-night-700">
          {data.map((p) => (
            <li key={p.id} className="px-2 py-3">
              <div className="flex justify-between gap-3"><span className="min-w-0 font-medium">{p.label}{p.year ? ` (${p.year})` : ""}</span><span className="num shrink-0">{p.value} {p.unit === "%" ? "%" : p.unit === "EUR" ? "€" : ""}</span></div>
              <div className="flex justify-between items-center text-sm mt-1 gap-2">
                <a href={p.source.split(" ")[0]} target="_blank" rel="noreferrer noopener" className="text-petrol-700 truncate min-w-0">{p.source}</a>
                <select className="input !w-36 !min-h-[40px] text-sm" aria-label="Stato" value={p.status} onChange={async (e) => { await api.put(`/regulatory/${p.id}`, { value: p.value, status: e.target.value }); reload(); }}>
                  <option value="provvisorio">Provvisorio</option><option value="verificato">Verificato</option><option value="confermato">Confermato</option>
                </select>
              </div>
              {p.last_verified && <p className="text-xs muted">Ultima verifica {fmtDate(p.last_verified)}</p>}
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}

/* ---- Dati ---- */
function EmbeddedData() {
  const [busy, setBusy] = useState(false);
  const year = new Date().getFullYear();
  const st = window.silvia?.syncState();
  return (
    <>
      <Card>
        <h2 className="h2 mb-2">Dove sono i dati</h2>
        <p className="text-sm muted">I dati sono salvati nello spazio dati di questa app su Claude e li vedi da tutti i dispositivi con cui apri l'app. {st?.lastSaved ? `Ultimo salvataggio: ${new Date(st.lastSaved).toLocaleString("it-IT")}.` : ""}</p>
        {st?.error && <div className="mt-2"><Notice tone="danger">{st.error}</Notice></div>}
      </Card>
      <Card>
        <h2 className="h2 mb-2">Copia completa</h2>
        <p className="text-sm muted mb-3">Scarica ogni tanto una copia completa (contiene i nomi dei pazienti: conservala in un posto sicuro). Con la stessa copia puoi ripristinare tutto. Puoi caricare anche la copia completa (.json) della versione installata sul computer.</p>
        <button className="btn-primary w-full" disabled={busy} onClick={async () => { setBusy(true); try { await window.silvia!.exportDb(); } catch (e: any) { toast(e.message || "Download non riuscito", "danger"); } finally { setBusy(false); } }}>Scarica copia completa</button>
        <label className="btn-ghost w-full mt-2 cursor-pointer">Ripristina da una copia<input type="file" accept=".json,application/json" className="sr-only" onChange={async (e) => { const f = e.target.files?.[0]; e.target.value = ""; if (!f) return; if (!(await askConfirm("Sostituire tutti i dati attuali con quelli della copia? Ti conviene scaricare prima una copia dello stato attuale.", true))) return; try { await window.silvia!.importDb(f); } catch (err: any) { toast(err.message || "Copia non valida", "danger"); } }} /></label>
      </Card>
      <Card>
        <h2 className="h2 mb-2">Esportazioni</h2>
        <div className="grid gap-2">
          <button className="btn-secondary" onClick={() => download(`/export/commercialista/${year}`, `riepilogo-commercialista-${year}.json`).catch((e) => toast(e.message, "danger"))}>Riepilogo {year} per il commercialista</button>
          <button className="btn-secondary" onClick={() => download(`/export/commercialista/${year - 1}`, `riepilogo-commercialista-${year - 1}.json`).catch((e) => toast(e.message, "danger"))}>Riepilogo {year - 1} per il commercialista</button>
          <button className="btn-secondary" onClick={() => download("/export/csv", "silvia-money-csv.zip").catch((e) => toast(e.message, "danger"))}>CSV (senza nomi)</button>
        </div>
      </Card>
    </>
  );
}

function Data() {
  if (EMBEDDED) return <EmbeddedData />;
  return <ServerData />;
}

function ServerData() {
  const { data, reload } = useLoad<any[]>("/backups");
  const [busy, setBusy] = useState(false);
  const year = new Date().getFullYear();
  async function run(fn: () => Promise<any>, ok: string) {
    setBusy(true);
    try { await fn(); toast(ok); reload(); } catch (e: any) { toast(e.message, "danger"); } finally { setBusy(false); }
  }
  return (
    <>
      <Card>
        <h2 className="h2 mb-2">Backup</h2>
        <p className="text-sm muted mb-3">I backup sono cifrati se è impostata la passphrase sul server. Conservane una copia anche fuori dal computer.</p>
        <button className="btn-primary w-full" disabled={busy} onClick={() => run(() => api.post("/backups"), "Backup creato")}>Crea backup ora</button>
        <ul className="divide-y divide-sand-200 dark:divide-night-700 mt-3">
          {(data || []).map((b) => (
            <li key={b.name} className="py-3">
              <p className="font-medium text-sm break-all">{b.name}</p>
              <p className="text-xs muted">{b.created ? fmtDate(b.created) : ""} · {Math.round(b.size / 1024)} KB · {b.encrypted ? "cifrato" : "non cifrato"}</p>
              <div className="flex gap-2 mt-2 flex-wrap">
                <button className="btn-secondary !min-h-[40px]" onClick={() => run(() => api.post(`/backups/${b.name}/verify`), "Backup integro")}>Verifica</button>
                <button className="btn-secondary !min-h-[40px]" onClick={() => download(`/backups/${b.name}/download`, b.name)}>Scarica</button>
                <button className="btn-danger !min-h-[40px]" onClick={async () => (await askConfirm("Ripristinare questo backup? Prima salvo automaticamente lo stato attuale.", true)) && run(async () => { await api.post(`/backups/${b.name}/restore`, { confirm: true }); location.reload(); }, "Ripristinato")}>Ripristina</button>
              </div>
            </li>
          ))}
        </ul>
        <label className="btn-ghost w-full mt-2 cursor-pointer">Carica un backup<input type="file" accept=".smb" className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) run(() => api.upload("/backups/upload", f), "Backup caricato e verificato"); }} /></label>
      </Card>
      <Card>
        <h2 className="h2 mb-2">Esportazioni</h2>
        <div className="grid gap-2">
          <button className="btn-secondary" onClick={() => download(`/export/commercialista/${year}`, `riepilogo-commercialista-${year}.json`)}>Riepilogo {year} per il commercialista</button>
          <button className="btn-secondary" onClick={() => download(`/export/commercialista/${year - 1}`, `riepilogo-commercialista-${year - 1}.json`)}>Riepilogo {year - 1} per il commercialista</button>
          <button className="btn-secondary" onClick={() => download("/export/csv", "silvia-money-csv.zip")}>CSV (senza nomi)</button>
          <button className="btn-ghost" onClick={async () => (await askConfirm("L'esportazione completa contiene i nominativi dei pazienti. Continuare?")) && download("/export/json?confirm=true", "silvia-money-export.json")}>Esportazione completa JSON (con nomi)</button>
        </div>
      </Card>
    </>
  );
}

/* ---- Sicurezza ---- */
function Security() {
  const { hideNames, setHideNames } = useBoot();
  const [dark, setDark] = useState(document.documentElement.classList.contains("dark"));
  const [old, setOld] = useState("");
  const [nw, setNw] = useState("");
  return (
    <>
      <Card>
        <Toggle checked={hideNames} onChange={setHideNames} label="Nascondi i nomi dei pazienti" description="Mostra solo codici o iniziali su questo dispositivo." />
        <Toggle checked={dark} onChange={(v) => { setDark(v); document.documentElement.classList.toggle("dark", v); ls.set("silvia.theme", v ? "dark" : "light"); }} label="Tema scuro" />
        {!EMBEDDED && typeof Notification !== "undefined" && <Toggle checked={Notification.permission === "granted"} onChange={async () => { if ("Notification" in window) { const r = await Notification.requestPermission(); toast(r === "granted" ? "Promemoria attivati" : "Permesso negato", r === "granted" ? "ok" : "danger"); } }} label="Promemoria sul dispositivo" description="Mai con i nomi dei pazienti." />}
      </Card>
      {!EMBEDDED && <><Card>
        <h2 className="h2 mb-2">Cambia password</h2>
        <Field label="Password attuale" id="op"><input id="op" type="password" className="input" value={old} onChange={(e) => setOld(e.target.value)} autoComplete="current-password" /></Field>
        <Field label="Nuova password" id="np" hint="Almeno 10 caratteri."><input id="np" type="password" className="input" value={nw} onChange={(e) => setNw(e.target.value)} autoComplete="new-password" /></Field>
        <button className="btn-primary w-full" disabled={nw.length < 10} onClick={async () => { try { await api.post("/auth/password", { old, new: nw }); toast("Password cambiata: accedi di nuovo"); location.reload(); } catch (e: any) { toast(e.message, "danger"); } }}>Cambia password</button>
      </Card>
      <button className="btn-ghost w-full" onClick={async () => { await api.post("/auth/logout"); location.reload(); }}><LogOut className="h-5 w-5" /> Esci</button></>}
      {EMBEDDED && <p className="text-sm muted px-1">L'accesso è gestito da Claude: l'app è visibile solo alle persone con cui la condividi.</p>}
    </>
  );
}

function Audit() {
  const { data } = useLoad<any[]>("/audit?limit=200");
  if (!data) return <Spinner />;
  return (
    <Card className="!p-2">
      <ul className="divide-y divide-sand-200 dark:divide-night-700 text-sm">
        {data.map((a, i) => (
          <li key={i} className="px-2 py-2"><span className="muted">{a.ts.slice(0, 16).replace("T", " ")}</span> · {a.action} {a.entity}{a.entity_id ? ` #${a.entity_id}` : ""}</li>
        ))}
      </ul>
    </Card>
  );
}

export { FileText, ListChecks };
