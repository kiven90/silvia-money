# Installazione, avvio e backup

L'app gira sul computer di casa. Costi ricorrenti: **zero** (nessun servizio a pagamento).
Non va esposta su Internet.

## Avvio con Docker (consigliato)

```bash
git clone https://github.com/kiven90/silvia-money.git && cd silvia-money
mkdir -p data                   # cartella dei dati (database e backup)
cp .env.example .env            # poi scegli una SILVIA_BACKUP_PASSPHRASE lunga e conservala a parte
docker compose up -d --build
docker compose logs silvia | grep "codice di attivazione"   # serve solo al primo accesso
```

Apri http://127.0.0.1:8000, inserisci il codice, scegli nome utente e password, segui la configurazione
guidata. I dati stanno in `./data` (database e backup).

## Avvio senza Docker

```bash
cd frontend && npm ci && npm run build && cd ..
cd backend && python -m venv .venv && . .venv/bin/activate && pip install -r requirements.txt
SILVIA_DATA_DIR=../data SILVIA_BACKUP_PASSPHRASE='...' uvicorn silvia.main:app --host 127.0.0.1 --port 8000
```

## Dallo smartphone

Consigliato: **Tailscale** (piano personale gratuito), una VPN privata tra i tuoi dispositivi.

1. Installa Tailscale sul computer e sullo smartphone, stesso account.
2. Sul computer: `tailscale serve --bg 8000` (HTTPS automatico dentro la rete privata).
3. Imposta `SILVIA_SECURE_COOKIES=true` in `.env` e riavvia (`docker compose up -d`).
4. Sullo smartphone apri l'indirizzo `https://<nome-computer>.<tailnet>.ts.net`, poi
   "Aggiungi a schermata Home" (iPhone: Safari → Condividi; Android: Chrome → menu → Installa app).

Non usare `tailscale funnel`, port forwarding sul router o servizi di tunnel pubblici: renderebbero l'app
raggiungibile da Internet.

## Backup

- Automatico ogni giorno (controllo orario) in `data/backups`, cifrato se la passphrase è impostata.
- Manuale e verifica: Impostazioni → Backup ("Crea backup", "Verifica", "Scarica").
- Copia almeno una volta a settimana la cartella `data/backups` su un disco esterno cifrato o un cloud
  personale: i file sono già cifrati.
- Ripristino: Impostazioni → Backup → "Ripristina" (o carica un file). Prima del ripristino l'app crea
  un backup dello stato attuale.
- **Senza la passphrase i backup cifrati non si possono aprire.**

## Aggiornamenti

```bash
git pull && docker compose up -d --build   # le migrazioni del database si applicano all'avvio
```

## Versione online (artifact su Claude)

In alternativa all'installazione in casa, la stessa app gira come artifact su claude.ai:
il backend è un port TypeScript (`frontend/src/local`) che gira nel browser, con le stesse rotte `/api`
e le stesse risposte del backend Python. I dati sono un documento JSON compresso, salvato a pezzi da
150 KB nello spazio dati dell'artifact (visibile solo a chi ha accesso all'artifact).

- Parità con Python: `tests/parity/run.sh` esegue gli stessi scenari (un anno simulato, oltre 2.000
  richieste) sui due backend e confronta le risposte, più i test del motore TypeScript.
  Ogni modifica a una regola finanziaria va fatta in entrambi e verificata con questo script.

- Costruzione: `artifact/build.sh` (crea `artifact/dist`), poi pubblicazione dei file di `dist`.
- Niente login: l'accesso è quello di claude.ai. L'artifact nasce privato; per farlo usare a un'altra
  persona va condiviso dal menu Condividi dell'artifact.
- Due dispositivi: prima di salvare l'app controlla che nessun altro abbia salvato nel frattempo;
  in caso di conflitto tiene i dati salvati per ultimi dall'altro dispositivo e lo segnala.
- Copia di sicurezza: Impostazioni → Backup ed esportazioni → "Scarica copia completa" (file .json,
  contiene i nomi). Online si può ripristinare questa copia o l'esportazione completa (.json) della
  versione installata.
- Privacy: in questa versione i nomi dei pazienti sono salvati sui server di Anthropic. Usare gli alias
  o "Nascondi i nomi" se si preferisce non salvarli.
