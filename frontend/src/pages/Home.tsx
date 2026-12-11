import { Link, useNavigate } from "react-router-dom";
import { AlertTriangle, ArrowLeftRight, ArrowRight, CalendarCheck, CheckCircle2, ChevronRight, Clock, Info } from "lucide-react";
import { Card, Money, Notice, Spinner, cx } from "../components/ui";
import { eur, fmtShort } from "../format";
import { useLoad } from "../store";
import type { Home as HomeT } from "../types";

/** Home: la situazione a colpo d'occhio e il pulsante per chiudere la settimana. Il dettaglio sta nelle altre sezioni. */
export default function Home() {
  const { data, error } = useLoad<HomeT>("/home");
  const nav = useNavigate();
  if (error) return <Notice tone="danger">{error}</Notice>;
  if (!data) return <Spinner />;
  const closed = data.closure.status === "chiusa";
  const atRisk = data.upcoming.filter((u) => u.risk === "rischio" || u.risk === "scaduta");
  const building = data.upcoming.filter((u) => u.residual > 0);
  const status = atRisk.length
    ? {
        tone: "warn",
        text:
          atRisk.length === 1
            ? `Una scadenza non è ancora coperta: ${atRisk[0].name}.`
            : `${atRisk.length} scadenze non sono ancora coperte.`,
      }
    : building.length
      ? { tone: "info", text: "Le prossime scadenze sono in linea: sto mettendo da parte quello che serve." }
      : { tone: "ok", text: "Tutto sotto controllo: le prossime scadenze sono coperte." };
  const todo = [
    ...data.transfers.map((t) => ({ key: t.key, kind: "transfer" as const, t })),
    ...data.messages
      .filter((m) => m.tone === "warn")
      .slice(0, 2)
      .map((m, i) => ({ key: `m${i}`, kind: "msg" as const, m })),
  ];
  const weekLabel = `${fmtShort(data.closure.week_start)} – ${fmtShort(data.closure.week_end)}`;
  return (
    <div className="space-y-4 lg:space-y-0 lg:grid lg:grid-cols-[minmax(0,1fr)_360px] lg:gap-6 lg:items-start">
      <section className="space-y-4" aria-label="La tua situazione">
        <Card className="!p-5 sm:!p-8 bg-gradient-to-br from-petrol-700 to-petrol-800 !border-0 text-white">
          <p className="text-petrol-100 font-medium">Puoi spendere liberamente</p>
          <Money cents={data.libero} size="hero" className={cx("block mt-1", data.libero < 0 && "text-amber-200")} />
          <p className="mt-3 flex items-start gap-2 text-sm sm:text-base text-white">
            {status.tone === "warn" ? (
              <AlertTriangle className="h-5 w-5 shrink-0 text-amber-200" aria-hidden />
            ) : (
              <CheckCircle2 className="h-5 w-5 shrink-0 text-petrol-100" aria-hidden />
            )}
            <span>{status.text}</span>
          </p>
          {data.da_distribuire > 0 && (
            <p className="mt-3 inline-flex items-center gap-2 rounded-full bg-white/15 px-3 py-1.5 text-sm">
              <Clock className="h-4 w-4" aria-hidden /> {eur(data.da_distribuire)} incassati, da distribuire alla chiusura
            </p>
          )}
          <div className="grid grid-cols-3 gap-2 sm:gap-3 mt-5">
            {[
              { to: "/salvadanai", label: "Messi da parte", value: data.accantonato, sub: "tasse e spese", warn: false },
              { to: "/salvadanai", label: "Risparmi", value: data.risparmi, sub: "progetto", warn: false },
              {
                to: "/movimenti?vista=crediti",
                label: "Da incassare",
                value: data.receivable,
                sub: data.overdue_count ? `${data.overdue_count} in ritardo` : "nessun ritardo",
                warn: data.overdue_count > 0,
              },
            ].map((x) => (
              <Link key={x.label} to={x.to} className="rounded-xl bg-white/10 hover:bg-white/15 p-3 sm:p-4 min-w-0 block">
                <p className="text-xs sm:text-sm text-petrol-100">{x.label}</p>
                <Money cents={x.value} className="block mt-1 text-[15px] sm:text-xl font-semibold text-white" />
                <p className={cx("text-[11px] sm:text-xs mt-0.5", x.warn ? "text-amber-200 font-medium" : "text-petrol-100")}>{x.sub}</p>
              </Link>
            ))}
          </div>
        </Card>

        <button
          onClick={() => nav("/chiusura")}
          className={cx("w-full btn-primary !min-h-[72px] text-xl flex-col !gap-0", closed && "!bg-petrol-600")}
        >
          <span className="inline-flex items-center gap-2">
            <CalendarCheck className="h-6 w-6" aria-hidden />
            {closed ? "Settimana chiusa: rivedi" : "Chiudi la settimana"}
          </span>
          <span className="text-sm font-normal opacity-90">{closed ? weekLabel : `${weekLabel} · sedute, incassi e spese`}</span>
        </button>
      </section>

      <aside className="space-y-4" aria-label="Da fare e scadenze">
        <Card>
          <h2 className="h2 mb-1">Da fare</h2>
          {todo.length === 0 ? (
            <p className="muted flex items-center gap-2 py-1">
              <CheckCircle2 className="h-5 w-5 text-ok-600 shrink-0" aria-hidden /> Niente da fare in banca: i soldi sono sui conti giusti.
            </p>
          ) : (
            <ul className="divide-y divide-sand-200 dark:divide-night-700">
              {todo.map((x) =>
                x.kind === "transfer" ? (
                  <li key={x.key}>
                    <button className="w-full text-left flex items-center gap-3 py-3 min-h-[44px]" onClick={() => nav("/chiusura?passo=5")}>
                      <ArrowLeftRight className="h-5 w-5 text-petrol-600 shrink-0" aria-hidden />
                      <span className="flex-1 min-w-0">
                        <span className="block font-medium">
                          {x.t.verb}{" "}
                          {x.t.verb === "Preleva"
                            ? `da ${x.t.from_name}`
                            : x.t.verb === "Versa"
                              ? `su ${x.t.to_name}`
                              : `${x.t.from_name} → ${x.t.to_name}`}
                        </span>
                        <span className="block text-sm muted truncate">{x.t.reason}</span>
                      </span>
                      <Money cents={x.t.amount} className="shrink-0" />
                    </button>
                  </li>
                ) : (
                  <li key={x.key} className="flex gap-3 py-3">
                    <AlertTriangle className="h-5 w-5 text-warn-600 shrink-0 mt-0.5" aria-hidden />
                    <span>{x.m.text}</span>
                  </li>
                ),
              )}
            </ul>
          )}
        </Card>

        {data.alerts.map((a) => (
          <Notice key={a} tone="warn">
            {a}
          </Notice>
        ))}

        <Card>
          <div className="flex items-center justify-between">
            <h2 className="h2">Prossime scadenze</h2>
            <Link
              to="/salvadanai"
              className="text-petrol-700 dark:text-petrol-300 font-semibold text-sm inline-flex items-center gap-1 min-h-[44px]"
            >
              Tutte <ArrowRight className="h-4 w-4" aria-hidden />
            </Link>
          </div>
          {data.upcoming.length === 0 && <p className="muted">Nessuna scadenza in vista.</p>}
          <ul className="divide-y divide-sand-200 dark:divide-night-700">
            {data.upcoming.slice(0, 3).map((u) => {
              const warn = u.risk === "rischio" || u.risk === "scaduta";
              return (
                <li key={u.id} className="flex items-center gap-3 py-2.5">
                  <span className="w-14 shrink-0 text-sm muted">{fmtShort(u.due)}</span>
                  <span className="flex-1 min-w-0">
                    <span className="block font-medium truncate">{u.name}</span>
                    <span className={cx("block text-xs", warn ? "text-warn-700 dark:text-amber-300" : "muted")}>
                      {u.residual > 0 ? `Mancano ${eur(u.residual)}` : "Coperta"}
                    </span>
                  </span>
                  <Money cents={u.amount} className="shrink-0" />
                </li>
              );
            })}
          </ul>
        </Card>

        {data.messages.filter((m) => m.tone !== "warn").length > 0 && (
          <details className="card p-4 group">
            <summary className="flex items-center justify-between cursor-pointer min-h-[44px] font-semibold list-none">
              Altri suggerimenti <ChevronRight className="h-5 w-5 transition-transform group-open:rotate-90" aria-hidden />
            </summary>
            <ul className="space-y-3 mt-2">
              {data.messages
                .filter((m) => m.tone !== "warn")
                .slice(0, 4)
                .map((m, i) => (
                  <li key={i} className="flex gap-3">
                    {m.tone === "ok" ? (
                      <CheckCircle2 className="h-5 w-5 text-ok-600 shrink-0 mt-0.5" aria-hidden />
                    ) : (
                      <Info className="h-5 w-5 text-petrol-600 shrink-0 mt-0.5" aria-hidden />
                    )}
                    <span>{m.text}</span>
                  </li>
                ))}
            </ul>
          </details>
        )}
      </aside>
    </div>
  );
}
