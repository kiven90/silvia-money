"""Test di integrazione API: autenticazione, CSRF, flusso completo, backup e ripristino."""
from datetime import date

import pytest
from fastapi.testclient import TestClient

from silvia import clock
from silvia.config import settings


@pytest.fixture
def client(tmp_path, monkeypatch):
    from silvia import config as cfg
    from silvia import db as dbmod
    new = cfg.Settings(**{**settings.__dict__, "data_dir": tmp_path, "database_url": f"sqlite:///{tmp_path / 'a.db'}",
                          "backup_dir": tmp_path / "bk", "backup_passphrase": "test-passphrase-lunga",
                          "setup_code": "ABC123", "static_dir": None})
    monkeypatch.setattr(cfg, "settings", new)
    for mod in ("silvia.main", "silvia.db", "silvia.security", "silvia.services.backup"):
        monkeypatch.setattr(f"{mod}.settings", new, raising=False)
    from silvia.main import create_app, startup
    startup()
    clock.set_today(date(2027, 1, 10))
    app = create_app(run_startup=False)
    with TestClient(app) as c:
        yield c
    clock.set_today(None)
    dbmod.engine().dispose()


def login(c):
    r = c.post("/api/auth/setup", json={"username": "silvia", "password": "password-sicura-1", "code": "ABC123"})
    assert r.status_code == 200, r.text
    c.headers["X-CSRF-Token"] = r.json()["csrf"]
    return c


def test_auth_required_and_csrf(client):
    assert client.get("/api/home").status_code == 401
    assert client.get("/api/auth/status").json()["setup_needed"] is True
    assert client.post("/api/auth/setup", json={"username": "x", "password": "password-sicura-1",
                                                "code": "SBAGLIATO"}).status_code == 403
    login(client)
    assert client.get("/api/home").status_code == 200
    # senza token CSRF le modifiche sono rifiutate
    token = client.headers.pop("X-CSRF-Token")
    assert client.put("/api/settings", json={"hide_names": True}).status_code == 403
    client.headers["X-CSRF-Token"] = token
    assert client.put("/api/settings", json={"hide_names": True}).status_code == 200
    # nessuna seconda registrazione
    assert client.post("/api/auth/setup", json={"username": "y", "password": "password-sicura-2",
                                                "code": "ABC123"}).status_code == 403


def test_lockout(client):
    login(client)
    client.post("/api/auth/logout")
    for _ in range(5):
        assert client.post("/api/auth/login", json={"username": "silvia", "password": "sbagliata"}).status_code == 401
    r = client.post("/api/auth/login", json={"username": "silvia", "password": "password-sicura-1"})
    assert r.status_code == 429


