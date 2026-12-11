"""Confronto automatico Python <-> TypeScript: stesse richieste, stesse risposte.

Uso: python parity.py [--weeks N] [--verbose]
Richiede /tmp/parity/ts_runner.mjs (vedi run.sh). Solo dati sintetici.
"""
from __future__ import annotations

import base64
import io
import json
import os
import subprocess
import sys
import zipfile
from datetime import date, timedelta

HERE = os.path.dirname(os.path.abspath(__file__))
IGNORE = {"uid", "closed_at", "exported_at", "ts", "created_at"}


class Runner:
    def __init__(self, cmd):
        self.p = subprocess.Popen(cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, cwd=HERE)

    def send(self, msg):
        self.p.stdin.write(json.dumps(msg) + "\n")
        self.p.stdin.flush()
        line = self.p.stdout.readline()
        if not line:
            raise RuntimeError(f"runner terminato: {self.p.args}")
        return json.loads(line)


def norm(x):
    if isinstance(x, dict):
        return {k: norm(v) for k, v in x.items() if k not in IGNORE}
    if isinstance(x, list):
        return [norm(v) for v in x]
    if isinstance(x, float) and x.is_integer():
        return int(x)
    return x


def body_of(res):
    if "text" in res and res["type"].startswith("application/json"):
        return norm(json.loads(res["text"]))
    if "b64" in res:
        z = zipfile.ZipFile(io.BytesIO(base64.b64decode(res["b64"])))
        out = {}
        for n in sorted(z.namelist()):
            rows = z.read(n).decode().splitlines()
            if n == "prestazioni.csv":
                rows = [";".join(r.split(";")[1:]) for r in rows]
            out[n] = rows
        return out
    return res.get("text")


def diff(a, b, path="$", out=None, limit=12):
    out = [] if out is None else out
    if len(out) >= limit:
        return out
    if isinstance(a, dict) and isinstance(b, dict):
        for k in sorted(set(a) | set(b)):
            if k not in a or k not in b:
                out.append(f"{path}.{k}: presente solo in {'python' if k in a else 'ts'}")
            else:
                diff(a[k], b[k], f"{path}.{k}", out, limit)
    elif isinstance(a, list) and isinstance(b, list):
        if len(a) != len(b):
            out.append(f"{path}: lunghezza {len(a)} vs {len(b)}")
        for i, (x, y) in enumerate(zip(a, b)):
            diff(x, y, f"{path}[{i}]", out, limit)
    elif a != b:
        out.append(f"{path}: python={json.dumps(a, ensure_ascii=False)[:160]} ts={json.dumps(b, ensure_ascii=False)[:160]}")
    return out


class Pair:
    def __init__(self, verbose=False):
        self.py = Runner([sys.executable, "py_runner.py"])
        self.ts = Runner(["node", "/tmp/parity/ts_runner.mjs"])
        self.n = 0
        self.failures = []
        self.verbose = verbose

    def today(self, d):
        self.py.send({"op": "today", "value": str(d)})
        self.ts.send({"op": "today", "value": str(d)})

    def req(self, method, path, body=None, query="", expect=None):
        m = {"op": "req", "method": method, "path": path, "query": query, "body": body}
        a, b = self.py.send(m), self.ts.send(m)
        self.n += 1
        ba, bb = body_of(a), body_of(b)
        problems = []
        if a["status"] != b["status"]:
            problems.append(f"status python={a['status']} ts={b['status']}")
        if a["status"] < 300 or a["status"] == b["status"] and a["status"] not in (422, 500):
            problems += diff(ba, bb)
        if problems:
            self.failures.append((method, path, query, body, problems))
            if self.verbose:
                print(f"DIFF {method} {path}?{query}\n  " + "\n  ".join(problems))
        if expect is not None and a["status"] != expect:
            self.failures.append((method, path, query, body, [f"atteso {expect}, python={a['status']}: {a.get('text','')[:200]}"]))
        return ba if a["status"] < 300 else None

    get = lambda self, p, q="": self.req("GET", p, query=q)
    post = lambda self, p, b=None, q="": self.req("POST", p, {} if b is None else b, q)
    put = lambda self, p, b=None: self.req("PUT", p, {} if b is None else b)


