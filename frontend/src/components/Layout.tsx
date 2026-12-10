import { NavLink, Outlet, useNavigate } from "react-router-dom";
import { BarChart3, CalendarCheck, Eye, EyeOff, Home, ListChecks, PiggyBank, Settings } from "lucide-react";
import { useBoot } from "../store";
import { cx } from "./ui";

const NAV = [
  { to: "/", label: "Home", icon: Home, end: true },
  { to: "/movimenti", label: "Movimenti", icon: ListChecks },
  { to: "/salvadanai", label: "Salvadanai", icon: PiggyBank },
  { to: "/andamento", label: "Andamento", icon: BarChart3 },
  { to: "/impostazioni", label: "Impostazioni", icon: Settings },
];

export default function Layout() {
  const { hideNames, setHideNames } = useBoot();
  const nav = useNavigate();
  return (
    <div className="min-h-screen lg:flex">
      <aside className="hidden lg:flex lg:flex-col w-64 shrink-0 border-r border-sand-200 dark:border-night-700 px-4 py-6 sticky top-0 h-screen">
        <div className="flex items-center gap-2 px-2 mb-8">
          <img src="/icon.svg" alt="" className="h-9 w-9" />
          <span className="text-lg font-bold">Silvia Money</span>
        </div>
        <button className="btn-primary w-full mb-6" onClick={() => nav("/chiusura")}>
          <CalendarCheck className="h-5 w-5" /> Chiudi la settimana
        </button>
        <nav className="flex flex-col gap-1" aria-label="Sezioni">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => cx("flex items-center gap-3 rounded-xl px-3 min-h-[48px] font-medium",
              isActive ? "bg-petrol-50 text-petrol-800 dark:bg-night-700 dark:text-sand-50" : "text-ink-700 hover:bg-sand-100 dark:text-sand-200 dark:hover:bg-night-800")}>
              <n.icon className="h-5 w-5" aria-hidden /> {n.label}
            </NavLink>
          ))}
        </nav>
        <div className="mt-auto">
          <button className="btn-ghost w-full justify-start" onClick={() => setHideNames(!hideNames)} aria-pressed={hideNames}>
            {hideNames ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />} {hideNames ? "Nomi nascosti" : "Nascondi i nomi"}
          </button>
        </div>
      </aside>
      <div className="flex-1 min-w-0">
        <div className="lg:hidden flex items-center justify-between px-4 pt-[max(0.75rem,env(safe-area-inset-top))] pb-1">
          <span className="flex items-center gap-2 font-bold"><img src="/icon.svg" alt="" className="h-7 w-7" />Silvia Money</span>
          <button className="btn-ghost !min-h-[44px] !px-3" onClick={() => setHideNames(!hideNames)} aria-pressed={hideNames} aria-label={hideNames ? "Mostra i nomi" : "Nascondi i nomi"}>
            {hideNames ? <EyeOff className="h-5 w-5" /> : <Eye className="h-5 w-5" />}
          </button>
        </div>
        <main className="mx-auto w-full max-w-3xl px-4 pt-3 pb-32 lg:pb-12 lg:pt-8">
          <Outlet />
        </main>
      </div>
      <nav aria-label="Sezioni" className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 dark:bg-night-900/95 backdrop-blur border-t border-sand-200 dark:border-night-700 pb-[env(safe-area-inset-bottom)]">
        <div className="grid grid-cols-5">
          {NAV.map((n) => (
            <NavLink key={n.to} to={n.to} end={n.end} className={({ isActive }) => cx("flex flex-col items-center justify-center gap-0.5 min-h-[60px] text-[11px] font-semibold",
              isActive ? "text-petrol-700 dark:text-petrol-300" : "text-ink-500 dark:text-sand-300")}>
              <n.icon className="h-6 w-6" aria-hidden />
              <span className="truncate max-w-full px-0.5">{n.label}</span>
            </NavLink>
          ))}
        </div>
      </nav>
    </div>
  );
}
