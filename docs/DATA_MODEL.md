# Model de dades

Estat d'aplicació i verificació a [CURRENT_STATE](CURRENT_STATE.md); semàntica pública
als contractes [API](API_CONTRACT.md) i [MCP](MCP_CONTRACT.md).

**Estat:** les migracions 001–003 (`projects`, `oauth_grants`, `tasks`, `notes`,
`summary_runs`) són **aplicades a Neon** i les fa servir el Worker publicat (003 des del
2026-11-25). La migració `004_courses.sql` (D028: `courses`, `course_groups` i `course_id`
a tasques i notes) està **aplicada a Neon** des del 2026-11-25 (permisos runtime verificats
amb `db:verify`) i la fa servir el Worker publicat.

## Projectes: `projects`

Creada a `migrations/001_projects.sql` i ampliada a `003`:

| Camp | Tipus i regla |
| --- | --- |
| id | UUID, PK generada al servei |
| owner_id | UUID NOT NULL, derivat del token; sense taula d'usuaris |
| name | varchar(200), NOT NULL, no buit |
| description | varchar(2000), NOT NULL, per defecte buit |
| status | text: `active` (en creació), `paused`, `completed`, `archived` (003) |
| priority | text NOT NULL: `low`, `normal` (per defecte), `high` (003) |
| review_at | date nullable: dia en què un projecte pausat torna a aparèixer (003) |
| snoozed_until | date nullable: «no m'ho recordis fins a X» (003) |
| last_activity_at | timestamptz NOT NULL: última edició del projecte o de les seves tasques/notes (003) |
| current_state | varchar(2000) NOT NULL, per defecte buit: «on som, què bloqueja, següent pas»; se sobreescriu (005, D031) |
| current_state_updated_at | timestamptz nullable: quan va canviar de veritat `current_state` (005) |
| created_at / updated_at | timestamptz, NOT NULL, per defecte now() |
| idempotency_key | varchar(128), nullable; format ASCII acotat |
| request_hash | SHA-256 hexadecimal, NOT NULL; contingut canònic validat |

UNIQUE(owner_id, idempotency_key) garanteix una sola fila per clau del propietari;
els NULL no es dedupliquen. La mateixa fila conserva projecte i idempotència.
El replay no modifica contingut ni dates. 003 afegeix `UNIQUE (id, owner_id)`, necessari
per a la clau forana composta (vegeu més avall). En canviar a un estat diferent de
`paused`, el servei esborra `review_at`. Els projectes no s'esborren: s'arxiven.
En aplicar 003, `last_activity_at` s'omple amb l'`updated_at` de cada projecte existent.
`current_state_updated_at` només canvia quan el text de `current_state` canvia (enviar el
mateix text no el mou; buidar-lo sí que compta com a canvi). Els projectes existents reben
`current_state` buit i data nul·la en aplicar 005.

## Tasques: `tasks` (003)

| Camp | Tipus i regla |
| --- | --- |
| id | UUID, PK generada al servei |
| owner_id | UUID NOT NULL, derivat del token |
| project_id | UUID nullable; tasca solta si és NULL |
| course_id | UUID nullable; assignatura de la tasca (004). Pot tenir projecte, assignatura, tots dos o cap |
| title | varchar(300) NOT NULL, no buit |
| notes | varchar(4000) NOT NULL, per defecte buit |
| status | text: `open` (per defecte), `done`, `cancelled` |
| priority | text: `low`, `normal` (per defecte), `high` |
| due_date | date nullable: dia de venciment, sense hora |
| completed_at | timestamptz nullable; el posa el servidor en passar a `done` i l'esborra si es reobre |
| created_at / updated_at | timestamptz NOT NULL |
| idempotency_key / request_hash | com a `projects`; UNIQUE(owner_id, idempotency_key) |

Un `CHECK` garanteix que `completed_at` existeix si i només si `status = 'done'`.
Les tasques no s'esborren: es cancel·len. Índex `(owner_id, status, due_date)` per als
llistats i el resum, i `(owner_id, course_id)` (004) per als lliuraments d'una assignatura.

