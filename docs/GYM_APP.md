# App de gimnàs — disseny

**Estat: PROPOSAT, pendent d'aprovació de l'usuari (2026-11-30).** No hi ha res implementat.
Quan s'aprovi, cada decisió de la secció final es registrarà a [DECISIONS](DECISIONS.md) i
aquest document passarà a ser el document principal de l'app.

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
