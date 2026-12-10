"""Modello dati (SQLAlchemy 2). Importi in centesimi interi, percentuali in bp.

Il registro monetario (LedgerTransaction/LedgerLine) e' a partita doppia e
immutabile: ogni transazione somma a zero; le correzioni avvengono tramite
transazioni di storno (reversal_of) e mai tramite modifica o cancellazione.
Ogni riga ha due dimensioni: conto fisico (account) e salvadanaio (envelope).
"""
from __future__ import annotations

from datetime import date, datetime

from sqlalchemy import (JSON, Boolean, CheckConstraint, Date, DateTime, ForeignKey, Integer, String, Text,
                        UniqueConstraint, func)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    pass


class TimestampMixin:
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())


# --- utenti e sicurezza -----------------------------------------------------

class User(Base, TimestampMixin):
    __tablename__ = "users"
    id: Mapped[int] = mapped_column(primary_key=True)
    username: Mapped[str] = mapped_column(String(80), unique=True)
    password_hash: Mapped[str] = mapped_column(String(255))
    failed_attempts: Mapped[int] = mapped_column(Integer, default=0)
    locked_until: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class AuthSession(Base, TimestampMixin):
    __tablename__ = "auth_sessions"
    id: Mapped[int] = mapped_column(primary_key=True)
    token_hash: Mapped[str] = mapped_column(String(128), unique=True)
    csrf_token: Mapped[str] = mapped_column(String(128))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    last_seen: Mapped[datetime] = mapped_column(DateTime)


class AuditEvent(Base):
    __tablename__ = "audit_events"
    id: Mapped[int] = mapped_column(primary_key=True)
    ts: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    user_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    action: Mapped[str] = mapped_column(String(80))
    entity: Mapped[str] = mapped_column(String(60))
    entity_id: Mapped[str | None] = mapped_column(String(60), nullable=True)
    details: Mapped[dict] = mapped_column(JSON, default=dict)  # mai nominativi dei pazienti


class AppSetting(Base):
    __tablename__ = "app_settings"
    key: Mapped[str] = mapped_column(String(80), primary_key=True)
    value: Mapped[dict | list | str | int | None] = mapped_column(JSON, nullable=True)


# --- conti e salvadanai -----------------------------------------------------

class BankAccount(Base):
    __tablename__ = "bank_accounts"
    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(40), unique=True)
    name: Mapped[str] = mapped_column(String(80))
    kind: Mapped[str] = mapped_column(String(20))  # bank | savings | cash | family | external
    parent_id: Mapped[int | None] = mapped_column(ForeignKey("bank_accounts.id"), nullable=True)
    included_in_parent: Mapped[bool] = mapped_column(Boolean, default=False)
    can_receive: Mapped[bool] = mapped_column(Boolean, default=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    sort: Mapped[int] = mapped_column(Integer, default=50)
    note: Mapped[str | None] = mapped_column(String(200), nullable=True)


class SavingsContainer(Base):
    """Salvadanaio virtuale (envelope)."""
    __tablename__ = "savings_containers"
    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(40), unique=True)
    name: Mapped[str] = mapped_column(String(80))
    kind: Mapped[str] = mapped_column(String(20))  # professional | personal | system
    accepted_accounts: Mapped[list] = mapped_column(JSON, default=list)  # codici conto in ordine di preferenza
    cash_for_payments: Mapped[bool] = mapped_column(Boolean, default=False)
    accrual: Mapped[str | None] = mapped_column(String(20), nullable=True)  # tax | pension
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    sort: Mapped[int] = mapped_column(Integer, default=50)
    icon: Mapped[str | None] = mapped_column(String(40), nullable=True)


