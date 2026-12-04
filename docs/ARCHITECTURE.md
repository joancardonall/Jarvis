# Arquitectura mínima

**Aprovada:** D011–D014, D023 (inici de sessió OAuth amb GitHub) i D024–D026 (projectes,
tasques, notes, resum diari, Telegram i còpia format 2) a [DECISIONS](DECISIONS.md).
D027 (política de dades) i D028 (universitat) són **implementades i desplegades**; la
política de D027 està aprovada per l'usuari des del 2026-11-25.
Evidència i limitacions a [CURRENT_STATE](CURRENT_STATE.md). Aquest document explica
l'estructura, no certifica desplegament.

- **Desplegat:** D023 (des del 2026-11-24, verificat amb Claude web/app i Claude Code) i
  D024–D026 (migració 003 a Neon i Worker publicat el 2026-11-25, cron registrat) i
  D027–D028 (assignatures, exportació, purga, gestió de connexions i còpia format 3;
  migració 004 a Neon i Worker publicat el 2026-11-25, 19 eines).
- **Desplegat (D031):** estat actual del projecte, registre de sessions, procedència de les
  notes i guia d'ús per a Claude (`instructions`, descripcions «Use when…» i la Skill de
  `skill/`); migració 005 aplicada a Neon.
- **Desplegat el 2026-12-02 (D033):** entrenador personal amb dades de Garmin en directe
  (`src/garmin.js`, quatre eines de lectura, 23 eines en aquell moment). Disseny a
  [COACH](COACH.md).
- **Implementat i verificat en local, NO desplegat (D034, `feat/gym-app`):** l'app de gimnàs
  (`apps/gym/`), servida pel mateix Worker a `/gym/`, la sincronització (`src/gym.js`,
  `src/gym-repository.js`, rutes `/api/v1/gym/*`), les migracions 006 i 007, els tokens
  limitats a l'app i tres eines d'entrenador (26 eines en total). Document principal:
  [GYM_APP](GYM_APP.md).
- **Implementat a `feat/documents` amb proves locals, NO desplegat (D035):** documents llargs en
  Markdown amb historial de versions (`src/documents.js`, migració 008, rutes
  `/api/v1/documents`, sis eines: 32 en total). Document principal: [DOCUMENTS](DOCUMENTS.md).
- **Pendent:** que els clients Claude reals provin la resta d'eines; Telegram no està
  configurat. Des de D030, calendari, correu i els fitxers que ja viuen a Drive o Notion es fan
  amb els connectors de Claude, no amb integracions al backend (D035 hi afegeix els documents
  propis de Jarvis, desats a Neon).

```mermaid
flowchart TD
    HTTP[Client HTTP / futura app] --> API[API HTTP: src/api.js]
    Client[Client MCP: Claude web, Claude Code] --> MCP[MCP Streamable HTTP: src/mcp.js]
    Client -. descobriment, registre, tokens .-> OAuth[Servidor d'autorització OAuth]
    Browser[Navegador de l'usuari] -. consentiment .-> OAuth
    OAuth -. identitat .-> GitHub[GitHub: proveïdor d'identitat extern]
    API --> Auth[Autenticació: access token OAuth o token fix opcional]
    MCP --> Auth
    Auth --> Services[Serveis compartits: projectes, tasques, notes, assignatures, documents, resum, exportació]
    Cron[Cron Trigger de Cloudflare: 4 cops cada matí] --> Scheduled[Resum programat: scheduled → src/telegram.js]
    Scheduled --> Services
    Services -. enviament a demanda .-> Telegram[Telegram Bot API: servei extern]
    Scheduled -. resum diari, com a màxim 1 al dia .-> Telegram
    Services -. només lectura, en directe, res a la BD .-> Garmin[Garmin Personal API: servei extern]
    Phone[iPhone: app Jarvis Gym, PWA a /gym/] -. fitxers estàtics .-> Assets[Static assets del Worker]
    Phone -. sincronització amb token limitat .-> API
    OAuth --> Repository
    Auth --> Repository
    Scheduled --> Repository
    Services --> Repository[Repository SQL parametritzat]
    Repository --> DB[Neon Free / PostgreSQL]
```