## Notes (memòria explícita): `notes` (003)

| Camp | Tipus i regla |
| --- | --- |
| id | UUID, PK generada al servei |
| owner_id | UUID NOT NULL, derivat del token |
| project_id | UUID nullable |
| course_id | UUID nullable; assignatura de la nota (004). No es pot canviar després |
| kind | text: `decision` (confirmada), `open_question` (decisió pendent), `fact`, `preference`, `note`, `update` (entrada del registre d'una sessió, 005) |
| content | varchar(4000) NOT NULL, no buit |
| source | varchar(200) NOT NULL, per defecte buit: d'on ve la informació, en text lliure |
| source_type | text NOT NULL: `conversation` (per defecte), `gmail`, `calendar`, `drive`, `notion`, `web`, `other` (005) |
| source_ref | varchar(500) NOT NULL, per defecte buit: enllaç o identificador de l'original (005) |
| source_date | date nullable: quan es va escriure l'original (005) |
| status | text: `active` (per defecte) o `inactive` |
| created_at / updated_at | timestamptz NOT NULL |
| idempotency_key / request_hash | com a `projects`; UNIQUE(owner_id, idempotency_key) |

**Oblidar = desactivar.** «Oblida X» posa `status = 'inactive'`: la nota deixa de sortir a
les cerques i al resum, però no s'esborra i es pot recuperar tornant-la a `active`.
L'esborrat definitiu només el fa el desenvolupador amb la purga (vegeu
[Cicle de vida de les dades](#cicle-de-vida-de-les-dades)).

**Registre del projecte (D031).** Una nota `update` diu què va passar en una sessió de treball;
Claude la desa quan l'usuari diu «tanca la sessió». Com que és una nota, té cerca, exportació,
oblit i purga sense codi nou. **Procedència (D031):** quan el contingut ve d'un connector de
Claude (un correu, un esdeveniment, un document), `source_type`, `source_ref` i `source_date`
permeten tornar a l'original amb el connector en lloc de processar-lo de nou. Exemple: «l'examen
val el 40%», `source_type = gmail`, `source_ref = <id del missatge>`. Els esdeveniments del
calendari, els correus i els documents **no es copien** a Jarvis (D030).

## Assignatures: `courses` (004, D028)

| Camp | Tipus i regla |
| --- | --- |
| id | UUID, PK generada al servei |
| owner_id | UUID NOT NULL, derivat del token |
| name | varchar(200) NOT NULL, no buit (p. ex. «Sistemes Operatius») |
| code | varchar(40) NOT NULL, per defecte buit (codi oficial de l'assignatura) |
| term | varchar(60) NOT NULL, per defecte buit; text lliure, p. ex. «2026-27 T1» |
| notes | varchar(4000) NOT NULL, per defecte buit |
| status | text: `active` (per defecte) o `archived` |
| created_at / updated_at | timestamptz NOT NULL |
| idempotency_key / request_hash | com a `projects`; UNIQUE(owner_id, idempotency_key) |

També `UNIQUE (id, owner_id)` per a les claus foranes compostes. Les assignatures no
s'esborren: s'arxiven.

## Grups d'assignatura: `course_groups` (004, D028)

| Camp | Tipus i regla |
| --- | --- |
| id | UUID, PK generada al servei |
| owner_id | UUID NOT NULL, derivat del token |
| course_id | UUID NOT NULL; clau forana composta `(course_id, owner_id)` → `courses` |
| kind | text: `theory`, `seminar`, `lab` o `other` |
| label | varchar(60) NOT NULL, per defecte buit (p. ex. «S102») |
| teacher | varchar(200) NOT NULL, per defecte buit |
| schedule | varchar(300) NOT NULL, per defecte buit; text lliure, sense model d'horari |
| location | varchar(200) NOT NULL, per defecte buit |
| status | text: `active` (per defecte) o `inactive` |
| created_at / updated_at | timestamptz NOT NULL |

`UNIQUE (course_id, kind, label)`: un grup s'identifica per assignatura, tipus i etiqueta.
Tornar-lo a desar l'actualitza en lloc de duplicar-lo (*upsert* per clau natural,
explicat a [ARCHITECTURE](ARCHITECTURE.md)); per això no té clau d'idempotència.

**Lliuraments i exàmens són tasques** amb `course_id` (tenen venciment, estat i surten al
resum), i **el context acadèmic són notes** amb `course_id` (p. ex. «l'examen final val el
40%»). Així no calen taules noves per a cada cosa. No hi ha model d'horari estructurat,
professorat com a entitat ni qualificacions.

## Registre del resum diari: `summary_runs` (003)

| Camp | Tipus i regla |
| --- | --- |
| owner_id + summary_date | PK composta: una fila per propietari i dia (data de Madrid) |
| status | text: `sending`, `sent`, `skipped` (res a dir, no s'envia), `failed` (rebutjat per Telegram, es pot reintentar), `unknown` (sense resposta, no es reintenta) |
| attempts | integer NOT NULL, per defecte 1; com a màxim 3 intents al dia |
| updated_at | timestamptz NOT NULL |

És estat operatiu, no dades de l'usuari: garanteix com a màxim un missatge de Telegram al
dia encara que el cron es dispari diversos cops. Funcionament a
[ARCHITECTURE](ARCHITECTURE.md) i regles a [AUTOMATIONS](AUTOMATIONS.md).

## Dates de calendari i instants

Hi ha dos tipus de temps i no es barregen:

- **Instants** (`timestamptz`: `created_at`, `last_activity_at`, `completed_at`…): un moment
  exacte, desat en UTC i retornat en ISO 8601 amb `Z`.
- **Dates de calendari** (`date`: `due_date`, `review_at`, `snoozed_until`, `summary_date`):
  un dia, sense hora ni zona horària, en format `YYYY-MM-DD`.

Una data de venciment és «aquell dia», no «aquell dia a les 00:00 UTC». Si es desés com a
instant, una tasca per al dia 20 podria aparèixer com a dia 19 segons la zona de qui la
llegeix. Per això `due_date` és `date` i «avui» el calcula el servidor a **Europe/Madrid**
(`madridDate` de `src/validation.js`, amb el canvi d'hora resolt per `Intl`). Exemple:
a les 00:30 del 21 de novembre a Madrid (23:30 UTC del 20), una tasca amb `due_date`
2026-11-20 ja és vençuda. Les dates impossibles (2026-02-30) es rebutgen. Només hi ha una zona horària.

## Clau forana composta

`tasks` i `notes` declaren `FOREIGN KEY (project_id, owner_id) REFERENCES projects (id,
owner_id)` i, des de 004, el mateix amb `(course_id, owner_id)` → `courses`; els grups
apunten igual a la seva assignatura. Una **clau forana** és una regla de la BD que impedeix apuntar a una fila que no
existeix. En incloure `owner_id`, el projecte ha de ser també del mateix propietari: la BD
mateixa rebutja lligar una tasca al projecte d'un altre, encara que el codi s'equivoqués.
Si `project_id` o `course_id` és NULL, la regla no s'aplica (tasca o nota sense projecte o
sense assignatura). Les consultes
també filtren per propietari; vegeu [ARCHITECTURE](ARCHITECTURE.md).

## Connexions OAuth: `oauth_grants` (D023, desplegat i verificat)

Definida a `migrations/002_oauth_grants.sql`. Un **grant** és una connexió autoritzada:
cada cop que l'usuari aprova un client (per exemple, Claude web) amb GitHub es crea una
fila, que acompanya aquella connexió des del codi d'un sol ús fins als tokens renovats.
Flux complet a [ARCHITECTURE](ARCHITECTURE.md).

| Camp | Tipus i regla |
| --- | --- |
| id | UUID, PK generada al servidor |
| owner_id | UUID NOT NULL; sempre `DEV_OWNER_ID`, sense taula d'usuaris |
| client_hash | char(64) NOT NULL, SHA-256 del `client_id` |
| redirect_uri | varchar(300) NOT NULL, adreça de retorn registrada |
| code_hash | char(64) NOT NULL UNIQUE, SHA-256 del codi d'autorització |
| code_challenge | char(43) NOT NULL, repte PKCE S256 |
| code_expires_at / code_used_at | timestamptz; caducitat (60 s) i ús únic del codi |
| access_hash / access_expires_at | char(64) UNIQUE nullable; access token vigent (1 h) |
| refresh_hash / refresh_expires_at | char(64) UNIQUE nullable; refresh token vigent (30 dies) |
| previous_refresh_hash / refresh_rotated_at | char(64) UNIQUE nullable; token anterior a la rotació i quan es va fer |
| superseded_refresh_hash | char(64) UNIQUE nullable; token substituït per un reintent, per detectar dos posseïdors |
| revoked_at | timestamptz nullable; connexió revocada |
| audience | text NOT NULL, `full` (per defecte) o `gym` (006, G4); l'estableix el servidor en crear la connexió, segons l'adreça de retorn, i **el rol runtime no el pot canviar** |
| created_at | timestamptz NOT NULL, per defecte now() |

Els hashes són SHA-256 hexadecimals validats amb `CHECK`. **Mai es desen codis ni tokens
en clar**: Jarvis només necessita comparar el hash del que rep, i així una còpia filtrada
de la BD no dona accés. No hi ha taula de clients (el `client_id` és un registre signat)
ni d'usuaris.

## Entrenaments de gimnàs: `gym_*` (006–007, D034)

**Estat:** implementades a `migrations/006_gym.sql` i `007_gym_sync_epoch.sql`; **aplicades a
Neon el 2026-12-02** (`db:migrate` i `db:verify`, vegeu [CURRENT_STATE](CURRENT_STATE.md)). Disseny i contracte a [GYM_APP](GYM_APP.md); els fitxers de migració porten els comentaris
detallats. Els identificadors són **UUID generats pel mòbil** (`crypto.randomUUID()`): fan de
clau d'idempotència de la sincronització, així que enviar dues vegades el mateix element no pot
crear duplicats. Pesos en kg i instants en UTC. Totes les taules porten `owner_id` i claus
foranes compostes `(id, owner_id)`, com la resta.

| Taula | Camps principals |
| --- | --- |
| `gym_exercises` | `name` (1–100), `kind` (`weight_reps`, `bodyweight_plus`, `reps_only`, `duration`), `muscle_group` (14 valors), `secondary_muscles` (llista, pot ser nul: «no definit», l'app dedueix pel nom), `rest_seconds` (0–3600), `status` (`active`/`archived`) |
| `gym_templates` | `name`, `folder`, `exercises` (JSON: llista ordenada de `{exercise_id, sets, rest_seconds}`, màxim 50), `status` |
| `gym_workouts` | `name`, `started_at`, `ended_at` (no anterior a l'inici), `template_id` (clau composta amb el propietari), `notes` (2.000), `source` (`app`/`hevy`), `external_id` (únic per propietari quan no és nul), `status` (`done`/`discarded`) |
| `gym_sets` | `workout_id`, `exercise_id` (claus compostes), `exercise_order`, `set_number`, `kind` (`normal`, `warmup`, `drop`, `failure`), `weight_kg` (numèric, es desa tal com arriba; pot ser negatiu per a exercicis assistits), `reps`, `seconds`, `rpe` (1–10 en passos de 0,5), `notes` (1.000), `completed_at`, `status` (`active`/`discarded`) |
| `gym_sync_epoch` (007) | Una sola fila: `epoch`, un UUID aleatori que identifica **aquesta** base de dades |

Exercicis, plantilles i entrenaments porten a més `updated_at` (el posa el mòbil i decideix quina
versió guanya) i `received_at` (el posa **el servidor**, mai el mòbil; és el que fa servir la
purga). Els tres duen també el **marcador de recepció** `received_xid` (id de la transacció que
l'ha escrit, `pg_current_xact_id()`) i `received_seq` (número d'una seqüència `gym_receive_seq`
compartida): el cursor de `GET /api/v1/gym/changes` recorre les files en aquest ordre i només
retorna les d'una transacció més antiga que qualsevol altra en curs. Per què no un instant: moltes
files d'una mateixa petició comparteixen instant, i els números de seqüència es donen abans del
`COMMIT`, de manera que una transacció lenta podria confirmar un número baix després que un lector
l'hagi superat. Ordenant per transacció cada pàgina és definitiva. `gym_sets` no té marcador:
viatja sempre dins del seu entrenament.

**Identificador de BD (007).** El cursor és una posició que només té sentit a la base de dades que
l'ha generat. `gym_sync_epoch.epoch` s'escriu dins de cada cursor; si algú restaura una còpia en
una BD nova, aquesta té un valor diferent (la migració es torna a executar) i els cursors dels
mòbils es refusen amb `422 invalid_cursor`, de manera que l'app ho torna a descarregar tot.
**No és a la còpia** (només es copien les dades de l'usuari). El rol runtime només el pot llegir.

**Res s'esborra des de l'aplicació:** exercicis i plantilles s'arxiven, entrenaments i sèries es
descarten. El rol runtime **no té `DELETE`** a cap taula `gym_*` i no pot canviar `owner_id`, ni
l'entrenament d'una sèrie (permisos `UPDATE` per columnes, vegeu més avall). Només
`npm run data:purge` esborra de debò (cicle de vida, més avall).

## Documents: `documents` i `document_versions` (008, D035)

**Estat:** implementades a `migrations/008_documents.sql` (branca `feat/documents`); **no
aplicades a Neon**. Contracte i regles a [DOCUMENTS](DOCUMENTS.md); el fitxer de migració porta
els comentaris detallats.

| Taula | Camps principals |
| --- | --- |
| `documents` | `project_id` **o** `course_id` (com a màxim un; cap si `kind` és `profile`), `kind` (`profile`, `reference`, `note`), `title` (1–200 caràcters, una línia: sense caràcters de control, U+2028/U+2029 ni controls bidireccionals), `content` (Markdown, 0–100.000 caràcters), `tags` (fins a 10; `a-z`, xifres i guions, 1–40), `status` (`active`/`archived`), `version` (≥ 1), `created_at`, `updated_at` (qualsevol canvi), `content_updated_at` (quan es va desar la versió actual), clau d'idempotència i empremta; `search_vector` (columna generada per PostgreSQL per a la cerca, mai escrita per l'aplicació ni per la còpia) |
| `document_versions` | `document_id`, `owner_id`, `version`, `title`, `content`, `created_at` (quan es va desar aquella versió); clau primària `(document_id, version)` |

Cada canvi de títol o de text desa la versió anterior a `document_versions` i suma 1 a
`version` **en una sola sentència SQL** (`UPDATE_DOCUMENT` a `src/domain-repository.js`, explicat a
[ARCHITECTURE](ARCHITECTURE.md#documents-versió-i-canvi-en-una-sola-sentència-d035)); canviar
etiquetes, tipus, estat o enllaços no en crea cap. «Caràcters» vol dir punts de codi Unicode,
com `char_length` de PostgreSQL (un emoji compta 1). La BD comprova amb `CHECK` tot el que pot:
tipus, estat, mides, format i nombre d'etiquetes, un sol enllaç, perfil sense enllaç i
`version ≥ 1`; i amb claus foranes compostes que el projecte, l'assignatura i el document d'una
versió són del mateix propietari. Índexs: `(owner_id, status, updated_at)` per als llistats, per
projecte i per assignatura, GIN sobre `tags` i GIN sobre `search_vector` per a la cerca.
`search_vector` = `to_tsvector('simple', …)` del títol i el text després de convertir en espai cada
caràcter ASCII que no és lletra ni xifra, perquè camins, URL, correus i dates es parteixin en
paraules ([DOCUMENTS](DOCUMENTS.md#detalls-fixats-en-implementar-2026-12-04)).

**Límits de creixement** (comprovats a l'SQL que escriu): 1.000 documents per usuari i 500
versions desades per document; la purga retalla les versions antigues
([DOCUMENTS](DOCUMENTS.md#límits-de-creixement)).

## Permisos del rol runtime

El Worker es connecta amb el rol `jarvis_runtime`, que ho concedeix `npm run db:migrate` i
ho comprova `npm run db:verify`. Mai té `DELETE` ni pot canviar l'esquema (DDL). A partir
de 003 els permisos d'actualització són **per columnes**: només pot modificar els camps
editables.

| Taula | `UPDATE` permès sobre |
| --- | --- |
| projects | idempotency_key, name, description, status, priority, review_at, snoozed_until, updated_at, last_activity_at, current_state, current_state_updated_at (005) |
| tasks | idempotency_key, title, notes, status, priority, due_date, project_id, course_id (004), completed_at, updated_at |
| notes | idempotency_key, content, kind, status, updated_at, source_type, source_ref, source_date (005) |
| summary_runs | status, attempts, updated_at |
| courses (004) | idempotency_key, name, code, term, notes, status, updated_at |
| course_groups (004) | teacher, schedule, location, status, updated_at |
| oauth_grants | `code_used_at`, `access_hash`, `access_expires_at`, `refresh_hash`, `refresh_expires_at`, `previous_refresh_hash`, `superseded_refresh_hash`, `refresh_rotated_at`, `revoked_at` (006: abans era la taula sencera; ara ni `owner_id`, ni l'adreça de retorn, ni `audience` es poden canviar) |
| gym_exercises (006) | name, kind, muscle_group, secondary_muscles, rest_seconds, status, updated_at, received_at, received_xid, received_seq |
| gym_templates (006) | name, folder, exercises, status, updated_at, received_at, received_xid, received_seq |
| gym_workouts (006) | name, started_at, ended_at, template_id, notes, source, external_id, status, updated_at, received_at, received_xid, received_seq |
| gym_sets (006) | exercise_id, exercise_order, set_number, kind, weight_kg, reps, seconds, rpe, notes, completed_at, status, received_at (no `workout_id` ni `owner_id`) |
| gym_sync_epoch (007) | cap (només `SELECT`) |
| documents (008) | idempotency_key, title, content, kind, tags, status, version, project_id, course_id, updated_at, content_updated_at |
| document_versions (008) | cap: una versió desada no es pot canviar mai (`SELECT` i `INSERT`) |

Totes tenen `SELECT` i `INSERT`. Així, ni amb un error de codi el runtime pot canviar
`owner_id`, `id`, `created_at` o `request_hash` d'una fila, ni el `course_id`, `kind` o
`label` d'un grup (canviar-los en faria un altre grup). Els permisos de 001–004 estan
aplicats a Neon (verificat amb `db:verify`), i els de 006–007 també (2026-12-02); els de 008
**no estan aplicats a Neon** (provats amb PostgreSQL local a `npm run test:ops`). Els
permisos negatius (inclosos els del gimnàs) s'han provat amb PostgreSQL local
(`npm run test:ops`, 1/1 el 2026-12-02).

Com que el runtime no té `DELETE`, les files d'`oauth_grants` caducades o revocades només
s'esborren amb la purga del desenvolupador (secció següent).

## Cicle de vida de les dades

Política de D027, aprovada per l'usuari el 2026-11-25 amb els valors implementats.

1. **Actiu:** l'estat normal.
2. **Descartat:** a l'aplicació (API, MCP, model) res s'esborra; es descarta: nota
   `inactive`, tasca `cancelled`, projecte o assignatura `archived`, grup `inactive`. És
   reversible.
3. **Purgat:** passat el període de retenció (30 dies per defecte, comptats des
   d'`updated_at`), el desenvolupador pot esborrar-ho definitivament amb
   `npm run data:purge`, amb el rol migrador, mai el Worker. Per defecte només
   **previsualitza** (executa tot en una transacció, la desfà i mostra el recompte per
   taula); només esborra amb `--confirm`, que exigeix indicar `--days N` explícitament. `--days 0`
   purga tot el que ja està descartat. Un argument mal escrit atura l'ordre.

Què esborra la purga, si el descart té més de N dies:

| Taula | S'esborra |
| --- | --- |
| notes | `inactive`, i totes les d'un projecte o assignatura que es purga |
| tasks | `cancelled` (les `done` es conserven com a historial), i totes les d'un projecte o assignatura que es purga |
| course_groups | `inactive`, i tots els d'una assignatura que es purga |
| projects | `archived`, amb totes les seves tasques i notes |
| courses | `archived`, amb els seus grups, tasques i notes |
| oauth_grants | connexions revocades, caducades o amb un codi mai bescanviat |
| summary_runs | files de dies anteriors al límit |
| gym_workouts i gym_sets (D034) | entrenaments `discarded`, amb les seves sèries; i les sèries `discarded` d'un entrenament que continua |
| gym_templates i gym_exercises (D034) | `archived` que cap altra cosa no fa servir (cap entrenament, sèrie o plantilla els referencia); els que encara s'usen es **conserven i l'ordre els informa** |
| documents i document_versions (D035) | documents `archived`, amb totes les seves versions. Un document que no s'esborra (sigui quin sigui el seu estat) i és d'un projecte o assignatura que es purga **es conserva**: només perd l'enllaç (`only unlinked`). A més, les versions desades de fa més de N dies **excepte les 50 més noves** de cada document (`document_versions_trimmed`) |

**Rellotge del gimnàs (D034).** Per als elements del gimnàs l'antiguitat es mesura amb
`received_at`, l'instant en què **el servidor** va acceptar l'última versió, i mai amb
`updated_at`, que l'escriu el mòbil. Si fos al revés, algú amb un token `gym` podria descartar
un entrenament amb un `updated_at` de fa mesos i fer que la purga següent l'esborrés de seguida,
saltant-se els 30 dies de marge de D027.

**Excepció:** una tasca o nota que pertany alhora a una cosa que es purga i a una que
continua viva (p. ex. un projecte arxivat i una assignatura activa) **no s'esborra**: només
perd l'enllaç amb el que desapareix. L'ordre n'informa a part («only unlinked»).

No toca els fitxers de còpia: s'han d'esborrar a mà (recomanació: no conservar còpies de més
de 90 dies quan hi hagi dades reals). Les connexions es poden llistar
(`npm run oauth:connections`) i revocar (`npm run oauth:revoke -- <id>` o `-- --all`) sense
SQL. Contra Neon (2026-11-25) només s'ha executat la purga en previsualització (tot a 0, res
esborrat) i el llistat de connexions; `data:purge --confirm` i `oauth:revoke` s'han provat
només sobre PostgreSQL local. Ordres a [DEVELOPMENT](DEVELOPMENT.md) i riscos a
[SECURITY_PRIVACY](SECURITY_PRIVACY.md).

## Còpia lògica (format 6)

`npm run db:backup` desa `projects`, `courses`, `course_groups`, `tasks`, `notes`, des del format 5 `gym_exercises`, `gym_templates`, `gym_workouts` i `gym_sets`, i des del format 6 `documents` i `document_versions` (amb el text sencer) en un
fitxer nou `backups/jarvis-<data>.json` (mai en sobreescriu cap; en clar i privat);
`npm run db:restore` restaura l'últim en una BD buida i reconstrueix l'esquema. La
restauració és una sola transacció: si falla, la BD queda buida. **Fora de la còpia:**
`oauth_grants` i `summary_runs`, perquè són estat operatiu; després de restaurar cal tornar
a executar `db:migrate` i tornar a connectar els clients.

Des de D035 s'escriu el **format 6** (format 5 més els documents i les seves versions); el
**format 5** es restaura sense documents. Des de D034 es va escriure el **format 5** (format 4 més les taules del gimnàs). El marcador de recepció
i l'identificador de BD **no hi són**: en restaurar, cada fila rep un marcador nou i la BD el seu
propi identificador. Els **formats 2, 3 i 4** encara es restauren, sense files de gimnàs. El
**format 4** es va escriure des de D031 i (afegeix `current_state`, `current_state_updated_at` i la
procedència de les notes). El **format 3** (abans de D031) es restaura amb els valors per
defecte (estat buit, procedència `conversation`). El **format 2** (abans de les assignatures) encara es pot restaurar: el que es va afegir
després pren el valor per defecte (sense assignatures, `course_id` buit). Requisit: que les
migracions amb què es va fer la còpia existeixin sense canvis. El format 1 antic
(`backups/projects.json`) ja no es pot restaurar. La còpia exigeix que la BD tingui totes
les migracions del codi: amb el codi de D028 cal migrar 004 abans de fer-ne. Format 3
provat amb PostgreSQL local; primera còpia format 3 de Neon feta el 2026-11-25 (restauració
de format 3 provada només en local). Procediment a
[DEVELOPMENT](DEVELOPMENT.md).

## Metadades operatives de migració

`jarvis_migrations`: version (PK), sha256 i applied_at. Només accessible al rol
migrador, no al runtime. `npm run db:migrate` aplica 001 i les migracions posteriors
(fins a 008) i registra cada revisió amb el seu checksum atòmicament amb l'esquema.
No és una funcionalitat d'usuari. A Neon hi ha aplicades 001–007 (la 006 i la 007, el 2026-12-02 amb el desplegament de D034). La 008 (documents) està implementada a `feat/documents` i **pendent d'aplicar**.
Còpia/restauració a [DEVELOPMENT](DEVELOPMENT.md), decisions D018–D019, D026 i D027.

## Model conceptual futur (no implementat)

Ja existeixen projectes amb estat i prioritat, tasques, decisions i preguntes obertes (com
a `notes`), memòria explícita i el registre d'enviaments del resum. Queda com a proposta:

- `activity_events`: historial d'accions (entitat, acció, moment, actor, canvis sanejats).
  Ara només es guarda `last_activity_at`.
- `reminder_state`: període mínim entre avisos del mateix tema. Ara només hi ha
  `snoozed_until` i el límit d'un resum al dia.
- `external_links`: provider, external_id, entity_type, entity_id, sync_timestamp. No
  duplicar calendaris sense necessitat.
- Decisions que en substitueixen d'altres (`supersedes_id`) i vigència (`valid_from/to`).
- Tasques amb bloqueig (`blocked_reason`) o revisió pròpia (`next_review_at`).

## Extensions posteriors

- Universitat: `courses` i `course_groups` ja existeixen (004, desplegada) i els lliuraments són
  tasques vinculades. Queden fora: professorat com a entitat pròpia, horari estructurat i
  qualificacions.
- Entrenaments: implementats a [`gym_*`](#entrenaments-de-gimnàs-gym_-006007-d034); queden fora el pes corporal i la nutrició.
- Garmin: `external_activities` i mètriques tipades, amb timestamps i procedència; no definir fins a conèixer els camps realment disponibles.

## Regles

- Identificadors UUID/ULID; timestamps UTC i presentació en zona local.
- Tota dada procedent d'IA ha de tenir procedència i distingir fet, proposta i inferència.
- Operacions d'escriptura amb validació i idempotència quan correspongui.
- No modelar tot com a `memories` genèriques: les tasques, dates i estats necessiten estructura.
- No exposar SQL lliure via MCP.
- No guardar contrasenyes, credencials, dades bancàries ni dades sensibles de tercers (D027,
  aprovada). Les dades de salut i entrenament pròpies sí que es poden desar (D032).

## Pendent de decidir

Confirmació de la política de dades personals (D027: retenció de 30 dies, còpies de 90),
cerca més enllà del text literal, paginació, diverses zones horàries i models específics.
No crear les taules conceptuals anticipadament.