class LedgerTransaction(Base):
    __tablename__ = "ledger_transactions"
    id: Mapped[int] = mapped_column(primary_key=True)
    date: Mapped[date] = mapped_column(Date, index=True)
    kind: Mapped[str] = mapped_column(String(30), index=True)
    description: Mapped[str] = mapped_column(String(200))
    ref_type: Mapped[str | None] = mapped_column(String(40), nullable=True)
    ref_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    closure_id: Mapped[int | None] = mapped_column(ForeignKey("weekly_closures.id"), nullable=True)
    reversal_of: Mapped[int | None] = mapped_column(ForeignKey("ledger_transactions.id"), nullable=True)
    reversed_by: Mapped[int | None] = mapped_column(Integer, nullable=True)
    idempotency_key: Mapped[str | None] = mapped_column(String(120), unique=True, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, server_default=func.now())
    lines: Mapped[list["LedgerLine"]] = relationship(back_populates="tx", cascade="all, delete-orphan")


class LedgerLine(Base):
    __tablename__ = "ledger_lines"
    id: Mapped[int] = mapped_column(primary_key=True)
    tx_id: Mapped[int] = mapped_column(ForeignKey("ledger_transactions.id"), index=True)
    account_id: Mapped[int] = mapped_column(ForeignKey("bank_accounts.id"), index=True)
    envelope_id: Mapped[int | None] = mapped_column(ForeignKey("savings_containers.id"), nullable=True, index=True)
    amount: Mapped[int] = mapped_column(Integer)
    tx: Mapped[LedgerTransaction] = relationship(back_populates="lines")


# --- anagrafiche ------------------------------------------------------------

class Studio(Base):
    __tablename__ = "studios"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(80), unique=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)


class ServiceType(Base):
    __tablename__ = "service_types"
    id: Mapped[int] = mapped_column(primary_key=True)
    code: Mapped[str] = mapped_column(String(40), unique=True)
    name: Mapped[str] = mapped_column(String(80))
    rate: Mapped[int] = mapped_column(Integer)
    billing_mode: Mapped[str] = mapped_column(String(20), default="individual")  # individual | monthly
    client_name: Mapped[str | None] = mapped_column(String(80), nullable=True)  # committente (es. Therapsy)
    collection_days: Mapped[int] = mapped_column(Integer, default=7)
    invoice_day: Mapped[int] = mapped_column(Integer, default=5)
    commission_bp: Mapped[int] = mapped_column(Integer, default=0)
    commission_base: Mapped[str] = mapped_column(String(20), default="total")
    commission_method: Mapped[str] = mapped_column(String(20), default="contanti")
    commission_due_days: Mapped[int] = mapped_column(Integer, default=21)
    enpap_mode: Mapped[str] = mapped_column(String(20), default="included")
    bollo: Mapped[int] = mapped_column(Integer, default=0)
    default_account_id: Mapped[int | None] = mapped_column(ForeignKey("bank_accounts.id"), nullable=True)
    studio_id: Mapped[int | None] = mapped_column(ForeignKey("studios.id"), nullable=True)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    sort: Mapped[int] = mapped_column(Integer, default=50)


class Patient(Base, TimestampMixin):
    """Anagrafica minima: nessun dato clinico per scelta progettuale."""
    __tablename__ = "patients"
    id: Mapped[int] = mapped_column(primary_key=True)
    display_name: Mapped[str] = mapped_column(String(120))
    alias: Mapped[str | None] = mapped_column(String(40), nullable=True)
    service_type_id: Mapped[int] = mapped_column(ForeignKey("service_types.id"))
    custom_rate: Mapped[int | None] = mapped_column(Integer, nullable=True)
    studio_id: Mapped[int | None] = mapped_column(ForeignKey("studios.id"), nullable=True)
    payment_account_id: Mapped[int | None] = mapped_column(ForeignKey("bank_accounts.id"), nullable=True)
    enpap_mode: Mapped[str | None] = mapped_column(String(20), nullable=True)
    frequency: Mapped[str] = mapped_column(String(20), default="settimanale")
    usual_weekday: Mapped[int | None] = mapped_column(Integer, nullable=True)
    archived: Mapped[bool] = mapped_column(Boolean, default=False)
    anonymized: Mapped[bool] = mapped_column(Boolean, default=False)
    service_type: Mapped[ServiceType] = relationship()


