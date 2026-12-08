# Estat actual

Actualitzat: 2026-12-08. Document principal d'estat executable i evidència.
Visió a [PRODUCT_VISION](PRODUCT_VISION.md), motius a [DECISIONS](DECISIONS.md).

**2026-12-08:** historial de Git reescrit per treure la línia `Co-Authored-By: Claude` dels
missatges de commit (detall a [GIT_WORKFLOW](GIT_WORKFLOW.md)). No canvia cap fitxer de codi ni
res del que hi ha desplegat; els identificadors de commit citats aquí són els nous.

## Aprovat

D011–D014: Workers JavaScript, Neon Free PostgreSQL, API i MCP al mateix Worker,
SQL explícit, autenticació temporal amb propietari derivat del token i idempotència
opcional. Primer increment: crear i recuperar projectes amb dades fictícies, sense gestió
d'usuaris ni rols d'aplicació. Les decisions posteriors l'amplien:
**D024–D026 (2026-11-25):** projectes complets, tasques, notes, resum diari, Telegram i còpia
ampliada; aprovades com a llista de deu increments, sense autoritzar desplegament ni dades reals.
**D023 (2026-11-24):** autenticació OAuth 2.1 pròpia amb inici de sessió de GitHub,
aprovada amb implementació completa, commit i push de la branca. Substitueix el
«sense OAuth» de la línia anterior. Publicar-la continua sent una acció de l'usuari.
D017 autoritza preparar recursos Free, migrar i provar recuperació amb dades
fictícies. D021 autoritza publicar el Worker de desenvolupament i preparar la
connexió amb Claude Code, ara disponible; només dades fictícies i pla Free.

## Resum en una frase

