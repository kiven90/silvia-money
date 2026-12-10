import { Link, useNavigate } from "react-router-dom";
import { ArrowRight, CalendarCheck, CheckCircle2, Clock, Info, AlertTriangle, ArrowLeftRight } from "lucide-react";
import { Card, Money, Notice, Progress, Row, Spinner, cx } from "../components/ui";
import { eur, fmtShort } from "../format";
import { useLoad } from "../store";
import type { Home as HomeT } from "../types";

export default function Home() {
  const { data, error } = useLoad<HomeT>("/home");
  const nav = useNavigate();
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Spinner />;
  const closed = data.closure.status === "chiusa";
  return (
    <div className="space-y-4">
      <Card className="!p-6 bg-gradient-to-br from-petrol-700 to-petrol-800 !border-0 text-white">
        <p className="text-petrol-100 font-medium">Puoi spendere liberamente</p>
        <Money cents={data.libero} size="hero" className={cx("block mt-1", data.libero < 0 && "text-amber-200")} />
        <p className="text-petrol-100 text-sm mt-3">
          Denaro già libero da tasse, contributi e spese. Gli accantonamenti ({eur(data.accantonato)}) e i risparmi ({eur(data.risparmi)}) sono a parte.
        </p>
        {data.da_distribuire > 0 && (
          <p className="mt-3 inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1.5 text-sm">
            <Clock className="h-4 w-4" aria-hidden /> {eur(data.da_distribuire)} incassati, da distribuire alla chiusura
          </p>
        )}
      </Card>

      <div className="fixed lg:static inset-x-0 bottom-[68px] z-30 px-4 pb-3 lg:p-0 pointer-events-none">
        <button onClick={() => nav("/chiusura")} className={cx("pointer-events-auto w-full max-w-3xl mx-auto flex btn-primary !min-h-[60px] text-lg shadow-lg lg:shadow-none", closed && "!bg-petrol-600")}>
          <CalendarCheck className="h-6 w-6" aria-hidden />
          {closed ? "Settimana chiusa: rivedi" : "Chiudi la settimana"}
        </button>
      </div>

      {data.messages.length > 0 && (
        <Card>
          <h2 className="sr-only">Suggerimenti</h2>
          <ul className="space-y-3">
            {data.messages.slice(0, 4).map((m, i) => (
              <li key={i} className="flex gap-3">
                {m.tone === "ok" ? <CheckCircle2 className="h-5 w-5 text-ok-600 shrink-0 mt-0.5" aria-hidden /> :
                  m.tone === "warn" ? <AlertTriangle className="h-5 w-5 text-warn-600 shrink-0 mt-0.5" aria-hidden /> :
                    <Info className="h-5 w-5 text-petrol-600 shrink-0 mt-0.5" aria-hidden />}
                <span>{m.text}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {data.alerts.map((a) => <Notice key={a} tone="warn">{a}</Notice>)}

      <div className="grid grid-cols-2 gap-3">
        <Card>
          <p className="muted text-sm">Incassato questa settimana</p>
          <Money cents={data.week.received} size="lg" className="block mt-1" />
          <p className="text-xs muted mt-1">Lavorato: {eur(data.week.earned)}</p>
        </Card>
        <Link to="/movimenti?vista=crediti" className="card p-4 sm:p-5 block hover:border-petrol-300">
          <p className="muted text-sm">Da incassare</p>
          <Money cents={data.receivable} size="lg" className="block mt-1" />
          <p className={cx("text-xs mt-1", data.overdue_count ? "text-warn-700 font-medium" : "muted")}>
            {data.overdue_count ? `${data.overdue_count} in ritardo (${eur(data.overdue_total)})` : "Nessun ritardo"}
          </p>
        </Link>
      </div>

      <Card>
        <div className="flex items-center justify-between mb-2">
          <h2 className="h2">Prossime scadenze</h2>
          <Link to="/salvadanai" className="text-petrol-700 dark:text-petrol-300 font-semibold text-sm inline-flex items-center gap-1 min-h-[44px]">Salvadanai <ArrowRight className="h-4 w-4" /></Link>
        </div>
        {data.upcoming.length === 0 && <p className="muted">Nessuna scadenza in vista.</p>}
        <ul className="divide-y divide-sand-200 dark:divide-night-700">
          {data.upcoming.slice(0, 5).map((u) => {
            const pctv = u.amount ? (u.funded / u.amount) * 100 : 100;
            return (
              <li key={u.id} className="py-3">
                <div className="flex justify-between gap-3">
                  <span className="font-medium min-w-0 truncate">{u.name}</span>
                  <Money cents={u.amount} className="shrink-0" />
                </div>
                <div className="flex items-center gap-3 mt-2">
                  <Progress value={pctv} tone={u.risk === "scaduta" || u.risk === "rischio" ? "warn" : pctv >= 100 ? "ok" : "petrol"} label={`Copertura ${u.name}`} />
                  <span className="text-sm muted shrink-0 w-24 text-right">{fmtShort(u.due)}</span>
                </div>
                {u.residual > 0 && <p className="text-xs muted mt-1">Mancano {eur(u.residual)}</p>}
              </li>
            );
          })}
        </ul>
      </Card>

      <Card>
        <h2 className="h2 mb-1">Movimenti da fare in banca</h2>
        {data.transfers.length === 0 ? (
          <p className="muted flex items-center gap-2"><CheckCircle2 className="h-5 w-5 text-ok-600" /> Niente da spostare: i soldi sono sui conti giusti.</p>
        ) : (
          <ul className="divide-y divide-sand-200 dark:divide-night-700">
            {data.transfers.map((t) => (
              <li key={t.key}><Row left={<span className="flex items-start gap-2"><ArrowLeftRight className="h-4 w-4 mt-1 text-petrol-600 shrink-0" />{t.verb} {t.verb === "Preleva" ? `da ${t.from_name}` : t.verb === "Versa" ? `su ${t.to_name}` : `${t.from_name} → ${t.to_name}`}</span>} sub={t.reason} right={<Money cents={t.amount} />} onClick={() => nav("/chiusura?passo=5")} /></li>
            ))}
          </ul>
        )}
      </Card>

      <Card>
        <h2 className="h2 mb-3 capitalize">{data.month.label}</h2>
        <dl className="grid grid-cols-2 gap-y-3 gap-x-4">
          <div><dt className="text-sm muted">Lavorato</dt><dd><Money cents={data.month.earned} /></dd></div>
          <div><dt className="text-sm muted">Incassato</dt><dd><Money cents={data.month.received} /></dd></div>
          <div><dt className="text-sm muted">Spese pagate</dt><dd><Money cents={data.month.paid} /></dd></div>
          <div><dt className="text-sm muted">Netto distribuito</dt><dd><Money cents={data.month.net} /></dd></div>
        </dl>
        <Link to="/andamento" className="btn-ghost w-full mt-3">Vedi andamento <ArrowRight className="h-4 w-4" /></Link>
      </Card>
    </div>
  );
}