class Invoice(Base, TimestampMixin):
    __tablename__ = "invoices"
    id: Mapped[int] = mapped_column(primary_key=True)
    number: Mapped[str | None] = mapped_column(String(40), nullable=True)
    date: Mapped[date] = mapped_column(Date)
    client: Mapped[str] = mapped_column(String(120))  # "paziente" o nome committente
    period_month: Mapped[str | None] = mapped_column(String(7), nullable=True)  # YYYY-MM per fatture mensili
    service_type_id: Mapped[int | None] = mapped_column(ForeignKey("service_types.id"), nullable=True)
    integr_bp: Mapped[int] = mapped_column(Integer)
    professional: Mapped[int] = mapped_column(Integer, default=0)
    integrativo: Mapped[int] = mapped_column(Integer, default=0)
    bollo: Mapped[int] = mapped_column(Integer, default=0)
    total: Mapped[int] = mapped_column(Integer, default=0)
    expected_collection: Mapped[date | None] = mapped_column(Date, nullable=True)
    cancelled: Mapped[bool] = mapped_column(Boolean, default=False)
    lines: Mapped[list["InvoiceLine"]] = relationship(back_populates="invoice")


class ServiceSession(Base, TimestampMixin):
    __tablename__ = "service_sessions"
    __table_args__ = (CheckConstraint("total >= 0"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    uid: Mapped[str] = mapped_column(String(40), unique=True)
    patient_id: Mapped[int | None] = mapped_column(ForeignKey("patients.id"), nullable=True)
    client_label: Mapped[str | None] = mapped_column(String(120), nullable=True)
    date: Mapped[date] = mapped_column(Date, index=True)
    service_type_id: Mapped[int] = mapped_column(ForeignKey("service_types.id"))
    studio_id: Mapped[int | None] = mapped_column(ForeignKey("studios.id"), nullable=True)
    rate: Mapped[int] = mapped_column(Integer)
    enpap_mode: Mapped[str] = mapped_column(String(20))
    integr_bp: Mapped[int] = mapped_column(Integer)
    professional: Mapped[int] = mapped_column(Integer)
    integrativo: Mapped[int] = mapped_column(Integer)
    bollo: Mapped[int] = mapped_column(Integer, default=0)
    total: Mapped[int] = mapped_column(Integer)
    monthly_billing: Mapped[bool] = mapped_column(Boolean, default=False)
    expected_invoice_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    expected_collection: Mapped[date | None] = mapped_column(Date, nullable=True)
    default_account_id: Mapped[int | None] = mapped_column(ForeignKey("bank_accounts.id"), nullable=True)
    commission_bp: Mapped[int] = mapped_column(Integer, default=0)
    commission_base: Mapped[str] = mapped_column(String(20), default="total")
    commission_due_days: Mapped[int] = mapped_column(Integer, default=21)
    collected: Mapped[int] = mapped_column(Integer, default=0)  # cache derivata dalle ReceiptAllocation
    cancelled: Mapped[bool] = mapped_column(Boolean, default=False)
    cancel_reason: Mapped[str | None] = mapped_column(String(200), nullable=True)
    note: Mapped[str | None] = mapped_column(String(200), nullable=True)
    patient: Mapped[Patient | None] = relationship()
    service_type: Mapped[ServiceType] = relationship()
    invoice_line: Mapped["InvoiceLine | None"] = relationship(back_populates="session", uselist=False)


class InvoiceLine(Base):
    __tablename__ = "invoice_lines"
    id: Mapped[int] = mapped_column(primary_key=True)
    invoice_id: Mapped[int] = mapped_column(ForeignKey("invoices.id"))
    session_id: Mapped[int] = mapped_column(ForeignKey("service_sessions.id"), unique=True)
    amount: Mapped[int] = mapped_column(Integer)
    invoice: Mapped[Invoice] = relationship(back_populates="lines")
    session: Mapped[ServiceSession] = relationship(back_populates="invoice_line")


class Receipt(Base, TimestampMixin):
    __tablename__ = "receipts"
    id: Mapped[int] = mapped_column(primary_key=True)
    date: Mapped[date] = mapped_column(Date, index=True)
    amount: Mapped[int] = mapped_column(Integer)  # negativo per rimborsi
    account_id: Mapped[int] = mapped_column(ForeignKey("bank_accounts.id"))
    kind: Mapped[str] = mapped_column(String(20), default="incasso")  # incasso | rimborso
    note: Mapped[str | None] = mapped_column(String(200), nullable=True)
    voided: Mapped[bool] = mapped_column(Boolean, default=False)
    void_reason: Mapped[str | None] = mapped_column(String(200), nullable=True)
    ledger_tx_id: Mapped[int | None] = mapped_column(ForeignKey("ledger_transactions.id"), nullable=True)
    idempotency_key: Mapped[str | None] = mapped_column(String(120), unique=True, nullable=True)
    allocations: Mapped[list["ReceiptAllocation"]] = relationship(back_populates="receipt")


class ReceiptAllocation(Base):
    __tablename__ = "receipt_allocations"
    id: Mapped[int] = mapped_column(primary_key=True)
    receipt_id: Mapped[int] = mapped_column(ForeignKey("receipts.id"), index=True)
    session_id: Mapped[int] = mapped_column(ForeignKey("service_sessions.id"), index=True)
    amount: Mapped[int] = mapped_column(Integer)
    professional: Mapped[int] = mapped_column(Integer)
    integrativo: Mapped[int] = mapped_column(Integer)
    bollo: Mapped[int] = mapped_column(Integer)
    integr_due: Mapped[int] = mapped_column(Integer)  # integrativo dovuto a ENPAP (aliquota anno incasso)
    commission: Mapped[int] = mapped_column(Integer, default=0)  # commissione maturata con questo incasso
    receipt: Mapped[Receipt] = relationship(back_populates="allocations")
    session: Mapped[ServiceSession] = relationship()


# --- spese e obbligazioni ---------------------------------------------------

class ExpenseCategory(Base):
    __tablename__ = "expense_categories"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(80), unique=True)
    envelope_id: Mapped[int] = mapped_column(ForeignKey("savings_containers.id"))


class RecurringExpense(Base, TimestampMixin):
    __tablename__ = "recurring_expenses"
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(80))
    category_id: Mapped[int] = mapped_column(ForeignKey("expense_categories.id"))
    envelope_id: Mapped[int] = mapped_column(ForeignKey("savings_containers.id"))
    account_id: Mapped[int | None] = mapped_column(ForeignKey("bank_accounts.id"), nullable=True)
    studio_id: Mapped[int | None] = mapped_column(ForeignKey("studios.id"), nullable=True)
    frequency: Mapped[str] = mapped_column(String(20))  # monthly | months | annual | once
    months: Mapped[list] = mapped_column(JSON, default=list)  # per "months": es. [3,6,9,12]
    day: Mapped[int | None] = mapped_column(Integer, nullable=True)  # None = data da confermare
    month: Mapped[int | None] = mapped_column(Integer, nullable=True)  # per annual
    amount: Mapped[int] = mapped_column(Integer)
    start_date: Mapped[date] = mapped_column(Date)
    end_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    suspended_from: Mapped[date | None] = mapped_column(Date, nullable=True)
    suspended_to: Mapped[date | None] = mapped_column(Date, nullable=True)
    priority: Mapped[int] = mapped_column(Integer, default=5)
    date_confirmed: Mapped[bool] = mapped_column(Boolean, default=False)
    active: Mapped[bool] = mapped_column(Boolean, default=True)
    versions: Mapped[list["RecurringExpenseVersion"]] = relationship(
        order_by="RecurringExpenseVersion.valid_from", cascade="all, delete-orphan")


