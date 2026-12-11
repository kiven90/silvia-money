import { useState } from "react";
import { AlertTriangle } from "lucide-react";
import { api } from "../api";
import BarChart from "../components/BarChart";
import { askConfirm, Card, Disclosure, Field, Money, Notice, PageHeader, Segmented, Spinner, StatTile, Toggle, cx, toast } from "../components/ui";
import { eur, fmtMonth, pct } from "../format";
import { useBoot, useLoad } from "../store";

export default function Trends() {
  const { boot } = useBoot();
  const [year, setYear] = useState(Number(boot.today.slice(0, 4)));
  const [view, setView] = useState<"anno" | "previsione" | "simula">("anno");
  return (
    <div className="space-y-4">
      <PageHeader title="Andamento" action={view === "anno" ? (
        <select className="input !w-28" value={year} onChange={(e) => setYear(Number(e.target.value))} aria-label="Anno">
          {[year - 1, year, year + 1].map((y) => <option key={y}>{y}</option>)}
        </select>) : undefined} />
      <Segmented ariaLabel="Vista" value={view} onChange={setView} options={[{ value: "anno", label: "Anno" }, { value: "previsione", label: "Previsione" }, { value: "simula", label: "Simula" }]} />
      {view === "anno" && <Year year={year} />}
      {view === "previsione" && <Forecast />}
      {view === "simula" && <Simulate />}
    </div>
  );
}

function Year({ year }: { year: number }) {
  const { data } = useLoad<any>(`/reports/kpis?year=${year}`, [year]);
  const beL = useLoad<any>("/reports/breakeven");
  const be = beL.data;
  if (!data) return <Spinner />;
  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <StatTile label="Incassato" cents={data.received} sub={`Lavorato ${eur(data.earned)}`} />
        <StatTile label="Netto distribuito" cents={data.distributed.net} sub={`Di cui per te ${eur(data.distributed.libero)}`} />
        <StatTile label="Da incassare" cents={data.receivable_open} sub={data.receivable_overdue ? `In ritardo ${eur(data.receivable_overdue)}` : "Nessun ritardo"} tone={data.receivable_overdue ? "warn" : undefined} />
        <StatTile label="Risparmi accumulati" cents={data.risparmi} sub={`Alla casa ${eur(data.to_family)}`} />
      </div>
      <Card><BarChart title={`Incassato per mese, ${year}`} data={data.months.map((m: any) => ({ label: m.label, value: m.received }))} /></Card>
      <Card>
        <h2 className="h2 mb-1">Risultato e denaro disponibile</h2>
        <p className="text-sm muted mb-3">Il risultato economico misura il lavoro dell'anno; il denaro disponibile è quello effettivamente incassato e libero. Non sono la stessa cosa.</p>
        <dl className="space-y-2 text-[15px]">
          {[
            ["Compensi di competenza", data.earned_professional],
            ["– Compensi al centro", -data.commissions],
            ["– Spese di competenza (finora)", -data.accrued_expenses],
            ["– Imposta stimata", -data.tax_estimated],
            ["– Contributi ENPAP stimati", -data.pension_estimated],
          ].map(([l, v]) => <div key={l} className="flex justify-between"><dt className="muted">{l}</dt><dd className="num">{eur(v as number)}</dd></div>)}
          <div className="flex justify-between font-semibold border-t border-sand-200 dark:border-night-700 pt-2"><dt>Risultato economico gestionale</dt><dd className="num">{eur(data.economic_result)}</dd></div>
          <div className="flex justify-between"><dt className="muted">Flusso di cassa (incassi – pagamenti)</dt><dd className="num">{eur(data.cash_flow)}</dd></div>
          <div className="flex justify-between"><dt className="muted">Disponibile per te oggi</dt><dd className="num">{eur(data.libero)}</dd></div>
        </dl>
      </Card>
      {be && <BreakEvenCard be={be} reload={beL.reload} />}
      <Card>
        <Disclosure title="Tutti gli indicatori">
          <dl className="grid grid-cols-1 gap-y-1.5 text-sm">
            {[
              ["Compensi incassati (senza integrativo)", data.received_professional], ["Integrativo ENPAP incassato", data.received_integrativo],
              ["Integrativo dovuto a ENPAP", data.integr_due], ["Bolli addebitati", data.received_bollo],
              ["Spese pagate", data.paid_total], ["Spese personali registrate", data.personal_spent],
              ["Alla casa (distribuito)", data.distributed.casa], ["Ai risparmi (distribuito)", data.distributed.risparmi],
            ].map(([l, v]) => <div key={l as string} className="flex justify-between"><dt className="muted">{l}</dt><dd className="num">{eur(v as number)}</dd></div>)}
            <div className="flex justify-between"><dt className="muted">Ritardo medio d'incasso</dt><dd>{data.avg_delay_days ?? "—"} giorni</dd></div>
            <div className="flex justify-between"><dt className="muted">Copertura scadenze (90 giorni)</dt><dd>{pct(data.coverage_bp)}</dd></div>
          </dl>
          <h3 className="font-semibold mt-4 mb-1">Per tipologia</h3>
          {Object.entries(data.by_type).map(([k, v]) => <div key={k} className="flex justify-between text-sm"><span className="muted">{k}</span><span className="num">{eur(v as number)}</span></div>)}
          <h3 className="font-semibold mt-4 mb-1">Per studio</h3>
          {Object.entries(data.by_studio).map(([k, v]) => <div key={k} className="flex justify-between text-sm"><span className="muted">{k}</span><span className="num">{eur(v as number)}</span></div>)}
        </Disclosure>
      </Card>
    </>
  );
}

