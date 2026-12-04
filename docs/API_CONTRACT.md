# Contracte API

Estat de verificació a [CURRENT_STATE](CURRENT_STATE.md). Seguretat i credencials a
[SECURITY_PRIVACY](SECURITY_PRIVACY.md); dades a [DATA_MODEL](DATA_MODEL.md).

**Estat:** les rutes de projectes, tasques, notes i resum diari (D011–D014 i D024–D026)
estan **desplegades** al Worker públic des del 2026-11-25. Les rutes d'assignatures i
d'exportació i el camp `course_id` (D027–D028) estan **desplegades** des del 2026-11-25
(sense token responen 401; verificades a Neon des de Node), però **pendents de validar** amb
una connexió OAuth real pel Worker públic. Els camps de D031 (`current_state`, procedència de
les notes, tipus `update` i `recent_updates`) estan **implementats a `feat/working-memory`, no
desplegats**. Les rutes `garmin/*` de l'entrenador (D033, [COACH](COACH.md)) estan
**desplegades des del 2026-12-02** (verificades amb el compte real des del Mac; la crida
autenticada pel Worker publicat continua pendent, vegeu [CURRENT_STATE](CURRENT_STATE.md)). Les
rutes `gym/*` (D034, [GYM_APP](GYM_APP.md)) estan **desplegades des del 2026-12-02**. Les rutes `documents` (D035, [DOCUMENTS](DOCUMENTS.md)) estan **desplegades des del 2026-12-04**
(pendents de provar amb un client real). API i MCP criden els
mateixos serveis ([MCP_CONTRACT](MCP_CONTRACT.md)), per tant validació i errors són
idèntics.

## Rutes