class RecurringExpenseVersion(Base):
    """Variazioni d'importo con decorrenza: nessuna modifica retroattiva."""
    __tablename__ = "recurring_expense_versions"
    id: Mapped[int] = mapped_column(primary_key=True)
    expense_id: Mapped[int] = mapped_column(ForeignKey("recurring_expenses.id"))
    valid_from: Mapped[date] = mapped_column(Date)
    amount: Mapped[int] = mapped_column(Integer)


class ExpenseObligation(Base, TimestampMixin):
    __tablename__ = "expense_obligations"
    id: Mapped[int] = mapped_column(primary_key=True)
    source_key: Mapped[str] = mapped_column(String(120), unique=True)  # generazione idempotente
    kind: Mapped[str] = mapped_column(String(20))  # spesa | tasse | enpap | commissione
    name: Mapped[str] = mapped_column(String(120))
    envelope_id: Mapped[int] = mapped_column(ForeignKey("savings_containers.id"))
    recurring_id: Mapped[int | None] = mapped_column(ForeignKey("recurring_expenses.id"), nullable=True)
    session_id: Mapped[int | None] = mapped_column(ForeignKey("service_sessions.id"), nullable=True)
    due_date: Mapped[date] = mapped_column(Date, index=True)
    funding_start: Mapped[date] = mapped_column(Date)
    estimated_amount: Mapped[int] = mapped_column(Integer)
    confirmed_amount: Mapped[int | None] = mapped_column(Integer, nullable=True)
    components: Mapped[dict] = mapped_column(JSON, default=dict)
    reliability: Mapped[str] = mapped_column(String(20), default="stimato")
    priority: Mapped[int] = mapped_column(Integer, default=5)
    payment_account_id: Mapped[int | None] = mapped_column(ForeignKey("bank_accounts.id"), nullable=True)
    date_confirmed: Mapped[bool] = mapped_column(Boolean, default=True)
    cancelled: Mapped[bool] = mapped_column(Boolean, default=False)
    note: Mapped[str | None] = mapped_column(String(200), nullable=True)

    @property
    def amount(self) -> int:
        return self.confirmed_amount if self.confirmed_amount is not None else self.estimated_amount


