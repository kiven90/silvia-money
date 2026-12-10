# Design system

Stile fintech sobrio e caldo, mobile first. Codice: `frontend/tailwind.config.js`, `frontend/src/index.css`,
`frontend/src/components/ui.tsx`.

## Colori

| Token | Uso | Esempio |
|---|---|---|
| `sand-50…400` | sfondi e bordi caldi | sfondo pagina `sand-50 #FBF8F3` |
| `ink-400…900` | testi | testo principale `ink-900 #1D2827` |
| `petrol-50…900` | colore principale (petrolio/salvia) | pulsante primario `petrol-700 #24574E` |
| `ok` / `warn` / `danger` | stati, sempre con icona e testo | avvisi e progressi |
| `night-*` | dark mode (classe `dark`) | sfondo `night-900` |

Contrasto verificato AA sui testi; gli stati non sono mai affidati al solo colore.

## Tipografia e spazi

Font di sistema (nessun font esterno), cifre tabulari (`.num`) per gli importi. Titoli `h1`/`h2`,
testo base 16–17 px su mobile. Carte con angoli 16–24 px e ombra leggera.

## Componenti

`Card`, `Money` (importo formattato, dimensioni sm…xl), `Badge`, `Progress`, `Notice` (info/ok/warn/danger),
`Field`, `MoneyInput` (accetta "60", "60,5", "1.234,56", "4.200"; vuoto = "non so", mai zero),
`Segmented`, `Toggle`, `Checkbox`, `Sheet` (pannello dal basso, Esc per chiudere, focus gestito),
`Disclosure`, `Row`, `Empty`, `StatTile`, `Toaster`, `BarChart` (serie singola, tooltip, vista tabella).

## Regole

- Target touch ≥ 44 px; azione principale in basso, raggiungibile con il pollice.
- Navigazione: barra in basso su mobile (Home, Movimenti, Salvadanai, Andamento, Impostazioni),
  barra laterale da 1024 px.
- Nessun overflow orizzontale da 375 px; testi lunghi vanno a capo invece di essere troncati quando
  contengono informazioni necessarie (es. conti dei bonifici).
- "Nascondi i nomi" sempre raggiungibile dall'intestazione.
- Linguaggio: "Puoi spendere liberamente", "Salvadanai", "Movimenti da fare in banca"; niente gergo contabile.