def views(P, d):
    P.get("/api/home")
    P.get("/api/envelopes")
    P.get("/api/obligations", "open_only=true")
    P.get("/api/transfers/plan")
    P.get("/api/closures/current")
    if d.weekday() == 6 or d.day <= 7:
        P.get("/api/reports/kpis", f"year={d.year}")
        P.get("/api/reports/forecast", "months=12")
        P.get("/api/fiscal")
        P.get("/api/sessions", "limit=50")
        P.get("/api/receipts")
        P.get("/api/payments")
        P.get("/api/transfers")
        P.get("/api/invoices")
        P.get("/api/invoices/monthly-candidates")
        P.get("/api/reports/breakeven")


def onboarding(P):
    P.get("/api/bootstrap")
    P.put("/api/onboarding/1", {"piva_year": 2023, "enpap_enrollment": "2023-03-01", "rate_bp": 500, "coefficient_bp": 7800,
                                "enpap_reduction": "auto", "regime": "forfettario"})
    P.put("/api/onboarding/2", {"2025": {"income": 2500000, "declared_tax": 97500, "enpap_sogg": 250000, "enpap_integr": 50000},
                                "2026": {"income": 3200000, "acconti_paid": 90000, "enpap_acconto_paid": 120000}})
    P.put("/api/onboarding/3", {"accounts": {"SELLA": {"balance": 420000, "allocations": {"SCUOLA": 54000, "TASSE": 150000}},
                                             "ILLIMITY": {"balance": 180000}, "PROGETTO": {"balance": 300000},
                                             "CONTANTI": {"balance": 12000}}})
    P.put("/api/onboarding/4", {"receivables": [{"date": "2026-12-20", "type": "STUDIO", "amount": 6000, "label": "Credito Alfa"},
                                                {"date": "2026-12-22", "type": "VALUTAZIONE", "amount": 18000}],
                                "therapsy_december": {"sessions": 6, "rate": 5000, "invoice_date": "2027-01-05", "invoice_number": "1/2027"},
                                "commissions": [{"due": "2027-01-15", "amount": 5400}],
                                "arrears": [{"name": "Spesa arretrata Beta", "envelope": "ALTRE", "due": "2027-01-20", "amount": 9000}]})
    P.put("/api/onboarding/5", {"expenses": {"Studio Luce Roma": {"day": 5}, "Studio Luce Ostia": {"day": 5},
                                             "Studio Integra Ostia": {"day": 10}, "MioDottore": {"day": 10},
                                             "Assicurazione auto": {"day": 15, "month": 4}, "Bollo auto": {"day": 30, "month": 9},
                                             "Scuola di psicoterapia": {"day": 15, "months": [3, 6, 9, 12]}},
                                "school_last_year": True})
    P.put("/api/onboarding/6", {"types": {"VALUTAZIONE": {"commission_bp": 3000, "commission_base": "total"}}, "default_account": "ILLIMITY"})
    P.put("/api/onboarding/7", {"casa_bp": 2500, "risparmi_bp": 2000, "libero_bp": 5500})
    P.post("/api/onboarding/complete")
    P.get("/api/onboarding")
    # errori attesi
    P.put("/api/onboarding/7", {"casa_bp": 2500, "risparmi_bp": 2000, "libero_bp": 5000}, )
    P.put("/api/onboarding/9", {})


def patients(P):
    boot = P.get("/api/bootstrap")
    t = {x["code"]: x["id"] for x in boot["service_types"]}
    studios = [s["id"] for s in boot["studios"]]
    ids = {}
    for i, (name, code, extra) in enumerate([("Paziente Alfa", "STUDIO", {}), ("Paziente Beta", "STUDIO", {"custom_rate": 7000}),
                                             ("Paziente Gamma", "STUDIO", {"frequency": "quindicinale"}),
                                             ("Paziente Delta", "VALUTAZIONE", {"frequency": "mensile"}),
                                             ("Paziente Epsilon", "THERAPSY", {}), ("Paziente Zeta", "THERAPSY", {"alias": "Z"})]):
        p = P.post("/api/patients", {"name": name, "service_type_id": t[code], "studio_id": studios[i % 3], **extra})
        ids[name] = (p["id"], t[code])
    P.post("/api/patients", {"name": "", "service_type_id": t["STUDIO"]})  # 422
    return ids, t


