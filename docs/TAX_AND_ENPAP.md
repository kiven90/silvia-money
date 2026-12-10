# Fisco (forfettario) ed ENPAP

> Questi calcoli sono stime di supporto. Gli importi definitivi li conferma il commercialista e l'area
> riservata ENPAP. Ogni parametro è modificabile in Impostazioni → Parametri, con fonte e data di verifica.

## Imposta sostitutiva (`engine/tax.py`)

- Reddito = compensi incassati nell'anno × coefficiente (78%, ATECO 86.90.30, da verificare)
  − contributi ENPAP deducibili **pagati** nell'anno. Mai negativo.
- Aliquota 5% per i primi 5 anni se ricorrono i requisiti, poi 15%.
- Acconti con metodo storico (100% dell'imposta dell'anno precedente):
  - sotto 51,65 € nessun acconto;
  - fino a 257,52 € acconto unico a novembre;
  - oltre, due rate 50% / 50% (30 giugno e 30 novembre).
- Calendario per l'anno Y: 30/6 Y+1 = saldo Y + 1° acconto Y+1; 30/11 Y+1 = 2° acconto Y+1.
- Saldo = imposta − acconti. Per gli anni precedenti l'uso dell'app si usano solo gli acconti
  effettivamente versati (`acconti_final`).
- Stato di ogni anno: stimato → confermato (importo del commercialista, che prevale) → pagato.
- Avvisi sul limite forfettario: 80% di 85.000 €, superamento di 85.000 € e di 100.000 €.

## ENPAP (`engine/pension.py`)

Fonti verificate il 10/12/2026 sul sito ENPAP (riforma approvata il 4/11/2026, FAQ soggettivo e integrativo).

| Anno di reddito | Soggettivo |
|---|---|
| 2025 | 10% |
| 2026 | 11% (saldo 1/10/2027) |
| 2027 | 12% |
| 2028 | 13% |
| 2029 | 14% |
| 2030 e oltre | 15% |

- Integrativo: 2% sulle fatture fino al 31/12/2026, **4% dal 1/1/2027**, principio di cassa: una fattura
  2026 al 2% incassata nel 2027 deve comunque il 4% (test `test_december_2026_invoice_2pct_collected_2027`;
  la differenza resta a carico della professionista).
- Minimi (provvisori, da confermare): soggettivo 856 € (ridotti 286 / 428), 172 €; integrativo minimo 66 €;
  maternità 130 €. Le riduzioni abbassano **solo il minimo**, mai la percentuale.
- Calendario: acconto 1 marzo Y+1 = 70% di soggettivo + integrativo dell'anno precedente + maternità;
  saldo 1 ottobre Y+1. Rateizzazione facoltativa in N rate.
- 1/3/2027: acconto basato sui redditi 2025 (la nuova aliquota 2026 non tocca l'acconto).

## Parametri da confermare con il commercialista

- Coefficiente 78% e codice ATECO.
- Anno di apertura della partita IVA e ultimo anno al 5%.
- Imposta dichiarata 2025 e acconti 2026 effettivamente versati.
- Contributi ENPAP deducibili pagati nel 2026.
- Base di calcolo della commissione del centro (totale pattuito o compenso senza integrativo).
- Minimi ENPAP 2027 e contributo di maternità (pagina ENPAP "versare i contributi" non raggiungibile
  durante la verifica).
