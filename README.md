# Silvia Money

App web personale (installabile su smartphone) per la gestione delle finanze di una psicologa in regime
forfettario: sedute, incassi, accantonamenti per tasse/ENPAP/spese, distribuzione del netto e bonifici
da fare, ogni settimana in pochi minuti.

- Backend: Python 3.13, FastAPI, SQLAlchemy 2, SQLite, Alembic
- Frontend: React 18, TypeScript, Tailwind, Vite, PWA
- Nessun servizio esterno, nessun costo ricorrente

## Avvio rapido

```bash
mkdir -p data
cp .env.example .env     # imposta SILVIA_BACKUP_PASSPHRASE
docker compose up -d --build
```

Apri http://127.0.0.1:8000. Il codice di attivazione del primo accesso è nei log
(`docker compose logs silvia`) e in `data/SETUP_CODE.txt`.

Smartphone, backup e aggiornamenti: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

## Sviluppo

```bash
cd backend && pip install -r requirements-dev.txt && python -m pytest -q
SILVIA_DATA_DIR=./data SILVIA_TODAY=2027-01-10 uvicorn silvia.main:app --reload
cd frontend && npm install && npm run dev
```

## Documentazione

[Prodotto](docs/PRODUCT_SPEC.md) · [Motore finanziario](docs/FINANCIAL_ENGINE.md) ·
[Fisco ed ENPAP](docs/TAX_AND_ENPAP.md) · [Design system](docs/DESIGN_SYSTEM.md) ·
[Modello dati](docs/DATA_MODEL.md) · [Test](docs/TEST_PLAN.md) · [Sicurezza](docs/SECURITY.md) ·
[Deployment](docs/DEPLOYMENT.md)

Le stime fiscali e previdenziali sono di supporto: gli importi definitivi li conferma il commercialista.