Totes porten `Authorization: Bearer` (vegeu [Autenticació](#autenticació)). Els cossos són
JSON (`Content-Type: application/json`). No hi ha cap ruta `DELETE`.

| Mètode i ruta | Entrada | Resposta |
| --- | --- | --- |
| GET /health | Cap | 200 `{"status":"ok"}`; liveness, no comprova BD |
| POST /api/v1/projects | `name`, `description?`; capçalera `Idempotency-Key?` | 201 projecte, també en replay |
| GET /api/v1/projects | Query `status?`, `query?`, `limit?` | 200 `{projects, truncated}` |
| GET /api/v1/projects/{id} | UUID | 200 projecte; 404 si absent o d'un altre propietari |
| PATCH /api/v1/projects/{id} | Almenys un de `name`, `description`, `status`, `priority`, `review_at`, `snoozed_until`, `current_state` (D031) | 200 projecte |
| GET /api/v1/projects/{id}/overview | UUID | 200 `{project, recent_updates, open_tasks, notes, documents, truncated}` (`recent_updates`: D031; `documents`: D035) |
| POST /api/v1/tasks | `title`, `notes?`, `project_id?`, `course_id?`, `due_date?`, `priority?`; `Idempotency-Key?` | 201 tasca, també en replay |
| GET /api/v1/tasks | Query `project_id?`, `course_id?`, `status?`, `due_before?`, `limit?` | 200 `{tasks, truncated}` |
| PATCH /api/v1/tasks/{id} | Almenys un de `title`, `notes`, `status`, `priority`, `due_date`, `project_id`, `course_id` | 200 tasca |
| POST /api/v1/notes | `kind`, `content`, `project_id?`, `course_id?`, `source?`, `source_type?`, `source_ref?`, `source_date?` (D031); `Idempotency-Key?` | 201 nota, també en replay |
| GET /api/v1/notes | Query `query?`, `kind?`, `project_id?`, `course_id?`, `include_inactive?`, `limit?` | 200 `{notes, truncated}` |
| PATCH /api/v1/notes/{id} | Almenys un de `content`, `kind`, `status`, `source_type`, `source_ref`, `source_date` (D031) | 200 nota |
| POST /api/v1/courses | `name`, `code?`, `term?`, `notes?`; `Idempotency-Key?` | 201 assignatura, també en replay |
| GET /api/v1/courses | Query `status?`, `query?`, `limit?` | 200 `{courses, truncated}` |
| PATCH /api/v1/courses/{id} | Almenys un de `name`, `code`, `term`, `notes`, `status` | 200 assignatura |
| GET /api/v1/courses/{id}/overview | UUID | 200 `{course, open_tasks, notes, documents, truncated}` |
| PUT /api/v1/courses/{id}/groups | `kind`, `label?`, `teacher?`, `schedule?`, `location?`, `status?` | 200 grup (creat o actualitzat) |
| POST /api/v1/documents | Cos de fins a **1 MiB**: `title`, `content`, `kind`, `project_id?` o `course_id?`, `tags?`; `Idempotency-Key?` | 201 metadades del document, també en replay (D035; l'ordre de les etiquetes no canvia l'empremta) |
| GET /api/v1/documents | Query `project_id?`, `course_id?`, `kind?`, `tag?`, `status?`, `limit?` | 200 `{documents, truncated}` (metadades, sense text) |
| GET /api/v1/documents/search | Query `query`, `project_id?`, `course_id?`, `kind?`, `limit?` (1–50, per defecte 20) | 200 `{documents, truncated}` amb `snippet` |
| GET /api/v1/documents/{id} | Query `version?`, `offset?`, `max_chars?` | 200 document amb un tram de `content` |
| PATCH /api/v1/documents/{id} | Cos de fins a **1 MiB**: `expected_version?` i almenys un de `content`, `append`, `restore_version`, `title`, `tags`, `kind`, `status`, `project_id`, `course_id` | 200 metadades amb la `version` nova |
| GET /api/v1/documents/{id}/versions | Query `limit?` | 200 `{document_id, current_version, versions, truncated}` |
| GET /api/v1/export | Cap | 200 exportació completa |
| GET /api/v1/daily-summary | Query `date?` | 200 resum del dia |
| POST /api/v1/daily-summary/send | Sense cos | 200 `{"sent":true,"date":"YYYY-MM-DD"}` |
| GET /api/v1/garmin/day | Query `date?` | 200 recuperació d'un dia (D033) |
| GET /api/v1/garmin/trend | Query `start_date`, `end_date` (màxim 28 dies) | 200 `{start_date, end_date, days, averages}` |
| GET /api/v1/garmin/activities | Query `start_date?`, `end_date?`, `limit?` (1–50, per defecte 20) | 200 `{activities}` |
| GET /api/v1/garmin/activities/{id} | Id numèric de Garmin | 200 activitat amb detall |
| POST /api/v1/gym/sync | Cos de fins a **256 KiB** amb `exercises?`, `templates?`, `workouts?` | 200 `{accepted, stale, current, rejected, server_time}` (D034) |
| GET /api/v1/gym/changes | Query `cursor?`, `limit?` (1–200, per defecte 100) | 200 `{exercises, templates, workouts, next_cursor, has_more, server_time}` |
| GET /api/v1/gym/summary | Query `range?` (`4W`, `12W`, `1Y`, `ALL`) o `from?` i `to?` | 200 resum d'entrenament |
| GET /api/v1/gym/exercise-history | Query `exercise_id` o `name`; `sessions?` (1–100) | 200 historial d'un exercici |
| GET /api/v1/gym/workouts | Query `from`, `to?`, `include_sets?`, `order?`, `limit?` (1–50; amb sèries, màxim 10) | 200 entrenaments |

Camps desconeguts, al cos o a la query, es rebutgen amb 422. `idempotency_key` mai va al
cos (422): només a la capçalera. `owner_id`, `id`, dates del servidor (`created_at`,
`updated_at`, `last_activity_at`, `completed_at`) i l'estat inicial són exclusius del servidor.

## Projectes

`name`: text d'1–200 caràcters, no només espais; es conserva sense trim silenciós.
`description`: text de fins a 2.000, per defecte cadena buida. `status`: `active`,
`paused`, `completed` o `archived` (un projecte nou sempre és `active`). `priority`:
`low`, `normal` o `high`. `review_at` (quan ha de tornar un projecte pausat) i
`snoozed_until` (sense recordatoris fins aquell dia) són dates; `null` les esborra.
Passar a un estat que no és `paused` esborra `review_at` si no s'envia explícitament.
Arxivar substitueix esborrar.
`current_state` (D031): text de fins a 2.000 caràcters, «on som, què bloqueja, següent pas»; cada
valor substitueix l'anterior i `""` el buida. Només un canvi real del text actualitza
`current_state_updated_at`.

La resposta conté `id`, `name`, `description`, `status`, `priority`, `review_at`,
`snoozed_until`, `created_at`, `updated_at`, `last_activity_at`, `current_state` i
`current_state_updated_at` (D031). No exposa propietari,
clau ni empremta. `last_activity_at` canvia en editar el projecte o en crear/editar les
seves tasques o notes.

Llistat: ordenat per `last_activity_at` (més recent primer). Sense `status`, els arxivats
s'amaguen; amb `status=archived` es veuen només aquests. `query` (1–100 caràcters) cerca
literalment, sense distingir majúscules, a `name` i `description`; `%` i `_` no són comodins.

`overview` retorna el projecte (amb el seu `current_state`), les 5 entrades de registre més
recents (`recent_updates`, notes `update`, de la més nova a la més antiga; D031), fins a 100
tasques obertes (`open_tasks`) i fins a 100 notes actives que no són del registre, amb
`truncated: true` si n'hi ha més.

## Tasques

`title`: 1–300 caràcters, no només espais. `notes`: fins a 4.000, per defecte buit.
`status`: `open` (en crear), `done` o `cancelled`; en passar a `done` el servidor posa
`completed_at`, i l'esborra si es reobre. `priority` per defecte `normal`. `project_id` ha
de ser un projecte propi; a `PATCH`, `null` desvincula la tasca i `due_date: null` treu el
venciment. Les tasques no s'esborren: es cancel·len.

Resposta: `id`, `project_id`, `course_id`, `title`, `notes`, `status`,
`priority`, `due_date`, `created_at`, `updated_at`, `completed_at`.

`course_id` vincula la tasca a una assignatura pròpia: un lliurament o un examen és
una tasca amb `course_id`. Una tasca pot tenir projecte, assignatura, tots dos o cap. A
`PATCH`, `course_id: null` la desvincula. Si l'assignatura no existeix o és d'un altre
propietari, 404 `course_not_found`.

Llistat: per defecte només obertes; `status` pot ser `open`, `done`, `cancelled` o `all`.
`due_before` retorna les que vencen aquell dia o abans (les que no tenen data queden fora).
Ordre: venciment (sense data al final), després prioritat (alta primer).

## Notes (memòria explícita)

`kind`: `decision` (decisió confirmada), `open_question` (decisió pendent), `fact`,
`preference`, `note` o `update` (entrada del registre d'una sessió, D031). `content`: 1–4.000 caràcters, no només espais. `source`: d'on ve
la informació, fins a 200. `status`: `active` o `inactive`; «oblidar» és `inactive` (no
s'esborra, es pot tornar a `active`). El projecte d'una nota no es pot canviar, ni la seva
assignatura (`course_id`, per al context acadèmic: «l'examen val el 40%»).

Procedència (D031): `source_type` (`conversation` per defecte, `gmail`, `calendar`, `drive`,
`notion`, `web`, `other`), `source_ref` (enllaç o identificador, fins a 500; es refusen
`javascript:`, `data:`, `vbscript:`, `file:` i `blob:`, i amb `source_type: web` ha de començar
per `http://` o `https://`) i `source_date` (data; a `PATCH`, `null` l'esborra). Canviar a
`source_type: conversation` sense enviar `source_ref` el buida. La procedència forma part de
l'empremta d'idempotència només si no és el valor per defecte, de manera que una petició
anterior a D031 es continua reconeixent.

Resposta: `id`, `project_id`, `course_id`, `kind`, `content`, `source`, `source_type`,
`source_ref`, `source_date`, `status`, `created_at`, `updated_at`. Cerca: ordenada per creació (més recent primer); per defecte només actives,
`include_inactive=true` inclou les oblidades; `query` cerca literalment a `content`.

## Assignatures i grups (D028)

`name`: 1–200 caràcters, no només espais. `code` (fins a 40), `term` (text lliure fins a 60,
p. ex. «2026-27 T1») i `notes` (fins a 4.000): per defecte buits. `status`: `active` (en
crear) o `archived`; les assignatures no s'esborren, s'arxiven. Resposta: `id`, `name`,
`code`, `term`, `notes`, `status`, `created_at`, `updated_at`.

Llistat: per defecte només actives (`status=archived` per veure les arxivades), ordenat per
nom; `query` cerca literalment a `name` i `code`. Cada assignatura porta `groups` amb els
seus grups actius, de manera que «qui em fa el seminari de X?» és una sola consulta.
`overview` retorna `course` (amb grups), fins a 100 tasques obertes i fins a 100 notes
actives de l'assignatura, amb `truncated`.

`PUT /api/v1/courses/{id}/groups` desa un grup: `kind` (`theory`, `seminar`, `lab` o
`other`), `label` (fins a 60, p. ex. «S102»; per defecte buit), `teacher` (fins a 200),
`schedule` (text lliure fins a 300), `location` (fins a 200) i `status` (`active` o
`inactive`). El grup s'identifica per (assignatura, `kind`, `label`): si ja existeix,
s'actualitzen només els camps enviats; si no, es crea. Repetir la petició no duplica res,
per això no porta `Idempotency-Key` (és un `PUT`). Resposta: `id`, `course_id`, `kind`,
`label`, `teacher`, `schedule`, `location`, `status`, `updated_at`.

## Documents (D035)

Contracte complet (camps, regles de versions i errors) a [DOCUMENTS](DOCUMENTS.md); aquí només
el que és propi de l'HTTP. La ruta `documents/search` és un nom fix: mai es confon amb un id.
Els paràmetres numèrics de la query (`version`, `offset`, `max_chars`, `limit`) són enters de
fins a 6 xifres. Un `PATCH` amb `content` sense `expected_version` respon 422; amb una
`expected_version` antiga, 409 `document_version_conflict` i no es canvia res. Amb 500 versions
desades, un canvi de títol o text és 409 `document_version_limit`; amb 1.000 documents, crear-ne un
és 422 `document_limit_reached` ([límits](DOCUMENTS.md#límits-de-creixement)).

## Exportació (D027)

`GET /api/v1/export` retorna tot el que Jarvis guarda del propietari: `exported_at`,
`truncated`, `truncated_tables` (les llistes tallades pel límit) i les llistes `projects`, `tasks`, `notes`, `courses`, `course_groups` i, des de D034, `gym_exercises`, `gym_templates`, `gym_workouts` i `gym_sets`; des de D035, `documents` (només metadades: el text es llegeix amb `GET /api/v1/documents/{id}`),
**incloent arxivats, cancel·lats i inactius**, en la mateixa forma pública que la resta de
rutes (sense propietari, claus d'idempotència ni empremtes). Com a màxim 1.000 files per
taula (perquè la resposta càpiga en una sola petició; al gimnàs, 5.000 entrenaments i 20.000
sèries); si alguna en té més, `truncated: true` i `truncated_tables` diu quines, i per tenir-ho
tot cal una còpia (`npm run db:backup`).

## Resum diari

`date` opcional (per defecte avui a Madrid). Resposta: `date`, `time_zone`
(`Europe/Madrid`), `overdue`, `due_today`, `due_this_week` (tasques obertes que vencen
els 7 dies següents), `follow_ups` (com a màxim 3 projectes), `is_empty`, `truncated` i
`text` (missatge en català fet amb plantilles). Cada tasca porta `id`, `title`,
`due_date`, `priority`, `project_id`, `project_name`, `course_id` i
`course_name` (al text, un lliurament mostra l'assignatura en lloc del projecte); cada seguiment, `project_id`,
`project_name`, `reason` (`review_due`, `pending_decision` o `inactive`) i `detail`.
Regles a [AUTOMATIONS](AUTOMATIONS.md).

`POST /api/v1/daily-summary/send` envia el resum d'avui a Telegram ara mateix, fora del
registre diari (pot repetir-se). Telegram real **no verificat**.

## Garmin en directe (D033)

Disseny, regles i seguretat a [COACH](COACH.md). Les quatre rutes **només llegeixen**: cada
petició consulta Garmin en aquell moment i **no es desa res**. Són les mateixes operacions que
les eines `garmin_*` ([MCP_CONTRACT](MCP_CONTRACT.md)) i responen igual. Unitats al nom del
camp (`_seconds`, `_meters`, `_bpm`, `_ms`, `_kcal`, `_brpm` = respiracions per minut); un
valor que Garmin no dona és `null`.

- **`day`**: `date`, `sleep` (`duration_seconds`, `deep_seconds`, `light_seconds`,
  `rem_seconds`, `awake_seconds`, `nap_seconds`, `score`, `score_qualifier`, `start_local`,
  `end_local`, `need_minutes`, `awake_count`, `avg_sleep_stress`, `avg_heart_rate_bpm`,
  `avg_respiration_brpm`), `hrv` (`last_night_avg_ms`, `last_night_5min_high_ms`,
  `weekly_avg_ms`, `status`, `baseline_low_ms`, `baseline_high_ms`), `heart_rate`
  (`resting_bpm`, `min_bpm`, `max_bpm`), `stress` (`avg_level`, `max_level`, `qualifier`,
  `rest_seconds`, `low_seconds`, `medium_seconds`, `high_seconds`), `body_battery` (`min`,
  `max`, `charged`, `drained`, `latest`), `respiration` (`avg_brpm`, `min_brpm`, `max_brpm`),
  `steps`, `intensity_minutes` (`moderate`, `vigorous`, `goal`) i `calories` (`total_kcal`,
  `active_kcal`, `resting_kcal`). Un bloc sense dades és `null`, no un error; `hrv` és `null`
  només si no té cap valor. Els nivells d'estrès negatius (Garmin: «no mesurat») són `null`.
- **`trend`**: `days`, una fila per dia del rang amb `date`, `sleep_seconds`, `sleep_score`,
  `hrv_last_night_ms`, `hrv_status`, `resting_hr_bpm`, `stress_avg`, `body_battery_max`,
  `body_battery_min` i `steps`; i `averages` amb els mateixos camps numèrics, calculats només
  sobre els dies que tenen el valor (`null` si cap). `start_date ≤ end_date`, com a màxim 28
  dies comptant els dos extrems.
- **`activities`**: la més recent primer; cada una amb `id` (text de dígits), `name`, `type`,
  `start_local`, `duration_seconds`, `distance_meters`, `elevation_gain_meters`, `avg_hr_bpm`,
  `max_hr_bpm`, `aerobic_effect`, `anaerobic_effect`, `training_effect_label`,
  `training_load` i `calories_kcal`.
- **`activities/{id}`**: el mateix més `moving_duration_seconds`, `elevation_loss_meters`,
  `min_hr_bpm`, `hr_zones_seconds` (`zone_1`…`zone_5`, o `null`), `avg_run_cadence_spm`,
  `max_run_cadence_spm`, `avg_power_watts`, `max_power_watts`, `normalized_power_watts`,
  `avg_speed_mps`, `avg_pace_seconds_per_km` i `splits` (fins a 20: `type`, `count`,
  `duration_seconds`, `distance_meters`, `elevation_gain_meters`, `avg_hr_bpm`, `max_hr_bpm`,
  `avg_pace_seconds_per_km`). El ritme (`avg_pace_seconds_per_km`) només es calcula per a
  activitats a peu (córrer, caminar, excursió); per a la resta és `null`. El temps per zona només
  surt a la llista de Garmin: la ruta fa una segona petició amb les activitats del dia abans al dia
  després i hi busca el mateix id; si falla o no hi és, `hr_zones_seconds` és `null`.

Si falla qualsevol de les peticions principals a Garmin, la ruta retorna l'error sencer, sense
resultats parcials ([COACH](COACH.md)). Paràmetres de query desconeguts: 422 a totes quatre.

`name` és text escrit per l'usuari a Garmin: una sola línia de fins a 120 caràcters, sense
caràcters de control, invisibles de format, d'ús privat ni d'etiqueta, i és una dada, mai una
ordre. `type`, `status` i els altres codis de Garmin només surten si són `[A-Za-z0-9_]` (fins a
40); si no, `null`. No es retornen coordenades, noms de lloc, nom o imatge de perfil ni
identificadors de compte.

## Gimnàs (D034)

**Estat:** **desplegat el 2026-12-02** (evidència a [CURRENT_STATE](CURRENT_STATE.md)). Les cinc rutes són sota
`/api/v1/gym/` i són les úniques que accepta un token de l'app (`audience = gym`, vegeu
[Autenticació](#autenticació)); un token `full` també les pot cridar. **El contracte complet
(camps de cada element, valors permesos, regles del servidor, codis de rebuig i cursor) és a
[GYM_APP](GYM_APP.md#contracte-tècnic)** i no es repeteix aquí. Resum:

- `POST /gym/sync` és l'única ruta amb un límit de cos de **256 KiB** (les altres, 16 KiB).
  Fins a 200 exercicis, 100 plantilles, 25 entrenaments i 300 sèries per entrenament. Cada
  element és independent; guanya l'última versió segons `updated_at`. Repetir un lot no canvia
  res. La resposta classifica cada element a `accepted`, `stale` o `rejected` (amb un `reason`:
  `invalid_item`, `future_updated_at`, `id_conflict`, `unknown_exercise`, `unknown_template` o
  `external_id_conflict`); `current` porta la versió desada de cada `stale`, perquè el mòbil
  l'adopti.
- `GET /gym/changes` pagina amb un **cursor opac** (versió 2, lligat a la base de dades). Un cursor
  d'una altra base o d'una versió antiga retorna `422 invalid_cursor` i el client torna a
  començar sense cursor.
- `summary`, `exercise-history` i `workouts` són les operacions de les eines MCP d'entrenament i
  responen igual; camps i límits a [MCP_CONTRACT](MCP_CONTRACT.md#eines-dentrenament-del-gimnàs-d034).
  Dates de calendari a Europe/Madrid, setmanes de dilluns a diumenge.
- Errors: `invalid_gym_sync`, `invalid_gym_changes`, `invalid_cursor` i `invalid_gym_filter` (422),
  `request_too_large` (413) i `insufficient_scope` (403, token de l'app fora del gimnàs).

## Formats comuns

**Dates de calendari**: `YYYY-MM-DD`, sense hora, interpretades a Europe/Madrid
(`due_date`, `due_before`, `review_at`, `snoozed_until`, `date`). Dates impossibles com
`2030-02-30` es rebutgen. Instants (`created_at`…) en ISO 8601 UTC. Motiu a
[DATA_MODEL](DATA_MODEL.md).

**Llistats**: `limit` d'1 a 200 (per defecte 50). Si hi ha més resultats que el límit, la
resposta porta `truncated: true`; no hi ha paginació, cal afinar els filtres.
`include_inactive` accepta `true` o `false`.

## Idempotència opcional

Aplica a `POST` de projectes, tasques, notes, assignatures i documents. Els grups (`PUT`) no la
necessiten perquè s'identifiquen per la seva clau natural. Sense clau, cada POST crea un registre nou,
encara que el contingut sigui igual. Amb clau, identificador ASCII `[A-Za-z0-9._:-]`
d'1–128 caràcters, es garanteix un únic registre per propietari/clau i tipus. Mateix
contingut retorna el mateix registre (201); contingut diferent retorna 409. Els camps
omesos compten amb el seu valor per defecte (ometre `description` equival a `""`).
La clau viu a la capçalera HTTP, no al JSON. La retenció dura tant com el registre;
no hi ha eliminació ni expiració de claus. Les edicions (`PATCH`) no porten clau.

No hi ha retries automàtics de POST sense clau. Si la connexió es talla o
caduca el timeout després del commit, el client pot rebre un error tot i haver-se
desat el registre. Només reintentar amb la mateixa clau permet deduplicar-lo.

## Errors i límits

Cos HTTP d'error: `{"error":"code"}`. 400 JSON invàlid o HTTPS requerit,
401 credencial invàlida/caducada, 403 origen prohibit, 404 recurs/ruta absent,
409 conflicte d'idempotència o de versió, 413 cos >16 KiB (>256 KiB a `gym/sync`; >1 MiB a `/mcp` i a
les rutes de documents, sempre després d'autenticar: sense credencial vàlida, 401), 415 Content-Type incorrecte,
422 dades/clau/UUID invàlids, 429 Garmin limita peticions, 502 Telegram o Garmin han fallat, 503 configuració incompleta o
servei no disponible. Errors inesperats es redueixen a 503 sense detall intern.

| Codi | Estat | Quan |
| --- | --- | --- |
| `invalid_project`, `invalid_project_id` | 422 | Alta o UUID de projecte invàlids |
| `invalid_project_filter`, `invalid_project_update` | 422 | Filtres del llistat o canvis invàlids (o cap canvi) |
| `invalid_task`, `invalid_task_filter`, `invalid_task_update` | 422 | Alta, filtres o canvis de tasca invàlids |
| `invalid_note`, `invalid_note_filter`, `invalid_note_update` | 422 | Alta, filtres o canvis de nota invàlids |
| `invalid_summary_date` | 422 | `date` del resum invàlida |
| `invalid_course`, `invalid_course_id` | 422 | Alta o UUID d'assignatura invàlids |
| `invalid_course_filter`, `invalid_course_update` | 422 | Filtres del llistat o canvis d'assignatura invàlids (o cap canvi) |
| `invalid_course_group` | 422 | Dades de grup invàlides |
| `project_not_found` | 404 | Projecte inexistent o d'un altre propietari (també en vincular-hi una tasca o nota) |
| `course_not_found` | 404 | Assignatura inexistent o d'un altre propietari (també en vincular-hi una tasca, nota o grup) |
| `task_not_found`, `note_not_found` | 404 | Tasca o nota inexistent o d'un altre propietari |
| `invalid_document`, `invalid_document_id`, `invalid_document_filter`, `invalid_document_update` | 422 | Alta, lectura, filtres o canvis de document invàlids (vegeu [DOCUMENTS](DOCUMENTS.md#errors)) |
| `document_not_found` | 404 | Document (o versió) inexistent o d'un altre propietari |
| `document_version_conflict` | 409 | `expected_version` no coincideix amb la versió actual |
| `document_version_limit` | 409 | El document ja té 500 versions desades i el canvi és de títol o text |
| `document_limit_reached` | 422 | L'usuari ja té 1.000 documents (de qualsevol estat) |
| `idempotency_conflict` | 409 | Mateixa clau amb contingut diferent |
| `telegram_failed` | 502 | Telegram no ha acceptat el missatge |
| `telegram_not_configured` | 503 | Falten `TELEGRAM_BOT_TOKEN` o `TELEGRAM_CHAT_ID` vàlids |
| `invalid_gym_sync`, `invalid_gym_changes`, `invalid_gym_filter` | 422 | Cos de sincronització, paràmetres de `changes` o filtres de les lectures del gimnàs invàlids |
| `invalid_cursor` | 422 | Cursor de `changes` mal format, d'una altra base de dades o d'una versió antiga: tornar a començar sense cursor |
| `insufficient_scope` | 403 | Token limitat a l'app (`gym`) a una ruta que no és `/api/v1/gym/*` (documents i `/mcp` inclosos) |
| `invalid_garmin_input` | 422 | Data impossible o mal formada, rang invertit o de més de 28 dies, `limit` fora d'1–50, id no numèric |
| `garmin_activity_not_found` | 404 | Garmin no té aquesta activitat |
| `garmin_rate_limited` | 429 | Garmin ha respost 429; no reintentar en bucle |
| `garmin_key_rejected` | 502 | Garmin rebutja la clau (caducada o esborrada) o el token renovat |
| `garmin_unavailable` | 502 | Error de xarxa, temps esgotat (10 s), resposta de més d'1 MiB, redirecció, 5xx o resposta inesperada |
| `garmin_not_configured` | 503 | Falta el secret `GARMIN_API_KEY` o no té un format vàlid |

Un recurs d'un altre propietari respon igual que un d'inexistent: no es revela si existeix.

Sense CORS habilitat per a una app web; l'origen de desenvolupament MCP es pot
autoritzar explícitament. Respostes privades no emmagatzemables (`Cache-Control: no-store`).

## Autenticació

Totes les rutes privades (`/api/v1/…` i `/mcp`) requereixen
`Authorization: Bearer <token>`, amb una d'aquestes credencials:

- **Access token OAuth** (`jvs_at_…`, 1 h), obtingut amb el flux de D023. És la via
  principal; API i MCP accepten els mateixos tokens. Un token normal (`audience = full`)
  dona accés complet al propietari. **Excepció (D034, G4):** un token d'una connexió creada
  amb l'adreça de retorn exacta `<origen>/gym/callback` (`audience = gym`, decidit pel
  servidor) només funciona a `/api/v1/gym/*`; a `/mcp`, `/api/v1/garmin/*` i la resta respon
  `403 insufficient_scope`.
- **Token fix de desenvolupament** (D013/D022), opcional: només funciona si està configurat
  i vigent; serveix per a scripts i verificacions.

Tot 401 inclou la capçalera que indica als clients OAuth on començar (RFC 9728):
`WWW-Authenticate: Bearer realm="jarvis", resource_metadata="<origen>/.well-known/oauth-protected-resource"`.

## Endpoints OAuth (D023, desplegats; verificats amb Claude web/app)

Públics, sense token. Flux pas a pas a [ARCHITECTURE](ARCHITECTURE.md). Les respostes
porten `Cache-Control: no-store` i `Referrer-Policy: no-referrer` (les pàgines HTML,
`same-origin`: amb `no-referrer` el navegador enviaria `Origin: null` amb el formulari).

| Mètode i ruta | Entrada | Resposta |
| --- | --- | --- |
| GET /.well-known/oauth-protected-resource (i `…/mcp`) | Cap | 200 RFC 9728: `resource` = `<origen>/mcp`, `authorization_servers` = [`<origen>`] |
| GET /.well-known/oauth-authorization-server | Cap | 200 RFC 8414: `issuer`, endpoints, PKCE `S256`, auth `none`, scope `offline_access` |
| POST /oauth/register | JSON amb `redirect_uris` (1–5), `client_name?` | 201 amb `client_id` signat; no es desa res (DCR, RFC 7591) |
| GET /oauth/authorize | `client_id`, `redirect_uri`, `response_type=code`, `code_challenge`, `code_challenge_method=S256`, `state?`, `resource?` | 200 pantalla HTML de consentiment |
| POST /oauth/authorize | Formulari de la pantalla amb la casella `confirmed=yes`; capçalera `Origin` igual al propi origen | 303 cap a GitHub |
| GET /oauth/callback | `code` i `state` de GitHub | 302 al `redirect_uri` del client amb `code`, `state` i `iss` |
| POST /oauth/token | Formulari urlencoded: `grant_type`, `client_id`, `resource?` i `code` + `code_verifier` + `redirect_uri` o `refresh_token` | 200 `access_token`, `token_type: "Bearer"`, `expires_in: 3600`, `refresh_token`, `scope` |

Adreces de retorn admeses: `<origen>/gym/callback` (l'app de gimnàs, D034, que dona un token
limitat), els callbacks de Claude (`https://claude.ai/api/mcp/auth_callback`
i la variant `claude.com`) o loopback `http://localhost` / `http://127.0.0.1` (Claude Code). En loopback el port
pot ser diferent del registrat (RFC 8252); host, camí i la resta han de coincidir.
`resource`, si s'envia, ha de ser aquest servidor. Cada refresc retorna un refresh token nou.

**Regla de navegació (D034).** Quan el navegador envia capçaleres `Sec-Fetch-*`, `GET
/oauth/authorize`, `POST /oauth/authorize` i `GET /oauth/callback` només s'accepten com a
**navegació de pàgina completa** (el `POST`, a més, del mateix origen); si no, 403 amb una pàgina
HTML. Un client sense aquestes capçaleres conserva les comprovacions anteriors. La pantalla
de consentiment de l'app de gimnàs envia `Cross-Origin-Opener-Policy: noopener-allow-popups`.
`Origin` del mateix origen només s'accepta a `/api/v1/gym/*`, `POST /oauth/token` i `POST
/oauth/register`. Motius a [SECURITY_PRIVACY](SECURITY_PRIVACY.md#app-de-gimnàs-d034).

Errors en format OAuth `{"error":"code"}`: `invalid_redirect_uri` (400, registre),
`invalid_client` (401, `client_id` no vàlid), `invalid_grant` (400, codi o refresh token
no vàlid, caducat, reutilitzat o d'un altre client), `invalid_target` (400, `resource`
aliè) i `unsupported_grant_type` (400). Els errors de `/oauth/authorize` i
`/oauth/callback` es mostren en una pàgina HTML (400/403, o 502 si GitHub no respon) i
mai es redirigeixen. Altres `/.well-known/*` → 404. Configuració OAuth incompleta →
503 `oauth_not_configured`. Límits de cos i Content-Type iguals que l'API.