**Desplegat el 2026-12-04, pendent de provar amb Claude (D035):** documents llargs en Markdown
dins de Jarvis (6 eines noves, 32 en total; migració 008 aplicada a Neon).
**Desplegat el 2026-12-02, prova a l'iPhone pendent (D034):** app de gimnàs (`/gym/`),
sincronització, tokens limitats, tres eines d'entrenador (26 eines en total) i historial de Hevy
importat (189 entrenaments); vegeu la secció «App de gimnàs (D034)» d'aquest document.
**Desplegat i verificat per l'usuari amb Claude el 2026-12-02 (D033):** entrenador personal amb dades
de Garmin en directe (4 eines de només lectura, 23 en aquell moment). **Publicat i verificat:** crear i recuperar projectes amb OAuth de GitHub (D023), des de Claude
web/app i Claude Code. **Publicat el 2026-11-25, pendent de validar amb els clients:** llistar i editar projectes,
tasques, notes i resum diari (D024–D026). Telegram implementat però no configurat.
**Desplegat el 2026-11-30, pendent de l'avaluació manual (D031):** estat actual del projecte,
registre de sessions, procedència de les notes i guia d'ús per a Claude. **Principi (D030):** el que fa un connector de
Claude no es construeix a Jarvis.
**Desplegat el 2026-11-25, pendent de validar amb els clients:** universitat, exportació, purga
i gestió de connexions (D027–D028). La política de dades (D027) està aprovada des del
2026-11-25: dades reals només dins dels seus límits.
**Dades a Neon (comprovat el 2026-12-02):** només files de prova; encara no hi ha cap dada
personal real (vegeu [Inventari de Neon](#inventari-de-neon--2026-12-02)).

## Documents llargs (D035) — migrat i desplegat el 2026-12-04; prova amb Claude pendent

Aprovat per l'usuari el 2026-12-04 («aprovat, implementa-ho… fes push i merge»). Branca
`feat/documents`, fusionada a main. Contracte a [DOCUMENTS](DOCUMENTS.md), decisió a
[DECISIONS](DECISIONS.md) (D035, excepció acotada a D030).

**Implementat:**
- Migració `008_documents.sql`: taules `documents` (Markdown fins a 100.000 caràcters; tipus
  `profile`, `reference`, `note`; enllaç opcional a un projecte o assignatura; etiquetes) i
  `document_versions` (historial: cada canvi de títol o text desa abans la versió anterior).
- Sis eines MCP i rutes HTTP: llistar, llegir per trams, cercar, crear, modificar (substituir amb
  `expected_version`, afegir al final, restaurar una versió) i llistar versions. Els resums de
  projecte i d'assignatura inclouen la llista de documents (només metadades).
- Cerca amb l'índex de text de PostgreSQL sobre una columna precalculada (sense IA).
- Límits: 1.000 documents per usuari i 500 versions desades per document; la purga del
  desenvolupador retalla versions antigues. Límit de cos d'1 MiB només a `/mcp` i a les rutes de
  documents, després d'autenticar.
- Còpia format 6 (els formats 2–5 continuen sent restaurables), `db:verify` ampliat, regles per a
  Claude als tres llocs (guia, descripcions, Skill), versió 0.6.0.

**Revisions independents (2026-12-04):** cap troballa crítica ni alta; el canvi atòmic es va
comprovar amb sessions simultànies reals a PostgreSQL (cap pèrdua). Corregit amb proves: la cerca
recalculava el text sencer a cada fila (36 s amb 2.000 documents grans) i no trobava paraules
dins de rutes, URL o dates; l'historial creixia sense límit i podia trencar la còpia; títols amb
caràcters invisibles; un cas rar de restauració amb canvis simultanis; els documents ja no
figuren entre el que «guanya» a la memòria del xat i no s'hi copien textos crus de correus o webs.

**Verificat en local (2026-12-04, Node 26, PostgreSQL 17 local i descartable; execucions de
l'agent orquestrador, no només del subagent):**

| Ordre | Resultat |
| --- | --- |
| `npm test` | 179/179 |
| `npm run test:postgres` | 5/5 (migració 008 sobre dades existents, restriccions, cerca, canvis simultanis, límits) |
| `npm run test:ops` | 1/1 (rol runtime real, permisos negatius, còpia format 6 i restauració, purga) |
| `npm run test:worker` | 1/1 en workerd, 32 eines |
| `npm run check`, `npm run build` | Correctes |

**Posada en marxa (2026-12-04)**, executada per l'agent amb l'ordre explícita de l'usuari («migra
Neon i desplega»); un primer intent sense aquesta ordre el va bloquejar el sistema de permisos:
- Còpia prèvia amb el codi anterior: `backups/jarvis-2026-12-04T09-41-08-566Z.json` (format 5).
- `npm run db:migrate`: *Migrations 001-008 and runtime table grants verified.*
  `npm run db:verify`: *Runtime connection and minimum permissions verified.*
- Còpia posterior, format 6: `backups/jarvis-2026-12-04T09-43-37-075Z.json`.
- Neon (consulta de només lectura): registre 001–008; PostgreSQL 18.7; `lc_ctype` `C.UTF-8`, i
  `MÚSICA` troba `música`; 0 documents i 0 versions.
- `npm test` 179/179 i `test:worker` 1/1 llegits; després, en una ordre a part, `wrangler deploy`:
  versió **`97b1eacb-7ea3-4f8d-993f-f2cc05e28c7d`**. Versió anterior (per desfer):
  `b882afad-4087-48c6-9af6-e85cb2d0686c`.
- Des de fora, sense credencials: `/health` i `/gym/` 200; `/mcp`, `/api/v1/documents` i la cerca
  401; un `POST` de 400 KB sense token rep 401 (s'autentica abans de llegir el cos).
- **Crida real autenticada** (connector de claude.ai de la sessió de l'agent, Worker publicat i
  driver HTTP de Neon): `get_project_overview` d'un projecte retorna `"documents": []`; el codi
  nou llegeix la taula nova.

**No verificat:**
- Les sis eines de documents des d'un client real (la sessió de l'agent encara tenia la llista
  d'eines antiga): crear, llegir per trams, cercar, modificar i versions contra Neon.
  `dev:verify-neon` ampliat no s'ha executat.
- El comportament de Claude amb les regles noves.

**Pendent de l'usuari:** tornar a pujar la Skill de `main`, obrir un xat nou i provar («crea un
document de perfil sobre mi», «què tens apuntat de…?»).

## Prioritat de producte (indicada per l'usuari el 2026-12-02)

La primera funcionalitat d'ús real de Jarvis serà fer d'**entrenador personal**: creuar els
entrenaments de gimnàs (app pròpia, [GYM_APP](GYM_APP.md)), les dades de Garmin (activitats,
salut i fatiga com l'HRV), la disponibilitat de Google Calendar (amb el connector de Claude,
D030) i les feines amb data de lliurament i el seu procés, guardades a Jarvis. Abast aprovat a
D033 i contracte a [COACH](COACH.md). El resum del matí queda **aparcat**.

## App de gimnàs (D034) — desplegada el 2026-12-02 i historial de Hevy importat; prova a l'iPhone pendent

Document principal: [GYM_APP](GYM_APP.md). Fusionada a `main` el 2026-12-02 (inclou D033 i les
correccions de les revisions).

**Posada en marxa (2026-12-02, executada per l'agent a petició de l'usuari: «fes tu la posada en
marxa pas a pas»):**
- Còpia prèvia amb el codi desplegat (commit `ea5d9ad`): `backups/jarvis-2026-12-02T20-00-23-799Z.json`.
- `npm run db:migrate`: *Migrations 001-007 and runtime table grants verified.* `npm run db:verify`:
  *Runtime connection and minimum permissions verified.* Segona còpia, format 5.
- `npm run gym:install` i `npm run gym:build`; després `npm test` 168/168, `test:worker` 1/1,
  proves de l'app 115/115 i `check` correcte, llegits abans de desplegar.
- En una ordre separada, `npx wrangler deploy`: versió **`b882afad-4087-48c6-9af6-e85cb2d0686c`**,
  missatge `D034 gym app`, 18 fitxers de l'app. Versió anterior (per desfer):
  `16e6fd38-20b7-4567-a0c2-537e8638fc35`.
- **Verificat des de fora contra el Cloudflare real:** `/health` 200; `/gym/` i `/gym/callback` 200
  amb la CSP i la resta de capçaleres de `_headers`, sense scripts *inline*; `/gym/sw.js` amb
  `no-cache`; `/_headers` 401 i `/gym/_headers` 404 (no es publiquen); `/gym/nope` 404; `/mcp`,
  `/api/v1/projects`, `/api/v1/garmin/day` i `/api/v1/gym/changes` sense token 401; metadades OAuth
  200; registre d'un client amb `<worker>/gym/callback` 201; pantalla de consentiment com a
  navegació 200 amb «app de gimnàs», «Accés limitat» i `Cross-Origin-Opener-Policy:
  noopener-allow-popups`; la mateixa pantalla demanada amb `Sec-Fetch-Mode: cors` **403**; `/mcp`
  amb `Origin` del mateix domini 403. Això tanca els pendents «router d'assets real» i «Cloudflare
  deixa passar `Sec-Fetch-*`».
- **Importació de Hevy (dades reals de l'usuari, D027/D032):** previsualització i després
  `--confirm`: *exercises: accepted 57, rejected 0; workouts: accepted 189, rejected 0* (2.163
  sèries, del 2025-03-23 al 2026-11-30, zona `Europe/Madrid`). Una segona execució diu *Nothing to
  write*. Tanca el pendent del driver amb transaccions, `xid8` i bloquejos **amb `pg` contra Neon**;
  el driver HTTP del Worker amb aquestes consultes encara no s'ha exercitat. Còpia posterior:
  `backups/jarvis-2026-12-02T20-09-09-819Z.json`.
- **Incidència de xarxa (no del servei):** des de l'ordinador de desenvolupament les adreces on
  resol `workers.dev` (188.114.96.5 i .97.5) no responen, tampoc per a `example.workers.dev`; el
  Worker respon bé per una altra adreça de Cloudflare (`curl --resolve`). Ja passava abans de la
  migració. Si el mòbil fa servir la mateixa xarxa pot no carregar l'app: provar amb dades mòbils.

**No verificat encara:** cap inici de sessió OAuth real després del desplegament (Claude web/app,
Claude Code ni l'app); la sincronització real mòbil → Worker → Neon i `changes` pel driver HTTP;
les tres eines d'entrenador amb dades reals des de Claude; l'iPhone (instal·lació, inici de sessió
des de l'app instal·lada, memòria persistent, pantalla encesa).

**Implementat:**
- App «Jarvis Gym» a `apps/gym/` (React 19, TypeScript, Vite, Tailwind, Dexie, vite-plugin-pwa),
  portada de SUPER TRACKER sense BJJ, en anglès, amb cua d'enviaments i sense cobertura primer.
  La serveix el Worker com a *static assets* a `/gym/` (`wrangler.jsonc`, `run_worker_first`),
  amb la CSP de `apps/gym/headers/_headers`.
- Servidor: `src/gym.js` i `src/gym-repository.js`; `POST /api/v1/gym/sync` (límit de 256 KiB
  només aquí) amb `accepted`, `stale`, `rejected`, `current` i `server_time`; `GET
  /api/v1/gym/changes` amb cursor opac versió 2 lligat a la BD (migració 007; un cursor d'una
  altra BD o antic dona `422 invalid_cursor` i l'app ho torna a baixar tot); lectures de
  l'entrenador `GET /api/v1/gym/summary`, `/exercise-history` i `/workouts`.
- Migracions `006_gym.sql` (taules `gym_*`, columna `audience`, permisos del rol sense `DELETE`)
  i `007_gym_sync_epoch.sql`.
- **Tokens limitats a l'app (G4):** `audience = gym` quan el retorn és exactament
  `<origen>/gym/callback`; només serveix a `/api/v1/gym/*` (`403 insufficient_scope` a `/mcp`,
  `/api/v1/garmin/*` i la resta). `Origin` del mateix origen només a les rutes del gimnàs i a
  `POST /oauth/token` i `/oauth/register`. Regla de Fetch Metadata: `GET`/`POST /oauth/authorize`
  i `GET /oauth/callback` només com a navegació de pàgina completa.
- Càlculs compartits `src/gym-calc.js` i `src/gym-catalog.js`; **26 eines MCP** (19 + 4 de
  Garmin + 3 de gimnàs: `jarvis.get_training_summary`, `jarvis.get_exercise_history`,
  `jarvis.list_workouts`, totes `readOnlyHint`); guia a les tres capes de D031 (text de les
  instruccions: unes 3.450 lletres, límit de la prova 3.500).
- `npm run gym:import-hevy -- <fitxer.csv>` (previsualitza; `--confirm` escriu).
- Còpia format 5 (inclou les taules del gimnàs; els formats 2–4 es poden restaurar), exportació
  amb límits i camp `truncated_tables`, i `data:purge` que mesura l'antiguitat amb
  `received_at` del servidor, mai amb el rellotge del mòbil.
- La validació rebutja també el text UTF-16 mal format (mitges parelles) allà on ja rebutjava NUL.

**Revisions independents (2026-12-02), totes les troballes corregides a la branca:** seguretat
(la purga es fiava del rellotge del mòbil; el consentiment es podia conduir des d'un script del
mateix origen, mitigat amb la regla de Fetch Metadata i risc residual documentat; un caràcter mal
format avortava un lot; l'avís de `cross-spawn` del SDK de MCP no és accessible al Worker),
correcció (`stale` feia perdre una edició amb dos dispositius, ara es retorna `current`; un
rellotge mal posat encallava un entrenament; sèries buides comptaven com a fetes; restaurar una
còpia trencava els cursors, ara amb l'identificador de BD; detalls de l'importador) i una prova
d'integració que executa el codi real de l'app contra el del Worker i va trobar sis desajustos de
contracte, tots corregits. **Segona revisió dels canvis d'autenticació (2026-12-02): feta, res que bloquegi.** Set de vuit punts aguanten (control de navegació, purga, `current`, cursor, validació, bloquejos i que un token `gym` rep 403 a `/api/v1/garmin/*`). Una troballa baixa–mitjana queda **documentada i no corregida**: vegeu els riscos residuals a [SECURITY_PRIVACY](SECURITY_PRIVACY.md).

**Verificat en local el 2026-12-02 (dades sintètiques, branca integrada):**

| Comprovació | Resultat |
| --- | --- |
| `npm test` | 168/168 |
| `npm run check` | Correcte |
| `npm run test:worker` | 1/1 en workerd, 26 eines i l'app a `/gym/` |
| `npm run test:postgres` | 4/4 (PostgreSQL 17 local descartable) |
| `npm run test:ops` | 1/1 (PostgreSQL 17 local descartable) |
| Proves de l'app (`npm run gym:test`) | 115/115; lint (`gym:lint`) i build (`gym:build`) correctes |
| Navegador, mida d'iPhone, còpia neta, **abans** de les correccions | Entrenament complet, recàrrega a mig entrenament, recàrrega sense xarxa i pantalla de consentiment |
| CSV real de Hevy, **en memòria**, sense escriure res | 189 entrenaments, 2.163 sèries, 57 exercicis, sense errors |

**No verificat ni fet:**
- Res desplegat; migracions 006 i 007 no aplicades a Neon; cap dada real importada.
- **iPhone real:** instal·lar a la pantalla d'inici, iniciar-hi sessió (iOS obre un navegador
  integrat; és una **hipòtesi** que comparteixi emmagatzematge amb l'app instal·lada), memòria
  persistent i pantalla sempre encesa.
- Inici de sessió real amb GitHub per a l'app.
- El driver HTTP de Neon amb `sql.transaction`, `xid8` i bloquejos consultius.
- El *router* d'assets i `_headers` reals de Cloudflare.
- El temps de CPU del Worker per al resum de l'entrenador.
- Si els clients Claude truncarien les instruccions més llargues.

**Pendent abans de desplegar (ho executa o ho confirma l'usuari; ordre a
[DEVELOPMENT](DEVELOPMENT.md#app-de-gimnàs--d034)):** còpia, `db:migrate` (006 i 007) i
`db:verify` **abans** del deploy (el codi nou escriu `audience`: desplegar abans de migrar
trencaria tots els inicis de sessió OAuth), `gym:install` i `gym:build`, proves, i en una ordre
separada el deploy. No cal canviar res a l'OAuth App de GitHub: el seu retorn continua sent
`/oauth/callback`.

## Entrenador personal amb Garmin en directe (D033) — desplegat i verificat amb Claude el 2026-12-02

Aprovat per l'usuari el 2026-12-02 (opció A, consulta en directe; «pots fer tot el que
necessitis»). Branca `feat/garmin-coach`. Implementat per un subagent, amb dues revisions
independents (codi i seguretat) i les seves correccions.

**Implementat:**
- `src/garmin.js`: quatre operacions de només lectura contra la Garmin Personal API oficial
  (`garmin_get_day`, `garmin_get_trend`, `garmin_list_activities`, `garmin_get_activity`), com a
  eines MCP (23 en total) i rutes `GET /api/v1/garmin/…`. Res de Garmin es desa a Neon; cap
  migració.
- Clau com a secret del Worker (`GARMIN_API_KEY`); token de 24 h només en memòria.
- Regles d'entrenador a `src/guide.js`, descripcions de `src/mcp.js` i `skill/` (versió 0.5.0).
  **Redactades per l'agent, pendents de la revisió de l'usuari.**

**Revisions independents (2026-12-02):** cap troballa crítica, alta ni mitjana. Corregit amb
proves: una petició cancel·lada podia deixar penjades les següents (promesa compartida entre
peticions); valors negatius d'estrès («sense dades» a Garmin) comptaven a les mitjanes; el temps
límit depenia que el runtime tallés la lectura; caràcters invisibles als noms d'activitat; un
`exp` caducat desactivava la memòria del token; una data absurda de Garmin donava un 503 genèric;
cerca de zones de FC robusta al canvi de dia. **Decidit i documentat:** si una petició a Garmin
falla, l'eina sencera retorna l'error (sense resultats parcials).

**Verificat (2026-12-02):**

| Comprovació | Resultat |
| --- | --- |
| `npm test` | 81/81 (21 a `tests/garmin.test.js`, amb Garmin **simulat** i dades sintètiques) |
| `npm run test:worker` | 1/1 en workerd, 23 eines |
| `npm run check`, `npm run build` | Correctes |
| Worker de prova a Cloudflare, sense clau | Arriba a Garmin (401 de Garmin, igual que des del Mac); esborrat després |
| `src/garmin.js` contra el **compte real**, des del Mac (script fora del repositori, només lectura) | Les quatre operacions tornen dades completes (dia, tendències de 14 i 28 dies, activitats, detall amb zones i parcials); dia futur → blocs `null`; id inexistent → `garmin_activity_not_found`; un sol amfitrió contactat |
| Desplegament | `npm test` llegit abans; després `wrangler secret put GARMIN_API_KEY` i, en una ordre a part, `wrangler deploy`: versió **`16e6fd38-20b7-4567-a0c2-537e8638fc35`**. Versió anterior (per desfer): `3bf61c53-320c-4b13-bbbd-92537c2de669` |
| Des de fora | `/health` 200; `/mcp` i `/api/v1/garmin/*` sense token o amb token fals 401; metadades OAuth 200 |

**Verificat per l'usuari (2026-12-02, després del desplegament de la versió `16e6fd38`):** en un
xat real amb Claude, les eines de Garmin funcionen i retornen les seves dades a través del Worker
publicat. Confirmat per l'usuari («ja ho he provat i funciona»); l'agent no ha vist la conversa.

**No verificat:**
- Una avaluació sistemàtica de les cinc regles d'entrenador (quines preguntes es van fer i si
  Claude les va seguir totes no consta).
- `test:postgres` i `test:ops` no s'han executat en aquesta branca (no toca la base de dades).

**Skill:** l'usuari va pujar la versió de `main` (regles de D031, D033 i D034) el 2026-12-02.

**Pendent de l'usuari:** revisar les cinc regles d'entrenador de [COACH](COACH.md); renovar la clau de
Garmin abans que caduqui (2027-12 com a màxim). **Integració amb D034:** `feat/gym-app` ja incorpora aquesta
branca (un sol Worker). Un token `gym` rep `403 insufficient_scope` a `/mcp` i a la resta de rutes (provat) i, per
la mateixa regla de prefix, a `/api/v1/garmin/*` (sense prova pròpia; vegeu la secció de D034), i el text de la guia es va ajustar al límit de les proves
(unes 3.450 lletres de 3.500).

**Experiment Garmin (2026-12-02), verificat amb el compte real de l'usuari:** la **Garmin Personal
API** oficial funciona des d'Espanya. L'usuari va crear la clau a Garmin Connect i la va desar a
`.env.garmin` (ignorat per Git, permisos 0600). Un script de prova de només lectura, fora del
repositori i sense dependències (adreces del client oficial `garmin/connect-personal-api-python`),
va obtenir:
- Bescanvi de clau per token: HTTP 200; token JWT de 24 h amb permisos només de lectura
  (fitness, wellness, nutrition, user).
- Dades disponibles: HRV nocturn amb estat i línia base, son amb fases i puntuació, resum diari
  (freqüència cardíaca en repòs, estrès, Body Battery, respiració, SpO2), Body Battery i estrès
  per dies, i activitats amb FC, zones, efecte d'entrenament i càrrega.
- Historial: l'API respon com a mínim fins a un any enrere; abans de la tardor de 2025 no hi ha
  dades (probablement perquè el rellotge és d'aleshores, no verificat).
- No vistos: training readiness, training status i sèries de força (vindran de l'app de gimnàs).

Cap dada de Garmin s'ha desat a Jarvis. Decidit després a D033: consulta en directe.

## Memòria de treball (D030–D031) — desplegat el 2026-11-30; avaluació manual pendent

**D030 (aprovada el 2026-11-30):** el que pot fer un connector de Claude es fa amb el
connector; Jarvis és la memòria de treball de Claude. La integració de Google Calendar al
backend (D029, branca `feat/calendar`, implementada el 2026-11-25) queda **descartada**: mai
s'ha fusionat ni desplegat, i no es van crear credencials de Google.

**D031 (aprovada el 2026-11-30):** branca `feat/working-memory` (surt de `main`), pujada a
GitHub i **no fusionada** a main.

**Posada en marxa (2026-11-30), comprovada per l'agent el 2026-12-02** (no consta qui la va
executar ni el seu resultat al moment; la documentació no es va actualitzar):
- Còpia `backups/jarvis-2026-11-30T19-46-58-429Z.json` feta abans de migrar.
- Migració 005 aplicada a Neon: el registre de migracions (`jarvis_migrations`) té 001–005 i
  `npm run db:verify` passa (inclou els permisos de `current_state` i de procedència).
- Worker publicat: versió `f0b2aebf-a087-40bf-815f-2e781cbcf637` (missatge «D031 working memory
  and usage guide») i, quatre minuts després, la versió activa
  `3bf61c53-320c-4b13-bbbd-92537c2de669` (pujada sense missatge; no se'n sap el motiu).
- El servidor MCP públic exposa `current_state` a `update_project` i les descripcions noves.
- A Neon hi ha una nota `update` sintètica del 2026-11-30 («Synthetic Neon session proof»):
  indica que `dev:verify-neon` ampliat es va executar contra Neon.

**Implementat:**
- `current_state` i `current_state_updated_at` als projectes; `update_project` i `PATCH` els
  accepten.
- Tipus de nota `update` (registre de sessions); `get_project_overview` retorna les 5 últimes a
  `recent_updates`, separades de la resta de notes.
- Procedència estructurada a les notes (`source_type`, `source_ref`, `source_date`), amb
  validació d'esquemes perillosos i compatibilitat de les empremtes d'idempotència antigues.
- Guia d'ús: `instructions` del servidor MCP, descripcions «Use when…» i la Skill de `skill/`,
  amb les sis regles de comportament aprovades per l'usuari el 2026-11-30.
- Migració `005_working_memory.sql`, permisos per columnes, `db:verify` ampliat, còpia
  format 4 (formats 2 i 3 restaurables), `verify-neon` ampliat, versió 0.4.0.

**Revisió independent (2026-11-30):** cap defecte de codi bloquejant (migració, SQL,
empremtes, permisos i còpia comprovats, el nom de la restricció amb una prova de concepte
sobre PostgreSQL). Corregit: les instruccions demanaven desar contingut de connectors sense
confirmació i no etiquetaven com a dades totes les eines que retornen text desat; `source_ref`
acceptava esquemes executables; tornar a `conversation` deixava una referència antiga;
l'overview d'una assignatura barrejava entrades de registre. Documentat: marxa enrere només
endavant.

**Verificat localment (2026-11-30, Node 26.13.1, PostgreSQL 17 local i descartable):**

| Ordre | Resultat |
| --- | --- |
| `npm test` | 60/60 (55 anteriors + 5 a `tests/working-memory.test.js`), execucions repetides |
| `npm run test:postgres` | 3/3: migració 005 sobre dades existents (valors per defecte), restriccions noves, escenari compartit |
| `npm run test:ops` | 1/1: migracions 001–005 amb el rol runtime real, permisos negatius, còpia format 4 i restauració |
| `npm run test:worker` | 1/1 en workerd, 19 eines |
| `npm run check`, `npm run build` | Correctes |

**No verificat:** el resultat de `dev:verify-neon` (només se'n veu la fila que deixa); si
Claude web/app i Claude Code passen les `instructions` al model; si Claude segueix les regles
(cal l'avaluació manual de 12 frases de [DEVELOPMENT](DEVELOPMENT.md#memòria-de-treball--d031));
la Skill i el text de preferències no s'han provat amb el compte de l'usuari.

**Avaluació manual:** pendent (registrar-hi aquí els resultats).

**Pendent de l'usuari:** fer l'avaluació manual. La Skill es va pujar el 2026-12-02 i
`feat/working-memory` es va fusionar a main el mateix dia (amb D033).

## Inventari de Neon — 2026-12-02

Consulta de només lectura (transacció `READ ONLY`) sobre `jarvis_dev`, feta per l'agent.
Estructura completa a [DATA_MODEL](DATA_MODEL.md).

| Taula | Files | Contingut |
| --- | --- | --- |
| `projects` | 4 | Tots de prova (verificacions Neon, OAuth i Claude Code); 1 amb `current_state` |
| `tasks` | 2 | Sintètiques, amb data 2030 (una de projecte i una d'assignatura) |
| `notes` | 2 | Sintètiques: una `decision` i una `update` |
| `courses` / `course_groups` | 1 / 1 | Assignatura i grup sintètics |
| `oauth_grants` | 2 | Connexions de Claude (només empremtes de tokens, mai el token) |
| `summary_runs` | 0 | El resum diari automàtic no s'ha enviat mai (Telegram sense configurar) |
| `jarvis_migrations` | 5 | Migracions 001–005 |

Un sol propietari. Cap dada personal real ni cap taula d'entrenaments o salut encara.

## Política de dades i universitat (D027–D028) — desplegat i política aprovada; clients pendents

Demanat per l'usuari el 2026-11-25 («continua amb el bloc 2 i 3»). Branca
`feat/data-policy-university`, fusionada a main el 2026-11-25. Posada en marxa aprovada per
l'usuari el mateix dia («endavant amb la posada en marxa»). Política de dades confirmada per
l'usuari el 2026-11-25 («confirmo la política»): dades reals permeses dins de D027. Decisions a
[DECISIONS](DECISIONS.md) (D027, D028); passos de posada en marxa a [DEVELOPMENT](DEVELOPMENT.md).

**Posada en marxa (2026-11-25)** (executat per l'agent amb l'aprovació de l'usuari):
- Branca `feat/data-policy-university` pujada a GitHub (no fusionada a main).
- `npm run db:migrate`: migració 004 aplicada a Neon i permisos runtime verificats;
  `npm run db:verify` correcte.
- `npm run db:backup`: còpia format 3 a `backups/jarvis-2026-11-25T16-32-13-325Z.json`.
- `npm run dev:verify-neon` ampliat (assignatures, grups, lliurament i exportació; driver HTTP
  real de Neon, des de Node, no pel Worker públic): **passa**. Ha deixat files fictícies a Neon
  (assignatura «Synthetic Neon course proof» i relacionades).
- `npm run data:purge` en mode **previsualització** contra Neon: tots els recomptes a 0, res
  esborrat. `npm run oauth:connections` contra Neon: 2 connexions actives (claude.ai i
  localhost). `oauth:revoke` i `data:purge --confirm` **no** s'han executat contra Neon.
- `npm test` sol: 55/55, cap fallada. Després, en una ordre separada, `npx wrangler deploy`:
  versió **`2c87252d-e793-4e6a-84b5-deefe77c8151`**, cron `30 5-8 * * *` encara registrat.
  Versió anterior (per desfer): `962035a5-07aa-4cc5-84cf-fc66fb0367f3`.
- Des de fora: `/health` 200; `/mcp`, `/api/v1/export` i `/api/v1/courses` sense token 401;
  metadades OAuth 200. Publicades 19 eines (8 amb `readOnlyHint`; `export_data`, expressament,
  no).

**Implementat:**
- Universitat: assignatures, grups amb professor, horari i lloc; lliuraments i exàmens com a
  tasques amb `course_id`; context acadèmic com a notes amb `course_id`; el resum diari mostra
  el nom de l'assignatura. 6 eines MCP noves (19 en total) i rutes HTTP equivalents.
- Exportació completa (`export_data`, `GET /api/v1/export`), 1.000 files per taula.
- Ordres del desenvolupador: `data:purge` (previsualitza per defecte), `oauth:connections`,
  `oauth:revoke`. Còpia format 3; el format 2 continua sent restaurable.
- Migració `004_courses.sql` i permisos per columnes a les taules noves.
- Política de dades a [SECURITY_PRIVACY](SECURITY_PRIVACY.md), **aprovada el 2026-11-25**.

**Revisió independent (2026-11-25):** cap troballa crítica ni alta; l'aïllament entre
propietaris es va comprovar amb proves de concepte sobre PostgreSQL. Corregit amb proves:
arguments de la purga estrictes i `--confirm` amb `--days` obligatori; la purga ja no esborra
tasques o notes que també pertanyen a un projecte o assignatura vius (les desvincula); codi
d'error correcte en actualitzar una tasca inexistent; un grup amagat es torna a mostrar en
desar-lo; exportació reduïda i sense `readOnlyHint`; el resum avisa si hi ha més de 200
assignatures; descripcions d'eines completades. **No corregit, acceptat:** les etiquetes de
grup distingeixen majúscules («S102» i «s102» són dos grups); l'empremta de les còpies detecta
corrupció, no manipulació deliberada; l'exportació no té paginació.

**Verificat localment (2026-11-25, Node 26.13.1, PostgreSQL 17 local i descartable):**

| Ordre | Resultat |
| --- | --- |
| `npm test` | 55/55 (18 API/MCP, 14 OAuth, 14 domini, 9 operatives), 3 execucions seguides |
| `npm run test:postgres` | 3/3 |
| `npm run test:ops` | 1/1 (rols reals, permisos negatius, còpia i restauració, connexions, purga) |
| `npm run test:worker` | 1/1 en workerd, 19 eines |
| `npm run check`, `npm run build` | Correctes |

**Verificat amb clients reals (2026-11-25):** l'usuari confirma que Claude web mostra les
eines noves en un xat nou, sense reconnectar. Des de Claude Code, amb la connexió OAuth real i
el Worker públic, `list_courses` retorna l'assignatura fictícia de prova amb el seu grup.
**No verificat:** la resta d'eines noves des d'un client real (crear assignatura, lliurament,
exportació); `oauth:revoke` i la purga confirmada contra Neon; Telegram sense configurar.
Fusionat a main el 2026-11-25 a petició de l'usuari.

**Política de dades confirmada (2026-11-25):** 30 dies abans de poder purgar, còpies de més
de 90 dies esborrades a mà i llista de dades que no s'hi desen, tal com es van proposar.
**Pendent:** provar la resta d'eines noves des d'un client real.

## Projectes, tasques, memòria, resum i Telegram (D024–D026) — desplegat; clients i Telegram pendents

Aprovat per l'usuari el 2026-11-25 com a llista de deu increments a fer sense interrupcions.
No autoritzat: desplegar, migrar la BD real, fusionar a main ni dades personals reals.
**Worker publicat el 2026-11-25** (autoritzat per l'usuari; executat per l'agent des de la
branca `feat/jarvis-core`): versió **`962035a5-07aa-4cc5-84cf-fc66fb0367f3`**, missatge
`D024 tasks, notes and daily summary`, cron `30 5-8 * * *` registrat.
- Des de fora: salut 200, `/mcp` sense token 401, metadades OAuth 200, token falsificat 401.
- Amb la connexió OAuth real de Claude Code: `get_project` retorna el projecte de prova amb
  els camps nous (`priority`, `last_activity_at`): el codi nou llegeix la BD migrada.
- **Incident del desplegament:** l'ordre va encadenar proves i deploy, una prova va fallar
  de manera intermitent i el deploy es va executar igualment. Causa: la prova suposava un
  ordre entre dues tasques creades en el mateix mil·lisegon; el codi publicat era correcte.
  Prova corregida (12 execucions seguides sense fallada). Lliçó: comprovar el resultat de
  les proves abans de desplegar, en una ordre separada.
- **Pendent:** que Claude web/app i Claude Code es reconnectin per veure les 13 eines (aquesta
  sessió encara en veu 2) i provar-les; Telegram sense configurar, el cron no envia res.

**Base de dades real, 2026-11-25** (autoritzat per l'usuari; executat per l'agent):
- `npm run db:migrate`: *Migrations 001-003 and runtime table grants verified.*
- `npm run db:verify`: *Runtime connection and minimum permissions verified.*
- `npm run db:backup`: còpia format 2 desada a `backups/` amb data (fitxer privat, ignorat per Git).
- Token fix local renovat amb `npm run token:rotate` (còpia prèvia dels dos fitxers a
  `backups/`); **només en local**: els secrets del Worker no s'han tocat i el seu token fix
  continua caducat. `npm run dev:verify-remote` no funcionarà fins que es pugin.
- `npm run dev:verify-neon`: **passa**. Prova des de Node, amb el **driver HTTP real de Neon**,
  projectes, tasques, notes, resum de projecte i resum diari. Ha deixat una tasca i una nota
  fictícies amb claus estables al projecte de prova.

Decisions a [DECISIONS](DECISIONS.md). Passos d'activació a [DEVELOPMENT](DEVELOPMENT.md).

**Implementat** (detall a [API](API_CONTRACT.md), [MCP](MCP_CONTRACT.md),
[DATA_MODEL](DATA_MODEL.md) i [AUTOMATIONS](AUTOMATIONS.md)):

1. Llistar i cercar projectes. 2. Editar projectes: estat, prioritat, data de revisió.
3. Tasques amb venciment i prioritat. 4. Notes com a memòria explícita, amb «oblidar» reversible.
5. Resum d'un projecte en una crida. 6. Les mateixes operacions a l'API HTTP.
7. Resum diari per regles. 8. Enviament per Telegram amb cron, un missatge al dia com a màxim.
9. Posposar seguiments d'un projecte. 10. Còpia lògica de projectes, tasques i notes.

13 eines MCP (abans 2), migració 003, cap dependència ni servei nou.

**Verificat el 2026-11-25** (Node 26.13.1, npm 11.20.0, PostgreSQL 17.12 local i temporal,
instal·lat amb Homebrew per a aquestes proves):

| Ordre | Resultat real | Abast |
| --- | --- | --- |
| `npm test` | 52/52 (18 API/MCP, 14 OAuth, 12 domini, 8 operatives) | Regles, validació, aïllament per propietari, resum i Telegram **simulat** |
| `npm run test:postgres` | 3/3 | SQL real: migracions 001–003 (la 003 sobre projectes ja existents), escenari complet, restriccions, 10 creacions i 10 reclamacions de resum simultànies |
| `npm run test:ops` | 1/1 | Clúster nou: rols mínims, ledger 001–003, **tot l'escenari amb el rol runtime**, permisos negatius, còpia i restauració completes |
| `npm run test:worker` | 1/1 | workerd local: 13 eines descobertes pel client oficial |
| `npm run check`, `npm run build` | Correctes; 1687,56 KiB / gzip 313,00 KiB | Sense desplegar |
| `npm audit --omit=dev` | 0 vulnerabilitats conegudes | Auditoria de registre |
| Dates dins de workerd | Dia i hora de Madrid correctes a l'hivern i a l'estiu | Prova puntual amb un Worker de prova |
| Revisió independent | Cap troballa crítica ni alta; aïllament per propietari intacte | Agent revisor amb proves de concepte sobre PostgreSQL real |

Aquestes dues suites d'integració també passen sobre el codi de D023 ja publicat: queda
tancat el pendent «no executades» de `oauth_grants` i de les migracions múltiples.

Troballes de la revisió, corregides i amb prova nova: anys fora de rang (0000, 9999) donaven
503; `SUMMARY_HOUR` de 10 o més no enviava mai a l'hivern (ara només 6, 7 o 8); un timeout de
Telegram es reintentava i podia duplicar el missatge (ara només es reintenta un rebuig
explícit); repetir una petició idempotent marcava activitat al projecte; salts de línia en un
títol podien imitar una secció del resum; caràcters NUL donaven 503; un emoji es podia partir
en tallar el missatge; moure una tasca només marcava el projecte nou; la restauració no era
atòmica; el resum d'un altre dia mesurava la inactivitat des d'ara.

**No verificat ni executat:**

- Cron real: registrat però mai observat en execució.
- Telegram real (bot, entrega, límits) i els clients Claude reals amb les 13 eines.
- El resum per cron i l'enviament a demanda contra Neon (només provats amb el simulador).

**Limitacions que cal conèixer:** no es pot fer una còpia amb el codi nou abans d'aplicar la
migració 003 (la còpia exigeix el ledger complet); el fitxer de còpia antic (format 1) ja no
es pot restaurar; els instants de la còpia tenen precisió de mil·lisegons; el resum llegeix
com a màxim 200 tasques, projectes i decisions pendents i avisa si n'hi ha més; sense
esborrat real ni paginació. Llista completa a [SECURITY_PRIVACY](SECURITY_PRIVACY.md).

## OAuth amb GitHub (D023) — desplegat i verificat amb Claude web/app i Claude Code

**Posada en marxa 2026-11-24** (passos 1–7 de [DEVELOPMENT](DEVELOPMENT.md), executats
per l'usuari; comprovacions fetes per l'agent):

- OAuth App de GitHub creada; `.env.oauth.json` amb format vàlid, permisos 0600, ignorat per Git.
- `npm run db:migrate` executat per l'usuari; `npm run db:verify`: **Runtime connection and
  minimum permissions verified** (inclou ara `oauth_grants`).
- Secrets pujats: `OAUTH_SIGNING_KEY`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` (llistats
  per nom, sense valors). Versió activa **`abc5bd69-18ed-48a2-8c5b-8628393d25dd`** (100%),
  missatge `D023 OAuth with GitHub`, publicada des de la branca `feat/oauth-github`.
- Remot: salut 200; metadades RFC 8414 i RFC 9728 correctes; 401 amb `resource_metadata`;
  registre de client 201; pantalla de consentiment 200 amb casella; token falsificat 401.
- `npm run dev:verify-remote` amb el token fix: passa (API/MCP i persistència Neon).
- **Claude web/app real, 2026-11-25 (pas 8, executat i confirmat per l'usuari):** connector
  nou sense capçaleres; pantalla de consentiment, casella i login amb GitHub completats;
  connector connectat amb les dues eines visibles. En un xat s'ha creat un projecte fictici
  (*Prova OAuth*) amb aprovació manual i **un segon xat nou l'ha recuperat per UUID**.
  Primer flux OAuth complet amb GitHub i client reals. Captures de l'usuari; l'agent no
  ha consultat la BD per comprovar la fila.
- Permisos recomanats al connector: `get project` «Always allow», `create project`
  «Needs approval» mentre no hi hagi més confiança en l'ús.
- **Claude Code real, 2026-11-25 (pas 9):** extensió de VS Code; l'usuari ha autenticat el
  servidor `jarvis` de `.mcp.json` amb `/mcp` (login GitHub, retorn loopback). L'agent ha
  cridat les eines d'aquest servidor (no les del connector de claude.ai): creat el projecte
  fictici `09795485-89ba-4bc8-a75b-75154f33e01a` amb clau `d023-claude-code-validation` i
  recuperat per UUID amb el mateix contingut i dates. Posada en marxa de D023 completa.
- Claude Code també hereta el connector de claude.ai: hi ha dues connexions a Jarvis i
  les eines surten duplicades. Decidir-ne una queda pendent.

### Detall de la implementació (abans del desplegament)

Branca `feat/oauth-github`, fusionada a main el 2026-11-25 per aprovació de l'usuari
(fast-forward; abans: `npm test` 39/39, `test:worker` 1/1, `check`, `build` i
`npm audit --omit=dev` amb 0 vulnerabilitats, ja amb npm instal·lat).

**Implementat:** servidor d'autorització dins del Worker (metadades, registre de clients
sense estat, consentiment, anada i tornada de GitHub, tokens amb rotació), taula
`oauth_grants` (migració 002), autenticació per access token OAuth a API i MCP, token fix
opcional, `npm run oauth:setup`, migracions múltiples amb ledger. Cap dependència ni
servei nou. Detall a [ARCHITECTURE](ARCHITECTURE.md) i [SECURITY_PRIVACY](SECURITY_PRIVACY.md).

**Verificat el 2026-11-24** (Node 24.22.1; sense npm en aquesta sessió, s'ha executat
l'ordre equivalent de cada script directament amb `node`):

| Comprovació | Resultat real | Abast |
| --- | --- | --- |
| `npm test` (equivalent) | 39/39 (18 API/MCP, 14 OAuth, 7 operatives) | Flux complet amb el client OAuth oficial del SDK MCP i **GitHub simulat**; model d'amenaces de SECURITY_PRIVACY |
| `npm run test:worker` (equivalent) | 1/1 | workerd local: metadades, registre, pantalla de consentiment i rebuig de token falsificat dins del runtime real |
| `npm run check` (equivalent) | Correcte | Sintaxi i enllaços Markdown |
| `npm run build` (equivalent) | Correcte, 1654,98 KiB / gzip 305,68 KiB | Dry-run, sense desplegar |
| SQL de `oauth_grants` sobre Neon real | Escenari d'emmagatzematge correcte | Rol migrador i driver `pg`, dins d'una transacció amb ROLLBACK; la taula no existeix després |
| Revisió de seguretat independent | Cap via d'accés sense el compte permès; 6 troballes corregides o documentades | Agent revisor separat, amb proves de concepte contra el simulador |

**No verificat ni executat:**

- Cap pendent de clients Claude: GitHub, Claude web/app i Claude Code verificats el 2026-11-25.
- `npm run test:postgres` i `npm run test:ops` no es van poder executar el 2026-11-24;
  **executades i correctes el 2026-11-25** amb PostgreSQL local (vegeu D024–D026 a dalt).
- El driver HTTP de Neon del Worker amb les consultes noves (només s'ha provat el SQL amb `pg`).

Troballes de la revisió, totes amb prova nova: la pàgina de consentiment feia que el
navegador enviés `Origin: null` (hauria bloquejat el botó); un lladre podia conservar
l'accés reutilitzant un refresh token dins la finestra de reintent; el port variable de
Claude Code; un sol clic bastava per aprovar; codis de GitHub mal formats arribaven a
GitHub; un intercanvi simultani del mateix codi no revocava. Riscos residuals a
[SECURITY_PRIVACY](SECURITY_PRIVACY.md).

## Estat operatiu

- Worker publicat segons D021: https://jarvis.jarvis-joancardonall.workers.dev
  Versió verificada: `1307721e-dda1-4faf-8265-bf6715f36fd0` (100%, secrets renovats el 2026-11-18).
- HTTPS i circuit API/MCP→Neon verificats amb SDK oficial i dades fictícies.
  No hi ha bloqueig TLS actual. CPU i clients conversacionals encara pendents.
- Compte Cloudflare verificat amb login OAuth propi; previews i observability
  desactivats. Cinc secrets runtime protegits, rol `jarvis_runtime`, BD `jarvis_dev`.
- Pla Cloudflare Free confirmat per l'usuari; API de subscripcions retorna 403,
  sense verificació independent de billing. Cap upgrade activat.
- D022 executada: token renovat el 2026-11-18, caduca el
  **2026-11-25T17:57:36.599Z**. Propietari i BD conservats; token antic rebutjat.
  Ja no cal per a Claude web/app: connecta amb OAuth (D023).
- Secrets pujats amb JSON privat per evitar substitucions dotenv de Wrangler.
  Diagnòstic històric al [registre d'aprenentatge](learning/learning-log.md).
- `.mcp.json` preparat amb variable d'entorn, sense token versionat.

## Diagnòstic del connector Claude web/app — 2026-11-18

- GET /health comprovat per HTTPS: 200 amb status ok.
- initialize MCP amb la credencial local existent: 401; caducitat local confirmada.
- La captura de Claude mostra Jarvis amb avís i Reconnect; el missatge és genèric
  i no prova per si sol que el servidor estigui apagat.
- L'usuari ha confirmat que és Claude web/app, no Claude Code, i ha autoritzat
  la renovació a D022. La compatibilitat real del connector encara no està validada.
- 23 proves locals passen; còpia privada recuperable dels dos fitxers preparada.
- Primer login de l'agent caducat sense autorització; l'usuari ha completat després
  el login des del seu terminal. Compte Cloudflare esperat comprovat abans de rotar.
- Còpia privada coherent de .dev.vars i .env.client conservada a backups/ (ignorat).
- token:rotate executat; verificació que owner, URL runtime i altres opcions no canvien.
- Dos secrets actualitzats amb JSON privat via `wrangler secret bulk`:
  DEV_TOKEN_SHA256 i DEV_TOKEN_EXPIRES_AT. No s'ha pujat codi, tocat permisos ni BD.
- GET /health: 200; credencial absent i antiga: 401; credencial nova: initialize i
  descoberta amb SDK oficial correctes, dues eines disponibles.
- Recuperats per MCP els dos projectes ficticis existents: IDs, contingut i dates
  iguals a la còpia coneguda. Prova només de lectura, sense crear cap projecte.
- Desplegament de secrets: b20f63b1-453b-4630-add2-83b2037424d3;
  versió activa al 100% indicada a l'estat operatiu. Cap canvi de codi del Worker.
- Claude web/app connectat amb OAuth i verificat el 2026-11-25 (vegeu D023 a dalt).
- Token fix vigent fins al 2026-11-25T17:57:36.599Z; després només servirà OAuth,
  llevat que es torni a rotar per als scripts de verificació.

## Implementat

- API de crear/recuperar i salut; dues eines MCP amb servei compartit.
- Schemas estrictes, límit d'entrada, comprovació d'origen i HTTPS fora de loopback.
- Bearer token propi amb resum SHA-256 i caducitat, un propietari configurat per entorn.
- Repository Neon amb SQL parametritzat, transacció explícita i timeout de 10 segons.
- Migració inicial, idempotència opcional concurrent i filtres de propietari.
- Scripts npm, lock i proves; documentació permanent sincronitzada a AGENTS.md.
- Preparació operativa: rols SQL mínims, migració amb ledger/checksum, verificació
  de privilegis, prova API/MCP amb Neon i còpia/restauració lògica de projects.
- Generació de tokens en fitxers privats; ja no imprimeix secrets. Configuració
  administrativa, migració, runtime i client separades i ignorades per Git.
- Renovació del token (`npm run token:rotate`) conservant l’owner; provada amb
  fitxers sintètics i executada sobre el Worker publicat segons D022.

Contractes a [API](API_CONTRACT.md) i [MCP](MCP_CONTRACT.md), flux a
[ARCHITECTURE](ARCHITECTURE.md), execució a [DEVELOPMENT](DEVELOPMENT.md).

## Verificat localment

Entorn: macOS arm64, Node 22.22.0 temporal, PostgreSQL 18.6 temporal i dedicat.
No hi ha instal·lació global ni models d'IA.

| Ordre | Resultat real | Abast |
| --- | --- | --- |
| npm test | 23/23 | Contractes anteriors i proteccions operatives: destí UE/TLS, corrupció, secrets, absència de sobreescriptura i rotació de token amb mateix owner |
| npm run test:postgres | 1/1 suite | Migració SQL real, API/MCP contra PostgreSQL, instància nova, 10 altes concurrents, rollback i constraints |
| npm run test:worker | 1/1 | Runtime workerd, xarxa loopback, salut, autenticació i descoberta MCP amb client SDK oficial |
| npm run test:ops | 1/1 suite | Clúster PostgreSQL independent, rols mínims, migració repetible, permisos negatius i restauració completa de projects |
| npm run check | Correcte | Sintaxi JavaScript i enllaços Markdown locals |
| npm run build | Correcte | Bundle Wrangler dry-run, sense desplegar |
| npm audit --omit=dev | 0 vulnerabilitats conegudes | Auditoria de registre, no garantia de seguretat |

Les suites no tenen tests saltats. Els adapters API/MCP s'han provat sobre
PostgreSQL real en Node; workerd s'ha provat per separat sense BD. Aquestes proves locals inicials no acreditaven workerd→Neon;
la prova real posterior es documenta a l'apartat Neon real. Els 11 tests del prototip retirat són històrics i no
formen part d'aquesta validació.

## Neon real — preparat i verificat

Destí confirmat per l'usuari, captura i API oficial: projecte **Jarvis**,
`plain-heart-00084011`, organització `org-quiet-recipe-62118051`, regió
`aws-eu-central-1` (Frankfurt), branch `production`. El nom production és el branch
per defecte de Neon; només s'hi han creat BD de desenvolupament amb dades fictícies.
L'API de l'organització confirma **free**. SQL confirma **PostgreSQL 18.6**.
Els projectes d'Ohio i l'ID diferent del prompt no s'han connectat ni modificat.

- CLI oficial Neon **9.2.0** instal·lat en prefix temporal, sense instal·lació global
  al sistema. Login nou completat per l'usuari al navegador; cap credencial de
  connectors reutilitzada. La sessió privada temporal pot desaparèixer amb la neteja
  del sistema; una futura sessió pot requerir login de nou.
- `neon init`: projecte vinculat, skill local neon-postgres instal·lada,
  neon.ts creat només per PostgreSQL. Paquets de configuració fixats com a devDependencies.
- `neon config plan` i `neon deploy`: **No changes — branch production already matches
  the policy. Utilized services: Postgres.** Cap servei addicional ni upgrade.
- `.env.local`: variables baixades pel CLI, sense imprimir valors. La credencial
  inicial és administrativa: només serveix per preparació, mai al Worker.
- BD **jarvis_dev** i **jarvis_restore** preparades al mateix branch existent.
- Rols SQL separats, sense permisos administratius heretats; migració 001 registrada
  amb checksum i permisos mínims runtime verificats sobre Neon real.
- Secrets locals separats en .env.ops, .env.database, .dev.vars i .env.client,
  ignorats per Git; fitxers amb permisos Unix restrictius. Cap valor al repositori.
- Només **dos projectes ficticis** persistits, amb claus de prova estables.
- Còpia lògica a backups/projects.json restaurada íntegrament a jarvis_restore;
  checksum i contingut comparats. No s'ha esborrat la BD d'origen ni el destí.

### Ordres i evidència del proveïdor real

| Ordre | Resultat |
| --- | --- |
| npm run ops:provision | Development roles configured |
| npm run db:migrate | Migration 001 and runtime table grants verified |
| npm run db:verify | Runtime connection and minimum permissions verified |
| npm run token | Credencials desades privadament, cap token imprès |
| npm run dev:verify-remote | HTTPS, auth absent/invàlida, origen prohibit, descoberta de dues eines, API→MCP i MCP→API amb persistència real |
| npm run dev:verify-neon | API/MCP cross-read, fresh app instance and real Neon persistence verified from Node |
| npm run db:backup | Logical projects snapshot saved privately |
| npm run db:restore | Restore into empty jarvis_restore verified against snapshot checksum |
| npm run build | Dry-run correcte; 1629,40 KiB / gzip 298,44 KiB; no desplegament |
| npm run dev + npm run dev:verify-worker-neon | API/MCP cross-read and real Neon persistence verified through local workerd HTTP |

La prova local va arrencar el Worker a **127.0.0.1:8787** i el va aturar després.
El Worker públic també està desplegat i verificat segons l’estat operatiu anterior.
La prova cobreix HTTP i MCP amb el client SDK real contra workerd i Neon, sense LLM.
Els timings que Wrangler imprimeix són durada de petició, **no CPU del proveïdor**.

## Què continua pendent

- Mesura de CPU a Cloudflare: pla preparat a DEVELOPMENT, encara no executat.
- Disponibilitat remota sostinguda, reactivació després d'inactivitat sostinguda,
  límits reals sota càrrega i clients MCP conversacionals finals pendents.
- Windows, Inspector manual i Codex com a clients de Jarvis no verificats.
  Claude web/app i Claude Code verificats el 2026-11-25.
- La còpia cobreix projectes, assignatures, grups, tasques i notes (format 3): no és pg_dump
  complet ni recuperació del compte. No hi ha xifrat propi, retenció automatitzada ni còpia
  fora del dispositiu provats. La política de còpies de D027 (90 dies, a mà) està aprovada.
- OAuth publicat i verificat (D023). No hi ha login web propi,
  rate limiter distribuït o garanties de disponibilitat.
  Quotes Free poden interrompre el servei; cap fallback facturable.

## Següent pas i aprovacions

La preparació Free, migració, persistència i restauració remotes de l'increment
han quedat verificades. No cal repetir ops:provision, token, backup o restore:
aquests scripts rebutgen sobreescriure fitxers o bases ja ocupats.

**Següent pas: desplegar l'app de gimnàs (D034)** quan l'usuari ho confirmi, seguint
[DEVELOPMENT](DEVELOPMENT.md#app-de-gimnàs--d034): còpia, migracions 006 i 007, build de l'app,
proves, deploy en una ordre separada, comprovar `/gym/`, `/health` i un client OAuth, i provar-ho
a l'iPhone (mode avió inclòs) abans d'importar res. Així es valida l'app real, la hipòtesi de
l'inici de sessió a iOS i les parts no verificades de dalt. Després: importar Hevy (previsualitzar,
revisar els exercicis, `--confirm`). L'avaluació manual de D031 continua pendent
([DEVELOPMENT](DEVELOPMENT.md#memòria-de-treball--d031)).
Publicació inicial autoritzada i executada segons D021. HTTPS i `npm run dev:verify-remote` ja passen.
No habilitar autodeploy. Dades personals reals només dins dels límits de D027.
Guia i ordres a [DEVELOPMENT](DEVELOPMENT.md). La reconciliació documental i el
[flux Git](GIT_WORKFLOW.md) estan aprovats; rotació real autoritzada i executada a D022.
Des de D024–D026 un xat nou pot trobar un projecte pel nom (`list_projects`), sense l’UUID.

## Objectius futurs

Memòria personal, tasques, decisions, universitat, entrenaments, integracions,
web i proactivitat per Telegram continuen a la [visió](PRODUCT_VISION.md) i el
[roadmap](roadmap.md). No estan implementats ni autoritzats en aquest increment.

## Punt de represa

D023 publicada, verificada amb Claude web/app i Claude Code i fusionada a main.
D024–D026 implementades i pujades a la branca `feat/jarvis-core` el 2026-11-25, sense
desplegar ni fusionar. La branca també conté el registre de la validació de Claude Code
(`docs/claude-code-validation`), que tampoc és a main.

D027–D028 implementades a `feat/data-policy-university` (surt de `feat/jarvis-core`), amb
revisió independent aplicada. El 2026-11-25: branca pujada (no fusionada), migració 004 a
Neon, còpia format 3 i Worker desplegat (versió `2c87252d-e793-4e6a-84b5-deefe77c8151`).

Política de dades (D027) aprovada el 2026-11-25. Pendent: provar la resta d'eines noves des
dels clients, executar `oauth:revoke` i la purga confirmada contra Neon i activar Telegram.
El 2026-11-30, redefinició de producte (D030): connectors primer; la branca `feat/calendar`
(D029) queda descartada sense fusionar. D031 implementada a `feat/working-memory` (no pujada,
no desplegada), amb revisió independent aplicada. Després, D033 (Garmin en directe) es va
desplegar el 2026-12-02. D034 (app de gimnàs) està implementada i verificada en local i
fusionada a `main` (integrada amb D033), sense desplegar ni migrar. **Per reprendre:** el
desplegament de D034 pas a pas a [DEVELOPMENT](DEVELOPMENT.md#app-de-gimnàs--d034); després, el
[roadmap](roadmap.md).