def test_full_week_via_api(client):
    login(client)
    boot = client.get("/api/bootstrap").json()
    types = {t["code"]: t["id"] for t in boot["service_types"]}
    p = client.post("/api/patients", json={"name": "Mario Rossi Test", "service_type_id": types["STUDIO"]}).json()
    v = client.post("/api/patients", json={"name": "Valutazione Test", "service_type_id": types["VALUTAZIONE"]}).json()
    sess = client.post("/api/sessions", json=[
        {"service_type_id": types["STUDIO"], "date": "2027-01-05", "patient_id": p["id"]},
        {"service_type_id": types["STUDIO"], "date": "2027-01-07", "patient_id": p["id"]},
        {"service_type_id": types["VALUTAZIONE"], "date": "2027-01-08", "patient_id": v["id"]},
    ]).json()
    assert [s["total"] for s in sess] == [6000, 6000, 18000]
    cur = client.get("/api/closures/current").json()
    assert cur["week_start"] == "2027-01-04" and len(cur["sessions"]) == 3
    r = client.post("/api/receipts", json={"date": "2027-01-09", "account": "ILLIMITY", "idem": "k1",
                                           "items": [{"session_id": s["id"], "amount": s["total"]} for s in sess]})
    assert r.status_code == 200
    # idempotenza: stesso invio due volte
    r2 = client.post("/api/receipts", json={"date": "2027-01-09", "account": "ILLIMITY", "idem": "k1",
                                            "items": [{"session_id": sess[0]["id"], "amount": 1}]})
    assert r2.json()["id"] == r.json()["id"]
    prev = client.post("/api/closures/2027-01-04/preview", json={}).json()
    assert prev["available"] > 0
    closed = client.post("/api/closures/2027-01-04/close", json={}).json()
    assert closed["available"] == prev["available"]
    plan = client.get("/api/transfers/plan").json()
    assert any(t["to"] == "SELLA" for t in plan)
    t = next(t for t in plan if t["to"] == "SELLA")
    ok = client.post("/api/transfers/confirm", json={"from_account": t["from"], "to_account": t["to"], "idem": "t1"})
    assert ok.status_code == 200
    assert not any(x["to"] == "SELLA" for x in client.get("/api/transfers/plan").json())
    home = client.get("/api/home").json()
    assert home["closure"]["status"] == "chiusa"
    assert isinstance(home["messages"], list)
    # nessun nominativo nei messaggi dell'assistente
    assert all("Rossi" not in m["text"] for m in home["messages"])
    env = client.get("/api/envelopes").json()
    assert any(e["code"] == "SCUOLA" and e["obligations"] for e in env)
    assert client.get("/api/reports/kpis?year=2027").status_code == 200
    fc = client.get("/api/reports/forecast?months=12").json()
    assert set(fc["scenarios"]) == {"prudenziale", "base", "ottimistico"}
    assert len(fc["scenarios"]["base"]["months"]) == 12  # regressione: i mesi devono essere restituiti
    sim = client.post("/api/reports/simulate", json={"rate_increase_pct": 10}).json()
    assert sim["simulated"]["total_receipts"] >= sim["base"]["total_receipts"]
    assert client.get("/api/reports/breakeven").json()["sessions_full"] > 0
    rec = client.post("/api/reconciliation/check", json={"balances": {"ILLIMITY": 0, "SELLA": 0}}).json()
    assert any(a["difference"] != 0 for a in rec["accounts"])
    acc = client.get("/api/export/commercialista/2027").json()
    assert acc["totale_incassato"] == 30000
    assert "Rossi" not in str(acc)
    csv = client.get("/api/export/csv").content
    assert b"Rossi" not in csv
    assert client.get("/api/export/json").status_code == 400


def test_backup_and_restore(client):
    # test 39
    login(client)
    boot = client.get("/api/bootstrap").json()
    sid = boot["service_types"][0]["id"]
    client.post("/api/sessions", json=[{"service_type_id": sid, "date": "2027-01-05"}])
    b = client.post("/api/backups").json()
    assert b["encrypted"] is True
    assert client.post(f"/api/backups/{b['name']}/verify").json()["ok"] is True
    client.post("/api/sessions", json=[{"service_type_id": sid, "date": "2027-01-06"}])
    assert len(client.get("/api/sessions").json()) == 2
    r = client.post(f"/api/backups/{b['name']}/restore", json={"confirm": True})
    assert r.status_code == 200, r.text
    assert len(client.get("/api/sessions").json()) == 1
    # file manomesso: rifiutato
    from silvia.services import backup as BK
    p = BK._safe(b["name"])
    data = bytearray(p.read_bytes())
    data[-5] ^= 0xFF
    p.write_bytes(bytes(data))
    assert client.post(f"/api/backups/{b['name']}/verify").status_code == 400
    assert client.get("/api/backups/../a.db/download").status_code in (400, 404)


