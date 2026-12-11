import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowLeft, Check, ChevronRight, Plus, Trash2 } from "lucide-react";
import { api } from "../api";
import { Card, Field, MoneyInput, Notice, Segmented, Toggle, cx, toast } from "../components/ui";
import { eur, monthName } from "../format";
import { useBoot } from "../store";
import type { Onboarding as OnbT } from "../types";

const TITLES = ["Il tuo profilo", "Gli anni scorsi", "I tuoi conti oggi", "Cosa è rimasto aperto", "Quando paghi le spese", "Le tue prestazioni", "Come dividi il netto"];

export default function Onboarding() {
  const { boot, reload } = useBoot();
  const nav = useNavigate();
  const [state, setState] = useState<OnbT>(boot.onboarding);
  // Configurazione preparata in anticipo: si mostrano solo i passaggi ancora da fare (di solito i saldi).
  const preset = !!state.data?._preset;
  const todo = (st: OnbT) => [1, 2, 3, 4, 5, 6, 7].filter((n) => !st.data?.[String(n)]);
  const [step, setStep] = useState(preset ? (todo(state)[0] ?? 7) : Math.min(state.step, 7));
  const [busy, setBusy] = useState(false);
  const [final, setFinal] = useState(false);
  // _draft: dati preparati in anticipo da controllare (es. cosa è rimasto aperto), non ancora applicati.
  const initial = (n: number) => state.data?.[String(n)] || state.data?._draft?.[String(n)] || {};
  const [data, setData] = useState<Record<string, any>>(() => initial(step));
  useEffect(() => { setData(initial(step)); }, [step]);
  async function save(next: boolean) {
    if (document.querySelector('[aria-invalid="true"]')) { toast("C'è un importo non valido: correggilo prima di continuare.", "danger"); return; }
    setBusy(true);
    try {
      const st = await api.put<OnbT>(`/onboarding/${step}`, data);
      setState(st);
      if (next) goNext(st);
    } catch (e: any) { toast(e.message, "danger"); } finally { setBusy(false); }
  }
  function goNext(st: OnbT) {
    const nxt = preset ? todo(st).find((n) => n > step) : step < 7 ? step + 1 : undefined;
    if (nxt) setStep(nxt);
    else setFinal(true);
    window.scrollTo(0, 0);
  }
  async function finish() {
    await api.post("/onboarding/complete");
    await reload();
    nav("/", { replace: true });
  }
  if (final) return <Summary onDone={finish} missing={state.missing} />;
  const set = (k: string, v: any) => setData((d) => ({ ...d, [k]: v }));
  return (
    <div className="min-h-screen max-w-xl mx-auto px-4 pt-[max(1rem,env(safe-area-inset-top))] pb-36">
      <div className="flex items-center gap-2 mb-2">
        {step > 1 && <button className="btn-ghost !px-3 !min-h-[44px]" onClick={() => setStep(step - 1)} aria-label="Indietro"><ArrowLeft className="h-5 w-5" /></button>}
        <p className="text-sm muted">{preset ? (todo(state).filter((n) => n >= step).length > 1 ? `Benvenuta · mancano ${todo(state).filter((n) => n >= step).length} passaggi` : "Benvenuta · ultimo passaggio") : `Benvenuta · passo ${step} di 7`}</p>
      </div>
      <div className="flex gap-1 mb-5" aria-hidden>{TITLES.map((_, i) => <div key={i} className={cx("h-1.5 flex-1 rounded-full", i < step ? "bg-petrol-600" : "bg-sand-200")} />)}</div>
      <h1 className="h1 mb-1">{TITLES[step - 1]}</h1>
      {preset && <div className="mb-4"><Notice tone="ok">Il resto è già configurato: profilo, anni scorsi, spese fisse, prestazioni e divisione del netto. Puoi rivederlo quando vuoi in Impostazioni.{state.data?._draft?.[String(step)] && !state.data?.[String(step)] ? " Qui ho già scritto quello che risultava aperto a metà dicembre: controlla e aggiungi quello che è cambiato." : ""}</Notice></div>}
      <p className="muted mb-5">Salvo a ogni passo: puoi interrompere e riprendere quando vuoi. Se un dato non lo conosci, lascialo vuoto: non lo considero zero e potrai completarlo dopo.</p>
      {step === 1 && <Profile d={data} set={set} />}
      {step === 2 && <History d={data} set={setData} />}
      {step === 3 && <Balances d={data} set={setData} />}
      {step === 4 && <OpenItems d={data} set={setData} />}
      {step === 5 && <Calendar d={data} set={setData} />}
      {step === 6 && <Services d={data} set={setData} />}
      {step === 7 && <Distribution d={data} set={setData} />}
      <footer className="fixed bottom-0 inset-x-0 bg-white/95 dark:bg-night-900/95 backdrop-blur border-t border-sand-200 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
        <div className="max-w-xl mx-auto px-4 pt-3 flex gap-2">
          {step === 3
            ? <button className="btn-ghost" onClick={() => goNext(state)}>Salta, li inserisco dopo</button>
            : <button className="btn-ghost" onClick={() => nav("/impostazioni")}>Più tardi</button>}
          <button className="btn-primary flex-1 !min-h-[56px]" disabled={busy} onClick={() => save(true)}>{step < 7 ? "Salva e continua" : "Salva"} <ChevronRight className="h-5 w-5" /></button>
        </div>
      </footer>
    </div>
  );
}

