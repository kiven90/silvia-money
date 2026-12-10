import { useCallback, useEffect, useState } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { api, setCsrf } from "./api";
import { Dialogs, Spinner, Toaster } from "./components/ui";
import Layout from "./components/Layout";
import { BootProvider, useBoot } from "./store";
import type { Bootstrap } from "./types";
import Login from "./pages/Login";
import Home from "./pages/Home";
import Closure from "./pages/Closure";
import Movements from "./pages/Movements";
import Envelopes from "./pages/Envelopes";
import Trends from "./pages/Trends";
import Settings from "./pages/Settings";
import Onboarding from "./pages/Onboarding";
import Reconciliation from "./pages/Reconciliation";

type Auth = { state: "loading" } | { state: "anon"; setup: boolean } | { state: "in"; boot: Bootstrap };

export default function App() {
  const [auth, setAuth] = useState<Auth>({ state: "loading" });
  const load = useCallback(async () => {
    const s = await api.get<{ authenticated: boolean; setup_needed: boolean; csrf?: string }>("/auth/status");
    if (!s.authenticated) return setAuth({ state: "anon", setup: s.setup_needed });
    setCsrf(s.csrf || "");
    setAuth({ state: "in", boot: await api.get<Bootstrap>("/bootstrap") });
  }, []);
  useEffect(() => {
    load().catch(() => setAuth({ state: "anon", setup: false }));
    const out = () => setAuth({ state: "anon", setup: false });
    window.addEventListener("silvia:logout", out);
    return () => window.removeEventListener("silvia:logout", out);
  }, [load]);
  if (auth.state === "loading") return <Spinner />;
  if (auth.state === "anon") return <><Login setup={auth.setup} onDone={load} /><Toaster /><Dialogs /></>;
  return (
    <BootProvider initial={auth.boot}>
      <Routed />
      <Toaster />
      <Dialogs />
    </BootProvider>
  );
}

function Routed() {
  const loc = useLocation();
  const onboarded = useBoot().boot.onboarding.completed;
  useEffect(() => { window.scrollTo(0, 0); }, [loc.pathname]);
  return (
    <Routes>
      <Route path="/benvenuta/*" element={<Onboarding />} />
      <Route path="/chiusura" element={<Closure />} />
      <Route element={<Layout />}>
        <Route path="/" element={onboarded ? <Home /> : <Navigate to="/benvenuta" replace />} />
        <Route path="/movimenti" element={<Movements />} />
        <Route path="/salvadanai" element={<Envelopes />} />
        <Route path="/andamento" element={<Trends />} />
        <Route path="/impostazioni/*" element={<Settings />} />
        <Route path="/verifica-saldi" element={<Reconciliation />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}