API, MCP, autenticació, serveis, repository, servidor d'autorització i tasca programada
viuen en un únic Cloudflare Worker JavaScript. Jarvis fa dos papers: **servidor de
recursos** (API i MCP, que protegeixen les dades) i **servidor d'autorització** (emet els
tokens que obren aquestes dades). OAuth 2.1 és l'estàndard amb què un client obté permís
d'accés sense conèixer cap contrasenya; la identitat es delega a GitHub i Jarvis no guarda
contrasenyes. No hi ha ORM, framework HTTP, llibreria OAuth, gestió d'usuaris ni taula de
rols: un sol compte de GitHub admès. El SDK MCP oficial implementa el protocol. El driver
Neon consulta per HTTPS. No hi ha sessions MCP persistents, KV, Durable Objects ni estat de
domini a memòria (l'única cosa que el Worker recorda entre peticions és el token temporal de
Garmin). Telegram és l'únic servei extern al qual Jarvis **escriu**, i només si hi ha secrets
configurats. Garmin (D033) només es **llegeix**, quan Claude ho demana, i el resultat no es desa.

## Responsabilitats i flux

- `src/index.js`: límits d'entrada, comprovació d'origen/HTTPS i adaptador HTTP.
  Encamina les rutes OAuth abans de l'autenticació, afegeix `WWW-Authenticate` als 401,
  crea el repository només al primer ús (una petició rebutjada abans no obre BD), envia
  `/mcp` a `mcp.js` i la resta a `api.js`. També exporta `scheduled`, que crida el cron. El
  límit de cos és de 16 KiB, excepte `gym/sync` (256 KiB) i `/mcp` i les rutes de documents
  (1 MiB, D035), sempre després d'autenticar.
- `src/api.js`: adaptador HTTP de les rutes `/api/v1/…` cap als serveis.
- `src/mcp.js`: servidor i transport oficial; registre de les 32 eines sobre els mateixos serveis
  (13 de D023–D026, 6 de D027–D028, 4 de Garmin de D033 i 3 d'entrenament del gimnàs de D034,
  desplegades; 6 de documents de D035, no desplegades). Des de D031 envia les
  `instructions` de `src/guide.js` en connectar i cada descripció comença pel seu disparador
  («Use when…»).
- `src/guide.js` (D031): el text que diu al model quan llegir i quan desar a Jarvis. Es repeteix
  a `skill/` (Skill de Claude). És orientació, no una frontera de seguretat.
- `src/services.js`: munta tots els serveis sobre un sol repository i afegeix la vista
  conjunta d'un projecte (`overview`: estat actual, últimes 5 entrades de registre, tasques
  obertes, notes i metadades dels documents) i l'**exportació** (`exportData`): tot el que Jarvis
  guarda del propietari, inclosos arxivats i inactius, en la mateixa forma pública.
- `src/validation.js`: regles d'entrada compartides (UUID, prioritat, `limit`, dates de
  calendari) i càlcul de la data i l'hora de Madrid.
- `src/documents.js` (D035): schemas, servei i vista (només metadades) dels documents; la lectura
  per trams i el motiu d'un canvi refusat. El SQL és a `src/domain-repository.js`.
- `src/projects.js`, `src/tasks.js`, `src/notes.js`, `src/courses.js`: schemas estrictes,
  validació, empremta d'idempotència i resposta pública de cada entitat. `courses.js`
  inclou els grups d'una assignatura i la seva vista conjunta (`overview`).
