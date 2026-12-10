# Piano di test

Tutti i test usano dati sintetici. Esecuzione: `cd backend && python -m pytest -q` (53 test, ~6 s).

## Motore (`tests/test_engine.py`, 32 test, puri)

Formati e arrotondamenti (`test_parse_and_format`, `test_distribution_example_from_spec` 316,38 → 79,10/63,28/174,00,
`test_split_sum_invariant` property-based con Hypothesis), prezzi e integrativo compreso/in aggiunta,
incassi parziali che sommano al prezzo (Hypothesis), basi della commissione, conteggio chiusure,
esempio di allocazione della specifica, settimana insufficiente (nessuna distribuzione), settimana senza
incassi, recupero senza doppi conteggi, rata scuola imminente, priorità degli scaduti, pavimento di
maturazione con `max`, integrativo in priorità 2, invarianti di allocazione (Hypothesis: niente denaro
creato, somme coerenti), contanti per le commissioni, piano bonifici della specifica, nessun bonifico
superfluo, prelievo contanti solo per la parte mancante, conferma parziale, neutralità dei trasferimenti,
imposta con contributi deducibili, imposta mai negativa, soglie acconti 51,65/257,52, calendario fiscale
senza duplicati, importo confermato che prevale, minimo soggettivo, riduzioni solo sul minimo,
acconto 2027 su redditi 2025, saldo 2026 all'11%, maturazione 2027 al 12%.

## Flussi su database (`tests/test_flows.py`, 16 test)

Seduta non pagata poi pagata la settimana dopo; incassi parziali e cumulativi; valutazione con commissione
pagata in contanti; commissione su compenso netto; Therapsy con fattura mensile e pagamento parziale;
fattura dicembre 2026 al 2% incassata nel 2027 (integrativo 4%); chiusura con distribuzione e bonifici;
settimana insufficiente e accumulo del personale; disponibilità che si accumula e spese personali;
prelievo dai risparmi solo con conferma; nuovo studio e modifica di spesa non retroattiva; scuola non
generata dopo la fine; obbligazioni e pagamenti di tasse/ENPAP; storno incasso e rimborso; passaggio
d'anno; duplicazione della settimana precedente.

## API (`tests/test_api.py`, 5 test)

Autenticazione obbligatoria e CSRF; blocco dopo tentativi falliti; settimana completa via API;
backup e ripristino con rilevazione di file manomessi; onboarding con dati mancanti segnalati.

## End-to-end e UX (`e2e/`, Playwright)

- Sessione 1: primo accesso con codice, onboarding in 7 passi a 390 px, Home iniziale.
- Sessione 2: domenica della prima settimana: 5 sedute, 3 incassi, 3 spese, uso dei fondi non assegnati,
  chiusura, piano bonifici, "Fatto", Home aggiornata.
- Viewport 375/390/430/768/1366/1920 su 7 schermate: nessun overflow orizzontale, target touch ≥ 40 px,
  dark mode, nessun errore JavaScript.

## Cosa non è coperto da test automatici

- Notifiche push (non implementate).
- Import di backup molto grandi, uso concorrente da più dispositivi contemporaneamente.
- Lettori di schermo reali (verificati solo etichette ARIA e contrasto).
