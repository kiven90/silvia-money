# CLAUDE.md — Silvia Money

App web personale (PWA) per la gestione finanziaria di una psicologa in regime forfettario.
Lingua dell'interfaccia: italiano. Valuta EUR, fuso Europe/Rome, settimana contabile lunedì–domenica.

## Regole non negoziabili

- **Importi sempre in centesimi interi** (`int`), percentuali in basis point (`bp`, 10000 = 100%).
  Mai `float` nei calcoli. Arrotondamento half-up con `engine.money.div_round`; ripartizioni con
  `split_by_bp` (l'ultima quota prende il resto, la somma torna sempre).
- **Mai dati clinici**: niente diagnosi, note, anamnesi. Nei pazienti solo nome/alias, tariffa, studio, frequenza.
- **Dati sintetici** in sviluppo e test ("Paziente Alfa"...). Mai dati reali nel repository.
- Nessun servizio esterno: niente analytics, AI, CDN, tracking. La CSP lo impone (`default-src 'self'`).
- Nei log mai nomi dei pazienti. I messaggi dell'assistente in Home non contengono nomi.
- L'app **non esegue bonifici** e non conosce credenziali bancarie: propone movimenti, l'utente preme "Fatto".
- Parametri che cambiano la disponibilità personale non si aggiornano da soli: serve conferma dell'utente.
- Non dichiarare la conformità GDPR: c'è una checklist in `docs/SECURITY.md`, non una certificazione.

## Struttura

```
backend/silvia/engine/     funzioni pure, deterministiche, testate (money, dates, pricing, tax, pension,
                           allocation, transfers, forecast, reconciliation, status)
backend/silvia/services/   logica applicativa su DB (ledger, sessions, obligations, payments, closure, fiscal,
                           reports, onboarding, backup, catalog)
backend/silvia/api/        FastAPI (routes.py): /api/auth/* pubblico, il resto richiede sessione + CSRF
backend/alembic/           migrazioni (applicate all'avvio)
frontend/src/              React + TS + Tailwind; pages/ = 5 sezioni + chiusura + onboarding
frontend/src/local/         port TypeScript del backend per la versione artifact (stesse rotte /api)
tests/parity/              confronto automatico Python <-> TypeScript (run.sh)
e2e/                       verifiche Playwright con dati sintetici
docs/                      specifica, motore, fisco/ENPAP, design, modello dati, test, sicurezza, deployment
```

## Modello contabile (in breve)

Libro giornale a partita doppia su due dimensioni: ogni riga è (conto × salvadanaio × importo) e ogni
transazione somma a zero. Conti esterni (`EXT_*`) rappresentano clienti, fornitori, fisco, ENPAP, ecc.
Le transazioni sono immutabili: si correggono con storni. Chiavi di idempotenza su incassi, pagamenti,
chiusure e trasferimenti. Vedi `docs/FINANCIAL_ENGINE.md`.

## Comandi

```bash
# backend
cd backend && pip install -r requirements-dev.txt
python -m pytest -q                         # 57 test (motore, flussi, API)
SILVIA_DATA_DIR=./data uvicorn silvia.main:app --reload
# frontend
cd frontend && npm install && npm run dev   # proxy /api -> 127.0.0.1:8000
npm run build                               # tsc + vite build -> frontend/dist (servito dal backend)
# nuova migrazione dopo modifiche a models.py
cd backend && python -m alembic revision --autogenerate -m "descrizione"
```

Data simulata per test/demo: `SILVIA_TODAY=2027-01-10`.

## Convenzioni

- Testi utente in italiano corretto con accenti (è, già, più), tono semplice, niente gergo contabile.
- Ogni nuova regola finanziaria: prima funzione pura in `engine/` con test, poi servizio, poi UI;
  replicarla in `frontend/src/local` e verificare con `tests/parity/run.sh`.
- Target touch ≥ 44 px, nessun overflow orizzontale a 375 px, contrasto WCAG AA, dark mode.
- Su Chrome recente `window.scrollTo` restituisce una Promise: negli `useEffect` usare sempre il corpo con graffe.
