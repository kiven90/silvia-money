"""Backup cifrati con verifica d'integrita', ripristino guidato ed esportazioni."""
from __future__ import annotations

import base64
import csv
import gzip
import hashlib
import io
import json
import os
import shutil
import sqlite3
import tempfile
import zipfile
from datetime import date, datetime
from pathlib import Path

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives.kdf.scrypt import Scrypt
from sqlalchemy import select
from sqlalchemy.orm import Session

from .. import clock
from ..config import settings
from ..models import (Base, BankTransfer, ExpensePayment, Patient, PensionPayment, Receipt, ServiceSession,
                      TaxPayment)
from . import fiscal
from . import ledger as L
from .catalog import get_setting

MAGIC_ENC = b"SMB1E"
MAGIC_PLAIN = b"SMB1P"


class BackupError(ValueError):
    pass


def _db_path() -> Path:
    url = settings.database_url
    if not url.startswith("sqlite:///"):
        raise BackupError("backup integrato disponibile solo per SQLite (per PostgreSQL usare pg_dump)")
    return Path(url.removeprefix("sqlite:///"))


def _key(passphrase: str, salt: bytes) -> bytes:
    kdf = Scrypt(salt=salt, length=32, n=2 ** 15, r=8, p=1)
    return base64.urlsafe_b64encode(kdf.derive(passphrase.encode()))


def _encode(raw: bytes) -> bytes:
    data = gzip.compress(raw)
    if settings.backup_passphrase:
        salt = os.urandom(16)
        return MAGIC_ENC + salt + Fernet(_key(settings.backup_passphrase, salt)).encrypt(data)
    return MAGIC_PLAIN + data


def _decode(blob: bytes) -> bytes:
    if blob.startswith(MAGIC_ENC):
        if not settings.backup_passphrase:
            raise BackupError("backup cifrato: imposta SILVIA_BACKUP_PASSPHRASE per aprirlo")
        salt, token = blob[5:21], blob[21:]
        try:
            return gzip.decompress(Fernet(_key(settings.backup_passphrase, salt)).decrypt(token))
        except InvalidToken as exc:
            raise BackupError("passphrase errata o backup danneggiato") from exc
    if blob.startswith(MAGIC_PLAIN):
        return gzip.decompress(blob[5:])
    raise BackupError("file non riconosciuto")


def backup_dir() -> Path:
    settings.backup_dir.mkdir(parents=True, exist_ok=True)
    return settings.backup_dir


def create_backup(engine, label: str = "manuale") -> dict:
    src = _db_path()
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td) / "snap.db"
        with sqlite3.connect(src) as s, sqlite3.connect(tmp) as d:
            s.backup(d)  # snapshot coerente anche con app in uso
        raw = tmp.read_bytes()
    blob = _encode(raw)
    ts = clock.now().strftime("%Y%m%d-%H%M%S")
    name = f"silvia-{ts}-{label}.smb"
    path = backup_dir() / name
    i = 1
    while path.exists():
        path = backup_dir() / f"silvia-{ts}-{label}-{i}.smb"
        i += 1
    path.write_bytes(blob)
    path.chmod(0o600)
    meta = {"name": path.name, "created": clock.now().isoformat(timespec="seconds"), "label": label,
            "sha256_db": hashlib.sha256(raw).hexdigest(), "size": len(blob),
            "encrypted": blob.startswith(MAGIC_ENC)}
    path.with_suffix(".json").write_text(json.dumps(meta))
    prune()
    return meta


def prune(keep: int | None = None) -> None:
    keep = keep or 10
    files = sorted(backup_dir().glob("silvia-*.smb"))
    auto = [f for f in files if "-auto" in f.name]
    for f in auto[:-keep]:
        f.unlink(missing_ok=True)
        f.with_suffix(".json").unlink(missing_ok=True)


def list_backups() -> list[dict]:
    out = []
    for f in sorted(backup_dir().glob("silvia-*.smb"), reverse=True):
        meta_p = f.with_suffix(".json")
        meta = json.loads(meta_p.read_text()) if meta_p.exists() else {"name": f.name}
        meta["size"] = f.stat().st_size
        out.append(meta)
    return out


