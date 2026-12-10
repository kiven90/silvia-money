# Modello dati

SQLite (WAL, foreign keys, `synchronous=FULL`), SQLAlchemy 2, migrazioni Alembic in `backend/alembic`.
Definizioni complete: `backend/silvia/models.py`. Importi in centesimi (`INTEGER`), percentuali in bp.

| Area | Tabelle |
|---|---|
| Accesso | `users`, `auth_sessions`, `audit_events` |
| Configurazione | `app_settings`, `regulatory_parameters` (valore, fonte, data verifica), `distribution_rules` (somma = 10000), `forecast_scenarios` |
| Conti e salvadanai | `bank_accounts` (reali ed esterni `EXT_*`), `savings_containers` |
| Libro giornale | `ledger_transactions` (tipo, data, chiave di idempotenza, storno), `ledger_lines` (conto × salvadanaio × importo) |
| Attività | `studios`, `service_types` (tariffa, integrativo compreso/aggiunto, commissione e base, giorni d'incasso), `patients` (nome, alias, tariffa, studio, frequenza; **nessun dato clinico**), `service_sessions` |
| Fatture e incassi | `invoices`, `invoice_lines`, `receipts`, `receipt_allocations` (quota compenso/integrativo/commissione per seduta) |
| Spese | `expense_categories`, `recurring_expenses`, `recurring_expense_versions` (modifiche non retroattive), `expense_obligations` (`source_key` univoca, stimato/confermato, componenti), `expense_payments`, `expense_payment_items` |
| Settimana | `weekly_closures` (stato, versione, riepilogo), `container_allocations`, `bank_transfers` (proposto/fatto/parziale/annullato) |
| Fisco | `tax_years` (reddito, dichiarato, acconti versati, stato), `tax_payments`, `pension_years`, `pension_payments` |
| Verifiche | `reconciliations` (saldo banca vs app, differenze, rettifiche) |

Regole:
- le righe del libro non si modificano né si cancellano: si storna;
- ogni obbligazione generata ha una `source_key` stabile (`exp:{id}:{YYYY-MM}`, `tax:{data}`,
  `enpap:acconto:{anno}`, `comm:session:{uid}`), quindi la rigenerazione non duplica;
- l'anonimizzazione di un paziente sostituisce il nome e conserva solo gli importi.