type P = { d: Record<string, any>; set: any };

function Profile({ d, set }: P) {
  return (
    <Card>
      <Field label="Anno di apertura della partita IVA" id="py" hint="Serve per sapere fino a quando vale l'aliquota agevolata del 5% (5 anni).">
        <input id="py" className="input" inputMode="numeric" value={d.piva_year ?? ""} onChange={(e) => set("piva_year", e.target.value ? Number(e.target.value) : null)} placeholder="Es. 2023" />
      </Field>
      <Field label="Aliquota imposta sostitutiva" id="rt">
        <Segmented ariaLabel="Aliquota" value={String(d.rate_bp ?? 500) as any} onChange={(v: any) => set("rate_bp", Number(v))} options={[{ value: "500", label: "5% (start-up)" }, { value: "1500", label: "15%" }]} />
      </Field>
      <Field label="Ultimo anno al 5% (se lo conosci)" id="r5" hint="Lascia vuoto per calcolarlo dall'anno di apertura.">
        <input id="r5" className="input" inputMode="numeric" value={d.rate_5_until ?? ""} onChange={(e) => set("rate_5_until", e.target.value ? Number(e.target.value) : null)} />
      </Field>
      <Field label="Codice ATECO" id="at" hint="Per psicologi di solito 86.90.30 con coefficiente 78%: verificalo con il commercialista.">
        <input id="at" className="input" value={d.ateco ?? ""} onChange={(e) => set("ateco", e.target.value)} placeholder="86.90.30" />
      </Field>
      <Field label="Coefficiente di redditività (%)" id="cf">
        <input id="cf" className="input" inputMode="decimal" value={d.coefficient_bp != null ? d.coefficient_bp / 100 : 78} onChange={(e) => set("coefficient_bp", Math.round(Number(e.target.value.replace(",", ".")) * 100))} />
      </Field>
      <Field label="Data di prima iscrizione ENPAP" id="en"><input id="en" type="date" className="input" value={d.enpap_enrollment ?? ""} onChange={(e) => set("enpap_enrollment", e.target.value || null)} /></Field>
      <Field label="Riduzioni contributive ENPAP" id="rd" hint="Le riduzioni abbassano solo il contributo minimo, mai la percentuale sul reddito.">
        <select id="rd" className="input" value={d.enpap_reduction ?? "auto"} onChange={(e) => set("enpap_reduction", e.target.value)}>
          <option value="auto">Calcola dalla data di iscrizione</option>
          <option value="nessuna">Nessuna</option>
          <option value="neoiscritto">Neoiscritta (primi 3 anni)</option>
          <option value="riduzione_50">Riduzione del 50%</option>
          <option value="reddito_basso">Reddito sotto soglia</option>
        </select>
      </Field>
    </Card>
  );
}