def _safe(name: str) -> Path:
    p = (backup_dir() / Path(name).name).resolve()
    if p.parent != backup_dir().resolve() or not p.name.endswith(".smb") or not p.exists():
        raise BackupError("backup inesistente")
    return p


def verify(name: str) -> dict:
    p = _safe(name)
    raw = _decode(p.read_bytes())
    meta_p = p.with_suffix(".json")
    if meta_p.exists():
        meta = json.loads(meta_p.read_text())
        if meta.get("sha256_db") and meta["sha256_db"] != hashlib.sha256(raw).hexdigest():
            raise BackupError("impronta non corrispondente: backup alterato")
    return _check_db_bytes(raw)


def _check_db_bytes(raw: bytes) -> dict:
    with tempfile.TemporaryDirectory() as td:
        tmp = Path(td) / "check.db"
        tmp.write_bytes(raw)
        con = sqlite3.connect(tmp)
        try:
            ok = con.execute("PRAGMA integrity_check").fetchone()[0]
            tables = {r[0] for r in con.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            missing = {"ledger_lines", "service_sessions", "receipts"} - tables
            unbalanced = con.execute("SELECT COUNT(*) FROM (SELECT tx_id FROM ledger_lines GROUP BY tx_id "
                                     "HAVING SUM(amount) != 0)").fetchone()[0] if not missing else -1
            counts = {t: con.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0]
                      for t in ("service_sessions", "receipts", "ledger_transactions") if t in tables}
        finally:
            con.close()
    if ok != "ok" or missing or unbalanced:
        raise BackupError(f"verifica fallita: integrita'={ok}, tabelle mancanti={sorted(missing)}, "
                          f"transazioni non bilanciate={unbalanced}")
    return {"ok": True, "counts": counts}


def restore(name: str, reinit) -> dict:
    """Ripristino: verifica, backup di sicurezza dello stato attuale, sostituzione atomica."""
    from .. import db as dbmod
    p = _safe(name)
    raw = _decode(p.read_bytes())
    _check_db_bytes(raw)
    safety = create_backup(dbmod.engine(), "pre-ripristino")
    dbp = _db_path()
    dbmod.engine().dispose()
    tmp = dbp.with_suffix(".restore")
    tmp.write_bytes(raw)
    for ext in ("-wal", "-shm"):
        Path(str(dbp) + ext).unlink(missing_ok=True)
    os.replace(tmp, dbp)
    reinit()
    return {"restored": p.name, "safety_backup": safety["name"]}


def import_upload(content: bytes, filename: str) -> str:
    _decode(content)  # valida formato prima di salvare
    name = f"silvia-{clock.now():%Y%m%d-%H%M%S}-caricato.smb"
    path = backup_dir() / name
    path.write_bytes(content)
    path.chmod(0o600)
    return name


def maybe_auto_backup(engine, db: Session) -> dict | None:
    days = int(get_setting(db, "auto_backup_days") or 0)
    if days <= 0:
        return None
    files = sorted(backup_dir().glob("silvia-*.smb"))
    if files:
        last = datetime.fromtimestamp(files[-1].stat().st_mtime)
        if (clock.now() - last).days < days:
            return None
    try:
        return create_backup(engine, "auto")
    except BackupError:
        return None


# --- esportazioni -----------------------------------------------------------

def _row(obj) -> dict:
    out = {}
    for c in obj.__table__.columns:
        v = getattr(obj, c.name)
        out[c.name] = v.isoformat() if isinstance(v, (date, datetime)) else v
    return out


def export_json(db: Session) -> dict:
    """Esportazione completa (contiene i nominativi): uso controllato e tracciato."""
    data = {"format": "silvia-money-export", "version": 1, "exported_at": clock.now().isoformat(), "tables": {}}
    for table in Base.metadata.sorted_tables:
        if table.name in ("auth_sessions", "users"):
            continue
        rows = db.execute(select(table)).mappings().all()
        data["tables"][table.name] = [{k: (v.isoformat() if isinstance(v, (date, datetime)) else v)
                                       for k, v in r.items()} for r in rows]
    L.audit(db, "export", "json", None)
    return data