- `src/summary.js`: resum diari per regles i plantilles, sense IA.
- `src/telegram.js`: enviament a Telegram (a demanda i programat) amb el registre diari.
- `src/garmin.js` (D033): client de només lectura de la Garmin Personal API. Bescanvia el secret
  `GARMIN_API_KEY` per un token de 24 h que guarda **només a la memòria del Worker** (lligat a
  la clau que l'ha obtingut; es renova si en queda menys d'una hora o després d'un 401), fa les
  peticions `GET` a un amfitrió fix i retorna una projecció per llista blanca. `index.js`
  l'afegeix als serveis (`services.garmin`) després de crear-los; no toca el repository.
- `src/gym.js`, `src/gym-repository.js` (D034): validació estricta i regles de la sincronització
  de l'app (guanya l'última versió, `current`, cursor), i el SQL (un sol lot per petició, amb
  bloqueig per `external_id`). `src/gym-calc.js` i `src/gym-catalog.js`: els càlculs (1RM,
  rècords, sèries per múscul, progrés, classificació d'exercicis) en JavaScript simple, **un sol
  cop**, compartits amb l'app. `src/gym-coach.js`: els resums que retornen les tres eines MCP.
- `apps/gym/` (D034): l'app web instal·lable (React, TypeScript, Vite, Dexie). Es compila amb
  `npm run gym:build` a `apps/gym/dist`, que el Worker publica com a *static assets* (veure
  `assets` a `wrangler.jsonc`). No és codi del Worker: viu al mòbil i només parla amb
  `/api/v1/gym/*` i `/oauth/*`. Estructura interna a [`apps/gym/README.md`](../apps/gym/README.md).
- `src/oauth.js`: servidor d'autorització: metadades, registre de clients, pantalla de
  consentiment, anada i tornada de GitHub i endpoint de tokens.
- `src/tokens.js`: ajudants criptogràfics amb Web Crypto: SHA-256, HMAC-SHA-256 (signatura
  amb clau secreta), valors aleatoris, comparació en temps constant i JSON signat.
- `src/auth.js`: accepta un access token OAuth (`jvs_at_…`) o el token fix opcional;
  valida caducitat i retorna el propietari configurat.
- `src/repository.js`: SQL de creació/lectura de projectes (Neon executa la creació dins
  una transacció explícita) i d'`oauth_grants` (`grantOperations`); munta el repository Neon.
- `src/domain-repository.js`: SQL de llistats, edicions, tasques, notes, assignatures i
  grups, exportació i registre del resum diari, compartit per Neon i les proves PostgreSQL.
- `migrations/001_projects.sql` … `007_gym_sync_epoch.sql` (001 a 005 aplicades a Neon; 006 i 007,
  del gimnàs, pendents): esquema revisable; no s'aplica a l'arrencada.
- `scripts/provision.js`, `db.js` i `database-ops.js`: preparació operativa,
  migració amb ledger, permisos runtime, còpia format 3 i restauració acotada, purga del
  que s'ha descartat (`npm run data:purge`) i llistat/revocació de connexions OAuth
  (`npm run oauth:connections`, `oauth:revoke`), sempre per ordres explícites del
  desenvolupador i mai des del Worker.
- `scripts/gym-import-hevy.js` i `scripts/hevy-import.js` (D034): importació de l'exportació de
  Hevy (`npm run gym:import-hevy`); previsualitza per defecte; es connecta amb el rol del Worker
  i passa per la mateixa validació que la sincronització.
- `scripts/oauth-setup.js`: prepara un fitxer privat amb la clau de signatura OAuth.
- `scripts/telegram-setup.js`: prepara el fitxer privat amb el token del bot i desa el
  `chat_id` (`npm run telegram:setup` i `telegram:chat`).
- `scripts/verify-neon.js`: comprovació API/MCP amb Neon des de Node sense publicar Worker.

Petició → comprovacions d'entrada → autenticació → servei → repository → PostgreSQL
→ resposta pública. API i MCP criden directament els mateixos serveis de `services.js`;
no es criden entre si. Per això les dues vies no poden discrepar en regles ni en propietari.
Les operacions de Garmin segueixen el mateix camí però, en lloc del repository, pregunten a
Garmin: petició → autenticació → `garmin.js` → token (memòria) → Garmin → projecció → resposta.
El propietari, l'estat inicial, els IDs i les dates del servidor mai són imposats pel client.
(Excepció acotada del gimnàs: els UUID dels elements els genera el mòbil perquè fan de clau
d'idempotència; el servidor els valida i comprova que no siguin d'un altre propietari.)

L'alta i l'estat d'idempotència comparteixen fila. **Idempotència** vol dir que repetir la
mateixa petició amb la mateixa clau no crea un segon registre. El conflicte sobre
propietari/clau fa una actualització sense canvis i retorna la fila original sota bloqueig
SQL. El servei compara empremtes i retorna conflicte si el contingut és diferent.
Això funciona amb concurrència entre instàncies sense memòria compartida.
No actualitza `updated_at` en reintents. Sense clau, PostgreSQL admet múltiples NULL.
Projectes, tasques, notes i assignatures segueixen el mateix patró.

### Grups d'assignatura: *upsert* per clau natural (D028)

Un **upsert** és «insereix o, si ja existeix, actualitza» en una sola sentència
(`INSERT … ON CONFLICT … DO UPDATE`). Una **clau natural** és una combinació de dades que ja
identifica la fila pel seu significat, sense inventar cap identificador. Un grup
d'assignatura s'identifica per (assignatura, tipus, etiqueta): `UNIQUE (course_id, kind,
label)` a `004_courses.sql`.

Exemple: «el seminari S102 de Sistemes Operatius el fa la Marta». `save_course_group` amb
`kind: seminar` i `label: S102` crea el grup; si el client repeteix la petició (per un
timeout o perquè el model la torna a enviar), la segona xoca amb la mateixa clau i
s'actualitza en lloc de duplicar-se. Desar-lo de nou el dia que canvia el professor també
és una actualització. Per això els grups no necessiten clau d'idempotència: repetir-la deixa
el mateix resultat. Només es canvien els camps enviats; els omesos conserven el valor.
Provat amb 10 desats simultanis del mateix grup → 1 fila (PostgreSQL local).

### Cada escriptura és una sola sentència SQL

El driver HTTP de Neon envia cada consulta per separat i no ofereix **transaccions
interactives** (obrir una transacció, fer diverses consultes amb lògica entremig i
confirmar-la al final). Per això cada operació de `domain-repository.js` és **una sola
sentència**: PostgreSQL garanteix que una sentència s'aplica sencera o no s'aplica.

Quan cal tocar dues taules alhora es fa servir una **CTE** (*Common Table Expression*,
un bloc `WITH nom AS (…)` que funciona com un pas intermedi dins la mateixa sentència).
Exemple: crear una tasca dins el projecte «Bici» ha d'actualitzar `last_activity_at` del
projecte. `CREATE_TASK` primer fa `UPDATE projects … WHERE id = $projecte AND owner_id =
$propietari` dins el `WITH` i després només insereix la tasca si aquest pas ha trobat el
projecte. Si el projecte no existeix o és d'un altre propietari, no s'insereix res i el
servei respon `project_not_found`. Mai queda una tasca sense activitat registrada ni
una activitat sense tasca.

### Documents: versió i canvi en una sola sentència (D035)

Canviar un document ha de fer dues coses alhora: desar la versió que se substitueix a
`document_versions` i actualitzar `documents`. Si dues converses de Claude el canvien a la vegada,
no es pot perdre cap canvi. `UPDATE_DOCUMENT` (`src/domain-repository.js`) ho fa en **una sola
sentència** amb CTE:

1. `current` llegeix el document amb `SELECT … FOR UPDATE`, que **bloqueja la fila**. Un segon
   canvi del mateix document s'espera fins que el primer acaba i aleshores llegeix la fila tal com
   l'ha deixada el primer (és com funciona `READ COMMITTED` a PostgreSQL).
2. `proposed` calcula el títol i el text nous (substituir, afegir o restaurar) i només continua si
   `expected_version` coincideix amb la versió que acaba de llegir.
3. `checked` comprova que el resultat és vàlid (mida, perfil sense enllaços, enllaços del mateix
   propietari) i, si canvia el títol o el text, que el document no tingui ja 500 versions desades.
   El recompte (`visible` + `proposed.stored`) és exacte encara que la sentència no vegi les
   versions que un altre canvi ha desat mentre s'esperava: cada canvi de text desa el número de la
   versió que substitueix, així que els números desats arriben sempre a `version - 1`, i els que
   no es veuen són justament els que queden per sobre del més nou visible.
4. `saved` insereix la versió antiga i `updated` actualitza el document; `touched` marca
   l'activitat del projecte.

Exemple: dues peticions «substitueix el text» amb `expected_version: 3` arriben juntes. La primera
bloqueja la fila, desa la versió 3 i deixa el document a la 4. La segona, en llegir, ja veu la 4:
no coincideix, no escriu res, i el servei respon `409 document_version_conflict`. Dues peticions
«afegeix al final» (sense `expected_version`) s'apliquen una darrere l'altra i el text acaba amb
les dues. Quan la sentència no retorna cap fila, el servei torna a llegir per saber el motiu
(inexistent, versió, projecte o assignatura d'un altre propietari, límit de versions o resultat
invàlid). Un cas especial: si es demana restaurar una versió que un canvi simultani acaba de crear,
la sentència no la veu (la seva instantània és d'abans); el servei la troba en tornar a llegir i
**ho prova una vegada més**. Provat a PostgreSQL local (`tests/postgres.test.js`) amb 10
substitucions i 10 afegits simultanis, 10 afegits contra el límit de versions (n'entren just els
que hi caben) i la carrera de la restauració amb dues sessions.

Les llistes, la cerca i els resums seleccionen només metadades (`char_length(content)` en lloc del
text) i la lectura talla el tram a la BD (`substr`), de manera que el text sencer no viatja si no
cal. La cerca fa servir `plainto_tsquery('simple', …)`: el text de l'usuari són paraules unides per
«i», mai sintaxi, i per això no pot fallar ni canviar la consulta. Les paraules dels documents són a
la columna `search_vector`, calculada per PostgreSQL en desar i indexada (GIN); la consulta es
parteix en paraules amb el mateix patró. Primer es trien i es limiten els resultats i només
llavors es calcula el fragment de cadascun.

### Aïllament per propietari, dues vegades

1. **A les consultes**: totes les sentències filtren per `owner_id`, que surt del token,
   mai del client.
2. **A la BD**: tasques i notes apunten al projecte amb una **clau forana composta**
   `(project_id, owner_id)` → `projects (id, owner_id)` (i igual amb `course_id` cap a
   `courses`; els grups cap a la seva assignatura). Una clau forana és una regla
   de la BD que impedeix apuntar a una fila que no existeix; en ser composta, la fila ha
   de tenir també el mateix propietari. Encara que una consulta tingués un error, la BD
   rebutjaria lligar una tasca al projecte d'un altre propietari.

Detall de taules i permisos a [DATA_MODEL](DATA_MODEL.md).

### Resum diari programat (D025, desplegat el 2026-11-25)

Un **Cron Trigger** de Cloudflare és una ordre perquè la plataforma desperti el Worker a
hores fixes (`30 5-8 * * *` a `wrangler.jsonc`: 05:30, 06:30, 07:30 i 08:30 UTC). Les
hores del cron són UTC i UTC no té canvi d'hora; Madrid sí (UTC+1 a l'hivern, UTC+2 a
l'estiu). Per això el Worker es desperta quatre cops i decideix ell mateix:

1. Sense `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` o `DEV_OWNER_ID` vàlids, no fa res ni toca la BD.
2. Si a Madrid encara no són les `SUMMARY_HOUR` (6, 7 o 8; 7 per defecte o si el valor no és
   vàlid), s'espera al següent despertar.
3. **Reclama** el dia a la taula `summary_runs` (registre o *ledger*, una fila per
   propietari i dia). Només qui aconsegueix la fila envia; els despertars següents
   s'aturen aquí.
4. Calcula el resum. Si no hi ha res a dir, desa `skipped` i no envia res; si no, l'envia
   i desa el resultat. Només es reintenta (`failed`, fins a 3 intents al dia) quan Telegram
   respon amb un error, és a dir, quan és segur que no s'ha entregat. Si no hi ha resposta
   (per exemple, un timeout) queda `unknown` i no es torna a enviar: podria haver arribat.

Si el Worker s'atura entre reclamar i enviar, la fila queda `sending` i aquell dia no
s'envia: es prefereix cap missatge a un duplicat. Regles del resum a
[AUTOMATIONS](AUTOMATIONS.md). El Cron Trigger està registrat al Worker publicat, però com
que Telegram no està configurat (pas 1) encara **no s'ha verificat cap enviament real**.

## Flux d'inici de sessió OAuth (D023, desplegat, verificat amb Claude web/app)

Exemple: connectar Claude web a Jarvis. Contracte HTTP de cada pas a
[API_CONTRACT](API_CONTRACT.md); amenaces i proteccions a [SECURITY_PRIVACY](SECURITY_PRIVACY.md).

1. Claude crida `/mcp` sense token → 401 amb l'adreça de les metadades.
2. Claude llegeix les metadades i es registra a `/oauth/register` (DCR, registre dinàmic
   de clients) → rep un `client_id`. No es desa res: el `client_id` és el registre signat.
3. Claude obre el navegador a `/oauth/authorize` amb PKCE (Proof Key for Code Exchange):
   envia el hash (`code_challenge`, S256) d'un secret que només ell coneix.
4. Jarvis mostra una pantalla de **consentiment**: nom declarat pel client (no verificat)
   i host on s'entregarà l'accés.
5. L'usuari marca la casella de confirmació i prem «Continuar amb GitHub» → GitHub l'autentica → torna a `/oauth/callback`.
6. Jarvis canvia el codi de GitHub per un token, llegeix `GET https://api.github.com/user`
   i compara l'`id` numèric amb `GITHUB_ALLOWED_USER_ID`. El token de GitHub s'usa un cop
   i no es desa; no es demana cap scope.
7. Si coincideix, crea una fila a `oauth_grants` i redirigeix a Claude amb un codi d'un
   sol ús (60 s).
8. Claude canvia codi + `code_verifier` a `/oauth/token` → access token (1 h) i refresh
   token (30 dies).
9. Claude crida `/mcp` amb `Authorization: Bearer jvs_at_…`. Quan caduca, renova amb el
   refresh token; cada renovació en dona un de nou (rotació) i allarga 30 dies.

El propietari de les dades continua sent `DEV_OWNER_ID`: el login no crea usuaris.

## L'app de gimnàs i el flux de dades (D034)

L'app és una **PWA** (*Progressive Web App*: una web que es pot instal·lar a la pantalla
d'inici i funcionar sense xarxa). Va a part del Worker però dins del mateix repositori i es
publica amb ell, perquè així comparteixen origen i no cal obrir CORS (G1). Tres camins:

1. **Fitxers de l'app:** `GET /gym/…` els serveix Cloudflare directament com a *static assets*;
   amb `run_worker_first`, qualsevol altra ruta passa abans pel Worker. Les capçaleres de
   seguretat (CSP) venen de `_headers`.
2. **Inici de sessió:** l'app és un client OAuth més (PKCE amb GitHub). El servidor, veient que el
   retorn és exactament `/gym/callback`, emet un token **limitat al gimnàs** (`audience = gym`).
3. **Sincronització:** el mòbil desa tot a la seva còpia local (IndexedDB) i en una cua
   d'enviaments (*outbox*); quan hi ha xarxa fa `POST /api/v1/gym/sync` (lots amb UUID, que fan
   d'idempotència) i `GET /api/v1/gym/changes` (cursor). **Jarvis és la font de veritat**; guanya
   l'última versió i, si el mòbil perd, el servidor li retorna la guanyadora (`current`).

Les eines MCP d'entrenador llegeixen les mateixes taules `gym_*` amb els càlculs compartits, i
Claude hi accedeix amb un token normal (`full`) pel `/mcp`. L'esquema, la sincronització i les
decisions són a [GYM_APP](GYM_APP.md); les dades, a [DATA_MODEL](DATA_MODEL.md); els riscos
(app i servidor comparteixen origen, la CSP com a control), a
[SECURITY_PRIVACY](SECURITY_PRIVACY.md#app-de-gimnàs-d034).

## Decisions de simplicitat

SQL explícit i poques taules de domini (`projects`, `tasks`, `notes`, `courses` i
`course_groups`) més dues d'estat operatiu (`oauth_grants`, `summary_runs`) i, amb D034, les
quatre del gimnàs (`gym_exercises`, `gym_templates`, `gym_workouts`, `gym_sets`) més
`gym_sync_epoch`.
L'aplicació no esborra res: projectes i assignatures s'arxiven, les tasques es cancel·len,
notes i grups es desactiven i al gimnàs s'arxiva o es descarta. L'esborrat definitiu el fa només el desenvolupador amb
`npm run data:purge` (D027, cicle de vida a [DATA_MODEL](DATA_MODEL.md)), de manera que un
error de la IA no pot destruir dades. No hi ha taula d'esdeveniments,
cua ni repository genèric: els ports de repository són objectes amb funcions SQL
concretes, sense jerarquia de classes. Les edicions no són idempotents per clau: tornar
a enviar el mateix canvi deixa el mateix resultat, però actualitza `updated_at`.

La [visió](PRODUCT_VISION.md) conserva app web, la resta d'universitat (horaris
estructurats, qualificacions), entrenaments, calendari, integracions i Telegram
bidireccional; les fases són al [roadmap](roadmap.md).