function History({ d, set }: P) {
  const [simple, setSimple] = useState(!d.full);
  const y = (year: string, k: string) => d[year]?.[k] ?? null;
  const sy = (year: string, k: string, v: number | null) => set({ ...d, full: !simple, [year]: { ...(d[year] || {}), [k]: v } });
  const row = (year: string, k: string, label: string, hint?: string) => (
    <Field label={label} id={`${year}${k}`} hint={hint}><MoneyInput id={`${year}${k}`} value={y(year, k)} onChange={(v) => sy(year, k, v)} allowEmpty /></Field>
  );
  return (
    <>
      <Toggle checked={simple} onChange={setSimple} label="Conosco solo gli incassi annuali" description="Uso stime prudenziali e ti segnalo cosa manca." />
      {["2025", "2026"].map((year) => (
        <Card key={year} className="mt-3">
          <h2 className="h2 mb-3">{year}</h2>
          {row(year, "income", "Compensi effettivamente incassati", "Senza contributo integrativo ENPAP.")}
          {!simple && (
            <>
              {row(year, "deductible", "Contributi ENPAP deducibili pagati nell'anno")}
              {year === "2025" && row(year, "declared_tax", "Imposta sostitutiva dichiarata per il 2025")}
              {year === "2026" && row(year, "acconti_paid", "Acconti d'imposta 2026 già versati")}
              {row(year, "enpap_sogg", `Contributo soggettivo ENPAP sui redditi ${year}`, "Dall'area riservata ENPAP, se disponibile.")}
              {row(year, "enpap_integr", `Contributo integrativo ENPAP sui redditi ${year}`)}
              {year === "2026" && row(year, "enpap_acconto_paid", "Acconto ENPAP già versato per i redditi 2026")}
            </>
          )}
        </Card>
      ))}
    </>
  );
}

function Balances({ d, set }: P) {
  const { boot } = useBoot();
  const accounts = boot.accounts.filter((a) => a.kind !== "family");
  const envs = boot.envelopes.filter((e) => e.kind === "professional" && e.active && e.code !== "RISERVA");
  const acc = d.accounts || {};
  const setA = (code: string, patch: any) => set({ ...d, accounts: { ...acc, [code]: { ...(acc[code] || {}), ...patch } } });
  return (
    <>
      <Notice>Il denaro che hai già non viene diviso con le percentuali dei nuovi guadagni. Indica solo se una parte è già destinata a una spesa.</Notice>
      {accounts.map((a) => {
        const info = acc[a.code] || {};
        const allocs = info.allocations || {};
        const assigned = Object.values(allocs).reduce((x: number, v: any) => x + (v || 0), 0) as number;
        return (
          <Card key={a.code} className="mt-3">
            <Field label={`Saldo ${a.name} al 1° gennaio 2027`} id={`b${a.code}`}><MoneyInput id={`b${a.code}`} value={info.balance ?? null} onChange={(v) => setA(a.code, { balance: v })} allowEmpty /></Field>
            {(a.code === "SELLA" || a.code === "ILLIMITY") && (info.balance ?? 0) > 0 && (
              <details>
                <summary className="cursor-pointer font-medium min-h-[44px] flex items-center">Una parte è già destinata? ({eur(assigned)})</summary>
                {envs.map((e) => (
                  <div key={e.code} className="flex items-center gap-2 mt-2">
                    <span className="flex-1 text-sm">{e.name}</span>
                    <MoneyInput className="w-36" value={allocs[e.code] ?? null} onChange={(v) => setA(a.code, { allocations: { ...allocs, [e.code]: v } })} allowEmpty placeholder="0" ariaLabel={`Già destinato a ${e.name}`} />
                  </div>
                ))}
                <p className="text-xs muted mt-2">{a.code === "SELLA" ? "Il resto resta su Sella come “fondi non assegnati”." : "Il resto è disponibile per te."}</p>
              </details>
            )}
          </Card>
        );
      })}
    </>
  );
}