def _patient_label(p: Patient | None, include_names: bool) -> str:
    if p is None:
        return ""
    if include_names and not p.anonymized:
        return p.display_name
    return p.alias or f"P{p.id:04d}"


def export_csv_zip(db: Session, include_names: bool = False) -> bytes:
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        def write(name: str, header: list[str], rows: list[list]):
            s = io.StringIO()
            w = csv.writer(s, delimiter=";")
            w.writerow(header)
            w.writerows(rows)
            z.writestr(name, s.getvalue())
        e = lambda c: f"{c / 100:.2f}".replace(".", ",")  # noqa: E731
        write("prestazioni.csv", ["id", "data", "paziente", "tipologia", "compenso", "integrativo", "bollo", "totale",
                                  "incassato", "annullata"],
              [[s.uid, s.date.isoformat(), _patient_label(s.patient, include_names), s.service_type.name,
                e(s.professional), e(s.integrativo), e(s.bollo), e(s.total), e(s.collected), s.cancelled]
               for s in db.scalars(select(ServiceSession).order_by(ServiceSession.date))])
        write("incassi.csv", ["id", "data", "importo", "conto", "tipo", "annullato"],
              [[r.id, r.date.isoformat(), e(r.amount), r.account_id, r.kind, r.voided]
               for r in db.scalars(select(Receipt).order_by(Receipt.date))])
        write("pagamenti.csv", ["id", "data", "importo", "descrizione", "documento", "tipo", "annullato"],
              [[p.id, p.date.isoformat(), e(p.amount), p.description, p.document_ref or "", p.kind, p.voided]
               for p in db.scalars(select(ExpensePayment).order_by(ExpensePayment.date))])
        write("trasferimenti.csv", ["id", "data", "da", "a", "importo", "causale", "stato"],
              [[t.id, t.date.isoformat(), t.from_account_id, t.to_account_id, e(t.amount), t.causale or "", t.status]
               for t in db.scalars(select(BankTransfer).order_by(BankTransfer.date))])
    L.audit(db, "export", "csv", None, nomi=include_names)
    return buf.getvalue()


def accountant_summary(db: Session, year: int) -> dict:
    """Riepilogo annuale per il commercialista (nessun nominativo)."""
    from .sessions import receipts_by_year
    r = receipts_by_year(db).get(year, {})
    ov = fiscal.fiscal_overview(db, clock.today())
    yrow = next((y for y in ov["years"] if y["year"] == year), {})
    monthly = {}
    for rec in db.scalars(select(Receipt).where(Receipt.voided.is_(False))):
        if rec.date.year == year:
            monthly[rec.date.month] = monthly.get(rec.date.month, 0) + rec.amount
    taxes = [{"data": t.date.isoformat(), "anno_imposta": t.tax_year, "tipo": t.kind, "importo": t.amount}
             for t in db.scalars(select(TaxPayment).where(TaxPayment.voided.is_(False))) if t.date.year == year]
    pens = [{"data": p.date.isoformat(), "anno_reddito": p.income_year, "tipo": p.kind, "importo": p.amount,
             "deducibile": p.deductible}
            for p in db.scalars(select(PensionPayment).where(PensionPayment.voided.is_(False))) if p.date.year == year]
    L.audit(db, "export", "accountant_summary", year)
    return {
        "anno": year,
        "compensi_incassati": r.get("professional", 0),
        "bolli_addebitati": r.get("bollo", 0),
        "contributo_integrativo_incassato": r.get("integrativo", 0),
        "contributo_integrativo_dovuto_stimato": r.get("integr_due", 0),
        "totale_incassato": r.get("total", 0),
        "compensi_al_centro_maturati": r.get("commission", 0),
        "incassi_mensili": [{"mese": m, "importo": monthly.get(m, 0)} for m in range(1, 13)],
        "contributi_previdenziali_versati": pens,
        "contributi_deducibili_versati": sum(p["deducibile"] for p in pens),
        "versamenti_imposta": taxes,
        "stima_imposta_anno": yrow.get("tax_effective"), "affidabilita_stima": yrow.get("tax_reliability"),
        "dati_mancanti": yrow.get("missing", []),
        "nota": "Strumento di pianificazione: non sostituisce la dichiarazione dei redditi.",
    }