const SC = [{ value: "prudenziale", label: "Prudente" }, { value: "base", label: "Base" }, { value: "ottimistico", label: "Ottimista" }] as const;

function Forecast() {
  const [months, setMonths] = useState(12);
  const [sc, setSc] = useState<"prudenziale" | "base" | "ottimistico">("base");
  const { data } = useLoad<any>(`/reports/forecast?months=${months}`, [months]);
  if (!data) return <Spinner />;
  const s = data.scenarios[sc];
  return (
    <>
      <div className="flex gap-2">
        <Segmented ariaLabel="Scenario" value={sc} onChange={setSc} options={SC as any} />
      </div>
      <Segmented ariaLabel="Orizzonte" value={String(months) as any} onChange={(v: any) => setMonths(Number(v))} options={[{ value: "12", label: "12 mesi" }, { value: "24", label: "24 mesi" }]} />
      {s.first_shortfall ? (
        <Notice tone="warn">Nello scenario {sc} a {fmtMonth(s.first_shortfall)} i soldi messi da parte potrebbero non bastare. La chiusura settimanale aumenterà gli accantonamenti quando serve.</Notice>
      ) : (
        <Notice tone="ok">Nello scenario {sc} le scadenze dei prossimi {months} mesi risultano coperte.</Notice>
      )}
      <div className="grid grid-cols-2 gap-3">
        <StatTile label="Incassi previsti" cents={s.total_receipts} />
        <StatTile label="Netto personale stimato" cents={s.total_personal} sub={`Per te circa ${eur(Math.round(s.total_personal * data.rule.libero_bp / 10000))}`} />
      </div>
      <Card><BarChart title="Netto personale stimato per mese" data={s.months.map((m: any) => ({ label: m.label, value: m.personal, flag: m.shortfall ? "scoperto" : undefined }))} caption="Stima: gli incassi futuri non sono denaro disponibile. Mesi in arancione: possibile scoperto." /></Card>
      <Card>
        <Disclosure title="Dettaglio mensile">
          <div className="overflow-x-auto -mx-2">
            <table className="w-full text-sm min-w-[480px]">
              <thead><tr className="muted text-left"><th className="p-2 font-medium">Mese</th><th className="p-2 font-medium text-right">Incassi</th><th className="p-2 font-medium text-right">Uscite</th><th className="p-2 font-medium text-right">Tasse/ENPAP</th><th className="p-2 font-medium text-right">Netto</th></tr></thead>
              <tbody>
                {s.months.map((m: any) => (
                  <tr key={m.month} className="border-t border-sand-200 dark:border-night-700">
                    <td className="p-2">{m.label} {m.shortfall > 0 && <AlertTriangle className="inline h-4 w-4 text-warn-600" aria-label="scoperto" />}</td>
                    <td className="p-2 text-right num">{eur(m.receipts, { decimals: false })}</td>
                    <td className="p-2 text-right num">{eur(m.outflows, { decimals: false })}</td>
                    <td className="p-2 text-right num">{eur(m.reserve, { decimals: false })}</td>
                    <td className="p-2 text-right num">{eur(m.personal, { decimals: false })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-xs muted mt-2">Basato su {data.sources} fonti di incasso (pazienti attivi e frequenza), ritardi medi, ferie stimate e scadenze programmate. Riserva fiscale e previdenziale stimata: {pct(data.reserve_bp)} dei compensi.</p>
        </Disclosure>
      </Card>
    </>
  );
}

function Simulate() {
  const [sim, setSim] = useState<any>({ rate_increase_pct: 0, new_weekly_sessions: 0, new_studio_monthly_cost: 0, holiday_weeks: 0, stop_miodottore: false, end_school: false, savings_pct: null });
  const [res, setRes] = useState<any | null>(null);
  const [busy, setBusy] = useState(false);
  async function run() {
    setBusy(true);
    try { setRes(await api.post("/reports/simulate?months=12", { ...sim, new_studio_monthly_cost: Math.round((sim.new_studio_monthly_cost || 0) * 100) })); } catch (e: any) { toast(e.message, "danger"); } finally { setBusy(false); }
  }
  async function apply(action: string, value: any) {
    if (!(await askConfirm("Applicare davvero questa modifica ai dati reali?"))) return;
    try { await api.post("/reports/simulate/apply", { action, value }); toast("Modifica applicata"); } catch (e: any) { toast(e.message, "danger"); }
  }
  const num = (k: string, label: string, hint?: string) => (
    <Field label={label} id={k} hint={hint}><input id={k} className="input" inputMode="decimal" value={sim[k] ?? ""} onChange={(e) => setSim({ ...sim, [k]: e.target.value === "" ? null : Number(e.target.value.replace(",", ".")) })} /></Field>
  );
  return (
    <>
      <Notice>Le simulazioni non modificano i tuoi dati finché non premi “Applica”.</Notice>
      <Card>
        {num("rate_increase_pct", "Aumento tariffe (%)")}
        {num("new_weekly_sessions", "Nuove sedute a settimana")}
        {num("new_studio_monthly_cost", "Nuovo studio: affitto mensile (€)")}
        {num("holiday_weeks", "Settimane di ferie in più")}
        {num("savings_pct", "Quota risparmi (%)", "Attuale: 20%")}
        <Toggle checked={sim.stop_miodottore} onChange={(v) => setSim({ ...sim, stop_miodottore: v })} label="Smetto MioDottore" />
        <Toggle checked={sim.end_school} onChange={(v) => setSim({ ...sim, end_school: v })} label="Finisce la scuola di psicoterapia" />
        <button className="btn-primary w-full mt-3" onClick={run} disabled={busy}>Simula 12 mesi</button>
      </Card>
      {res && (
        <Card>
          <h2 className="h2 mb-3">Risultato a 12 mesi</h2>
          <div className="grid grid-cols-2 gap-3">
            <StatTile label="Netto oggi (base)" cents={res.base.total_personal} />
            <StatTile label="Netto simulato" cents={res.simulated.total_personal} sub={`${res.simulated.total_personal >= res.base.total_personal ? "+" : ""}${eur(res.simulated.total_personal - res.base.total_personal)}`} />
            <StatTile label="Per te (simulato)" cents={res.simulated_split.libero} />
            <StatTile label="Risparmi (simulato)" cents={res.simulated_split.risparmi} />
          </div>
          {res.simulated.first_shortfall && <div className="mt-3"><Notice tone="warn">Possibile scoperto da {fmtMonth(res.simulated.first_shortfall)}.</Notice></div>}
          <div className="flex flex-wrap gap-2 mt-4">
            {sim.savings_pct != null && <button className="btn-secondary" onClick={() => apply("savings_pct", sim.savings_pct)}>Applica quota risparmi</button>}
            {sim.stop_miodottore && <button className="btn-secondary" onClick={() => apply("stop_miodottore", true)}>Applica stop MioDottore</button>}
            {sim.end_school && <button className="btn-secondary" onClick={() => apply("end_school", true)}>Applica fine scuola</button>}
            {sim.rate_increase_pct > 0 && <button className="btn-secondary" onClick={() => apply("rate_increase_pct", sim.rate_increase_pct)}>Applica aumento tariffe</button>}
          </div>
        </Card>
      )}
    </>
  );
}

export { Money };

function BreakEvenCard({ be, reload }: { be: any; reload: () => void }) {
  const [edit, setEdit] = useState<Record<string, number> | null>(null);
  if (!be.mix) {
    return (
      <Card>
        <h2 className="h2 mb-1">Punto di pareggio</h2>
        <ul className="space-y-2">
          <li className="flex justify-between"><span>Prestazioni al mese per le spese fisse</span><strong className="num">{be.sessions_expenses}</strong></li>
          <li className="flex justify-between"><span>…anche tasse e contributi</span><strong className="num">{be.sessions_full}</strong></li>
        </ul>
      </Card>
    );
  }
  const mix = (be.mix as { code: string; name: string; qty: number }[]);
  async function save() {
    try {
      await api.put("/settings", { typical_mix: edit });
      setEdit(null); reload(); toast("Combinazione aggiornata");
    } catch (e: any) { toast(e.message, "danger"); }
  }
  return (
    <Card>
      <h2 className="h2 mb-1">Punto di pareggio</h2>
      <p className="text-sm muted mb-3">Per coprire spese fisse ({eur(be.monthly_fixed)}/mese), tasse e contributi{be.target > 0 ? ` e ${eur(be.target)} per te` : ""} ti basta una di queste combinazioni al mese:</p>
      <ul className="space-y-2">
        {(be.combos ?? [{ mix: mix.filter((m) => m.qty > 0), studio_expenses: be.studio_expenses, studio_full: be.studio_full, studio_target: be.studio_target }]).map((c: any, i: number) => (
          <li key={i} className={cx("rounded-xl px-3 py-2", i === 0 ? "bg-petrol-50 dark:bg-night-700" : "bg-sand-50 dark:bg-night-800")}>
            <p><strong className="num">{be.target > 0 ? c.studio_target : c.studio_full}</strong> sedute in studio{c.mix.map((m: any) => ` + ${m.qty} × ${m.name}`).join("")}</p>
            <p className="text-xs muted">Solo per le spese fisse: {c.studio_expenses} sedute in studio{i === 0 ? " · combinazione abituale" : ""}</p>
          </li>
        ))}
      </ul>
      <p className="text-xs muted mt-2">Spese fisse annue {eur(be.annual_fixed)} · {eur(be.weekly_fixed)} a settimana (riferimento, non sostituisce le scadenze).</p>
      {edit ? (
        <div className="mt-3 space-y-2">
          {mix.map((m) => (
            <Field key={m.code} label={`${m.name} al mese`} id={`mx${m.code}`}>
              <input id={`mx${m.code}`} className="input" inputMode="numeric" value={edit[m.code] ?? 0}
                onChange={(e) => setEdit({ ...edit, [m.code]: Math.max(0, Math.trunc(Number(e.target.value.replace(/\D/g, "")) || 0)) })} />
            </Field>
          ))}
          <div className="flex gap-2"><button className="btn-ghost" onClick={() => setEdit(null)}>Annulla</button><button className="btn-primary flex-1" onClick={save}>Salva</button></div>
        </div>
      ) : (
        <button className="btn-secondary w-full mt-3" onClick={() => setEdit(Object.fromEntries(mix.map((m) => [m.code, m.qty])))}>Cambia la combinazione abituale</button>
      )}
    </Card>
  );
}