function OpenItems({ d, set }: P) {
  const rec: any[] = d.receivables || [];
  const comm: any[] = d.commissions || [];
  const arr: any[] = d.arrears || [];
  const th = d.therapsy_december || {};
  const created = !!d._created?.sessions?.length || !!d._created?.obligations?.length;
  return (
    <>
      {created && <Notice tone="ok">Questi dati sono già stati registrati. Per modificarli usa Movimenti.</Notice>}
      <Card className="mt-3">
        <h2 className="h2 mb-2">Prestazioni 2026 non ancora pagate</h2>
        {rec.map((r, i) => (
          <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2 mb-2">
            <input type="date" className="input" aria-label="Data" value={r.date || ""} onChange={(e) => { const n = [...rec]; n[i] = { ...r, date: e.target.value }; set({ ...d, receivables: n }); }} />
            <MoneyInput value={r.amount ?? null} ariaLabel="Importo" onChange={(v) => { const n = [...rec]; n[i] = { ...r, amount: v }; set({ ...d, receivables: n }); }} />
            <button className="btn-ghost !px-3" aria-label="Rimuovi" onClick={() => set({ ...d, receivables: rec.filter((_, j) => j !== i) })}><Trash2 className="h-5 w-5" /></button>
          </div>
        ))}
        <button className="btn-secondary w-full" onClick={() => set({ ...d, receivables: [...rec, { date: "2026-12-15", type: "STUDIO", amount: 6000 }] })}><Plus className="h-5 w-5" /> Aggiungi</button>
      </Card>
      <Card className="mt-3">
        <h2 className="h2 mb-2">Therapsy di dicembre 2026</h2>
        <Field label="Sedute di dicembre" id="ths"><input id="ths" className="input" inputMode="numeric" value={th.sessions ?? ""} onChange={(e) => set({ ...d, therapsy_december: { ...th, sessions: e.target.value ? Number(e.target.value) : null } })} /></Field>
        <Field label="Data fattura (se già emessa)" id="thd"><input id="thd" type="date" className="input" value={th.invoice_date ?? ""} onChange={(e) => set({ ...d, therapsy_december: { ...th, invoice_date: e.target.value || null } })} /></Field>
      </Card>
      <Card className="mt-3">
        <h2 className="h2 mb-2">Compensi al centro ancora da consegnare</h2>
        {comm.map((r, i) => (
          <div key={i} className="grid grid-cols-[1fr_1fr_auto] gap-2 mb-2">
            <input type="date" className="input" aria-label="Entro il" value={r.due || ""} onChange={(e) => { const n = [...comm]; n[i] = { ...r, due: e.target.value }; set({ ...d, commissions: n }); }} />
            <MoneyInput value={r.amount ?? null} ariaLabel="Importo" onChange={(v) => { const n = [...comm]; n[i] = { ...r, amount: v }; set({ ...d, commissions: n }); }} />
            <button className="btn-ghost !px-3" aria-label="Rimuovi" onClick={() => set({ ...d, commissions: comm.filter((_, j) => j !== i) })}><Trash2 className="h-5 w-5" /></button>
          </div>
        ))}
        <button className="btn-secondary w-full" onClick={() => set({ ...d, commissions: [...comm, { due: "2027-01-15", amount: 5400 }] })}><Plus className="h-5 w-5" /> Aggiungi</button>
      </Card>
      <Card className="mt-3">
        <h2 className="h2 mb-2">Spese arretrate</h2>
        {arr.map((r, i) => (
          <div key={i} className="grid grid-cols-2 gap-2 mb-3">
            <input className="input col-span-2" placeholder="Descrizione" value={r.name || ""} onChange={(e) => { const n = [...arr]; n[i] = { ...r, name: e.target.value }; set({ ...d, arrears: n }); }} />
            <input type="date" className="input" aria-label="Scadenza" value={r.due || ""} onChange={(e) => { const n = [...arr]; n[i] = { ...r, due: e.target.value }; set({ ...d, arrears: n }); }} />
            <MoneyInput value={r.amount ?? null} ariaLabel="Importo" onChange={(v) => { const n = [...arr]; n[i] = { ...r, amount: v }; set({ ...d, arrears: n }); }} />
          </div>
        ))}
        <button className="btn-secondary w-full" onClick={() => set({ ...d, arrears: [...arr, { name: "", due: "2027-01-10", amount: null }] })}><Plus className="h-5 w-5" /> Aggiungi</button>
      </Card>
    </>
  );
}