class ExpensePayment(Base, TimestampMixin):
    __tablename__ = "expense_payments"
    id: Mapped[int] = mapped_column(primary_key=True)
    date: Mapped[date] = mapped_column(Date, index=True)
    amount: Mapped[int] = mapped_column(Integer)
    account_id: Mapped[int] = mapped_column(ForeignKey("bank_accounts.id"))
    description: Mapped[str] = mapped_column(String(200))
    document_ref: Mapped[str | None] = mapped_column(String(120), nullable=True)
    kind: Mapped[str] = mapped_column(String(20), default="spesa")  # spesa | personale | straordinaria
    voided: Mapped[bool] = mapped_column(Boolean, default=False)
    ledger_tx_id: Mapped[int | None] = mapped_column(ForeignKey("ledger_transactions.id"), nullable=True)
    idempotency_key: Mapped[str | None] = mapped_column(String(120), unique=True, nullable=True)
    items: Mapped[list["ExpensePaymentItem"]] = relationship(back_populates="payment")


class ExpensePaymentItem(Base):
    """Dettaglio di un pagamento cumulativo (es. piu' commissioni al centro)."""
    __tablename__ = "expense_payment_items"
    id: Mapped[int] = mapped_column(primary_key=True)
    payment_id: Mapped[int] = mapped_column(ForeignKey("expense_payments.id"), index=True)
    obligation_id: Mapped[int] = mapped_column(ForeignKey("expense_obligations.id"), index=True)
    amount: Mapped[int] = mapped_column(Integer)
    payment: Mapped[ExpensePayment] = relationship(back_populates="items")
    obligation: Mapped[ExpenseObligation] = relationship()


# --- distribuzione, trasferimenti, chiusure ---------------------------------

