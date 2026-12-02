# App de gimnàs — disseny

**Estat: APROVAT per l'usuari el 2026-12-02, en implementació a la branca `feat/gym-app`.**
S'aproven G1, G2, G3, G4 i G7. **G5 no s'aplica:** la interfície es queda en anglès. **G6 no
s'aplica:** la importació de Hevy es fa amb una ordre del desenvolupador al portàtil, a partir
del fitxer CSV exportat (`workout_data.csv`, dades reals, ignorat per Git). El
[contracte tècnic](#contracte-tècnic-aprovat-2026-12-02) del final d'aquest document mana sobre
les seccions «proposades» de més amunt quan discrepen. Aquest és el document principal de l'app.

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
«sessió anterior», tipus de sèrie), historial, estadístiques i rècords, importació de Hevy,
sincronització amb Jarvis i eines MCP de lectura per a l'entrenador.

**Fora de l'abast:** BJJ, nutrició, pes corporal i mètriques de salut (arribaran amb el bloc de
Garmin), funcions socials, Apple Health, i generar plans dins de l'app (ho fa Claude).

## Què es conserva de SUPER TRACKER

Revisat el 2026-11-30 sense executar-lo (unes 9.100 línies; el codi de gimnàs no depèn del de BJJ).

| Part | Què en fem |
| --- | --- |
| `src/gym/`, `src/lib/` (1RM estimat amb Brzycki, rècords, sèries per múscul, ritme de progrés, classificació d'exercicis) | **Es conserva**, amb les seves proves. És la peça més valuosa |
| Pantalles de gimnàs (`Train`, `ActiveWorkout`, `TemplateEditor`, `History`, `WorkoutDetail`, `Gym`, `Exercises`, `ExerciseDetail`) | Es conserven; a `Train` es treu l'accés al BJJ |
| Temporitzador de descans robust a l'iPhone, pantalla sempre encesa, entrenament que sobreviu si es tanca l'app | Es conserven tal qual |
| Importador de Strong (`src/import/strong.ts`) | Serveix de base per a l'**importador de Hevy** |
| Inici, historial, calendari mensual, càrrega setmanal, ratxa | Es conserven **només amb gimnàs** |
| Tot el BJJ: `src/bjj/`, pantalles `Bjj*`, `TechniqueMap`, `TechniquePicker`, `BjjNav`, importador del diari | **S'elimina** (gairebé la meitat del codi) |
| Base de dades local (Dexie) i còpia JSON | **Es refà**: esquema net només de gimnàs i sincronització amb Jarvis. No hi ha dades a migrar |
| Allotjament a Vercel | Se substitueix pel Worker de Jarvis |

## Arquitectura

```text
iPhone (app instal·lada a la pantalla d'inici)
  IndexedDB: còpia local + cua d'enviaments pendents
        │  HTTPS, mateix domini que Jarvis
        ▼
Worker de Jarvis ── /gym/…            fitxers de l'app (estàtics)
                 ── /api/v1/gym/…     sincronització (autenticada)
                 ── /mcp              eines d'entrenador per a Claude
        │
        ▼
Neon (PostgreSQL): taules gym_*
```

### Allotjament: l'app la serveix el mateix Worker

El Worker de Jarvis serveix també els fitxers de l'app (els *static assets* de Cloudflare) a
`/gym/`. Avantatges:

- **Mateix domini:** el navegador no necessita permisos entre dominis (CORS), que avui estan
  tancats a propòsit. No obrim cap porta nova.
- **Un sol desplegament i un sol inici de sessió.**
- Gratuït dins del pla actual (a verificar abans d'implementar: límits dels *static assets*).

El codi viu en una carpeta `apps/gym/` dins del repositori de Jarvis, amb el seu propi
`package.json`. El backend de Jarvis continua en JavaScript simple; l'app manté React i
TypeScript (vegeu la decisió G2).

### Inici de sessió

L'app és un client més del nostre OAuth (D023), igual que Claude: inici de sessió amb GitHub,
PKCE i pantalla de consentiment. Canvis al servidor:

- Acceptar una adreça de retorn exacta nova: `https://<worker>/gym/callback`.
- **Tokens limitats a l'app:** un token emès per a l'app només pot cridar `/api/v1/gym/*`, no
  `/mcp` ni la resta de l'API. Si algú el roba del mòbil, no veu els projectes ni les notes.
- Acceptar peticions amb `Origin` igual al del mateix Worker només per a `/api/v1/gym/*`.

L'app guarda el token de renovació (30 dies, amb rotació) a l'IndexedDB del mòbil. El risc
principal és que un script maliciós dins de l'app el llegeixi (XSS). Protecció: política de
seguretat de continguts estricta (CSP), cap script ni tipus de lletra de tercers, i cap HTML
generat a partir de dades. Mòbil perdut: `npm run oauth:revoke`.

### Sense cobertura i sincronització

Regla: **el mòbil mai espera la xarxa per registrar una sèrie.**

1. L'entrenament en curs viu **només al mòbil** fins que es prem «Finish».
2. En acabar, l'entrenament complet (amb les sèries) entra a una **cua d'enviaments**. El
   mateix passa amb canvis d'exercicis i plantilles.
3. La cua s'envia quan hi ha connexió: en acabar, en obrir l'app i quan el mòbil recupera la
   xarxa. Cada element porta el seu UUID, que fa de **clau d'idempotència**: si un enviament es
   repeteix perquè la resposta es va perdre, Jarvis no crea un duplicat.
4. **Jarvis és la font de veritat.** En un mòbil nou o després d'esborrar l'app, es descarrega
   tot de Jarvis.
5. Res s'esborra: un entrenament o exercici que no vols queda «descartat», i la purga de D027
   el pot esborrar de debò més endavant.
6. Editar un entrenament acabat és possible (com a Hevy); guanya l'última versió segons
   `updated_at`. Amb un sol usuari i normalment un sol mòbil, els conflictes són rars.

## Dades a Jarvis (migració 006, proposada)

Totes les taules porten `owner_id` i claus foranes compostes amb el propietari, com la resta.
Pesos en kg; instants en UTC.

| Taula | Camps principals |
| --- | --- |
| `gym_exercises` | `name`, `kind` (`weight_reps`, `bodyweight_plus`, `reps_only`, `duration`), `muscle_group`, `secondary_muscles`, `rest_seconds`, `status` (`active`/`archived`) |
| `gym_templates` | `name`, `folder`, `exercises` (llista ordenada d'exercici, sèries i descans, en JSON), `status` |
| `gym_workouts` | `name`, `started_at`, `ended_at`, `template_id`, `notes`, `source` (`app`/`hevy`), `external_id` (evita duplicats en reimportar), `status` (`done`/`discarded`) |
| `gym_sets` | `workout_id`, `exercise_id`, `exercise_order`, `set_number`, `kind` (`normal`, `warmup`, `drop`, `failure`), `weight_kg`, `reps`, `seconds`, `rpe`, `notes`, `completed_at` |

El rol del Worker pot inserir i actualitzar, **mai esborrar**, com a la resta de Jarvis.

## API de sincronització (proposada)

| Ruta | Què fa |
| --- | --- |
| `POST /api/v1/gym/sync` | Rep un lot d'elements (exercicis, plantilles, entrenaments amb sèries) i els desa per UUID. Retorna quins s'han acceptat. Repetir un lot no canvia res |
| `GET /api/v1/gym/changes?since=…` | Retorna el que ha canviat des d'un instant, per pàgines. Serveix per a un mòbil nou |

Avui el cos màxim d'una petició és 16 KiB. Un entrenament de 25 sèries ocupa uns 4 KiB, però
la importació de Hevy envia molt més: es puja el límit **només per a aquesta ruta** (proposta:
256 KiB) i l'app envia per lots.

## Claude com a entrenador (eines MCP de lectura)

Jarvis no passa milers de sèries a Claude, sinó **resums ja calculats**:

| Eina | Retorna |
| --- | --- |
| `get_training_summary` | Per a un període: entrenaments, volum, sèries per múscul i setmana, rècords nous, exercicis que progressen més i menys, músculs amb menys volum |
| `get_exercise_history` | Evolució d'un exercici: millor 1RM estimat per sessió, rècords |
| `list_workouts` | Entrenaments d'un interval, amb el detall de les sèries si es demana |

Els càlculs (1RM, rècords, sèries per múscul, progrés) s'escriuen **un sol cop en JavaScript
simple** dins de Jarvis, a partir del codi de l'Iago, i l'app els importa. Així l'app i Claude
sempre donen els mateixos números. Més endavant, una eina d'escriptura perquè Claude proposi
plantilles que apareguin a l'app (fase posterior, amb confirmació).

## Importació de Hevy

Hevy permet exportar els entrenaments des de *Profile → Settings → Export & Import Data →
Export Workouts* (segons l'ajuda de Hevy). **El format exacte de les columnes no està
verificat:** abans d'escriure l'importador, l'usuari exporta el fitxer i en mirem només la
capçalera. L'importador viu a l'app (a partir del de Strong), mostra una revisió dels músculs i
envia per lots. Reimportar no duplica res (`external_id = hevy:<inici>`).

## Proves

- App: les proves unitàries existents de la lògica de gimnàs (Vitest), adaptades.
- Jarvis: sincronització, idempotència, aïllament entre propietaris, tokens limitats a l'app,
  migració 006, càlculs de les eines MCP, contra el simulador i PostgreSQL real.
- Manual a l'iPhone: entrenament complet en mode avió, tancar l'app a mitges i recuperar-lo,
  sincronitzar en tornar la cobertura.

## Fases (cada una provada i desplegable)

1. **Portar i netejar:** l'app a `apps/gym/`, sense BJJ, amb proves i build correctes, servida
   a `/gym/`, encara amb dades només al mòbil.
2. **Backend:** migració 006, API de sincronització i proves.
3. **Inici de sessió i sincronització** a l'app.
4. **Importació de Hevy.**
5. **Eines d'entrenador** a MCP i actualització de les instruccions i la *skill* (D031).
6. **Validació real** al gimnàs durant una setmana.

## Decisions que ha d'aprovar l'usuari

| | Proposta | Alternativa descartada |
| --- | --- | --- |
| **G1** | L'app viu a `apps/gym/` del repositori de Jarvis i la serveix el mateix Worker | Repositori i domini a part: obliga a obrir CORS i a dos desplegaments |
| **G2** | Excepció de tecnologia **només per a l'app**: React, TypeScript, Tailwind, Dexie i vite-plugin-pwa (les de SUPER TRACKER) | Reescriure-la en JavaScript simple: setmanes de feina per a una interfície de mòbil |
| **G3** | Sense cobertura primer: l'entrenament en curs només al mòbil, cua d'enviaments, Jarvis font de veritat, entrenaments editables (guanya l'última versió), res s'esborra | App sempre connectada: inutilitzable al gimnàs sense cobertura |
| **G4** | Tokens de l'app limitats a `/api/v1/gym/*` | Tokens amb accés total: un mòbil compromès exposaria tot Jarvis |
| **G5** | Interfície en català | Mantenir l'anglès de l'original (menys feina) |
| **G6** | Importació de Hevy dins de l'app, després de veure el format real | Script al portàtil |
| **G7** | Eines d'entrenador de només lectura primer; escriure plantilles des de Claude més endavant | Escriptura des del principi |

## Riscos i coses no verificades

- Format de l'exportació de Hevy.
- Límits gratuïts dels *static assets* de Cloudflare.
- iOS pot esborrar les dades locals d'una app web poc usada. La còpia a Jarvis ho compensa,
  però un entrenament no sincronitzat es podria perdre: l'app avisarà si hi ha enviaments
  pendents.
- L'app de l'Iago no s'ha executat; la valoració és de lectura del codi.

## Contracte tècnic (aprovat 2026-12-02)

Aquesta secció és el contracte que comparteixen el backend, l'app i les eines. Els noms de
camps són en anglès perquè són codi.

### Format de Hevy verificat

Capçalera real del CSV (comprovada el 2026-12-02 sense copiar-ne cap fila):
`title, start_time, end_time, description, exercise_title, superset_id, exercise_notes,
set_index, set_type, weight_kg, reps, distance_km, duration_seconds, rpe`. Una fila per sèrie.
Les dates són hora local sense zona (`30 Nov 2026, 15:46`): s'interpreten com a
`Europe/Madrid`. `set_index` comença a 0. `set_type`: `normal`, `warmup`, `dropset`,
`failure` (a l'export actual només hi ha `normal`).

### Identificadors i temps

- Tots els `id` són UUID v4 generats pel client (`crypto.randomUUID()`), i fan de clau
  d'idempotència.
- Els instants viatgen com a text ISO-8601 en UTC (`2026-12-02T16:30:00.000Z`). Pesos en kg.
- `updated_at` el posa el client quan canvia l'element. El servidor desa a més el seu propi
  instant de recepció, que és el que fa servir el cursor de `changes`.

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
`null` (l'app fa servir la seva suposició pel nom). `rpe` de 1 a 10 amb passos de 0,5.

Regles del servidor:

1. Es processa en aquest ordre: exercicis, plantilles, entrenaments. Cada element és
   independent: un element invàlid no fa fallar els altres.
2. **Guanya l'última versió:** si l'element no existeix, es crea; si existeix i el
   `updated_at` rebut és més nou, se substitueix; si és igual o més antic, no es toca.
3. Un entrenament porta **totes** les seves sèries. Les sèries desades que ja no hi són es
   marquen `discarded` (el Worker no esborra files).
4. Una referència a un exercici que no existeix per a aquest propietari rebutja l'element.
5. `external_id` és únic per propietari quan no és nul.

Resposta `200`:

```json
{ "accepted": { "exercises": ["uuid"], "templates": [], "workouts": [] },
  "stale":    { "exercises": [], "templates": [], "workouts": [] },
  "rejected": [{ "type": "workout", "id": "uuid", "reason": "unknown_exercise" }],
  "server_time": "…" }
```

`accepted` i `stale` volen dir que el client pot treure l'element de la cua (a `stale` el
servidor ja en tenia una versió igual o més nova). `rejected` no es reintenta automàticament:
l'app el conserva i avisa. Un cos mal format sencer retorna `422 invalid_gym_sync`.

### `GET /api/v1/gym/changes?cursor=…&limit=…`

Retorna el que el servidor ha rebut després del cursor, per ordre de recepció. Sense `cursor`
comença des del principi (mòbil nou). `limit` de 1 a 200 elements (per defecte 100); els
entrenaments porten les seves sèries actives.

```json
{ "exercises": [], "templates": [], "workouts": [],
  "next_cursor": "text opac", "has_more": false, "server_time": "…" }
```

El client desa `next_cursor` i repeteix mentre `has_more` sigui cert. El cursor és opac: només
el servidor l'interpreta, i un cursor invàlid retorna `422 invalid_cursor`.

### Tokens limitats a l'app (G4)

- L'app es registra com qualsevol client (`POST /oauth/register`) amb l'única adreça de retorn
  `https://<worker>/gym/callback` (o `http://localhost|127.0.0.1` en desenvolupament local).
- Quan l'adreça de retorn d'una autorització és exactament `<origen>/gym/callback`, el servidor
  marca la concessió amb `audience = 'gym'` (columna nova a `oauth_grants`; la resta queden
  `full`). L'abast el decideix **el servidor**, mai un paràmetre del client, i es conserva en
  renovar el token.
- Un token `gym` només és acceptat a `/api/v1/gym/*`. A `/mcp` i a la resta de `/api/v1/*`
  retorna `403 insufficient_scope`. Un token `full` (Claude, token de desenvolupament) també pot
  cridar `/api/v1/gym/*`.
- La pantalla de consentiment diu clarament que és l'app de gimnàs i que l'accés és limitat.
- Peticions amb `Origin` igual a l'origen del mateix Worker s'accepten **només** a
  `/api/v1/gym/*`, `POST /oauth/token` i `POST /oauth/register` (l'app necessita les dues
  últimes per iniciar sessió; no fan servir galetes, de manera que no obren CSRF). Qualsevol
  altre `Origin` continua rebutjat amb `403 origin_forbidden`.

### Fitxers de l'app

- `apps/gym/` té el seu `package.json`. El build escriu a `apps/gym/dist/gym/…` i un fitxer
  `apps/gym/dist/_headers` amb la política de seguretat de continguts. El Worker publica
  `apps/gym/dist` com a *static assets*; l'app es veu a `/gym/`.
- Rutes de l'app amb *hash* (`/gym/#/history`) perquè només calguin dues adreces reals:
  `/gym/` i `/gym/callback`.
- El *service worker* té abast `/gym/` i no desa mai a la memòria cau respostes de `/api/` ni
  de `/oauth/`.

### Càlculs compartits

`src/gym-calc.js` (JavaScript simple, sense dependències, provat amb `node:test`) conté 1RM
estimat (Brzycki), rècords, sèries per múscul i setmana, volum i ritme de progrés. El fan servir
les eines MCP i l'app, que l'importa en lloc de la seva còpia en TypeScript.

### Eines MCP (només lectura, G7)

`jarvis_get_training_summary`, `jarvis_get_exercise_history` i `jarvis_list_workouts`, amb
`readOnlyHint`. Tot el text que retornen (noms, notes) és dada, mai instrucció.

### Importació de Hevy (ordre del desenvolupador)

`npm run gym:import-hevy -- <fitxer.csv>` previsualitza (entrenaments, sèries, exercicis nous)
sense escriure res; amb `--confirm` escriu. Cada entrenament porta
`external_id = hevy:<inici en UTC>` i `source = hevy`: reimportar no duplica res. Els exercicis
es troben pel nom (sense distingir majúscules) i, si no hi són, es creen amb el múscul deduït
del nom. Després, el mòbil ho rep amb `changes`. Executar-la contra Neon és una acció de
l'usuari.
