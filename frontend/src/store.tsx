import { createContext, ReactNode, useCallback, useContext, useEffect, useState } from "react";
import { api } from "./api";
import type { Bootstrap, Patient } from "./types";

type Ctx = {
  boot: Bootstrap;
  reload: () => Promise<void>;
  hideNames: boolean;
  setHideNames: (v: boolean) => void;
  patientLabel: (p: { name?: string; patient?: string; alias?: string | null; id?: number; patient_id?: number | null }) => string;
  accountName: (code: string) => string;
  accountById: (id: number | null | undefined) => string;
  envName: (code: string) => string;
};

const C = createContext<Ctx | null>(null);

export function BootProvider({ children, initial }: { children: ReactNode; initial: Bootstrap }) {
  const [boot, setBoot] = useState(initial);
  const [hideNames, setHide] = useState<boolean>(() => localStorage.getItem("silvia.hideNames") === "1");
  const reload = useCallback(async () => setBoot(await api.get<Bootstrap>("/bootstrap")), []);
  const setHideNames = (v: boolean) => {
    localStorage.setItem("silvia.hideNames", v ? "1" : "0");
    setHide(v);
  };
  useEffect(() => {
    const theme = localStorage.getItem("silvia.theme");
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, []);
  const patientLabel: Ctx["patientLabel"] = (p) => {
    const name = p.name ?? p.patient ?? "";
    const pid = p.patient_id ?? p.id;
    if (!hideNames) return name || "Senza nome";
    if (p.alias) return p.alias;
    if (!name) return "Committente";
    const ini = name.split(/\s+/).filter(Boolean).map((w) => w[0]?.toUpperCase() + ".").join("");
    return pid ? `${ini} #${pid}` : ini;
  };
  const accountName = (code: string) => boot.accounts.find((a) => a.code === code)?.name ?? code;
  const accountById = (id: number | null | undefined) => boot.accounts.find((a) => a.id === id)?.code ?? "";
  const envName = (code: string) => boot.envelopes.find((e) => e.code === code)?.name ?? code;
  return <C.Provider value={{ boot, reload, hideNames, setHideNames, patientLabel, accountName, accountById, envName }}>{children}</C.Provider>;
}

export function useBoot() {
  const c = useContext(C);
  if (!c) throw new Error("BootProvider mancante");
  return c;
}

export function useLoad<T>(path: string | null, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!path) return;
    let alive = true;
    setError(null);
    api.get<T>(path).then((d) => alive && setData(d)).catch((e) => alive && setError(e.message));
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, n, ...deps]);
  return { data, error, reload: () => setN((x) => x + 1), setData };
}

export function activePatients(ps: Patient[]) {
  return ps.filter((p) => !p.archived);
}
