import { ReactNode, useEffect, useRef, useState } from "react";
import { AlertTriangle, Check, ChevronDown, ChevronRight, Info, X } from "lucide-react";
import { centsToInput, eur, parseEur } from "../format";

export function cx(...c: (string | false | null | undefined)[]) {
  return c.filter(Boolean).join(" ");
}

export function Card({ children, className, as: As = "section" }: { children: ReactNode; className?: string; as?: any }) {
  return <As className={cx("card p-4 sm:p-5", className)}>{children}</As>;
}

export function Money({ cents, className, size = "md", decimals }: { cents: number | null | undefined; className?: string; size?: "sm" | "md" | "lg" | "xl" | "hero"; decimals?: boolean }) {
  const sz = { sm: "text-sm", md: "text-base", lg: "text-xl", xl: "text-3xl", hero: "text-5xl sm:text-6xl" }[size];
  return <span className={cx("num font-semibold tracking-tight whitespace-nowrap", sz, className)}>{eur(cents ?? 0, { decimals })}</span>;
}

export function PageHeader({ title, subtitle, action }: { title: string; subtitle?: ReactNode; action?: ReactNode }) {
  return (
    <header className="flex items-end justify-between gap-3 mb-4">
      <div>
        <h1 className="h1">{title}</h1>
        {subtitle && <p className="muted mt-1">{subtitle}</p>}
      </div>
      {action}
    </header>
  );
}

export function Badge({ tone = "neutral", children }: { tone?: "ok" | "warn" | "danger" | "info" | "neutral"; children: ReactNode }) {
  const t = {
    ok: "bg-ok-50 text-ok-700", warn: "bg-warn-50 text-warn-700", danger: "bg-danger-50 text-danger-700",
    info: "bg-petrol-50 text-petrol-800", neutral: "bg-sand-100 text-ink-700 dark:bg-night-700 dark:text-sand-200",
  }[tone];
  return <span className={cx("chip", t)}>{children}</span>;
}

export function Progress({ value, tone = "petrol", label }: { value: number; tone?: "petrol" | "warn" | "danger" | "ok"; label?: string }) {
  const v = Math.max(0, Math.min(100, value));
  const c = { petrol: "bg-petrol-500", warn: "bg-warn-600", danger: "bg-danger-600", ok: "bg-ok-600" }[tone];
  return (
    <div className="h-2.5 w-full rounded-full bg-sand-200 dark:bg-night-700 overflow-hidden" role="progressbar" aria-valuenow={Math.round(v)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <div className={cx("h-full rounded-full transition-all", c)} style={{ width: `${v}%` }} />
    </div>
  );
}

export function Notice({ tone = "info", children }: { tone?: "info" | "warn" | "ok" | "danger"; children: ReactNode }) {
  const t = {
    info: "bg-petrol-50 text-petrol-900 border-petrol-100", warn: "bg-warn-50 text-warn-700 border-amber-200",
    ok: "bg-ok-50 text-ok-700 border-green-200", danger: "bg-danger-50 text-danger-700 border-red-200",
  }[tone];
  const Icon = tone === "ok" ? Check : tone === "info" ? Info : AlertTriangle;
  return (
    <div className={cx("flex gap-3 rounded-xl border px-4 py-3 text-[15px]", t)} role={tone === "danger" ? "alert" : undefined}>
      <Icon className="h-5 w-5 shrink-0 mt-0.5" aria-hidden />
      <div className="min-w-0">{children}</div>
    </div>
  );
}

export function Field({ label, hint, children, id }: { label: string; hint?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <div className="mb-4">
      <label className="label" htmlFor={id}>{label}</label>
      {children}
      {hint && <p className="text-sm muted mt-1">{hint}</p>}
    </div>
  );
}

/** Input importo in euro: l'utente scrive "60" o "60,50", il valore resta in centesimi. */
export function MoneyInput({ value, onChange, id, placeholder, allowEmpty = false, ariaLabel, className }: { value: number | null; onChange: (c: number | null) => void; id?: string; placeholder?: string; allowEmpty?: boolean; ariaLabel?: string; className?: string }) {
  const [text, setText] = useState(centsToInput(value));
  const last = useRef(value);
  useEffect(() => {
    if (value !== last.current) {
      setText(centsToInput(value));
      last.current = value;
    }
  }, [value]);
  const parsed = parseEur(text);
  const invalid = text !== "" && parsed === null;
  return (
    <div className={cx("relative", className)}>
      <input id={id} inputMode="decimal" autoComplete="off" aria-label={ariaLabel} aria-invalid={invalid}
        className={cx("input pr-10 num text-right", invalid && "border-danger-600")}
        placeholder={placeholder ?? (allowEmpty ? "Non so" : "0")} value={text}
        onChange={(e) => {
          setText(e.target.value);
          const p = parseEur(e.target.value);
          const v = e.target.value === "" ? (allowEmpty ? null : 0) : p;
          if (v !== null || e.target.value === "") {
            last.current = v;
            onChange(v);
          }
        }} />
      <span className="absolute right-4 top-1/2 -translate-y-1/2 muted pointer-events-none">€</span>
    </div>
  );
}

export function Segmented<T extends string>({ value, onChange, options, ariaLabel }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; ariaLabel: string }) {
  return (
    <div role="radiogroup" aria-label={ariaLabel} className="flex rounded-xl bg-sand-100 dark:bg-night-700 p-1 gap-1">
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value}
          onClick={() => onChange(o.value)}
          className={cx("flex-1 min-h-[42px] rounded-lg px-3 text-sm font-semibold transition-colors",
            value === o.value ? "bg-white dark:bg-night-900 shadow-sm text-petrol-800 dark:text-sand-50" : "text-ink-600 dark:text-sand-300")}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label, description }: { checked: boolean; onChange: (v: boolean) => void; label: string; description?: string }) {
  return (
    <label className="flex items-center justify-between gap-4 py-2 cursor-pointer min-h-[48px]">
      <span>
        <span className="font-medium">{label}</span>
        {description && <span className="block text-sm muted">{description}</span>}
      </span>
      <button type="button" role="switch" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}
        className={cx("relative h-7 w-12 shrink-0 rounded-full transition-colors", checked ? "bg-petrol-600" : "bg-sand-300 dark:bg-night-600")}>
        <span className={cx("absolute top-0.5 h-6 w-6 rounded-full bg-white shadow transition-all", checked ? "left-[22px]" : "left-0.5")} />
      </button>
    </label>
  );
}

