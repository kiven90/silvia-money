# Verifiche end-to-end (Playwright, Python)

Dati esclusivamente sintetici ("Paziente Alfa", "Paziente Beta"...). Richiede `pip install playwright` e `playwright install chromium`.

```bash
cd e2e && mkdir -p shots vp
./avvia_server_test.sh /tmp/silvia-e2e 2027-01-04 fresh   # server con data simulata
python sessione1_onboarding.py                           # primo accesso + onboarding a 390 px
./avvia_server_test.sh /tmp/silvia-e2e 2027-01-10        # domenica della prima settimana
python sessione2_chiusura.py                             # settimana normale: sedute, incassi, spese, chiusura, bonifici
python viewport_check.py                                 # 375/390/430/768/1366/1920 px: overflow, target touch, dark mode
```

`sessione1` salva la sessione in `state.json` (cookie di test, non committare).