const EXP = ["Studio Luce Ostia", "Studio Integra Ostia", "Studio Luce Roma", "MioDottore"];

function Calendar({ d, set }: P) {
  const ex = d.expenses || {};
  const sx = (name: string, k: string, v: any) => set({ ...d, expenses: { ...ex, [name]: { ...(ex[name] || {}), [k]: v } } });
  return (
    <>
      <Card>
        <h2 className="h2 mb-2">Giorno del mese in cui paghi</h2>
        {EXP.map((n) => (
          <div key={n} className="flex items-center gap-3 mb-2">
            <label className="flex-1" htmlFor={`d${n}`}>{n}</label>
            <input id={`d${n}`} className="input !w-24" inputMode="numeric" placeholder="giorno" value={ex[n]?.day ?? ""} onChange={(e) => sx(n, "day", e.target.value ? Number(e.target.value) : null)} />
          </div>
        ))}
      </Card>
      <Card className="mt-3">
        <h2 className="h2 mb-2">Scuola di psicoterapia</h2>
        <p className="text-sm muted mb-2">Rate da 875 € a marzo, giugno, settembre e dicembre.</p>
        <Field label="Giorno di pagamento delle rate" id="sd"><input id="sd" className="input" inputMode="numeric" value={ex["Scuola di psicoterapia"]?.day ?? ""} onChange={(e) => sx("Scuola di psicoterapia", "day", e.target.value ? Number(e.target.value) : null)} /></Field>
        <Toggle checked={d.school_last_year ?? true} onChange={(v) => set({ ...d, school_last_year: v })} label="Le rate del 2027 sono le ultime" description="Se no, continuo a prevederle anche negli anni successivi." />
      </Card>
      <Card className="mt-3">
        <h2 className="h2 mb-2">Auto</h2>
        {["Assicurazione auto", "Bollo auto"].map((n) => (
          <div key={n} className="grid grid-cols-[1fr_auto_auto] items-center gap-2 mb-2">
            <span>{n}</span>
            <input className="input !w-20" inputMode="numeric" placeholder="giorno" aria-label={`${n} giorno`} value={ex[n]?.day ?? ""} onChange={(e) => sx(n, "day", e.target.value ? Number(e.target.value) : null)} />
            <select className="input !w-36" aria-label={`${n} mese`} value={ex[n]?.month ?? ""} onChange={(e) => sx(n, "month", e.target.value ? Number(e.target.value) : null)}>
              <option value="">mese</option>
              {Array.from({ length: 12 }, (_, i) => <option key={i} value={i + 1}>{monthName(i + 1)}</option>)}
            </select>
          </div>
        ))}
        <p className="text-xs muted">Altre spese (commercialista, Albo, RC professionale) le aggiungi da Impostazioni → Spese.</p>
      </Card>
    </>
  );
}

function Services({ d, set }: P) {
  const { boot } = useBoot();
  const types = d.types || {};
  const st = (code: string, k: string, v: any) => set({ ...d, types: { ...types, [code]: { ...(types[code] || {}), [k]: v } } });
  return (
    <>
      {boot.service_types.map((t) => {
        const cur = { ...t, ...(types[t.code] || {}) };
        return (
          <Card key={t.code} className="mb-3">
            <h2 className="h2 mb-3">{t.name}</h2>
            <Field label="Tariffa" id={`r${t.code}`}><MoneyInput id={`r${t.code}`} value={cur.rate} onChange={(v) => st(t.code, "rate", v)} /></Field>
            <Field label="Contributo integrativo ENPAP (4% dal 2027)" id={`e${t.code}`}>
              <Segmented ariaLabel="Integrativo" value={cur.enpap_mode} onChange={(v) => st(t.code, "enpap_mode", v)} options={[{ value: "included", label: "Compreso" }, { value: "added", label: "In aggiunta" }]} />
            </Field>
            <Field label="Giorni attesi per il pagamento" id={`c${t.code}`}><input id={`c${t.code}`} className="input" inputMode="numeric" value={cur.collection_days} onChange={(e) => st(t.code, "collection_days", Number(e.target.value) || 0)} /></Field>
            {t.commission_bp > 0 && (
              <>
                <Field label="Commissione al centro (%)" id={`p${t.code}`}><input id={`p${t.code}`} className="input" inputMode="decimal" value={cur.commission_bp / 100} onChange={(e) => st(t.code, "commission_bp", Math.round(Number(e.target.value.replace(",", ".")) * 100))} /></Field>
                <Field label="Su quale importo si calcola?" id={`b${t.code}`} hint="Esempio su 180 €: 30% del totale = 54 €; 30% del compenso senza integrativo = 51,92 €.">
                  <Segmented ariaLabel="Base commissione" value={cur.commission_base} onChange={(v) => st(t.code, "commission_base", v)} options={[{ value: "total", label: "Totale pattuito" }, { value: "professional", label: "Compenso netto" }]} />
                </Field>
              </>
            )}
          </Card>
        );
      })}
      <Card>
        <Field label="Dove arrivano di solito i pagamenti?" id="da">
          <select id="da" className="input" value={d.default_account ?? boot.settings.default_receipt_account} onChange={(e) => set({ ...d, default_account: e.target.value })}>
            {boot.accounts.filter((a) => a.can_receive).map((a) => <option key={a.code} value={a.code}>{a.name}</option>)}
          </select>
        </Field>
      </Card>
    </>
  );
}