export function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} aria-label={label} onClick={() => onChange(!checked)}
      className={cx("h-7 w-7 shrink-0 rounded-lg border-2 flex items-center justify-center transition-colors",
        checked ? "bg-petrol-600 border-petrol-600 text-white" : "border-sand-400 bg-white dark:bg-night-900")}>
      {checked && <Check className="h-4 w-4" strokeWidth={3} aria-hidden />}
    </button>
  );
}

export function Sheet({ open, onClose, title, children, footer }: { open: boolean; onClose: () => void; title: string; children: ReactNode; footer?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    const prev = document.activeElement as HTMLElement | null;
    setTimeout(() => ref.current?.querySelector<HTMLElement>("input,select,button:not([data-close])")?.focus(), 30);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", k);
      document.body.style.overflow = "";
      prev?.focus?.();
    };
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center" role="dialog" aria-modal="true" aria-label={title}>
      <div className="absolute inset-0 bg-ink-900/40" onClick={onClose} />
      <div ref={ref} className="relative w-full sm:max-w-lg max-h-[92vh] flex flex-col bg-sand-50 dark:bg-night-900 rounded-t-3xl sm:rounded-3xl shadow-xl">
        <div className="flex items-center justify-between px-5 pt-5 pb-3">
          <h2 className="h2">{title}</h2>
          <button data-close className="btn-ghost !min-h-[44px] !px-3" onClick={onClose} aria-label="Chiudi"><X className="h-5 w-5" /></button>
        </div>
        <div className="px-5 pb-4 overflow-y-auto">{children}</div>
        {footer && <div className="px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-2 border-t border-sand-200 dark:border-night-700">{footer}</div>}
      </div>
    </div>
  );
}

export function Disclosure({ title, children, defaultOpen = false, right }: { title: ReactNode; children: ReactNode; defaultOpen?: boolean; right?: ReactNode }) {
  const [open, setOpen] = useState(defaultOpen);
  return (
    <div>
      <button type="button" className="w-full flex items-center justify-between gap-3 min-h-[48px] text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="font-medium flex-1 min-w-0">{title}</span>
        {right}
        {open ? <ChevronDown className="h-5 w-5 muted" /> : <ChevronRight className="h-5 w-5 muted" />}
      </button>
      {open && <div className="pb-2">{children}</div>}
    </div>
  );
}