class DistributionRuleRow(Base, TimestampMixin):
    __tablename__ = "distribution_rules"
    __table_args__ = (CheckConstraint("casa_bp + risparmi_bp + libero_bp = 10000"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    valid_from: Mapped[date] = mapped_column(Date, unique=True)
    casa_bp: Mapped[int] = mapped_column(Integer)
    risparmi_bp: Mapped[int] = mapped_column(Integer)
    libero_bp: Mapped[int] = mapped_column(Integer)


class WeeklyClosure(Base, TimestampMixin):
    __tablename__ = "weekly_closures"
    id: Mapped[int] = mapped_column(primary_key=True)
    week_start: Mapped[date] = mapped_column(Date, unique=True)
    week_end: Mapped[date] = mapped_column(Date)
    status: Mapped[str] = mapped_column(String(20), default="aperta")  # aperta | chiusa | riaperta
    version: Mapped[int] = mapped_column(Integer, default=0)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    allocation_tx_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    summary: Mapped[dict] = mapped_column(JSON, default=dict)
    personal_spending_done: Mapped[bool] = mapped_column(Boolean, default=False)


class ContainerAllocation(Base):
    __tablename__ = "container_allocations"
    id: Mapped[int] = mapped_column(primary_key=True)
    closure_id: Mapped[int] = mapped_column(ForeignKey("weekly_closures.id"), index=True)
    version: Mapped[int] = mapped_column(Integer)
    envelope_id: Mapped[int] = mapped_column(ForeignKey("savings_containers.id"))
    obligation_id: Mapped[int | None] = mapped_column(ForeignKey("expense_obligations.id"), nullable=True)
    priority: Mapped[int] = mapped_column(Integer)
    required: Mapped[int] = mapped_column(Integer)
    allocated: Mapped[int] = mapped_column(Integer)
    label: Mapped[str] = mapped_column(String(160))
    active: Mapped[bool] = mapped_column(Boolean, default=True)


class BankTransfer(Base, TimestampMixin):
    __tablename__ = "bank_transfers"
    id: Mapped[int] = mapped_column(primary_key=True)
    date: Mapped[date] = mapped_column(Date)
    from_account_id: Mapped[int] = mapped_column(ForeignKey("bank_accounts.id"))
    to_account_id: Mapped[int] = mapped_column(ForeignKey("bank_accounts.id"))
    amount: Mapped[int] = mapped_column(Integer)
    planned_amount: Mapped[int | None] = mapped_column(Integer, nullable=True)
    breakdown: Mapped[dict] = mapped_column(JSON, default=dict)
    reason: Mapped[str] = mapped_column(String(300))
    causale: Mapped[str | None] = mapped_column(String(140), nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="effettuato")  # effettuato|riconciliato|annullato
    closure_id: Mapped[int | None] = mapped_column(ForeignKey("weekly_closures.id"), nullable=True)
    ledger_tx_id: Mapped[int | None] = mapped_column(ForeignKey("ledger_transactions.id"), nullable=True)
    idempotency_key: Mapped[str | None] = mapped_column(String(120), unique=True, nullable=True)


# --- fisco e previdenza -----------------------------------------------------

class TaxYear(Base):
    __tablename__ = "tax_years"
    year: Mapped[int] = mapped_column(Integer, primary_key=True)
    regime: Mapped[str] = mapped_column(String(30), default="forfettario")
    coefficient_bp: Mapped[int] = mapped_column(Integer, default=7800)
    rate_bp: Mapped[int] = mapped_column(Integer, default=500)
    income_manual: Mapped[int | None] = mapped_column(Integer, nullable=True)  # anni pre-app
    deductible_manual: Mapped[int | None] = mapped_column(Integer, nullable=True)
    declared_tax: Mapped[int | None] = mapped_column(Integer, nullable=True)
    acconti_paid_manual: Mapped[int | None] = mapped_column(Integer, nullable=True)
    acconto_pct_bp: Mapped[int] = mapped_column(Integer, default=10000)
    exempt_threshold: Mapped[int] = mapped_column(Integer, default=5165)
    single_threshold: Mapped[int] = mapped_column(Integer, default=25752)
    first_split_bp: Mapped[int] = mapped_column(Integer, default=5000)
    saldo_due: Mapped[date | None] = mapped_column(Date, nullable=True)
    acc2_due: Mapped[date | None] = mapped_column(Date, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)


class TaxPayment(Base, TimestampMixin):
    __tablename__ = "tax_payments"
    id: Mapped[int] = mapped_column(primary_key=True)
    tax_year: Mapped[int] = mapped_column(Integer, index=True)
    kind: Mapped[str] = mapped_column(String(20))  # saldo | acconto1 | acconto2 | altro
    date: Mapped[date] = mapped_column(Date)
    amount: Mapped[int] = mapped_column(Integer)
    expense_payment_id: Mapped[int | None] = mapped_column(ForeignKey("expense_payments.id"), nullable=True)
    voided: Mapped[bool] = mapped_column(Boolean, default=False)


class PensionYear(Base):
    __tablename__ = "pension_years"
    year: Mapped[int] = mapped_column(Integer, primary_key=True)  # anno di produzione del reddito
    sogg_rate_bp: Mapped[int] = mapped_column(Integer)
    integr_rate_bp: Mapped[int] = mapped_column(Integer)
    min_sogg: Mapped[int] = mapped_column(Integer, default=85600)
    min_sogg_new: Mapped[int] = mapped_column(Integer, default=28600)
    min_sogg_half: Mapped[int] = mapped_column(Integer, default=42800)
    min_sogg_low: Mapped[int] = mapped_column(Integer, default=17200)
    min_integr: Mapped[int] = mapped_column(Integer, default=6600)
    maternita: Mapped[int] = mapped_column(Integer, default=13000)
    acconto_pct_bp: Mapped[int] = mapped_column(Integer, default=7000)
    reduction: Mapped[str] = mapped_column(String(20), default="nessuna")
    compensi_manual: Mapped[int | None] = mapped_column(Integer, nullable=True)
    official_base: Mapped[int | None] = mapped_column(Integer, nullable=True)
    official_volume: Mapped[int | None] = mapped_column(Integer, nullable=True)
    confirmed_sogg: Mapped[int | None] = mapped_column(Integer, nullable=True)
    confirmed_integr: Mapped[int | None] = mapped_column(Integer, nullable=True)
    acconto_official: Mapped[int | None] = mapped_column(Integer, nullable=True)
    acconto_paid_manual: Mapped[int | None] = mapped_column(Integer, nullable=True)
    saldo_paid_manual: Mapped[int | None] = mapped_column(Integer, nullable=True)
    deductible_paid_manual: Mapped[int | None] = mapped_column(Integer, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)


class PensionPayment(Base, TimestampMixin):
    __tablename__ = "pension_payments"
    id: Mapped[int] = mapped_column(primary_key=True)
    income_year: Mapped[int] = mapped_column(Integer, index=True)
    kind: Mapped[str] = mapped_column(String(20))  # acconto | saldo | rata
    date: Mapped[date] = mapped_column(Date)
    amount: Mapped[int] = mapped_column(Integer)
    deductible: Mapped[int] = mapped_column(Integer)  # quota soggettivo + maternita'
    expense_payment_id: Mapped[int | None] = mapped_column(ForeignKey("expense_payments.id"), nullable=True)
    voided: Mapped[bool] = mapped_column(Boolean, default=False)


class RegulatoryParameter(Base):
    __tablename__ = "regulatory_parameters"
    __table_args__ = (UniqueConstraint("key", "year"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    key: Mapped[str] = mapped_column(String(60))
    year: Mapped[int | None] = mapped_column(Integer, nullable=True)
    label: Mapped[str] = mapped_column(String(160))
    value: Mapped[str] = mapped_column(String(60))
    unit: Mapped[str] = mapped_column(String(20))
    source: Mapped[str] = mapped_column(String(300))
    last_verified: Mapped[date | None] = mapped_column(Date, nullable=True)
    status: Mapped[str] = mapped_column(String(20), default="provvisorio")  # provvisorio|verificato|confermato


class ForecastScenarioRow(Base):
    __tablename__ = "forecast_scenarios"
    id: Mapped[int] = mapped_column(primary_key=True)
    key: Mapped[str] = mapped_column(String(40), unique=True)
    name: Mapped[str] = mapped_column(String(80))
    params: Mapped[dict] = mapped_column(JSON, default=dict)


class Reconciliation(Base, TimestampMixin):
    __tablename__ = "reconciliations"
    id: Mapped[int] = mapped_column(primary_key=True)
    date: Mapped[date] = mapped_column(Date)
    declared: Mapped[dict] = mapped_column(JSON)
    theoretical: Mapped[dict] = mapped_column(JSON)
    resolved: Mapped[bool] = mapped_column(Boolean, default=False)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
