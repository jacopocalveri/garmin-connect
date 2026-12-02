# App di valutazione degli allenamenti di calcio (Garmin Cirqa)

## Come lavorare (istruzioni per l'agente)

- Leggi tutta la specifica prima di scrivere codice.
- Procedi per fasi (sezione 9). Alla fine di ogni fase esegui build e test, mostra il risultato e fermati per conferma.
- Se nella cartella esiste già un progetto, rispettane struttura e convenzioni. Altrimenti crea un progetto Ionic + Angular.
- Verifica le versioni installate e la documentazione corrente prima di usare API di Angular, Ionic, Supabase, FIT SDK o Garmin.
- Non inventare requisiti, endpoint o nomi di campi. Se qualcosa è ambiguo, chiedi.
- Non applicare migrazioni né fare deploy su un progetto Supabase remoto senza conferma.
- Non scrivere mai la chiave Garmin nel codice, nei log, nei test o nel repository.

## 1. Obiettivo

Con un tasto **Sincronizza** l'app scarica le nuove attività di calcio da Garmin, legge il file FIT, salva i dati e, dopo che l'utente ha indicato obiettivo e fatica, assegna un voto da 1 a 10 con spiegazione.

Uso personale (un solo utente), interfaccia in italiano.

## 2. Stack

- Angular (componenti standalone, signals) + Ionic + Capacitor
- Supabase: Auth, Postgres, Storage, Edge Functions (Deno, TypeScript)
- Lettura FIT: Garmin FIT JavaScript SDK (`@garmin/fitsdk`), da verificare in Deno
- Garmin Connect Personal API

Nessun modello AI nella prima versione.

## 3. Flusso utente

1. Login.
2. Tasto **Sincronizza**: importa le attività di calcio non ancora presenti.
3. Le nuove sedute compaiono come "da completare".
4. L'utente indica obiettivo (`aerobico`, `anaerobico`, `scarico`, `tecnico`, `partita`), fatica percepita (RPE 1-10) e note facoltative.
5. Calcolo del voto e salvataggio.
6. Dettaglio seduta ed elenco storico.

Ripiego: caricamento manuale di un file `.fit` o `.zip` esportato da Garmin Connect, con lo stesso lettore.

L'attività deve prima essere arrivata dal Cirqa a Garmin Connect tramite il telefono: dirlo nella UI quando non c'è nulla di nuovo.

## 4. Sincronizzazione Garmin

Riferimento: client ufficiale https://github.com/garmin/connect-personal-api-python (usarlo per leggere il comportamento, non come dipendenza).

Base URL: `https://personal.connectapi.garmin.com`

| Passo | Chiamata |
|---|---|
| Token | `POST /personalapitoken-service/personal-api/personal-api-key/token`, header `Authorization: ApiKey <chiave>`. La risposta è il JWT come testo semplice; scadenza nel claim `exp`. |
| Elenco | `GET /activitylist-service/activities/search/activities?start=0&limit=50&startDate=YYYY-MM-DD`, header `Authorization: Bearer <token>`. Paginare. |
| File | `GET /download-service/files/activity/{activityId}`: restituisce uno ZIP che contiene il `.fit`. |

Edge Function `sync-garmin`:
- Secret: `GARMIN_PERSONAL_API_KEY`, `GARMIN_OWNER_USER_ID`.
- Richiede il JWT Supabase e **rifiuta qualsiasi utente diverso da `GARMIN_OWNER_USER_ID`**: la chiave dà accesso ai dati di una sola persona.
- Periodo predefinito: ultimi 14 giorni.
- Calcio: i nomi dei campi della risposta (`activityId`, `activityType.typeKey` contenente `soccer`) sono **ipotesi da verificare** sulla prima risposta reale.
- Idempotente: `garmin_activity_id` univoco; non riscaricare quelle presenti.
- Un errore su un'attività non blocca le altre. Restituisce conteggio di importate, saltate e fallite.
- Messaggio chiaro per chiave scaduta o non valida. Gestire anche limiti di richieste, senza tentativi ripetuti aggressivi.

## 5. Lettura del file FIT

| Campo app | Origine nel FIT |
|---|---|
| `started_at` | `session.start_time` (UTC, mostrare in `Europe/Rome`) |
| `duration_s` | `session.total_timer_time` |
| `hr_avg`, `hr_max` | `session.avg_heart_rate`, `max_heart_rate` |
| `te_aerobic`, `te_anaerobic` | `session.total_training_effect`, `total_anaerobic_training_effect` |
| `load` | `session.training_load_peak` |
| `calories_total` | `session.total_calories` |
| `calories_resting` | campo 196 di `session` (senza nome in `fitdecode`, riconosciuto dal valore) |
| `sweat_ml` | campo 178 di `session` (idem) |
| `below_zone1_s`, `zone1_s` … `zone5_s` | `time_in_zone` riferito a `session`, array `time_in_hr_zone`, indici 0-5 |
| `distance_km`, `speed_max_kmh` | `session.total_distance` (m), `enhanced_max_speed` (m/s) |