def run(weeks=30, verbose=False, plain=False):
    P = Pair(verbose)
    start = date(2027, 1, 4)
    P.today(start)
    if plain:
        P.put("/api/onboarding/7", {"casa_bp": 3000, "risparmi_bp": 1000, "libero_bp": 6000})
        P.post("/api/onboarding/complete")
    else:
        onboarding(P)
    ids, types = patients(P)
    views(P, start)
    open_sessions: list[tuple[int, int, date, int]] = []  # (id, total, date, kind)
    for w in range(weeks):
        ws = start + timedelta(weeks=w)
        for day in range(7):
            d = ws + timedelta(days=day)
            P.today(d)
            if day < 5:
                batch = []
                for j, (name, (pid, tid)) in enumerate(ids.items()):
                    if (w + j + day) % 5 == 0 and not (name == "Paziente Gamma" and w % 2) and not (name == "Paziente Delta" and w % 4):
                        batch.append({"service_type_id": tid, "date": str(d), "patient_id": pid})
                if batch:
                    for s in P.post("/api/sessions", batch) or []:
                        if s["type"] != "Therapsy":
                            open_sessions.append((s["id"], s["total"], d))
            if day in (1, 3):
                # incassi: pagate le prestazioni di almeno 3 giorni fa; una ogni 7 incassata a metà, una ogni 11 resta in ritardo
                due = [x for x in open_sessions if (d - x[2]).days >= 3]
                items = []
                for k, (sid, total, sd) in enumerate(due):
                    if sid % 11 == 0 and (d - sd).days < 30:
                        continue
                    amt = total // 2 if sid % 7 == 0 else total
                    items.append({"session_id": sid, "amount": amt})
                for chunk_i in range(0, len(items), 4):
                    chunk = items[chunk_i:chunk_i + 4]
                    acct = "CONTANTI" if chunk_i % 8 == 4 else "ILLIMITY"
                    r = P.post("/api/receipts", {"date": str(d), "account": acct, "items": chunk, "idem": f"r-{d}-{chunk_i}"})
                    if r:
                        P.post("/api/receipts", {"date": str(d), "account": acct, "items": chunk, "idem": f"r-{d}-{chunk_i}"})
                paid_ids = {i["session_id"]: i["amount"] for i in items}
                open_sessions = [(s, (t - paid_ids[s]) if s in paid_ids else t, sd) for s, t, sd in open_sessions
                                 if not (s in paid_ids and paid_ids[s] == t)]
            if d.day in (6, 7, 8) and day == 2:
                for c in P.get("/api/invoices/monthly-candidates") or []:
                    if c["closed"]:
                        P.post("/api/invoices", {"date": str(d), "service_type_id": c["service_type_id"], "month": c["month"],
                                                 "number": f"{c['month']}-T"})
            if day == 4:
                for inv in P.get("/api/invoices", "open_only=true") or []:
                    if inv["date"] <= str(d - timedelta(days=5)):
                        amt = inv["due"] if inv["id"] % 3 else inv["due"] // 2
                        P.post("/api/receipts", {"date": str(d), "account": "ILLIMITY", "items": [{"invoice_id": inv["id"], "amount": amt}]})
                # pagamenti delle scadenze entro oggi
                obs = P.get("/api/obligations", f"until={d}&open_only=true") or []
                cash = [o for o in obs if o["kind"] == "commissione"]
                other = [o for o in obs if o["kind"] != "commissione"]
                if cash:
                    P.post("/api/payments", {"date": str(d), "account": "CONTANTI", "items": [{"obligation_id": o["id"], "amount": o["open"]} for o in cash],
                                             "idem": f"pc-{d}"})
                for o in other:
                    P.post("/api/payments", {"date": str(d), "account": "SELLA", "items": [{"obligation_id": o["id"], "amount": o["open"]}],
                                             "document_ref": f"doc-{o['id']}", "idem": f"p-{o['id']}"})
            if day == 5 and w % 3 == 1:
                P.post("/api/expenses/extra", {"date": str(d), "account": "ILLIMITY", "amount": 4500 + w * 10, "description": "Spesa personale",
                                                "personal": True})
                P.post("/api/expenses/extra", {"date": str(d), "account": "SELLA", "amount": 2300, "description": "Cancelleria"})
            if day == 6:
                wsd = str(ws)
                P.post(f"/api/closures/{wsd}/preview", {})
                if w % 5 == 2:
                    P.post(f"/api/closures/{wsd}/use-reserve")
                P.post(f"/api/closures/{wsd}/preview", {"advances": [["STUDI", 5000]]} if w % 6 == 3 else {})
                P.post(f"/api/closures/{wsd}/close", {})
                P.post(f"/api/closures/{wsd}/close", {})
                if w == 3:
                    P.post(f"/api/closures/{wsd}/reopen", {"reason": "Correzione"})
                    P.post(f"/api/closures/{wsd}/close", {})
                plan = P.get("/api/transfers/plan") or []
                for k, t in enumerate(plan):
                    amt = None if (w + k) % 4 else max(1, t["amount"] // 2)
                    P.post("/api/transfers/confirm", {"from_account": t["from"], "to_account": t["to"], "amount": amt, "idem": f"t-{d}-{k}"})
                if w % 4 == 3:
                    home = P.get("/api/home")
                    P.post("/api/reconciliation/check", {"balances": {"ILLIMITY": 0, "SELLA": 0, "CONTANTI": 0, "PROGETTO": 0}})
                views(P, d)
            if day == 0:
                P.get("/api/home")
    end = start + timedelta(weeks=weeks)
    P.today(end)
    # operazioni varie
    rec = P.get("/api/receipts") or []
    if rec:
        P.post(f"/api/receipts/{rec[0]['id']}/void", {"reason": "Errore di registrazione"})
    sess = P.get("/api/sessions", "limit=20") or []
    paid = [s for s in sess if s["collected"] > 0]
    if paid:
        P.post("/api/refunds", {"session_id": paid[0]["id"], "amount": 1000, "date": str(end), "account": "ILLIMITY", "reason": "Rimborso parziale"})
    unpaid = [s for s in sess if s["collected"] == 0 and not s["cancelled"]]
    if unpaid:
        P.put(f"/api/sessions/{unpaid[0]['id']}", {"rate": 6500, "note": "nota"})
        P.post(f"/api/sessions/{unpaid[-1]['id']}/cancel", {"reason": "Disdetta"})
    P.post("/api/sessions/duplicate-week", {"source_week": str(end - timedelta(days=7)), "target_week": str(end)})
    pays = P.get("/api/payments") or []
    if pays:
        P.post(f"/api/payments/{pays[0]['id']}/void", {"reason": "Doppio"})
    trs = P.get("/api/transfers") or []
    if trs:
        P.post(f"/api/transfers/{trs[0]['id']}/cancel", {"reason": "Annullato"})
    P.post("/api/transfers/manual", {"from_account": "ILLIMITY", "to_account": "CONTANTI", "amount": 5000, "date": str(end)})
    P.post("/api/envelopes/reassign", {"account": "SELLA", "from_env": "RISERVA", "to_env": "STUDI", "amount": 1000, "reason": "prova"})
    P.post("/api/savings/withdraw", {"amount": 2000, "reason": "necessità", "confirm": True})
    P.post("/api/savings/withdraw", {"amount": 2000, "reason": "necessità", "confirm": False})
    P.post("/api/reconciliation/adjust", {"account": "ILLIMITY", "amount": -1234, "kind": "spesa_personale", "reason": "bancomat"})
    rc = P.get("/api/recurring") or []
    if rc:
        r0 = rc[0]
        P.put(f"/api/recurring/{r0['id']}", {**{k: r0[k] for k in ("name", "envelope", "frequency", "months", "day", "month", "start_date", "end_date",
                                                                    "priority", "active")}, "amount": r0["amount"] + 1000})
    P.post("/api/recurring", {"name": "Supervisione", "envelope": "ALTRE", "frequency": "months", "months": [2, 5, 8, 11], "day": 20,
                              "amount": 12000, "start_date": str(end)})
    obs = P.get("/api/obligations", "open_only=true") or []
    tax = [o for o in obs if o["kind"] == "tasse"]
    if tax:
        P.post(f"/api/obligations/{tax[0]['id']}/confirm", {"amount": tax[0]["amount"] + 5000, "note": "dal commercialista"})
    P.post("/api/obligations", {"name": "Corso ECM", "envelope": "ALTRE", "due": str(end + timedelta(days=40)), "amount": 25000})
    P.put("/api/fiscal/tax-year/2027", {"declared_tax": None, "note": "ok"})
    P.put("/api/fiscal/pension-year/2026", {"confirmed_sogg": 360000})
    P.put("/api/fiscal/tax-year/2027", {"pippo": 1})
    regs = P.get("/api/regulatory") or []
    P.put(f"/api/regulatory/{regs[0]['id']}", {"value": "78", "status": "verificato"})
    P.get("/api/fiscal/years")
    P.post("/api/reports/simulate", {"rate_increase_pct": 10, "new_weekly_sessions": 2, "holiday_weeks": 2, "stop_miodottore": True,
                                     "savings_pct": 25}, "months=18")
    P.post("/api/reports/simulate/apply", {"action": "savings_pct", "value": 25})
    P.post("/api/reports/simulate/apply", {"action": "rate_increase_pct", "value": 5})
    P.post("/api/reports/simulate/apply", {"action": "end_school"})
    P.put("/api/settings", {"hide_names": True, "min_transfer_cents": 500})
    P.put("/api/settings", {"typical_mix": {"THERAPSY": 6, "VALUTAZIONE": 2}})
    P.get("/api/reports/breakeven")
    P.put("/api/settings", {"app_start": "2020-01-01"})
    P.post("/api/accounts", {"name": "Conto Nuovo", "kind": "bank"})
    P.put("/api/accounts/SELLA", {"name": "Banca Sella", "active": True})
    P.post("/api/studios", {"name": "Studio Nuovo", "monthly_rent": 15000, "rent_day": 3})
    P.post("/api/service-types", {"name": "Supervisione", "rate": 8000})
    boot = P.get("/api/bootstrap")
    P.put(f"/api/patients/{boot['patients'][0]['id']}", {"name": "Paziente Alfa Bis", "service_type_id": boot["patients"][0]["service_type_id"]})
    P.post(f"/api/patients/{boot['patients'][1]['id']}/anonymize")
    P.get("/api/export/json", "confirm=false")
    P.get("/api/export/commercialista/2027")
    P.get("/api/export/csv", "include_names=false")
    for d in (end, end + timedelta(days=3), end + timedelta(days=6)):
        P.today(d)
        views(P, d)
    P.get("/api/closures")
    P.get(f"/api/closures/{end}")
    P.get("/api/audit", "limit=30")
    return P


if __name__ == "__main__":
    weeks = int(sys.argv[sys.argv.index("--weeks") + 1]) if "--weeks" in sys.argv else 30
    P = run(weeks, "--verbose" in sys.argv, "--plain" in sys.argv)
    print(f"richieste confrontate: {P.n}, differenze: {len(P.failures)}")
    for m, p, q, b, probs in P.failures[:15]:
        print(f"\n{m} {p}?{q} body={json.dumps(b, ensure_ascii=False)[:200]}")
        for x in probs[:8]:
            print("   ", x)
    sys.exit(1 if P.failures else 0)