def test_onboarding_flow(client):
    login(client)
    r = client.put("/api/onboarding/1", json={"piva_year": 2023, "enpap_enrollment": "2023-03-01",
                                              "coefficient_bp": 7800, "rate_bp": 500})
    assert r.status_code == 200
    r = client.put("/api/onboarding/2", json={"2025": {"income": 2500000}, "2026": {"income": 3000000, "acconti_paid": None}})
    assert "Acconti fiscali 2026 già versati" in r.json()["missing"]
    r = client.put("/api/onboarding/3", json={"accounts": {"SELLA": {"balance": 200000, "allocations": {"SCUOLA": 54000}},
                                                           "ILLIMITY": {"balance": 150000},
                                                           "PROGETTO": {"balance": 300000}}})
    assert r.status_code == 200, r.text
    env = {e["code"]: e["balance"] for e in client.get("/api/envelopes").json()}
    assert env["SCUOLA"] == 54000 and env["RISERVA"] == 146000 and env["LIBERO"] == 150000 and env["RISPARMI"] == 300000
    # ripetere il passaggio non duplica i saldi
    client.put("/api/onboarding/3", json={"accounts": {"SELLA": {"balance": 200000, "allocations": {"SCUOLA": 54000}},
                                                       "ILLIMITY": {"balance": 150000}, "PROGETTO": {"balance": 300000}}})
    env = {e["code"]: e["balance"] for e in client.get("/api/envelopes").json()}
    assert env["SCUOLA"] == 54000 and env["LIBERO"] == 150000
    r = client.put("/api/onboarding/4", json={"receivables": [{"date": "2026-12-20", "type": "STUDIO", "amount": 6000}],
                                              "therapsy_december": {"sessions": 4, "invoice_date": "2027-01-05"},
                                              "commissions": [{"due": "2027-01-15", "amount": 5400}]})
    assert r.status_code == 200, r.text
    client.put("/api/onboarding/4", json={"receivables": [{"date": "2026-12-20", "type": "STUDIO", "amount": 6000}]})
    assert len(client.get("/api/sessions").json()) == 5  # nessuna duplicazione
    r = client.put("/api/onboarding/5", json={"expenses": {"Studio Luce Roma": {"day": 5}, "MioDottore": {"day": 10},
                                                           "Assicurazione auto": {"day": 15, "month": 9}},
                                              "school_last_year": True})
    assert r.status_code == 200
    r = client.put("/api/onboarding/7", json={"casa_bp": 2500, "risparmi_bp": 2000, "libero_bp": 5000})
    assert r.status_code == 400
    client.put("/api/onboarding/7", json={"casa_bp": 3000, "risparmi_bp": 2000, "libero_bp": 5000})
    assert client.post("/api/onboarding/complete").json()["completed"] is True


def test_home_every_weekday(client):
    """La Home deve rispondere in ogni giorno della settimana (regressione: errore nei giorni feriali)."""
    from datetime import date, timedelta

    from silvia import clock
    login(client)
    try:
        for i in range(7):
            clock.set_today(date(2027, 1, 4) + timedelta(days=i))
            r = client.get("/api/home")
            assert r.status_code == 200, (i, r.text)
    finally:
        clock.set_today(None)


def test_rents_in_cash_and_bollo_receivable(client):
    """Affitti pagati in contanti: a ridosso della scadenza il piano propone il prelievo.
    I crediti aperti indicati nell'avvio sono importi totali, marca da bollo compresa."""
    from datetime import date

    login(client)
    client.put("/api/onboarding/6", json={"types": {"VALUTAZIONE": {"rate": 23000, "bollo": 200}}})
    client.put("/api/onboarding/4", json={"receivables": [{"date": "2026-11-30", "type": "VALUTAZIONE", "amount": 23200}]})
    assert [s["total"] for s in client.get("/api/sessions").json()] == [23200]
    client.put("/api/onboarding/3", json={"accounts": {"SELLA": {"balance": 100000, "allocations": {"STUDI": 36000}}}})
    try:
        clock.set_today(date(2027, 1, 31))  # affitti di febbraio in scadenza il 5
        client.get("/api/obligations")
        plan = client.get("/api/transfers/plan").json()
    finally:
        clock.set_today(date(2027, 1, 10))
    cash = [t for t in plan if t["to"] == "CONTANTI"]
    assert cash and cash[0]["verb"] == "Preleva" and cash[0]["from"] == "SELLA"
    assert cash[0]["breakdown"].get("STUDI") == 36000
