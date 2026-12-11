import { useEffect, useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { BarChart3, CalendarCheck, Eye, EyeOff, Home, ListChecks, Menu, PiggyBank, Settings, X } from "lucide-react";
import { useBoot } from "../store";
import { Logo, cx } from "./ui";

const NAV = [
  { to: "/", label: "Home", icon: Home, end: true },
  { to: "/movimenti", label: "Movimenti", icon: ListChecks },
  { to: "/salvadanai", label: "Salvadanai", icon: PiggyBank },
  { to: "/andamento", label: "Andamento", icon: BarChart3 },
  { to: "/impostazioni", label: "Impostazioni", icon: Settings },
];

/** Menu laterale: fisso sugli schermi larghi, a scomparsa (pulsante ☰) su telefono e finestre strette. */
function SideMenu({ onNavigate }: { onNavigate?: () => void }) {
  const { hideNames, setHideNames } = useBoot();
  const nav = useNavigate();
  return (
    <>
      <div className="flex items-center gap-2 px-2 mb-8">
        <Logo className="h-9 w-9" />
        <span className="text-lg font-bold">Silvia Money</span>
      </div>
      <button className="btn-primary w-full mb-6" onClick={() => { onNavigate?.(); nav("/chiusura"); }}>
        <CalendarCheck className="h-5 w-5" /> Chiudi la settimana
      </button>
      <nav className="flex flex-col gap-1" aria-label="Sezioni">
        {NAV.map((n) => (
          <NavLink key={n.to} to={n.to} end={n.end} onClick={onNavigate} className={({ isActive }) => cx("flex items-center gap-3 rounded-xl px-3 min-h-[48px] font-medium",
            isActive ? "bg-petrol-50 text-petrol-800 dark:bg-night-700 dark:text-sand-50" : "text-ink-700 hover:bg-sand-100 dark:text-sand-200 dark:hover:bg-night-800")}>
            <n.icon className="h-5 w-5" aria-hidden /> {n.label}
          </NavLink>
        ))}
      </nav>
      <div className="mt-auto pt-6">
        <button className="btn-ghost w-full justify-start" onClick={() => setHideNames(!hideNames)} aria-pressed={hideNames}>
          {hideNames ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />} {hideNames ? "Nomi nascosti" : "Nascondi i nomi"}
        </button>
      </div>
    </>
  );
}

export default function Layout() {
  const [open, setOpen] = useState(false);
  const loc = useLocation();
  const current = NAV.find((n) => (n.end ? loc.pathname === n.to : loc.pathname.startsWith(n.to)));
  useEffect(() => { setOpen(false); }, [loc.pathname]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    window.addEventListener("keydown", onKey);
    return () => { window.removeEventListener("keydown", onKey); };
  }, [open]);
  return (
    <div className="min-h-screen lg:flex">
      <aside className="hidden lg:flex lg:flex-col w-64 shrink-0 border-r border-sand-200 dark:border-night-700 px-4 py-6 sticky top-0 h-screen">
        <SideMenu />
      </aside>
      {open && (
        <div className="lg:hidden fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label="Menu">
          <div className="absolute inset-0 bg-ink-900/40" onClick={() => setOpen(false)} aria-hidden />
          <aside className="absolute inset-y-0 left-0 w-72 max-w-[85vw] flex flex-col bg-sand-50 dark:bg-night-900 px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(1.5rem,env(safe-area-inset-top))] shadow-xl overflow-y-auto">
            <button className="btn-ghost !min-h-[44px] !px-3 self-end -mt-2 mb-2" onClick={() => setOpen(false)} aria-label="Chiudi il menu"><X className="h-5 w-5" /></button>
            <SideMenu onNavigate={() => setOpen(false)} />
          </aside>
        </div>
      )}
      <div className="flex-1 min-w-0">
        <div className="lg:hidden flex items-center gap-2 px-2 pt-[max(0.5rem,env(safe-area-inset-top))] pb-1">
          <button className="btn-ghost !min-h-[44px] !px-3" onClick={() => setOpen(true)} aria-label="Apri il menu" aria-expanded={open}><Menu className="h-6 w-6" /></button>
          <span className="flex items-center gap-2 font-bold"><Logo className="h-7 w-7" />{current && current.to !== "/" ? current.label : "Silvia Money"}</span>
        </div>
        <main className={cx("mx-auto w-full px-4 pt-3 pb-12 lg:pt-8", loc.pathname === "/" ? "max-w-6xl" : "max-w-3xl")}>
          <Outlet />
        </main>
      </div>
    </div>
  );
}