function Distribution({ d, set }: P) {
  const v = { casa_bp: d.casa_bp ?? 2500, risparmi_bp: d.risparmi_bp ?? 2000, libero_bp: d.libero_bp ?? 5500 };
  const sum = v.casa_bp + v.risparmi_bp + v.libero_bp;
  const row = (k: keyof typeof v, label: string) => (
    <div className="flex items-center gap-3 mb-3">
      <label className="flex-1" htmlFor={k}>{label}</label>
      <input id={k} className="input !w-24 text-right" inputMode="decimal" value={v[k] / 100} onChange={(e) => set({ ...v, [k]: Math.round(Number(e.target.value.replace(",", ".")) * 100) || 0 })} />
      <span>%</span>
    </div>
  );
  return (
    <Card>
      <p className="muted mb-4">Dopo aver messo da parte tasse, contributi e spese, il resto si divide così:</p>
      {row("casa_bp", "Casa (conto comune MPS)")}
      {row("risparmi_bp", "Progetto Risparmi")}
      {row("libero_bp", "Spese libere")}
      {sum !== 10000 && <Notice tone="warn">La somma deve fare 100% (ora {sum / 100}%).</Notice>}
    </Card>
  );
}

function Summary({ onDone, missing }: { onDone: () => void; missing: string[] }) {
  return (
    <div className="min-h-screen max-w-xl mx-auto px-4 py-8">
      <h1 className="h1 mb-4">Ecco come funziona</h1>
      <ol className="space-y-3">
        {[
          ["Ogni domenica chiudi la settimana", "Segni le sedute fatte, chi ti ha pagato e cosa hai pagato. Bastano pochi minuti."],
          ["Metto da parte quello che serve", "Tasse, ENPAP, scuola, studi e le altre spese ricevono la loro quota, in base alle scadenze."],
          ["Dividiamo il resto", "25% casa, 20% risparmi, 55% per te. Se una settimana va male, prima si coprono le spese."],
          ["Ti dico quali bonifici fare", "Una lista corta con importi e causali da copiare. Tu li fai dalla banca e premi Fatto."],
        ].map(([t, s], i) => (
          <li key={i} className="card p-4 flex gap-3">
            <span className="h-8 w-8 shrink-0 rounded-full bg-petrol-700 text-white flex items-center justify-center font-bold">{i + 1}</span>
            <span><span className="font-semibold block">{t}</span><span className="muted">{s}</span></span>
          </li>
        ))}
      </ol>
      {missing.length > 0 && (
        <div className="mt-4"><Notice tone="warn">Mancano ancora: {missing.join(", ")}. Uso stime prudenziali finché non li inserisci (Impostazioni).</Notice></div>
      )}
      <button className="btn-primary w-full mt-6 !min-h-[56px]" onClick={onDone}><Check className="h-5 w-5" /> Inizia</button>
    </div>
  );
}
