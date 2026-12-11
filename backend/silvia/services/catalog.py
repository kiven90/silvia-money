"""Configurazione iniziale (idempotente) e accesso alle impostazioni."""
from __future__ import annotations

from datetime import date

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..engine.pension import default_params
from ..models import (AppSetting, BankAccount, DistributionRuleRow, ExpenseCategory, ForecastScenarioRow,
                      PensionYear, RecurringExpense, RegulatoryParameter, SavingsContainer, ServiceType, Studio,
                      TaxYear)

ACCOUNTS = [
    # code, name, kind, sort, parent, can_receive
    ("ILLIMITY", "Illimity", "bank", 10, None, True),
    ("SELLA", "Banca Sella", "bank", 20, None, True),
    ("PROGETTO", "Progetto Risparmi Silvia", "savings", 30, "ILLIMITY", False),
    ("MPS", "MPS conto comune", "family", 40, None, False),
    ("CONTANTI", "Contanti", "cash", 50, None, True),
    ("EXT_CLIENTI", "Pazienti e committenti", "external", 90, None, False),
    ("EXT_FORNITORI", "Fornitori", "external", 91, None, False),
    ("EXT_CENTRO", "Centro (commissioni)", "external", 92, None, False),
    ("EXT_FISCO", "Agenzia delle Entrate", "external", 93, None, False),
    ("EXT_ENPAP", "ENPAP", "external", 94, None, False),
    ("EXT_PERSONALE", "Spese personali", "external", 95, None, False),
    ("EXT_RETTIFICHE", "Rettifiche", "external", 96, None, False),
    ("EXT_APERTURA", "Saldi iniziali", "external", 97, None, False),
]

ENVELOPES = [
    # code, name, kind, accepted, cash, accrual, active, sort, icon
    ("DA_DISTRIBUIRE", "Da distribuire", "system", [], False, None, True, 0, "inbox"),
    ("CENTRO", "Compensi al centro", "professional", ["SELLA", "CONTANTI"], True, None, True, 10, "handshake"),
    ("TASSE", "Tasse", "professional", ["SELLA"], False, "tax", True, 20, "landmark"),
    ("ENPAP", "ENPAP", "professional", ["SELLA"], False, "pension", True, 30, "shield"),
    ("SCUOLA", "Scuola di psicoterapia", "professional", ["SELLA"], False, None, True, 40, "graduation-cap"),
    ("STUDI", "Affitti studi", "professional", ["SELLA", "CONTANTI"], True, None, True, 50, "building"),
    ("MIODOTTORE", "MioDottore", "professional", ["SELLA"], False, None, True, 60, "stethoscope"),
    ("ASSICURAZIONE", "Assicurazione auto", "professional", ["SELLA"], False, None, True, 70, "car"),
    ("BOLLO_AUTO", "Bollo auto", "professional", ["SELLA"], False, None, True, 80, "car"),
    ("ALTRE", "Altre spese programmate", "professional", ["SELLA"], False, None, True, 90, "calendar"),
    ("RISERVA", "Fondi non assegnati", "professional", ["SELLA"], False, None, True, 95, "archive"),
    ("SICUREZZA", "Fondo di sicurezza", "professional", ["SELLA"], False, None, False, 96, "life-buoy"),
    ("CASA", "Casa (conto comune)", "personal", ["MPS"], False, None, True, 100, "home"),
    ("RISPARMI", "Progetto Risparmi", "personal", ["PROGETTO"], False, None, True, 110, "piggy-bank"),
    ("LIBERO", "Disponibile per te", "personal", ["ILLIMITY", "CONTANTI"], False, None, True, 120, "wallet"),
]

STUDIOS = ["Luce Ostia", "Integra Ostia", "Luce Roma"]

CATEGORIES = [("Scuola di psicoterapia", "SCUOLA"), ("Affitti studi", "STUDI"), ("MioDottore", "MIODOTTORE"),
              ("Assicurazione auto", "ASSICURAZIONE"), ("Bollo auto", "BOLLO_AUTO"),
              ("Altre spese professionali", "ALTRE")]