export function Row({ left, right, sub, onClick }: { left: ReactNode; right?: ReactNode; sub?: ReactNode; onClick?: () => void }) {
  const C: any = onClick ? "button" : "div";
  return (
    <C type={onClick ? "button" : undefined} onClick={onClick} className={cx("w-full flex items-center justify-between gap-3 py-3 text-left min-h-[52px]", onClick && "hover:bg-sand-100/60 dark:hover:bg-night-700/50 -mx-2 px-2 rounded-xl")}>
      <div className="min-w-0 flex-1">
        <div className="font-medium break-words">{left}</div>
        {sub && <div className="text-sm muted line-clamp-2">{sub}</div>}
      </div>
      {right && <div className="shrink-0 text-right">{right}</div>}
    </C>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="muted text-center py-6">{children}</p>;
}

export function Spinner() {
  return <div className="flex justify-center py-16" aria-busy="true" aria-label="Caricamento"><div className="h-8 w-8 rounded-full border-4 border-petrol-200 border-t-petrol-600 animate-spin" /></div>;
}

export function StatTile({ label, cents, sub, tone }: { label: string; cents: number; sub?: ReactNode; tone?: "ok" | "warn" }) {
  return (
    <div className="rounded-xl bg-sand-100/70 dark:bg-night-700/60 px-4 py-3">
      <div className="text-sm muted">{label}</div>
      <Money cents={cents} size="lg" className={tone === "warn" ? "text-warn-700" : undefined} />
      {sub && <div className="text-xs muted mt-0.5">{sub}</div>}
    </div>
  );
}

export function eurLabel(c: number) {
  return eur(c);
}

let toastFn: ((msg: string, tone?: "ok" | "danger") => void) | null = null;
export function toast(msg: string, tone: "ok" | "danger" = "ok") {
  toastFn?.(msg, tone);
}
export function Toaster() {
  const [items, setItems] = useState<{ id: number; msg: string; tone: string }[]>([]);
  useEffect(() => {
    toastFn = (msg, tone = "ok") => {
      const id = Date.now() + Math.random();
      setItems((x) => [...x, { id, msg, tone }]);
      setTimeout(() => setItems((x) => x.filter((i) => i.id !== id)), 4200);
    };
    return () => { toastFn = null; };
  }, []);
  return (
    <div className="fixed z-[60] inset-x-0 bottom-28 lg:bottom-6 flex flex-col items-center gap-2 px-4 pointer-events-none" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} className={cx("pointer-events-auto rounded-xl px-4 py-3 shadow-lg font-medium max-w-md", t.tone === "danger" ? "bg-danger-600 text-white" : "bg-ink-900 text-white")}>{t.msg}</div>
      ))}
    </div>
  );
}

/* ---- Dialoghi in pagina (al posto di confirm/prompt, bloccati in alcuni contesti come gli artifact) ---- */
type DialogReq = { kind: "confirm" | "text"; message: string; resolve: (v: any) => void; danger?: boolean };
let dialogFn: ((d: DialogReq) => void) | null = null;
export function askConfirm(message: string, danger = false): Promise<boolean> {
  return new Promise((resolve) => (dialogFn ? dialogFn({ kind: "confirm", message, resolve, danger }) : resolve(false)));
}
export function askText(message: string): Promise<string | null> {
  return new Promise((resolve) => (dialogFn ? dialogFn({ kind: "text", message, resolve }) : resolve(null)));
}
export function Dialogs() {
  const [d, setD] = useState<DialogReq | null>(null);
  const [text, setText] = useState("");
  useEffect(() => {
    dialogFn = (x) => { setText(""); setD(x); };
    return () => { dialogFn = null; };
  }, []);
  if (!d) return null;
  const close = (v: any) => { d.resolve(v); setD(null); };
  return (
    <Sheet open onClose={() => close(d.kind === "confirm" ? false : null)} title={d.kind === "confirm" ? "Confermi?" : d.message}
      footer={<div className="flex gap-2">
        <button className="btn-ghost flex-1" data-close onClick={() => close(d.kind === "confirm" ? false : null)}>Annulla</button>
        <button className={cx(d.danger ? "btn-danger" : "btn-primary", "flex-1")} disabled={d.kind === "text" && !text.trim()} onClick={() => close(d.kind === "confirm" ? true : text.trim())}>{d.kind === "confirm" ? "Conferma" : "OK"}</button>
      </div>}>
      {d.kind === "confirm" ? <p>{d.message}</p> : <input className="input" value={text} onChange={(e) => setText(e.target.value)} aria-label={d.message} />}
    </Sheet>
  );
}

/** Logo inline (funziona anche dove i file esterni non si caricano, come negli artifact). */
export function Logo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 512 512" className={className} aria-hidden="true">
      <rect width="512" height="512" rx="112" fill="#24574E" />
      <circle cx="256" cy="268" r="150" fill="#FBF8F3" />
      <path d="M256 168c-34 0-62 21-62 50 0 62 118 38 118 96 0 29-27 50-62 50-30 0-55-15-62-38" fill="none" stroke="#24574E" strokeWidth="30" strokeLinecap="round" />
      <path d="M256 140v36M256 360v36" stroke="#24574E" strokeWidth="30" strokeLinecap="round" />
    </svg>
  );
}
