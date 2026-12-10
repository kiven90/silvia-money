import { useState } from "react";
import { eur } from "../format";

/** Grafico a barre a serie singola (nessuna legenda necessaria), con tooltip al passaggio/tocco
 *  e tabella alternativa per accessibilita'. Colore unico petrolio, valori in testo neutro. */
export default function BarChart({ title, data, caption }: { title: string; data: { label: string; value: number; flag?: string }[]; caption?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const W = 360, H = 170, P = { l: 4, r: 4, t: 14, b: 22 };
  const max = Math.max(1, ...data.map((d) => d.value));
  const min = Math.min(0, ...data.map((d) => d.value));
  const span = max - min;
  const bw = (W - P.l - P.r) / Math.max(1, data.length);
  const y = (v: number) => P.t + ((max - v) / span) * (H - P.t - P.b);
  const zero = y(0);
  return (
    <figure>
      <figcaption className="flex items-baseline justify-between gap-2 mb-2">
        <span className="font-semibold">{title}</span>
        <button className="text-sm text-petrol-700 dark:text-petrol-300 font-semibold min-h-[44px] px-3 -mr-3" onClick={() => setTable(!table)} aria-pressed={table}>{table ? "Grafico" : "Tabella"}</button>
      </figcaption>
      {table ? (
        <table className="w-full text-sm">
          <thead><tr className="muted text-left"><th className="py-1 font-medium">Mese</th><th className="py-1 font-medium text-right">Importo</th></tr></thead>
          <tbody>{data.map((d) => <tr key={d.label} className="border-t border-sand-200 dark:border-night-700"><td className="py-1.5">{d.label}{d.flag && <span className="text-warn-700"> · {d.flag}</span>}</td><td className="py-1.5 text-right num">{eur(d.value)}</td></tr>)}</tbody>
        </table>
      ) : (
        <div className="relative">
          <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label={`${title}. Valore massimo ${eur(max)}.`}>
            <line x1={P.l} x2={W - P.r} y1={zero} y2={zero} className="stroke-sand-300 dark:stroke-night-600" strokeWidth={1} />
            {data.map((d, i) => {
              const x = P.l + i * bw + 1;
              const top = Math.min(y(d.value), zero);
              const h = Math.max(d.value === 0 ? 0 : 2, Math.abs(y(d.value) - zero));
              return (
                <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)} onClick={() => setHover(i)}>
                  <rect x={P.l + i * bw} y={P.t} width={bw} height={H - P.t - P.b} fill="transparent" />
                  <rect x={x} y={top} width={Math.max(2, bw - 2)} height={h} rx={Math.min(4, bw / 4)}
                    className={d.flag ? "fill-warn-600" : hover === i ? "fill-petrol-700 dark:fill-petrol-200" : "fill-petrol-500 dark:fill-petrol-300"} />
                  {(i % Math.ceil(data.length / 12) === 0) && <text x={x + bw / 2 - 1} y={H - 6} textAnchor="middle" className="fill-ink-500 dark:fill-sand-300" fontSize="10">{d.label}</text>}
                </g>
              );
            })}
          </svg>
          {hover !== null && (
            <div className="absolute top-0 left-1/2 -translate-x-1/2 rounded-lg bg-ink-900 text-white text-sm px-3 py-1.5 pointer-events-none whitespace-nowrap">
              {data[hover].label}: <span className="num font-semibold">{eur(data[hover].value)}</span>{data[hover].flag && ` · ${data[hover].flag}`}
            </div>
          )}
        </div>
      )}
      {caption && <p className="text-xs muted mt-1">{caption}</p>}
    </figure>
  );
}
