# Sicurezza e privacy

## Misure implementate

- **Accesso**: un solo utente. Il primo accesso richiede un codice di attivazione (`SILVIA_SETUP_CODE` o
  `data/SETUP_CODE.txt`); non esiste registrazione pubblica. Password ≥ 10 caratteri, hash argon2.
- **Sessioni** lato server, cookie `HttpOnly`, `SameSite=Strict`, `Secure` con `SILVIA_SECURE_COOKIES=true`
  (da attivare quando l'app è servita in HTTPS). Durata configurabile (`SILVIA_SESSION_HOURS`, default 14 giorni).
- **CSRF**: header `X-CSRF-Token` obbligatorio su ogni richiesta che modifica dati.
- **Blocco** dopo 5 tentativi falliti per 15 minuti.
- **Header**: CSP `default-src 'self'` (nessuno script o servizio esterno), `X-Frame-Options: DENY`,
  `Referrer-Policy: no-referrer`, `nosniff`, Permissions-Policy restrittiva.
- **Dati minimi**: nessun campo clinico nel modello dati. Pazienti con alias e anonimizzazione;
  "Nascondi i nomi" mostra solo iniziali o alias.
- **Log** senza nomi dei pazienti; i messaggi dell'assistente non contengono nomi; audit degli eventi.
- **PWA**: il service worker mette in cache solo HTML/JS/CSS/icone, mai le risposte `/api`.
- **Backup** cifrati (Fernet, chiave derivata con scrypt da `SILVIA_BACKUP_PASSPHRASE`), verificabili,
  con controllo di integrità prima del ripristino; l'export CSV esclude i nomi per default.
- **Nessun bonifico**: l'app non conosce credenziali bancarie.
- Segreti solo da variabili d'ambiente; `.env`, database e codici esclusi da Git.

## Rischi residui

- Senza `SILVIA_BACKUP_PASSPHRASE` i backup sono solo compressi, non cifrati (l'app lo segnala).
- Il database SQLite non è cifrato a riposo: proteggere il disco del computer (FileVault/BitLocker).
- Il codice di attivazione compare nel log al primo avvio: cambiare password dopo il primo accesso se
  il log è condiviso.
- Nessuna autenticazione a due fattori (mitigata dall'assenza di esposizione pubblica: vedi DEPLOYMENT).
- Le notifiche push web non sono implementate.

## Checklist GDPR (da verificare, non è una dichiarazione di conformità)

- [ ] Registro dei trattamenti aggiornato con questo strumento (finalità: gestione amministrativa).
- [ ] Informativa ai pazienti che copre la gestione amministrativa dei compensi.
- [ ] Base giuridica e tempi di conservazione (es. 10 anni per i dati fiscali) definiti e applicati.
- [ ] Disco del dispositivo cifrato; backup su supporto cifrato e separato.
- [ ] Accesso remoto solo tramite VPN privata, mai porta aperta su Internet.
- [ ] Procedura per richieste di accesso/cancellazione (anonimizzazione del paziente disponibile).
- [ ] Valutazione con un consulente privacy prima dell'uso con dati reali.
