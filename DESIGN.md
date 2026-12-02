# Grafica dell'app (da applicare all'app esistente)

## Istruzioni per l'agente
Applica solo l'aspetto grafico con Angular + Ionic. Non cambiare logica, dati, API o database. Usa i componenti Ionic dove possibile, con le variabili CSS qui sotto. I valori negli esempi sono illustrativi: usa i dati reali. Procedi una schermata alla volta.

## Tema (solo scuro)
| Token | Valore |
|---|---|
| `--app-bg` (anche `--ion-background-color`) | `#0E1411` |
| `--app-surface` | `#18211C` |
| `--app-border` | `#2A362F` |
| `--app-text` (anche `--ion-text-color`) | `#F2F5F0` |
| `--app-muted` | `#9DABA2` |
| `--app-accent` (anche `--ion-color-primary`, testo sopra `#0E1411`) | `#C6F432` |
| `--app-warning` | `#FFB454` |
| Zone: sotto Z1, Z1, Z2, Z3, Z4, Z5 | `#6F7D74` `#D8DED9` `#4DA3FF` `#3CCB7F` `#FF8A3D` `#FF5A5A` |

Definisci anche le variabili Ionic derivate (rgb, contrast, shade, tint) per il primary.

## Tipografia e forme
- Titoli e numeri: **Barlow Condensed** 600/700. Testi: **Barlow** 400/500/600. Includere i font nell'app, non da CDN.
- Titolo pagina 40px, voto 120px, sezioni 20px, testo 16px, valori nelle card 28px.
- Margine laterale 20px, spazi 8/12/16/20px. Raggi: card 16, riquadri 12, bottone principale 14, pillole 22.
- Bottone principale alto 56px; ogni elemento toccabile almeno 44px. Rispettare le safe area.

## Schermate
**Login:** titolo "Allenamenti", email, password, bottone "Accedi", centrati in verticale.

**Home:** titolo; bottone "Sincronizza"; sezione "Da completare" con card bordata in accent (data, durata, FC media, carico, "Aggiungi obiettivo e fatica"); nota "Non vedi un allenamento? Apri prima Garmin Connect sul telefono, poi sincronizza."; bottone secondario "Carica un file .fit". Tab in basso: Home, Storico.

**Completa seduta:** "Indietro"; "Com'è andata?"; obiettivo a pillole (selezione singola); fatica 1-10 in griglia 5×2; note; bottone "Calcola voto" in basso. Selezionato = sfondo accent, testo scuro.

**Dettaglio:** data e obiettivo; voto grande in accent con "su 10"; commento; card "Come è calcolato" (3 criteri con punti, il più debole in warning); griglia 2 colonne (durata, FC media/max, carico, carico percepito, TE aerobico/anaerobico, calorie); barre delle zone; nota che distanza e velocità non sono affidabili.

**Storico:** raggruppato per mese; ogni riga con voto grande, data e obiettivo, durata, carico, fatica.

## Stati
- Sincronizzazione: bottone disabilitato con spinner e testo "Sincronizzo…".
- Nessuna novità: toast "Nessun nuovo allenamento".
- Errore o chiave scaduta: messaggio in warning con cosa fare.
- Storico vuoto: "Nessun allenamento. Sincronizza dalla Home."
- Voto non disponibile: "—" al posto del numero, con il motivo.
