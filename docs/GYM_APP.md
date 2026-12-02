# App de gimnàs (D034)

**Estat (2026-12-02): IMPLEMENTADA i verificada en local amb dades sintètiques; NO DESPLEGADA.**
Aprovada per l'usuari el 2026-12-02 (G1, G2, G3, G4 i G7; **G5 no s'aplica**: la interfície es
queda en anglès; **G6 no s'aplica**: la importació de Hevy és una ordre del desenvolupador, no
una pantalla de l'app). La migració 006 i la 007 **no s'han aplicat a Neon**, no s'ha importat cap
dada real i l'app no s'ha provat en un iPhone real. L'evidència és a
[CURRENT_STATE](CURRENT_STATE.md#app-de-gimnàs-d034--implementada-i-verificada-en-local-no-desplegada);
la decisió i les alternatives, a [DECISIONS](DECISIONS.md) (D034). Aquest és el **document
principal de l'app**: el [contracte tècnic](#contracte-tècnic) del final mana sobre qualsevol
altra cosa d'aquest text.

**Origen:** l'usuari va demanar el 2026-11-30 una app pròpia per registrar entrenaments de
gimnàs, perquè Hevy no té connector per a Claude (regla de [D030](DECISIONS.md)). Es parteix de
**SUPER TRACKER**, l'app de l'Iago (<https://github.com/iagoiagoiagoiago/super-tracker>), amb
el seu permís per escrit. El repositori no té fitxer de llicència: es conserva el permís i es
reconeix l'autoria al README de l'app. **Només la part de gimnàs; res de BJJ.**

## Objectiu

Registrar un entrenament al mòbil ha de ser tan ràpid com a Hevy, **funcionar sense cobertura**
i, quan hi ha connexió, deixar les dades a Jarvis perquè Claude pugui fer d'entrenador
(«com va el press banca?», «estic fent prou volum d'esquena?»).

**Dins de l'abast:** exercicis, plantilles, entrenament actiu (temporitzador de descans,
«sessió anterior», tipus de sèrie), historial, estadístiques i rècords, sincronització amb
Jarvis, importació de Hevy (ordre del desenvolupador) i eines MCP de lectura per a l'entrenador.

**Fora de l'abast:** BJJ, nutrició, pes corporal i mètriques de salut (les dades de Garmin ja
es consulten en directe, vegeu [COACH](COACH.md)), funcions socials, Apple Health, i generar
plans dins de l'app (ho fa Claude).

## Què s'ha conservat de SUPER TRACKER

Revisat el 2026-11-30 sense executar-lo; el codi de gimnàs no depèn del de BJJ.

| Part | Què se n'ha fet |
| --- | --- |
| Càlculs (1RM estimat amb Brzycki, rècords, sèries per múscul, ritme de progrés, classificació d'exercicis) | Conservats **un sol cop** a `src/gym-calc.js` i `src/gym-catalog.js` (JavaScript simple, a l'arrel), amb proves. L'app els importa i les eines de Claude també |
| Pantalles de gimnàs, temporitzador de descans robust a l'iPhone, pantalla sempre encesa, entrenament que sobreviu si es tanca l'app | Conservats; a `Train` s'ha tret l'accés al BJJ |
| Tot el BJJ, l'importador de Strong, la còpia JSON i la configuració de Vercel | **Eliminats** |
| Base de dades local (Dexie) | **Refeta**: esquema net només de gimnàs, amb cua d'enviaments. No hi havia dades a migrar |
| Allotjament a Vercel | Substituït pel Worker de Jarvis |

## Arquitectura

```text
iPhone (app instal·lada a la pantalla d'inici)
  IndexedDB: còpia local + cua d'enviaments pendents (outbox)
        │  HTTPS, mateix domini que Jarvis
        ▼
Worker de Jarvis ── /gym/…            fitxers de l'app (static assets de Cloudflare)
                 ── /api/v1/gym/…     sincronització (autenticada) i lectures de l'entrenador
                 ── /mcp              3 eines d'entrenador per a Claude
        │
        ▼
Neon (PostgreSQL): taules gym_*
```

L'app és a `apps/gym/` (React 19, TypeScript, Vite, Tailwind, Dexie i vite-plugin-pwa; excepció
de tecnologia **només per a l'app**, G2). El backend continua en JavaScript simple: `src/gym.js`
(validació i regles de sincronització), `src/gym-repository.js` (SQL), `src/gym-calc.js` i
`src/gym-catalog.js` (càlculs), `src/gym-coach.js` (resums per a Claude). Organització interna
de l'app a [`apps/gym/README.md`](../apps/gym/README.md); estructura general a
[ARCHITECTURE](ARCHITECTURE.md).

### Allotjament: l'app la serveix el mateix Worker (G1)

`wrangler.jsonc` declara `assets` apuntant a `apps/gym/dist`. Els *static assets* són fitxers
que Cloudflare serveix directament, sense executar el Worker. Amb `run_worker_first` tot el que
no és `/gym` passa primer pel Worker, de manera que un fitxer perdut a `dist/` mai pot tapar
`/oauth`, `/mcp`, `/api` ni `/.well-known`. Un camí desconegut sota `/gym/` arriba al Worker i
rep un 404 simple. Avantatges: **mateix origen** (no cal obrir CORS, que avui està tancat a
propòsit), un sol desplegament i un sol inici de sessió. Els límits gratuïts dels *static
assets* de Cloudflare i el comportament real del seu *router* i de `_headers` **no estan
verificats** (només s'ha provat amb `workerd` local).

**Conseqüència de seguretat:** l'app i l'OAuth comparteixen origen. Per això la política de
seguretat de continguts (CSP) de l'app és **un control de seguretat** i es revisa com el codi
d'OAuth (vegeu [SECURITY_PRIVACY](SECURITY_PRIVACY.md#app-de-gimnàs-d034)). L'alternativa de
servir l'app des d'un altre origen es va descartar (D034).

CSP final de `apps/gym/headers/_headers` (el build la copia a `dist/_headers`):
`default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self';
connect-src 'self'; manifest-src 'self'; worker-src 'self'; form-action 'none';
frame-ancestors 'none'; base-uri 'none'; object-src 'none'`, més `nosniff`,
`Referrer-Policy: same-origin`, `X-Frame-Options: DENY` i `Cross-Origin-Opener-Policy:
same-origin`. Cap script, tipus de lletra ni recurs de tercers; React posa estils en línia pel
CSSOM, que `style-src` no restringeix, i per això no cal `'unsafe-inline'`. El *referrer* és
`same-origin` (no `no-referrer`) perquè amb `no-referrer` el navegador envia `Origin: null` als
`POST` del mateix origen i el servidor els rebutja.

### Inici de sessió

L'app és un client més del nostre OAuth (D023): inici de sessió amb GitHub, PKCE i pantalla de
consentiment. Detall dels tokens limitats i de les defenses al
[contracte](#tokens-limitats-a-lapp-g4) i a [SECURITY_PRIVACY](SECURITY_PRIVACY.md#app-de-gimnàs-d034).
L'app guarda el token de renovació (30 dies, amb rotació) a l'IndexedDB del mòbil. El risc
principal és que un script maliciós dins de l'app el llegeixi (XSS): per això la CSP estricta,
l'absència de tercers i que cap HTML es genera a partir de dades. Mòbil perdut:
`npm run oauth:revoke`.

### Sense cobertura i sincronització (G3)

Regla: **el mòbil mai espera la xarxa per registrar una sèrie.** Això és el que s'anomena
*offline-first*: l'app funciona primer contra la còpia local i la xarxa només serveix per
sincronitzar.

1. L'entrenament en curs viu **només al mòbil** fins que es prem «Finish».
2. En acabar, l'entrenament complet (amb les sèries) entra a una **cua d'enviaments** (*outbox*).
   El mateix passa amb canvis d'exercicis i plantilles.
3. La cua s'envia quan hi ha connexió: en acabar, en obrir l'app i quan el mòbil recupera la
   xarxa. Cada element porta el seu UUID, que fa de **clau d'idempotència**: si un enviament es
   repeteix perquè la resposta es va perdre, Jarvis no crea un duplicat.
4. **Jarvis és la font de veritat.** En un mòbil nou o després d'esborrar l'app, es descarrega
   tot de Jarvis.
5. Res s'esborra: un entrenament o exercici que no vols queda «descartat»; només el
   desenvolupador l'esborra de debò amb `npm run data:purge`.
6. Editar un entrenament acabat és possible; **guanya l'última versió** segons `updated_at`
   (*last-write-wins*). Si dos dispositius editen el mateix element, el que perd rep la versió
   guanyadora dins de `current` i la substitueix; vegeu el contracte.

Dues regles de l'app protegeixen davant d'un rellotge del mòbil mal posat: una versió nova
sempre és més nova que l'anterior encara que el rellotge hagi tirat enrere, i un instant fora
del rang que el servidor accepta (anys 1990–2100) es mou al valor acceptat més proper en
lloc de generar un element que el servidor refusaria per sempre.

## Claude com a entrenador

Jarvis no passa milers de sèries a Claude, sinó **resums ja calculats** per tres eines de només
lectura (G7): `jarvis.get_training_summary`, `jarvis.get_exercise_history` i
`jarvis.list_workouts`. Entrades, sortides i límits a [MCP_CONTRACT](MCP_CONTRACT.md#eines-dentrenament-del-gimnàs-d034);
quan l'historial supera els límits, la resposta ho diu (`complete: false` amb un avís) en lloc
de donar xifres parcials com si fossin completes. Els càlculs són els mateixos que fa servir
l'app, perquè només n'hi ha una còpia. Més endavant, una eina d'escriptura perquè Claude proposi
plantilles (fase posterior, amb confirmació).

**Riscos de lectura:** els noms d'exercici i les notes són text guardat que torna a Claude;
és dada, mai instrucció (risc residual a SECURITY_PRIVACY).

## Importació de Hevy

Ordre del desenvolupador al portàtil, a partir de l'exportació de Hevy (*Profile → Settings →
Export & Import Data → Export Workouts*). El fitxer real, `workout_data.csv`, són dades
personals: **està ignorat per Git i no s'ha de pujar mai al repositori**. Detall al
[contracte](#importació-de-hevy-ordre-del-desenvolupador) i procediment a
[DEVELOPMENT](DEVELOPMENT.md#app-de-gimnàs--d034). **Verificat:** una execució de prova del
fitxer real **en memòria** (sense base de dades) va llegir 189 entrenaments, 2.163 sèries i 57
exercicis sense errors i no va escriure res. **No verificat:** cap importació contra Neon.

## Proves

- App: **115/115** proves (Vitest + `fake-indexeddb`, dades sintètiques), lint i build correctes.
  Inclouen una **prova de contracte de punta a punta** que executa el codi real de l'app contra
  el codi real del Worker (vegeu més avall per què).
- Jarvis: `npm test` 168/168 (sincronització, idempotència, aïllament entre propietaris, tokens
  limitats, càlculs, importador, eines MCP), `test:postgres` 4/4 i `test:ops` 1/1 contra un
  PostgreSQL 17 local descartable, `test:worker` 1/1 (workerd, 26 eines i l'app a `/gym/`).
- Navegador (mida d'iPhone, en una còpia neta, **abans** de les correccions de les revisions):
  entrenament complet, recàrrega a mig entrenament, recàrrega sense xarxa i pantalla de
  consentiment.
- **No fet:** iPhone real, GitHub real, Neon real; vegeu [Riscos](#riscos-i-coses-no-verificades).

**Per què una prova de punta a punta.** L'app i el servidor es van construir per separat i cada
un tenia proves que passaven. La prova que executa l'app real contra el Worker real va trobar
**sis desajustos de contracte** (coses que cada banda donava per bones i l'altra no) que cap
prova unitària no podia veure. Tots sis estan corregits.

## Revisions independents (2026-12-02)

Es van fer tres comprovacions independents del codi:

- **Seguretat:** la purga mesurava l'antiguitat amb el rellotge del mòbil (corregit: usa
  l'instant de recepció del servidor); el consentiment es podia conduir des d'un script del
  mateix origen (mitigat amb la regla de Fetch Metadata, risc residual documentat); un caràcter
  UTF-16 mal format feia fallar tot un lot (corregit). L'avís de `cross-spawn` del SDK de MCP
  **no és accessible** al Worker: només el transport `stdio` del SDK el fa servir.
- **Correcció:** una resposta `stale` podia fer perdre una edició amb dos dispositius (corregit
  amb `current`); un rellotge mal posat podia encallar un entrenament (corregit a l'app); sèries
  buides comptaven com a fetes (corregit); restaurar una còpia trencava els cursors sense avís
  (corregit amb l'identificador de BD, migració 007); més detalls de l'importador (corregits).
- **Integració:** la prova de punta a punta esmentada, amb sis desajustos corregits.

**Segona revisió dels canvis d'autenticació (2026-12-02): feta, res que bloquegi.** Set de vuit punts aguanten (control de navegació, purga, `current`, cursor, validació, bloquejos i que un token `gym` rep 403 a `/api/v1/garmin/*`). Una troballa baixa–mitjana queda **documentada i no corregida**: vegeu els riscos residuals a [SECURITY_PRIVACY](SECURITY_PRIVACY.md).

## Riscos i coses no verificades

- **iPhone real:** instal·lar l'app a la pantalla d'inici, iniciar-hi sessió (iOS obre un
  navegador integrat; és una **hipòtesi no verificada** que comparteixi emmagatzematge amb l'app
  instal·lada), memòria persistent i pantalla sempre encesa (*wake lock*).
- **GitHub real** amb el retorn de l'app; **Neon real** (driver HTTP amb `sql.transaction`,
  `xid8` i bloquejos consultius); **router d'assets i `_headers` de Cloudflare**; **temps de CPU
  del Worker** per al resum de l'entrenador; si els clients **trunquen** les instruccions més
  llargues (unes 3.450 lletres, límit de la prova: 3.500).
- iOS pot esborrar les dades locals d'una app web poc usada. La còpia a Jarvis ho compensa,
  però un entrenament no sincronitzat es podria perdre: l'app avisa si hi ha enviaments
  pendents.
- Un script dins de l'app podria robar els tokens `gym` que l'app mateixa guarda; la CSP és la
  defensa. L'abast d'un token robat és només el gimnàs.
- La valoració del codi de l'Iago és de lectura i d'execució de les proves de l'app, no d'ús real.

## Contracte tècnic

Aprovat el 2026-12-02 i **implementat** (verificat en local). És el contracte que comparteixen
el backend, l'app i les eines. Els noms de camps són en anglès perquè són codi.

### Taules (migracions 006 i 007)

La migració `006_gym.sql` crea `gym_exercises`, `gym_templates`, `gym_workouts` i `gym_sets`,
afegeix `audience` a `oauth_grants` i dona permisos al rol del Worker **sense `DELETE`** (i amb
`UPDATE` només per columnes: ni el propietari ni el treball d'una sèrie no es poden canviar). La
`007_gym_sync_epoch.sql` crea `gym_sync_epoch` (identificador de la BD, vegeu el cursor). Columnes,
restriccions i permisos a [DATA_MODEL](DATA_MODEL.md#entrenaments-de-gimnàs-gym_-006007-d034).

### Format de Hevy verificat

Capçalera real del CSV (comprovada el 2026-12-02 sense copiar-ne cap fila):
`title, start_time, end_time, description, exercise_title, superset_id, exercise_notes,
set_index, set_type, weight_kg, reps, distance_km, duration_seconds, rpe`. Una fila per sèrie.
Les dates són hora local sense zona (`30 Nov 2026, 15:46`). `set_index` comença a 0. `set_type`:
`normal`, `warmup`, `dropset`, `failure` (a l'export real només hi ha `normal`).

### Identificadors i temps

- Tots els `id` són UUID v4 generats pel client (`crypto.randomUUID()`), i fan de clau
  d'idempotència. El servidor els desa en minúscules.
- Els instants viatgen com a text ISO-8601 en UTC amb com a màxim mil·lisegons
  (`2026-12-02T16:30:00.000Z`), anys 1990 a 2100. Pesos en kg.
- `updated_at` el posa el client quan canvia l'element; el servidor el refusa si va més d'**un
  dia** per davant del seu rellotge (`future_updated_at`). El servidor desa a més el seu propi
  instant de recepció (`received_at`), que **mai** ve del client.
- **Setmanes de dilluns a diumenge, a `Europe/Madrid`.** Una sèrie compta quan té
  `completed_at` i no està descartada; un entrenament compta quan és `done` i té `ended_at`.
  Aquesta definició viu a `src/gym-calc.js` i la fan servir l'app i Claude.

### `POST /api/v1/gym/sync`

Cos JSON de fins a **256 KiB** (només aquesta ruta; la resta continua a 16 KiB). Com a màxim
**200 exercicis, 100 plantilles, 25 entrenaments** i **300 sèries per entrenament** per petició.
Les tres llistes són opcionals.

```json
{
  "exercises": [{ "id": "uuid", "name": "Bench Press (Barbell)", "kind": "weight_reps",
    "muscle_group": "chest", "secondary_muscles": ["triceps"], "rest_seconds": 120,
    "status": "active", "updated_at": "…" }],
  "templates": [{ "id": "uuid", "name": "Push", "folder": null,
    "exercises": [{ "exercise_id": "uuid", "sets": 3, "rest_seconds": null }],
    "status": "active", "updated_at": "…" }],
  "workouts": [{ "id": "uuid", "name": "Push", "started_at": "…", "ended_at": "…",
    "template_id": null, "notes": null, "source": "app", "external_id": null,
    "status": "done", "updated_at": "…",
    "sets": [{ "id": "uuid", "exercise_id": "uuid", "exercise_order": 0, "set_number": 1,
      "kind": "normal", "weight_kg": 80, "reps": 10, "seconds": null, "rpe": null,
      "notes": null, "completed_at": "…" }] }]
}
```

Valors permesos: `kind` d'exercici `weight_reps | bodyweight_plus | reps_only | duration`;
`muscle_group` i `secondary_muscles` de la llista `chest, shoulders, triceps, biceps, lats,
upper_back, traps, quads, hamstrings, glutes, calves, core, full_body, other`; `status`
d'exercici i plantilla `active | archived`; `status` d'entrenament `done | discarded`; `source`
`app | hevy`; `kind` de sèrie `normal | warmup | drop | failure`; `secondary_muscles` pot ser
`null` (l'app fa servir la seva suposició pel nom). `rpe` de 1 a 10 amb passos de 0,5. El text
(noms, notes) es valida a fons: no admet el caràcter NUL ni text UTF-16 mal format (*lone
surrogates*, mitges parelles de caràcters que no es poden desar). Els límits de longitud i
rangs són a `src/gym.js` i a les restriccions de la migració 006.

Regles del servidor:

1. Es processa en aquest ordre: exercicis, plantilles, entrenaments. Cada element és
   independent: un element invàlid no fa fallar els altres.
2. **Guanya l'última versió:** si l'element no existeix, es crea; si existeix i el
   `updated_at` rebut és més nou, se substitueix; si és igual o més antic, no es toca (`stale`).
3. Un entrenament porta **totes** les seves sèries. Les sèries desades que ja no hi són es
   marquen `discarded` (el Worker no esborra files). Una sèrie mai canvia d'entrenament.
4. Una referència a un exercici o plantilla que no existeix per a aquest propietari rebutja
   l'element.
5. `external_id` és únic per propietari quan no és nul.
6. Dues peticions simultànies que desen el mateix `external_id` s'ordenen amb un bloqueig, de
   manera que una acaba rebutjada o *stale* en lloc de fer fallar tot el lot.

Resposta `200`:

```json
{ "accepted": { "exercises": ["uuid"], "templates": [], "workouts": [] },
  "stale":    { "exercises": [], "templates": [], "workouts": [] },
  "current":  { "exercises": [], "templates": [], "workouts": [] },
  "rejected": [{ "type": "workout", "id": "uuid", "reason": "unknown_exercise" }],
  "server_time": "…" }
```

- `accepted`: desat; el client treu l'element de la cua.
- `stale`: el servidor ja en tenia una versió igual o més nova. El client treu l'element de la
  cua **i adopta la versió de `current`**.
- `current`: la **versió desada** de cada element de `stale`, amb la mateixa forma que
  `changes` (els entrenaments amb les seves sèries actives). Per què: sense això, amb dos
  dispositius, el que perd conservaria per sempre la seva edició local, que ja no existeix al
  servidor, i els dos mòbils quedarien desquadrats.
- `rejected`: no es reintenta automàticament; l'app el conserva, avisa i deixa «Try again».
  Codis (`reason`), definits a `src/gym.js` i `src/gym-repository.js`:

  | Codi | Vol dir |
  | --- | --- |
  | `invalid_item` | L'element no compleix l'esquema (camps, rangs, text) |
  | `future_updated_at` | `updated_at` més d'un dia per davant del rellotge del servidor |
  | `id_conflict` | L'id ja pertany a un altre propietari (o, per a una sèrie, a un altre entrenament) |
  | `unknown_exercise` | Es refereix a un exercici que no existeix per a aquest propietari |
  | `unknown_template` | Es refereix a una plantilla que no existeix per a aquest propietari |
  | `external_id_conflict` | Un altre entrenament del propietari ja té aquest `external_id` |

Un cos mal format sencer (llistes massa llargues, camps desconeguts) retorna
`422 invalid_gym_sync`; massa gran, `413`.

### `GET /api/v1/gym/changes?cursor=…&limit=…`

Retorna el que el servidor ha rebut després del cursor, per ordre de recepció. Sense `cursor`
comença des del principi (mòbil nou). `limit` de 1 a 200 elements (per defecte 100); els
entrenaments porten les seves sèries actives.

```json
{ "exercises": [], "templates": [], "workouts": [],
  "next_cursor": "text opac", "has_more": false, "server_time": "…" }
```

El client desa `next_cursor` i repeteix mentre `has_more` sigui cert. **El cursor és opac per al
client** (en realitat és la versió 2): conté l'**identificador de la base de dades** (taula
`gym_sync_epoch`, migració 007), l'id de transacció i un número de seqüència de recepció. L'ordre
per transacció, i no per instant ni només per seqüència, fa que cada pàgina sigui definitiva: cap
fila pot aparèixer més tard darrere d'un cursor ja entregat (explicat a la migració 006). Un
cursor d'una altra base de dades (per exemple, la que va generar una còpia abans de restaurar-la)
o d'una versió antiga retorna `422 invalid_cursor` i **l'app torna a descarregar-ho tot**. Sense
l'identificador, un mòbil amb un cursor més alt que totes les files d'una BD restaurada no
rebria res i no ho sabria mai.

### Lectures de l'entrenador

`GET /api/v1/gym/summary`, `/exercise-history` i `/workouts` són les mateixes operacions que
les eines MCP (`src/gym-coach.js`); entrades i sortides a [API_CONTRACT](API_CONTRACT.md#gimnàs-d034)
i [MCP_CONTRACT](MCP_CONTRACT.md#eines-dentrenament-del-gimnàs-d034).

### Tokens limitats a l'app (G4)

- L'app es registra com qualsevol client (`POST /oauth/register`) amb l'única adreça de retorn
  `https://<worker>/gym/callback` (o `http://localhost|127.0.0.1` en desenvolupament local).
- Quan l'adreça de retorn d'una autorització és exactament `<origen>/gym/callback`, el servidor
  marca la concessió amb `audience = 'gym'` (columna nova a `oauth_grants`; la resta queden
  `full`). L'abast el decideix **el servidor**, mai un paràmetre del client, i es conserva en
  renovar el token.
- Un token `gym` només és acceptat a `/api/v1/gym/*`. A `/mcp`, a `/api/v1/garmin/*` i a la
  resta de l'API retorna `403 insufficient_scope`. Un token `full` (Claude, token de
  desenvolupament) també pot cridar `/api/v1/gym/*`.
- La pantalla de consentiment diu clarament que és l'app de gimnàs i que l'accés és limitat.
- Peticions amb `Origin` igual a l'origen del mateix Worker s'accepten **només** a
  `/api/v1/gym/*`, `POST /oauth/token` i `POST /oauth/register` (l'app necessita les dues
  últimes per iniciar sessió; no fan servir galetes, de manera que no obren CSRF). Qualsevol
  altre `Origin` continua rebutjat amb `403 origin_forbidden`.
- **Regla de Fetch Metadata.** Com que l'app comparteix origen, un script de l'app podria fer
  `fetch` cap a la pantalla de consentiment. Els navegadors moderns envien capçaleres
  `Sec-Fetch-*` que diuen d'on ve una petició. `GET /oauth/authorize`, `POST /oauth/authorize` i
  `GET /oauth/callback` només s'accepten com a **navegació de pàgina completa** (`isTopLevelNavigation`
  a `src/oauth.js`) quan aquestes capçaleres hi són; el `POST` a més ha de ser del mateix origen.
  La pantalla de consentiment de l'app envia `Cross-Origin-Opener-Policy: noopener-allow-popups`.
  **Límits d'aquesta defensa:** no impedeix que un script de l'app robi els tokens `gym` que
  l'app mateixa té, i un client sense Fetch Metadata només conserva les comprovacions antigues.
  Per això la CSP és un control de seguretat. Aprofundiment a
  [SECURITY_PRIVACY](SECURITY_PRIVACY.md#app-de-gimnàs-d034).

### Fitxers de l'app

- `apps/gym/` té el seu `package.json`. El build escriu a `apps/gym/dist/gym/…` i a
  `apps/gym/dist/_headers`, que Cloudflare llegeix i **no publica**. L'app es veu a `/gym/`.
- Rutes de l'app amb *hash* (`/gym/#/history`) perquè només calguin dues adreces reals:
  `/gym/` i `/gym/callback`.
- El *service worker* té abast `/gym/` i no desa mai a la memòria cau respostes de `/api/` ni
  de `/oauth/`.
- Scripts de l'arrel: `gym:install`, `gym:build`, `gym:test`, `gym:lint`. `npm run build` compila
  primer l'app i després fa la prova de `wrangler`; `npm run test:worker` i `npm run dev`
  necessiten l'app compilada.

### Càlculs compartits

`src/gym-calc.js` (1RM estimat amb Brzycki, rècords, sèries per múscul i setmana, volum, ritme
de progrés i càrrega setmanal) i `src/gym-catalog.js` (classificació d'exercicis pel nom) són
JavaScript simple, sense dependències, provats amb `node:test`. Les eines MCP i l'app els
importen; el build de l'app falla si importa qualsevol altre fitxer de fora d'`apps/gym`.

### Eines MCP (només lectura, G7)

`jarvis.get_training_summary`, `jarvis.get_exercise_history` i `jarvis.list_workouts`, amb
`readOnlyHint`. Tot el text que retornen (noms, notes) és dada, mai instrucció. Amb elles el
servidor publica **26 eines**. Detall a [MCP_CONTRACT](MCP_CONTRACT.md).

### Importació de Hevy (ordre del desenvolupador)

`npm run gym:import-hevy -- <fitxer.csv>` previsualitza (entrenaments, sèries, exercicis nous)
sense escriure res; amb `--confirm` escriu. Opcional `--timezone` (per defecte `Europe/Madrid`;
**usa sempre la mateixa**, perquè forma part de l'`external_id` de cada entrenament).

- Es connecta com el rol del Worker (`jarvis_runtime`) i passa per la **mateixa validació** que
  l'API de sincronització; no pot esborrar res.
- `external_id = hevy:<inici en UTC>`, `source = hevy`, i els ids de l'entrenament i de les
  sèries són **deterministes** (derivats del propietari i de l'`external_id`): tornar a
  executar-la mai no duplica res.
- Els exercicis es troben pel nom (sense distingir majúscules) i, si no hi són, es creen amb el
  múscul deduït del nom. **Revisa la llista d'exercicis nous de la previsualització abans de
  confirmar.**
- `set_number` és la **posició dins de l'exercici**, no el `set_index` de Hevy. Les notes de
  l'exercici van a la primera sèrie. Les sèries importades porten `completed_at` = final de
  l'entrenament.
- **No s'importen** la distància ni les superseries (l'informe en diu quantes files s'han
  descartat; les sèries d'una superserie entren com a sèries normals).
- Hora d'estiu: la franja repetida de la tardor es resol amb la **primera** aparició; la franja
  que no existeix a la primavera es mou cap endavant. Un entrenament sense hora de final rep
  `ended_at = started_at`.
- **Recomanació:** sincronitza el mòbil abans d'importar, perquè els exercicis creats al mòbil
  no es dupliquin.
- Es llegeix `.env.database` i `.dev.vars` (propietari = `DEV_OWNER_ID`). Executar-la contra
  Neon és una acció de l'usuari.

## Fases (cada una provada i desplegable)

1. **Portar i netejar** — fet (implementat i verificat en local).
2. **Backend:** migracions 006 i 007, API de sincronització i proves — fet en local; migracions
   no aplicades a Neon.
3. **Inici de sessió i sincronització** a l'app — fet en local; GitHub real no provat.
4. **Importació de Hevy** — fet (ordre del desenvolupador); cap importació real.
5. **Eines d'entrenador** a MCP i guia (D031) — fet en local; no desplegat.
6. **Validació real** al gimnàs durant una setmana — pendent (depèn del desplegament).

## Decisions aprovades (2026-12-02)

| | Decisió | Alternativa descartada |
| --- | --- | --- |
| **G1** | L'app viu a `apps/gym/` del repositori i la serveix el mateix Worker | Repositori i domini a part: obliga a obrir CORS i a dos desplegaments |
| **G2** | Excepció de tecnologia **només per a l'app**: React, TypeScript, Tailwind, Dexie i vite-plugin-pwa | Reescriure-la en JavaScript simple: setmanes de feina |
| **G3** | Sense cobertura primer: entrenament en curs només al mòbil, cua d'enviaments, Jarvis font de veritat, guanya l'última versió, res s'esborra | App sempre connectada: inutilitzable al gimnàs sense cobertura |
| **G4** | Tokens de l'app limitats a `/api/v1/gym/*` | Tokens amb accés total |
| **G5** | **No s'aplica:** la interfície es queda en anglès | Traduir-la al català |
| **G6** | **No s'aplica:** importació amb una ordre del desenvolupador, no dins de l'app | Importador dins de l'app |
| **G7** | Eines d'entrenador de només lectura; escriure plantilles des de Claude, més endavant | Escriptura des del principi |

La decisió completa, amb l'alternativa de servir l'app des d'un altre origen i els seus motius,
és a D034 de [DECISIONS](DECISIONS.md).