- I nomi sono quelli di `fitdecode`; nel SDK JavaScript sono diversi (camelCase). Verificarli sul file di prova.
- `calories_active = calories_total - calories_resting`.
- Un valore assente è `null`. Mai stimarlo.
- Il file non contiene posizioni GPS e l'utente non porta il telefono in allenamento: **distanza e velocità si possono salvare, ma non entrano mai nel voto** e vanno mostrate come "non affidabili".
- Il file ricevuto via API potrebbe avere meno campi di quello esportato a mano. Al primo download reale elencare i campi presenti e confrontarli con questa tabella prima di proseguire.

## 6. Database

Migrazione in `supabase/migrations/`.

**sessions**: `id uuid pk`, `user_id uuid not null → auth.users`, `garmin_activity_id bigint null`, `started_at timestamptz not null`, `source text` (`sync`, `upload`), `goal text null`, `rpe smallint null` (1-10), `notes text`, `status text` (`to_complete`, `completed`), `fit_path text`, `created_at timestamptz`

Vincoli univoci: `(user_id, garmin_activity_id)` e `(user_id, started_at)`.

**metrics**: `session_id uuid pk → sessions`, più tutti i campi numerici della sezione 5, nullable.

**evaluations**: `id uuid pk`, `session_id uuid → sessions`, `score smallint null`, `breakdown jsonb`, `warnings jsonb`, `comment text`, `rules_version text`, `session_rpe_load int`, `created_at timestamptz`

Requisiti:
- `on delete cascade` verso `sessions`.
- RLS su tutte le tabelle; le figlie sono accessibili solo se la seduta è dell'utente.
- Bucket privato `fit-files`, percorso `{user_id}/{session_id}.fit`, con policy per cartella utente.

## 7. Calcolo del voto

Funzione TypeScript pura con test unitari. `rules_version = "aerobic-v1"`. Soglie e pesi sono una proposta iniziale: tenerli in un unico file di configurazione.

`clamp(x) = min(10, max(0, x))`

| Criterio | Peso | Punti |
|---|---|---|
| Training effect aerobico (`te`) | 0.5 | `clamp(10 - (3.0 - te) * 10)` |
| % durata in zona 2 + 3 (`p23`) | 0.3 | `clamp(10 - (60 - p23) * 0.8)` |
| % durata sotto zona 2 (`low`) | 0.2 | `clamp(10 - (low - 20) * 0.32)` |

- `p23 = (zone2_s + zone3_s) / duration_s * 100`
- `low = (below_zone1_s + zone1_s) / duration_s * 100`
- `score = max(1, round(somma pesata))`, arrotondando solo il totale.
- Dato necessario mancante: `score = null`, indicando quale.
- `session_rpe_load = round(rpe * duration_s / 60)`
- Obiettivi diversi da `aerobico`: `score = null`, "regole non ancora definite".
- `te >= 5.0`: avviso "carico eccessivo".
- Commento in italiano generato da template a partire da `breakdown`. Niente distanza, velocità o consigli medici.

## 8. Caso di test (allenamento reale del 1 dicembre 2026)

Il file va in `test/fixtures/calcio-2026-12-01.fit`, **escluso da git** (dati personali). Lo fornisce l'utente. I test che lo usano si saltano se manca.

Valori attesi (secondi arrotondati):

```json
{
  "started_at": "2026-12-01T18:01:48Z",
  "duration_s": 5018,
  "hr_avg": 124,
  "hr_max": 173,
  "te_aerobic": 2.8,
  "te_anaerobic": 1.0,
  "load": 67,
  "calories_total": 750,
  "calories_resting": 131,
  "calories_active": 619,
  "sweat_ml": 501,
  "below_zone1_s": 377,
  "zone1_s": 1409,
  "zone2_s": 1729,
  "zone3_s": 1163,
  "zone4_s": 339,
  "zone5_s": 1,
  "distance_km": 6.73,
  "speed_max_kmh": 33.4
}
```

Con obiettivo `aerobico` e RPE `7`: punti ≈ 8.0, 8.1, 5.0; `score = 7`; `session_rpe_load = 585`.

## 9. Fasi

1. **Dominio:** tipi, lettore FIT, funzione di voto, test con la sezione 8.
2. **Database:** migrazione, RLS, bucket; test che un utente non legga i dati di un altro.
3. **Sincronizzazione:** Edge Function `sync-garmin` con test su risposte simulate. Poi prova reale con la chiave dell'utente (impostata da lui nei secret) e verifica dei campi (sezioni 4 e 5). **Fermarsi se mancano campi necessari al voto.**
4. **UI:** login, Sincronizza, completamento seduta, dettaglio, storico, caricamento manuale.
5. **Rifiniture:** stati di errore e caricamento, README con setup e rinnovo della chiave.

## Fuori ambito per ora

Sincronizzazione pianificata, commento con AI, regole di voto per altri obiettivi, grafici secondo per secondo, più utenti.