DEFAULT_SETTINGS: dict[str, object] = {
    "app_start": "2027-01-01",
    "default_receipt_account": "ILLIMITY",
    "hide_names": False,
    "horizon_months": 24,
    "advance_cap_bp": 5000,
    "forecast_advance_enabled": True,
    "min_transfer_cents": 0,
    "personal_target_monthly": 0,
    "typical_mix": {"THERAPSY": 4, "VALUTAZIONE": 1},
    "forfettario_threshold": 8500000,
    "forfettario_exit_threshold": 10000000,
    "enpap_installments": 1,
    "auto_backup_days": 1,
    "backup_keep": 10,
    "profile": {"piva_year": None, "regime": "forfettario", "rate_bp": 500, "ateco": None,
                "enpap_enrollment": None, "enpap_reduction": "nessuna", "rate_5_until": None},
    "confirmations": {"commission_base": False, "school_last_year": False, "expense_dates": False,
                      "enpap_mode": False, "coefficient": False},
}

REGULATORY = [
    # key, year, label, value, unit, source, status, verified
    ("forfettario_coefficiente", None, "Coefficiente di redditività (ATECO 86.90.30 psicologi)", "78", "%",
     "https://www.agenziaentrate.gov.it/ (Legge 190/2014, allegato 4)", "provvisorio", None),
    ("forfettario_aliquota_start", None, "Aliquota sostitutiva start-up (primi 5 anni)", "5", "%",
     "Legge 190/2014 art. 1 c. 65", "provvisorio", None),
    ("forfettario_aliquota", None, "Aliquota sostitutiva ordinaria", "15", "%", "Legge 190/2014 art. 1 c. 64",
     "provvisorio", None),
    ("forfettario_soglia", None, "Soglia ricavi per accesso/permanenza", "85000", "EUR",
     "Legge 190/2014 art. 1 c. 54 (mod. L. 197/2022)", "provvisorio", None),
    ("forfettario_uscita_immediata", None, "Soglia uscita immediata dal regime", "100000", "EUR",
     "Legge 190/2014 art. 1 c. 71", "provvisorio", None),
    ("acconti_percentuale", None, "Acconto imposta (metodo storico)", "100", "%",
     "https://www.agenziaentrate.gov.it/", "provvisorio", None),
    ("acconti_soglia_esenzione", None, "Acconto non dovuto fino a", "51,65", "EUR",
     "https://www.agenziaentrate.gov.it/", "provvisorio", None),
    ("acconti_soglia_unica", None, "Acconto in unica soluzione sotto", "257,52", "EUR",
     "https://www.agenziaentrate.gov.it/", "provvisorio", None),
    ("acconti_ripartizione", None, "Ripartizione primo/secondo acconto (soggetti ISA)", "50/50", "%",
     "https://infoprecompilata.agenziaentrate.gov.it/portale/web/guest/quadro-lm", "provvisorio", None),
    ("enpap_soggettivo", 2025, "Aliquota soggettivo minima redditi 2025", "10", "%",
     "https://www.enpap.it/riforma-previdenza-domande-risposte-nuovo-contributo-soggettivo/", "verificato", "2026-12-10"),
    ("enpap_soggettivo", 2026, "Aliquota soggettivo minima redditi 2026 (saldo 1/10/2027)", "11", "%",
     "https://www.enpap.it/riforma-previdenza-domande-risposte-nuovo-contributo-soggettivo/", "verificato", "2026-12-10"),
    ("enpap_soggettivo", 2027, "Aliquota soggettivo minima redditi 2027", "12", "%",
     "https://www.enpap.it/riforma-previdenza-domande-risposte-nuovo-contributo-soggettivo/", "verificato", "2026-12-10"),
    ("enpap_soggettivo", 2028, "Aliquota soggettivo minima redditi 2028", "13", "%",
     "https://www.enpap.it/riforma-previdenza-domande-risposte-nuovo-contributo-soggettivo/", "verificato", "2026-12-10"),
    ("enpap_soggettivo", 2029, "Aliquota soggettivo minima redditi 2029", "14", "%",
     "https://www.enpap.it/riforma-previdenza-domande-risposte-nuovo-contributo-soggettivo/", "verificato", "2026-12-10"),
    ("enpap_soggettivo", 2030, "Aliquota soggettivo minima redditi dal 2030", "15", "%",
     "https://www.enpap.it/riforma-previdenza-domande-risposte-nuovo-contributo-soggettivo/", "verificato", "2026-12-10"),
    ("enpap_integrativo", 2026, "Integrativo su fatture fino al 31/12/2026", "2", "%",
     "https://www.enpap.it/riforma-previdenza-domande-risposte-contributo-integrativo/", "verificato", "2026-12-10"),
    ("enpap_integrativo", 2027, "Integrativo dal 1/1/2027 (anche su incassi 2027 di fatture 2026)", "4", "%",
     "https://www.enpap.it/riforma-previdenza-domande-risposte-contributo-integrativo/", "verificato", "2026-12-10"),
    ("enpap_min_soggettivo", None, "Soggettivo minimo ordinario", "856", "EUR",
     "https://www.enpap.it/come-fare-per/versare-i-contributi/ (ultimo valore pre-riforma)", "provvisorio", None),
    ("enpap_min_soggettivo_neo", None, "Soggettivo minimo neoiscritti (<=3 anni)", "286", "EUR",
     "https://www.enpap.it/come-fare-per/versare-i-contributi/", "provvisorio", None),
    ("enpap_min_soggettivo_50", None, "Soggettivo minimo ridotto 50%", "428", "EUR",
     "https://www.enpap.it/come-fare-per/versare-i-contributi/", "provvisorio", None),
    ("enpap_min_soggettivo_basso", None, "Soggettivo minimo reddito sotto soglia", "172", "EUR",
     "https://www.enpap.it/come-fare-per/versare-i-contributi/", "provvisorio", None),
    ("enpap_min_integrativo", None, "Integrativo minimo", "66", "EUR",
     "https://www.enpap.it/come-fare-per/versare-i-contributi/", "provvisorio", None),
    ("enpap_maternita", 2025, "Contributo di maternità 2025", "130", "EUR",
     "https://www.enpap.it/come-fare-per/versare-i-contributi/", "provvisorio", None),
    ("enpap_acconto_pct", None, "Acconto ENPAP (storico) su soggettivo e integrativo anno precedente", "70", "%",
     "https://www.enpap.it/come-fare-per/versare-i-contributi/", "provvisorio", None),
    ("enpap_scadenze", None, "Scadenze ENPAP: acconto 1/3, saldo e comunicazione 1/10", "1/3 - 1/10", "data",
     "https://www.enpap.it/come-fare-per/versare-i-contributi/", "provvisorio", None),
]


