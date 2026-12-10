# Motore finanziario

Tutto il codice di calcolo è in `backend/silvia/engine/` (funzioni pure) e viene orchestrato da
`backend/silvia/services/`. Gli importi sono **centesimi interi**, le percentuali **basis point**.

## 1. Sei concetti tenuti separati

| Concetto | Dove vive | Esempio |
|---|---|---|
| Competenza (lavoro svolto) | `service_sessions` | seduta del 5/1 da 60 € |
| Fatturazione | `invoices`, `invoice_lines` | fattura Therapsy di gennaio |
| Cassa (incasso) | `receipts`, `receipt_allocations` | 60 € arrivati su Illimity il 7/1 |
| Accantonamento | righe del libro sui salvadanai professionali | 11,54 € in ENPAP |
| Trasferimento | `bank_transfers` | Illimity → Sella 300 € |
| Disponibilità | salvadanaio `LIBERO` | "Puoi spendere liberamente" |

Una seduta non è denaro finché non è incassata. Un accantonamento non è una spesa. Un trasferimento non
cambia il patrimonio (test `test_transfer_neutrality`).

## 2. Libro giornale a due dimensioni

Ogni riga = (conto, salvadanaio, importo con segno). Ogni transazione somma a zero. Conti reali: Illimity,
Banca Sella, Progetto Risparmi Silvia, MPS conto comune, Contanti. Conti esterni `EXT_*` per pazienti,
fornitori, centro, fisco, ENPAP, spese personali, rettifiche, saldi iniziali.

- Le transazioni sono immutabili; si annullano con una transazione di storno (`ledger.reverse`).
- Ogni operazione ripetibile ha una chiave di idempotenza (`closure:{id}:v{n}`, `exp:{id}:{YYYY-MM}`...).
- `ledger.check_integrity` verifica che ogni transazione sommi a zero.

Salvadanai: `DA_DISTRIBUIRE` (incassi non ancora ripartiti), professionali (`CENTRO`, `TASSE`, `ENPAP`,
`SCUOLA`, `STUDI`, `MIODOTTORE`, `ASSICURAZIONE`, `BOLLO_AUTO`, `ALTRE`, `RISERVA` = "Fondi non
assegnati", `SICUREZZA` disattivo), personali (`CASA` → MPS, `RISPARMI` → Progetto, `LIBERO`).

## 3. Incasso

`pricing.compute_price`: con integrativo **compreso** `compenso = round(tariffa × 10000 / (10000 + bp))`,
con integrativo **in aggiunta** `integrativo = tariffa × bp`. Gli incassi parziali si ripartiscono
proporzionalmente e l'ultima quota chiude il resto (`receipt_parts`), quindi la somma torna sempre.

Al momento dell'incasso:
1. la commissione del centro (valutazioni, 30% su base configurabile) va subito in `CENTRO`
   e crea l'obbligazione "consegna al centro" (14–21 giorni);
2. l'integrativo ENPAP dovuto, calcolato con l'aliquota **dell'anno di incasso**, va subito in `ENPAP`;
3. il resto va in `DA_DISTRIBUIRE`.

## 4. Obbligazioni e scadenze

`services/obligations.regenerate` genera in modo idempotente le scadenze da spese ricorrenti (con versioni
non retroattive), tasse (`tax.build_schedule`), ENPAP (`pension.build_schedule`) e commissioni.
Ogni obbligazione ha importo stimato/confermato, data confermata o prudenziale, priorità.

## 5. Allocazione settimanale (`engine/allocation.py`)

1. `fund_obligations`: il saldo di ogni salvadanaio viene assegnato alle sue obbligazioni in ordine di
   scadenza; resta un residuo per ognuna.
2. Quota della settimana = residuo ÷ chiusure rimaste prima della scadenza (`closures_between`),
   separando quota regolare e recupero dei ritardi (niente doppio conteggio).
3. Per tasse ed ENPAP c'è anche un "pavimento" di maturazione (accantonamento proporzionale al reddito
   dell'anno): si usa il **massimo** tra quota da scadenza e pavimento, mai la somma.
4. Si coprono le richieste in ordine di priorità 1–6 (scadute, centro, tasse/ENPAP, scuola, studi, altre).
5. **Si distribuisce solo se non resta nulla di scoperto.** Il netto si divide 25% casa, 20% risparmi,
   55% libero con `split_by_bp` (esempio della specifica: 316,38 € → 79,10 / 63,28 / 174,00).
6. Anticipi su spese future: facoltativi, massimo 50% del netto (`advance_cap_bp`).

Se gli incassi non bastano: nessuna distribuzione, il fabbisogno passa alle settimane successive, i
risparmi non vengono toccati. Se ci sono fondi non assegnati su Sella, la chiusura propone (non impone)
di usarli per coprire per intero le scadenze dei prossimi 3 mesi (`closure.reserve_plan`).

Pagamento di una spesa: si preleva dal salvadanaio dedicato, poi dai fondi non assegnati sullo stesso
conto, poi dagli incassi da distribuire, infine dalla disponibilità personale (che può andare in negativo
per segnalare un anticipo). Non si crea mai denaro fittizio.

## 6. Piano dei movimenti (`engine/transfers.py`)

Per ogni salvadanaio si calcola su quale conto dovrebbe stare (`desired_cells`); le differenze vengono
aggregate e nettate per coppia di conti. Il piano è derivato dallo stato attuale, quindi:
- non propone mai due volte lo stesso movimento;
- un movimento confermato parzialmente lascia in lista solo il resto (`apply_partial`);
- i contanti vengono prelevati solo per la parte che serve a pagare in contanti (commissioni del centro).

## 7. Chiusura settimanale

Wizard in 5 passi (lavoro, incassi, spese, distribuzione, movimenti). La chiusura è idempotente e
riapribile: la riapertura storna la distribuzione con una transazione inversa e incrementa la versione.

## 8. Previsioni

`engine/forecast.py`: proiezione 12–24 mesi su base mensile con tre scenari (prudenziale 85% e incassi
ritardati di 14 giorni, base, ottimistico 110%), festività, punto di pareggio, simulazioni non distruttive
(si applicano solo con conferma esplicita).