def get_setting(db: Session, key: str, default=None):
    row = db.get(AppSetting, key)
    if row is None:
        return DEFAULT_SETTINGS.get(key, default)
    return row.value


def set_setting(db: Session, key: str, value) -> None:
    row = db.get(AppSetting, key)
    if row is None:
        db.add(AppSetting(key=key, value=value))
    else:
        row.value = value
    db.flush()


def app_start(db: Session) -> date:
    return date.fromisoformat(get_setting(db, "app_start"))


def seed(db: Session) -> None:
    """Crea la configurazione iniziale se assente. Non sovrascrive mai dati esistenti."""
    if db.scalar(select(BankAccount).limit(1)) is not None:
        return
    codes: dict[str, BankAccount] = {}
    for code, name, kind, sort, parent, recv in ACCOUNTS:
        a = BankAccount(code=code, name=name, kind=kind, sort=sort, can_receive=recv,
                        parent_id=codes[parent].id if parent else None)
        db.add(a)
        db.flush()
        codes[code] = a
    envs: dict[str, SavingsContainer] = {}
    for code, name, kind, accepted, cash, accrual, active, sort, icon in ENVELOPES:
        e = SavingsContainer(code=code, name=name, kind=kind, accepted_accounts=accepted, cash_for_payments=cash,
                             accrual=accrual, active=active, sort=sort, icon=icon)
        db.add(e)
        db.flush()
        envs[code] = e
    studios = {}
    for s in STUDIOS:
        st = Studio(name=s)
        db.add(st)
        db.flush()
        studios[s] = st
    db.add_all([
        ServiceType(code="STUDIO", name="Paziente in studio", rate=6000, billing_mode="individual",
                    collection_days=7, enpap_mode="included", default_account_id=codes["ILLIMITY"].id, sort=10),
        ServiceType(code="VALUTAZIONE", name="Valutazione neurodiagnostica", rate=18000, billing_mode="individual",
                    collection_days=7, commission_bp=3000, commission_base="total", commission_method="contanti",
                    commission_due_days=21, enpap_mode="included", default_account_id=codes["ILLIMITY"].id, sort=20),
        ServiceType(code="THERAPSY", name="Therapsy", rate=5000, billing_mode="monthly", client_name="Therapsy",
                    collection_days=7, invoice_day=5, enpap_mode="included",
                    default_account_id=codes["ILLIMITY"].id, sort=30),
    ])
    cats = {}
    for name, env in CATEGORIES:
        c = ExpenseCategory(name=name, envelope_id=envs[env].id)
        db.add(c)
        db.flush()
        cats[env] = c
    start = date(2027, 1, 1)

    def rec(name, env, freq, amount, months=None, studio=None, end=None, prio=5, day=None, month=None,
            account="SELLA"):
        db.add(RecurringExpense(name=name, category_id=cats[env].id, envelope_id=envs[env].id,
                                account_id=codes[account].id, studio_id=studios[studio].id if studio else None,
                                frequency=freq, months=months or [], day=day, month=month, amount=amount,
                                start_date=start, end_date=end, priority=prio, date_confirmed=day is not None))
    rec("Scuola di psicoterapia", "SCUOLA", "months", 87500, months=[3, 6, 9, 12], end=date(2027, 12, 31), prio=2)
    rec("Studio Luce Ostia", "STUDI", "monthly", 10000, studio="Luce Ostia", prio=3, day=5, account="CONTANTI")
    rec("Studio Integra Ostia", "STUDI", "monthly", 8000, studio="Integra Ostia", prio=3, day=5, account="CONTANTI")
    rec("Studio Luce Roma", "STUDI", "monthly", 18000, studio="Luce Roma", prio=3, day=5, account="CONTANTI")
    rec("MioDottore", "MIODOTTORE", "monthly", 28000, prio=4)
    rec("Assicurazione auto", "ASSICURAZIONE", "annual", 35000, prio=4)
    rec("Bollo auto", "BOLLO_AUTO", "annual", 15000, prio=4)
    rec("Fiscozen", "ALTRE", "annual", 50000, prio=4, month=12)
    db.add(DistributionRuleRow(valid_from=date(2000, 1, 1), casa_bp=2500, risparmi_bp=2000, libero_bp=5500))
    for y in range(2025, 2031):
        db.add(TaxYear(year=y))
        p = default_params(y)
        db.add(PensionYear(year=y, sogg_rate_bp=p.sogg_rate_bp, integr_rate_bp=p.integr_rate_bp))
    for key, year, label, value, unit, source, status, verified in REGULATORY:
        db.add(RegulatoryParameter(key=key, year=year, label=label, value=value, unit=unit, source=source,
                                   status=status, last_verified=date.fromisoformat(verified) if verified else None))
    db.add_all([ForecastScenarioRow(key="prudenziale", name="Prudenziale",
                                    params={"volume_bp": 8500, "extra_delay_days": 14, "receivables_bp": 9000}),
                ForecastScenarioRow(key="base", name="Base", params={}),
                ForecastScenarioRow(key="ottimistico", name="Ottimistico", params={"volume_bp": 11000})])
    for k, v in DEFAULT_SETTINGS.items():
        db.add(AppSetting(key=k, value=v))
    db.flush()


def ensure_year_rows(db: Session, year: int) -> None:
    """Crea le righe annuali fiscali/previdenziali mancanti (orizzonte pluriennale)."""
    if db.get(TaxYear, year) is None:
        prev = db.get(TaxYear, year - 1)
        db.add(TaxYear(year=year, coefficient_bp=prev.coefficient_bp if prev else 7800,
                       rate_bp=prev.rate_bp if prev else 500))
    if db.get(PensionYear, year) is None:
        p = default_params(year)
        prev = db.get(PensionYear, year - 1)
        row = PensionYear(year=year, sogg_rate_bp=p.sogg_rate_bp, integr_rate_bp=p.integr_rate_bp)
        if prev is not None:
            for f in ("min_sogg", "min_sogg_new", "min_sogg_half", "min_sogg_low", "min_integr", "maternita",
                      "acconto_pct_bp"):
                setattr(row, f, getattr(prev, f))
        db.add(row)
    db.flush()
