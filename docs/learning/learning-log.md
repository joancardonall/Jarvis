# Registre d'aprenentatge

## 2026-11-11 — Estat actual i flux Git

Reconciliació documental aprovada: CURRENT_STATE presenta l'estat vigent, sense
confondre errors històrics resolts amb bloquejos actuals. HTTPS i API/MCP remots
verificats; CPU, client conversacional i rotació real pendents. Conservats els
23 tests i la secció de renovació, corregint la pujada amb JSON i explicitant
el risc de substitució parcial dels dos fitxers. No s'ha rotat cap secret.

[Flux Git](../GIT_WORKFLOW.md): branca per tasca, un agent a la carpeta principal,
worktrees si hi ha paral·lelisme, commits petits permesos a la branca; merge i
push necessiten aprovació. Sense canvis d'arquitectura, domini o infraestructura.
Comprovacions i limitacions comunicades en el tancament de la tasca.

Preguntes de comprensió:
1. Què ens permet revisar una branca abans de fusionar-la a main?
2. Per què passar 23 tests sintètics no demostra una rotació remota real?
3. Per què el token pot canviar mentre el propietari dels projectes es conserva?

Cap concepte nou es marca com a après.

## 2026-11-11 — Diagnòstic HTTPS i secrets de desplegament

TLS ja funciona sense canvis: causa inicial desconeguda. Un 503 posterior en
operacions BD s'ha resolt redesplegant el mateix codi amb secrets JSON explícits.
Wrangler prioritza variables de procés en fitxers dotenv: un fitxer correcte no
garanteix que el valor pujat sigui el mateix. JSON evita aquesta expansió.
API/MCP remots i Neon passen amb dades fictícies; CPU i Claude Code pendents.
Detall i evidència a [CURRENT_STATE](../CURRENT_STATE.md), procediment a
[DEVELOPMENT](../DEVELOPMENT.md). Cap concepte nou confirmat com a après.

## 2026-11-11 — Worker remot i preparació Claude Code

D021 autoritza publicació de desenvolupament i Claude Code. Mateixa arquitectura:
client → HTTPS/Bearer → API o MCP → servei compartit → rol runtime → Neon.
Worker desplegat amb secrets protegits; previews i autodeploy desactivats.
Alternatives: no ampliar mòduls ni passar a Paid per validar el circuit actual.
Ordres a [DEVELOPMENT](../DEVELOPMENT.md), resultats a
[CURRENT_STATE](../CURRENT_STATE.md). TLS remot encara falla; certificat inicial
és una hipòtesi, no una causa demostrada. CPU i client Claude Code pendents.

Preguntes de comprensió:
1. Per què Claude Code rep el Bearer token però mai la connexió PostgreSQL?
2. Quina diferència hi ha entre desplegament correcte i circuit remot verificat?
3. Per què la latència HTTPS no acredita el consum de CPU del Worker?

Cap concepte nou es marca com a après.

## 2026-11-09 — Conversió a la nova visió

L'usuari ha autoritzat que la visió de `jarvis_starter` sigui el projecte principal
i que es retiri el contingut anterior innecessari (D009).

- Documentació i prompts traslladats a l'arrel; instruccions unificades.
- Retirats el backend d'eco, els seus tests i dependències, el pla de converses/IA
  local, l'entorn virtual i la configuració de VS Code exclusiva de Python.
- Cap nova funcionalitat, dependència, servei, migració o desplegament.
- Arquitectura prevista: Claude interpreta → MCP autenticat → serveis de domini
  validen → BD conserva; PWA consulta/edita i jobs generen avisos per Telegram.
  Tot aquest flux continua pendent d'implementació i validació.

Abans de la conversió l'auditoria havia verificat 11 tests del prototip i
`pip check`. Aquests resultats són històrics i no validen el producte nou.
Ara no hi ha suite executable; la revisió de conversió comprova estructura,
enllaços Markdown i absència d'artefactes antics, sense serveis externs.

Conceptes pendents de confirmació: visió de producte vs implementació,
adaptador MCP vs domini, i decisió de stack vs retirada d'un prototip.

Preguntes de comprensió:
1. Quina responsabilitat té Claude i quina té Jarvis?
2. Per què retirar FastAPI no significa haver escollit Workers?
3. Què cal validar abans de confiar dades personals al MCP remot?

Cap concepte es marca com a après.

## 2026-11-09 — Client inicial Codex

D010 substitueix temporalment Claude per Codex perquè l'usuari no té accés a
Claude. S'han alineat README, visió, arquitectura, casos d'ús, contracte MCP,
automatitzacions, seguretat, instruccions i roadmap. Les mencions anteriors
a Claude en aquest registre descriuen el context històric de D009.

El canvi és documental: cap integració configurada ni validada. La disponibilitat
del client no acredita connexió al futur MCP de Jarvis ni credencials del backend.
No s'han executat proves funcionals perquè encara no hi ha aplicació executable.
Cap concepte es marca com a après.

## 2026-11-09 — Primer increment de projectes i documentació permanent

D011–D014 aproven stack i abast; D015 fixa la documentació com a font de veritat.
Implementats API i MCP amb el mateix servei, validació estricta, autenticació
temporal i propietari derivat del token. SQL explícit i migració d'una sola taula;
idempotència opcional amb clau única per propietari (D016).

Flux i alternatives a [ARCHITECTURE](../ARCHITECTURE.md), ordres exactes a
[DEVELOPMENT](../DEVELOPMENT.md), resultats i límits reals a
[CURRENT_STATE](../CURRENT_STATE.md). No es dupliquen aquí les guies.

Proves locals sense IA ni dades personals: contractes i client MCP oficial,
PostgreSQL dedicat amb concurrència/rollback i smoke workerd separat. Neon remot,
restauració operativa i clients conversacionals reals queden pendents.
Recursos externs i desplegament requereixen aprovació separada; no s'han executat.

Preguntes de comprensió:
1. Què canvia quan envies dues altes amb clau respecte a dues altes sense clau?
2. Per què el propietari no pot venir dels arguments MCP o del JSON HTTP?
3. Què demostren les proves locals i què falta comprovar amb Neon real?

Conceptes pendents de confirmació: transacció, UNIQUE amb NULL, idempotència,
adaptador vs servei, autenticació vs propietat i evidència vs pla.
Cap concepte es marca com a après.

## 2026-11-09 — Comprensió confirmada per l'usuari

L'usuari ha respost correctament i confirma aquests conceptes:

- Sense clau d'idempotència, dues peticions iguals poden crear projectes diferents;
  el contingut igual no permet deduir la intenció del client.
- Derivar el propietari del token evita que el client s'atribueixi arbitràriament
  la identitat d'un altre propietari.
- Les proves locals no validen Neon real, desplegament Cloudflare, CPU,
  disponibilitat remota, restauració de còpies ni compatibilitat amb els clients
  MCP finals. L'evidència operativa continua a [CURRENT_STATE](../CURRENT_STATE.md).

Només aquests conceptes es marquen com a compresos. Transaccions, UNIQUE amb NULL
i separació adaptador/servei continuen pendents de confirmació específica.
Aquesta resposta educativa no autoritza recursos externs ni desplegaments.

## 2026-11-09 — Preparació operativa Free

D017 autoritza recursos gratuïts de desenvolupament i verificació, sense publicar
Worker. D018–D019 concreten restauració lògica i privilegis mínims de BD.
S'han afegit scripts operatius amb secrets privats sense imprimir, migració
registrada amb checksum i restauració només a destí buit. La prova local real
verifica persistència, permisos negatius i recuperació inclosa idempotència.
Resultats i confirmacions remotes a [CURRENT_STATE](../CURRENT_STATE.md); guia
manual de panells i pla de CPU a [DEVELOPMENT](../DEVELOPMENT.md).

La confirmació de comptes de l'usuari no substitueix verificar la connexió real.
Conceptes encara pendents: rol SQL vs rol d'aplicació, còpia de dades vs recuperació
completa, checksum vs autenticitat i CPU vs latència. Cap concepte nou confirmat.

## 2026-11-09 — Neon real i prova end-to-end

L'usuari ha demanat CLI init/deploy i ha confirmat el projecte de Frankfurt de la
captura davant d'un ID divergent del prompt (D020). API confirma Free i regió UE.
Skill neon-postgres consultada; es preserven driver HTTP i SQL explícit aprovats.

Connexió, rols mínims, migració i restauració lògica en una altra BD verificats
sobre Neon real. Build correcte, Worker arrencat només a loopback i flux API/MCP
contra Neon verificat; servidor aturat després. Evidència a
[CURRENT_STATE](../CURRENT_STATE.md), procediment a [DEVELOPMENT](../DEVELOPMENT.md).
Cap Worker públic, servei de pagament, dades personals o commit/push.

Preguntes pendents de revisió educativa:
1. Per què la URL inicial baixada pel CLI no s'utilitza directament al Worker?
2. Què recupera la nostra còpia lògica i què queda fora?
3. Per què un temps de resposta de Wrangler no prova el consum de CPU de Cloudflare?

Cap concepte nou es marca com a après sense confirmació de l'usuari.

## 2026-11-18 — Renovació del token per a Claude web/app

Diagnòstic: salut HTTPS correcta, credencial local caducada i initialize 401.
L'usuari ha autoritzat D022. Primer login caducat; després ha completat el login
Cloudflare des del terminal. 23 proves locals passen abans de la rotació.

S'han conservat còpies privades, rotat token amb el mateix owner i actualitzat
només hash/caducitat del Worker amb secret bulk en JSON, sense publicar codi nou.
El token nou descobreix les dues eines i recupera els dos projectes existents
sense canviar IDs, dades o dates; l'antic retorna 401. No s'ha escrit cap projecte.
Estat i caducitat a [CURRENT_STATE](../CURRENT_STATE.md); procediment i capçalera
per a Claude web a [DEVELOPMENT](../DEVELOPMENT.md). La prova al client Claude
real queda pendent de l'usuari; no es dona per completada per la prova del SDK.

Sense secrets al xat, logs o Git; sense canvis de pla o permisos. No s'afegeix OAuth.
Cap concepte es marca com a après: l'usuari havia indicat dubtes a la revisió anterior.

## 2026-11-24 — OAuth 2.1 amb GitHub (D023)

Què s'ha fet i per què: el connector de Claude web/app no funcionava amb el token
fix, perquè davant d'un 401 Claude busca **OAuth** (un protocol estàndard per donar
permís a una aplicació sense compartir contrasenyes). L'usuari ha autoritzat D023:
Jarvis inicia sessió delegant la identitat a GitHub, dins del mateix Worker, sense
dependències ni serveis nous i amb una taula nova a Neon (`oauth_grants`).
Procediment a [DEVELOPMENT](../DEVELOPMENT.md), evidència a
[CURRENT_STATE](../CURRENT_STATE.md), amenaces a [SECURITY_PRIVACY](../SECURITY_PRIVACY.md).

Conceptes clau, amb un exemple de Jarvis:

- **Servidor d'autorització vs servidor de recursos.** El primer emet tokens; el
  segon protegeix les dades i els comprova. Jarvis fa tots dos papers: `/oauth/token`
  dona un token a Claude i `/mcp` l'accepta per crear un projecte.
- **PKCE** (Proof Key for Code Exchange). Claude inventa un secret, envia només el
  seu hash al començar i el secret original al final. Si algú roba el codi
  d'autorització pel camí, no pot canviar-lo per un token sense aquell secret.
- **Pantalla de consentiment i «confused deputy».** Un atacant podria iniciar la
  connexió amb el SEU Claude i enviar-te l'enllaç; GitHub, com que ja hi tens sessió,
  no et preguntaria res i li donaries accés al teu Jarvis. Per això Jarvis mostra una
  pantalla pròpia: «Continua només si acabes d'iniciar tu aquesta connexió».
- **Rotació de refresh tokens.** L'access token dura 1 hora; el refresh token (30 dies)
  serveix per demanar-ne un de nou. Cada renovació en lliura un altre i invalida
  l'anterior: si un refresh token antic torna a aparèixer, algú l'ha copiat i Jarvis
  revoca tota la connexió.
- **Només hashes a la BD.** Es desa el SHA-256 de cada codi i token, no el valor. Si
  algú llegís `oauth_grants`, no podria usar res: com no es guarden les contrasenyes
  en clar en un login PHP.
- **ID numèric de GitHub, no el nom d'usuari.** Un nom d'usuari es pot canviar i un
  altre el pot reutilitzar; l'ID `209090554` és fix. Jarvis compara aquest número.
- **Valors sense estat signats amb HMAC** (un codi d'autenticació criptogràfic amb una
  clau secreta). El `client_id` i l'estat del flux porten tota la informació signada
  amb `OAUTH_SIGNING_KEY`, així que no cal desar-los. Una petició anònima amb un token
  inventat es rebutja abans de tocar Neon; i canviar la clau invalida tot de cop.

Verificat realment: 39 proves de `npm test` (abans 23) i `test:worker` en workerd local;
flux complet amb el client oficial del SDK MCP i GitHub **simulat**; `check` i `build`;
el SQL de la migració 002 sobre Neon dins d'una transacció amb ROLLBACK (taula no creada).
**No verificat:** desplegament, GitHub real, Claude web/app i Claude Code reals,
`test:postgres` i `test:ops` (sense PostgreSQL local), ni el driver HTTP de Neon amb
aquestes consultes. Migració 002 no aplicada a Neon. Limitacions conegudes: sense
límit de peticions, sense pantalla de revocació i files caducades sense netejar.

Preguntes de comprensió:
1. Per què un codi d'autorització robat no serveix a l'atacant gràcies a PKCE?
2. Què protegeix la pantalla de consentiment que GitHub sol no protegiria?
3. Per què canviar `OAUTH_SIGNING_KEY` desconnecta tots els clients alhora?

Cap concepte es marca com a après sense confirmació de l'usuari.

## 2026-11-25 — Tasques, memòria, resum diari i Telegram (D024–D026)

Què s'ha fet i per què: fins ara Jarvis només sabia crear i recuperar projectes. L'usuari
ha aprovat un circuit complet perquè Jarvis sigui útil cada dia: projectes amb estat i
prioritat, **tasques**, **notes** de memòria (decisions, preguntes obertes, fets,
preferències), un resum de projecte, un **resum diari** fet amb regles transparents (sense
IA) i, opcionalment, l'enviament d'aquest resum per **Telegram** cada matí. Tot amb el mateix
Worker, la mateixa BD (migració 003) i cap dependència ni servei nou; de 2 a 13 eines MCP.
Procediment a [DEVELOPMENT](../DEVELOPMENT.md), evidència a
[CURRENT_STATE](../CURRENT_STATE.md), riscos a [SECURITY_PRIVACY](../SECURITY_PRIVACY.md).

Conceptes clau, amb un exemple de Jarvis:

- **Data de calendari vs instant.** Un instant és un moment exacte (`2026-11-25T23:30:00Z`);
  una data de calendari és un dia sense hora (`2026-11-26`). El venciment d'una tasca és un
  dia, no un instant. Però «avui» depèn de la zona horària: a les 23:30 UTC a Madrid ja és
  l'endemà. Per això Jarvis calcula «avui» a Europe/Madrid i rebutja dates impossibles com
  `2030-02-30`.
- **Escriptura atòmica en una sola sentència i CTE.** Atòmica vol dir «tot o res». El driver
  HTTP de Neon no permet obrir una transacció i fer-hi diverses consultes, així que cada
  operació és **una sola sentència SQL**. Quan cal tocar dues taules, una CTE (`WITH ...`,
  una consulta amb passos amb nom) ho fa en una sentència: crear una tasca i actualitzar el
  `last_activity_at` del seu projecte passen juntes o no passen.
- **Clau forana composta com a segon pany.** El codi ja filtra per propietari, però tasques i
  notes apunten a `(project_id, owner_id)`. Si un error del codi intentés lligar la teva
  tasca al projecte d'un altre propietari, la BD mateixa ho rebutjaria.
- **Esborrat suau: «oblidar» = inactiu.** Quan dius «oblida aquesta nota», passa a
  `inactive`: deixa de sortir a les cerques però continua a la BD i es pot recuperar. És
  segur davant d'errors, però no és un esborrat real per privacitat.
- **Cron Trigger en UTC i canvi d'hora.** Un cron és un despertador programat. Cloudflare
  l'interpreta en UTC, que no té horari d'estiu, i les 7 de Madrid són les 6 UTC a l'hivern i
  les 5 UTC a l'estiu. Per això el Worker es desperta 4 cops cada matí (5:30–8:30 UTC) i ell
  mateix comprova si a Madrid ja són les 7.
- **At-most-once amb un registre vs at-least-once.** *At-least-once* (com a mínim un cop)
  garanteix que el missatge arriba però pot duplicar-se; *at-most-once* (com a màxim un cop)
  mai duplica però pot perdre'n un. Jarvis «reclama» el dia a la taula `summary_runs` abans
  d'enviar: si dos despertars coincideixen, només un guanya; si el Worker mor a mig camí,
  aquell dia no hi ha resum. Preferim zero missatges a dos.
- **Mínim privilegi per columnes.** El rol runtime pot editar el `title` o l'`status` d'una
  tasca, però no el seu `owner_id` ni esborrar-la. Si algú aconseguís executar SQL amb
  aquest rol, no podria esborrar res ni regalar dades a un altre propietari.
- **Escenari de prova compartit.** `tests/domain-storage.js` és una sola llista de passos
  que s'executa contra el simulador en memòria (a `npm test`) i contra PostgreSQL real. Si el
  simulador acceptés una data que PostgreSQL rebutja, una de les dues execucions fallaria:
  així el simulador no pot «enganyar-nos» divergint del SQL real.

Verificat realment (2026-11-25, Node 26.13.1): `npm test` 52/52; `test:worker` 1/1 en
workerd (13 eines); `check` i `build`; dates de Madrid comprovades dins de workerd (hivern i
estiu). Amb un clúster PostgreSQL 17 local i descartable, **per primer cop en aquesta
màquina**: `test:postgres` 3/3 i `test:ops` 1/1 (tot l'escenari amb el rol runtime i permisos
negatius), també sobre el codi de D023, cosa que tanca aquell pendent.
**No verificat:** res desplegat; migració 003 no aplicada a Neon; driver HTTP de Neon amb el
SQL nou; Telegram real (només simulat); Cron Trigger real; clients Claude reals amb les eines
noves. Limitacions: sense esborrat real ni exportació, una sola zona horària, el resum no
inclou calendari ni entrenaments i els títols viatgen a Telegram, un servei extern.

Preguntes de comprensió:
1. Per què a les 23:30 UTC del 25 de novembre una tasca que venç el 26 ja és «per avui»?
2. Què passaria amb el resum d'un dia si el Worker morís just després de reclamar-lo, i per
   què ho preferim a l'alternativa?
3. Quina protecció afegeix la clau forana composta si el codi ja filtra per propietari?

Cap concepte es marca com a après sense confirmació de l'usuari.

## 2026-11-25 — Política de dades i universitat (D027–D028)

Què s'ha fet i per què: abans de posar dades reals a Jarvis calia una **política de dades**
(què es guarda, com s'esborra, com s'exporta) i eines per complir-la. L'usuari ha demanat
continuar amb aquest bloc i el d'universitat. D027 és una **proposta** amb valors per defecte
ja implementats: a l'app res s'esborra, només es descarta; l'esborrat definitiu és una ordre
del desenvolupador (`npm run data:purge`); hi ha exportació completa (`export_data`), gestió de
connexions OAuth sense SQL i una còpia format 3. D028 afegeix assignatures i grups; de 13 a 19
eines MCP, amb la migració 004 i cap dependència ni servei nou. Procediment a
[DEVELOPMENT](../DEVELOPMENT.md), evidència a [CURRENT_STATE](../CURRENT_STATE.md), decisions
a [DECISIONS](../DECISIONS.md).

Conceptes clau, amb un exemple de Jarvis:

- **Esborrat suau vs esborrat real, i per què el rol de l'app mai esborra.** Esborrat suau
  vol dir marcar (nota `inactive`); esborrat real vol dir `DELETE`. El Worker treballa amb el
  rol runtime, que no té permís de `DELETE`. Si Claude entén malament «oblida-ho tot», el
  pitjor que pot passar és que tot quedi inactiu, recuperable. Esborrar de veritat només ho
  pot fer el desenvolupador, conscientment, amb `data:purge` i el rol migrador.
- **Previsualització per rollback.** En lloc de calcular a part «quantes files s'esborrarien»
  (i arriscar-se a equivocar-se), `data:purge` fa els `DELETE` de veritat dins d'una
  transacció, compta les files i la desfà amb `ROLLBACK`. El recompte de la previsualització
  és exactament el que passaria; només amb `--confirm` es fa `COMMIT`.
- **Upsert sobre una clau natural.** Un *upsert* és «insereix o, si ja existeix, actualitza».
  Una clau natural és una combinació de camps que ja identifica una cosa al món real. Un grup
  s'identifica per (assignatura, tipus, etiqueta): tornar a desar «seminari S102 de SO» amb un
  altre professor actualitza la fila en lloc de crear-ne una segona. Per això no li cal clau
  d'idempotència: 10 desats simultanis deixen una sola fila.
- **Reutilitzar una taula existent en lloc de crear-ne una.** Un lliurament o un examen té
  títol, data límit i estat: és una tasca. En comptes d'una taula `deliverables`, les tasques
  guanyen un `course_id` opcional. Així «pràctica de SO per al dia 20» surt sola al resum
  diari, sense codi nou de resum.
- **Portabilitat de dades (exportació).** Tens dret a endur-te les teves dades. `export_data`
  retorna tot el que Jarvis guarda de tu, **també** l'arxivat i el cancel·lat, en la mateixa
  forma pública que la resta d'eines (sense `owner_id` ni empremtes internes).
- **Còpies compatibles cap endavant.** El codi nou escriu el format 3 però continua llegint
  el format 2: el que no hi era (assignatures, `course_id`) pren el valor per defecte. Una
  còpia d'ahir no queda inservible perquè avui hagi crescut l'esquema.
- **Lliçó del desplegament: no encadenar el deploy darrere d'unes proves filtrades.** En el
  desplegament de D024–D026 les proves i el deploy anaven en una sola ordre i la sortida de
  `npm test` passava per `grep`. En una canonada (`|`), l'estat de sortida que compta és el de
  l'última ordre: el `grep` va acabar bé, el fracàs de la prova es va perdre i el `&&` va
  desplegar igualment. Regla: `npm test` sol, llegir el resultat i el deploy en una ordre
  a part.

Verificat realment (2026-11-25, Node 26.13.1, PostgreSQL 17.12 local i descartable):
`npm test` 55/55 (després de les correccions de la revisió); `test:postgres` 3/3 (migració 004, assignatures,
exportació, claus foranes entre propietaris, 10 desats simultanis d'un grup → 1 fila);
`test:ops` 1/1 (migracions 001–004, permisos negatius nous, còpia format 3, restauració
atòmica, connexions i purga amb previsualització i confirmació); `test:worker` 1/1 (19
eines); `check` i `build`. **No verificat:** res d'això sobre Neon ni desplegat; la migració
004 no s'ha aplicat; `dev:verify-neon` ampliat no executat; `data:purge`, `oauth:connections`
i `oauth:revoke` només provades com a funcions sobre PostgreSQL local, no com a ordres contra
Neon; clients Claude reals amb les 19 eines. Limitacions: sense horari estructurat ni notes
d'avaluació, sense Calendar, les còpies no es purguen soles i la política espera confirmació.
**Posada en marxa (2026-11-25):** migració 004 a Neon i `db:verify` correctes, còpia format 3,
`dev:verify-neon` ampliat passa (driver real de Neon, des de Node), purga en previsualització
(tot a 0) i `oauth:connections` contra Neon; Worker desplegat (versió `2c87252d`, 19 eines).
Pendent: clients Claude reals amb les 19 eines i confirmar la política.

Preguntes de comprensió:
1. Per què el Worker no pot esborrar res encara que Claude li ho demani?
2. Què guanyem fent els `DELETE` reals i desfent-los, en lloc de comptar les files a part?
3. Per què `npm test | grep pass && npx wrangler deploy` pot desplegar amb una prova fallada?

Cap concepte es marca com a après sense confirmació de l'usuari.

## 2026-11-30 — Connectors primer i memòria de treball (D030–D031)

**Què hem fet i per què.** Hem redefinit Jarvis: Claude és el cervell, els connectors de Claude
són els ulls i les mans, i Jarvis és la memòria de treball. Hem descartat la integració de Google
Calendar al backend perquè el connector de Claude ja la fa. Després hem afegit quatre peces
inspirades en el projecte d'un amic i unes regles perquè Claude sàpiga quan fer servir Jarvis.

**Conceptes (amb exemples de Jarvis):**
- **Connector vs integració pròpia:** un connector és una eina que Claude ja té per parlar amb
  un servei (Gmail, Calendar). Una integració pròpia és codi nostre amb credencials nostres. Si
  el connector ja ho fa, la integració és feina duplicada que s'ha de mantenir.
- **Estat actual (`current_state`):** un text curt que se sobreescriu. Exemple: «Frens triats;
  bloquejat per les rodes; següent pas: demanar pressupost». És el primer que llegeix Claude en
  reprendre, i per això només s'actualitza quan dius «tanca la sessió».
- **Registre de sessions (notes `update`):** l'estat diu on som; el registre explica com hi hem
  arribat. Reutilitza les notes, i així hereta cerca, exportació i purga sense codi nou.
- **Procedència:** desar d'on ve una dada (`gmail`, id del missatge, data) permet tornar a
  l'original amb el connector en lloc de tornar-lo a llegir i resumir.
- **`instructions` d'un servidor MCP:** un text que el servidor envia en connectar perquè el
  model sàpiga com fer-lo servir. El client decideix si el passa al model; per això també hi ha
  descripcions «Use when…» a cada eina i una Skill.
- **Instruccions ≠ seguretat:** les regles orienten el model, però qui protegeix les dades és el
  codi (propietari, sense esborrat, validació). Un text maliciós dins d'un correu pot intentar
  contradir-les.
- **Empremta compatible:** la procedència només entra a l'empremta d'idempotència si no és el
  valor per defecte, perquè un reintent d'una petició feta abans de D031 es reconegui igual.

**Verificat realment (2026-11-30):** `npm test` 60/60, `test:postgres` 3/3, `test:ops` 1/1 (amb
el rol runtime real i còpia format 4), `test:worker` 1/1, check i build. Les proves comproven que
les frases clau de les regles arriben a `initialize`. **No verificat:** res a Neon ni desplegat;
si Claude web/app llegeix les `instructions` i si segueix les regles (avaluació manual pendent).

**Preguntes de comprensió:**
1. Per què `current_state` només s'actualitza quan dius «tanca la sessió» i no cada vegada que
   avancem?
2. Si el client de Claude ignorés les `instructions` del servidor, quines altres dues capes
   continuarien dient-li quan fer servir Jarvis?
3. Per què un `source_ref` és útil encara que Jarvis no pugui obrir mai el correu original?

Cap concepte es marca com a après sense confirmació de l'usuari.

## Entrenador personal amb Garmin en directe (D033) — 2026-12-02

**Què s'ha construït:** quatre eines de només lectura perquè Claude consulti Garmin en el moment
(recuperació d'un dia, tendències, activitats i detall), i les regles d'entrenador. Detall a
[COACH](../COACH.md).

**Conceptes nous (pendents de confirmar):**
- **Clau d'API i token:** la clau és la credencial llarga (un any) que només coneix el servidor;
  es bescanvia per un token curt (24 h) que és el que viatja a cada petició. Si es filtra un
  token, caduca sol.
- **Secret del Worker:** un valor que Cloudflare guarda xifrat i dona al codi com a `env.X`; no
  és al repositori ni a la base de dades.
- **Consulta en directe vs. còpia:** preguntar a l'origen cada vegada (sempre actual, res a
  mantenir, depèn que l'origen respongui) o copiar-ho a la nostra BD (ràpid i independent, però
  duplicat i amb sincronització).
- **Projecció per llista blanca:** el codi tria camp a camp què retorna; el que no és a la llista
  (GPS, nom, identificadors) no pot sortir encara que Garmin ho enviï.
- **Simulador vs. proveïdor real:** les proves automàtiques parlen amb un Garmin fals i dades
  inventades; la comprovació amb el compte real és un pas manual a part.
- **Revisió independent:** qui revisa no és qui ha escrit el codi; va trobar un cas en què una
  petició cancel·lada hauria penjat les següents.

**Verificat realment:** vegeu [CURRENT_STATE](../CURRENT_STATE.md). **No verificat:** una crida
autenticada pel Worker publicat i el comportament de Claude amb les regles.

**Preguntes de comprensió:**
1. Per què la clau de Garmin és un secret del Worker i no una fila a Neon?
2. Què passaria amb l'entrenador si Garmin estigués caigut, i per què hem decidit que l'eina
   retorni un error en lloc de dades parcials?
3. Per què no n'hi ha prou que les proves amb el Garmin simulat passin per dir que funciona?

Cap concepte es marca com a après sense confirmació de l'usuari.

## App de gimnàs (D034) — 2026-12-02

**Què s'ha construït:** una app web instal·lable («Jarvis Gym») per registrar entrenaments al
mòbil sense cobertura, el servidor que la sincronitza amb Jarvis, uns tokens d'OAuth limitats a
l'app, tres eines perquè Claude llegeixi els resums d'entrenament i una ordre per importar
l'historial de Hevy. Disseny i contracte a [GYM_APP](../GYM_APP.md); està **implementada i
verificada en local, no desplegada**.

**Conceptes nous (pendents de confirmar):**
- **Offline-first amb cua d'enviaments (*outbox*):** l'app mai espera la xarxa per registrar una
  sèrie: ho desa al mòbil i ho posa en una cua que s'envia quan hi ha connexió. Al gimnàs, sovint
  no n'hi ha; per això la xarxa és un extra, no un requisit.
- **Claus d'idempotència:** cada element porta un UUID generat pel mòbil. Si l'enviament es
  repeteix perquè la resposta es va perdre, el servidor reconeix l'UUID i no crea un duplicat.
  Repetir un lot no canvia res.
- **Guanya l'última versió (*last-write-wins*) i per què el servidor retorna la guanyadora:** si
  dos dispositius editen el mateix entrenament, guanya el `updated_at` més nou. Però això no
  n'hi ha prou: el que perd ha de saber-ho. Per això la resposta inclou `current`, la versió que
  s'ha quedat el servidor, i el mòbil la substitueix. Sense això, la seva edició perduda
  quedaria al mòbil per sempre i els dos dispositius quedarien desquadrats.
- **Tokens limitats a l'app (*audience*):** el servidor, no el client, decideix que un token només
  serveix per a `/api/v1/gym/*`. Si es roba del mòbil, no obre els projectes ni les notes.
- **CSP (*Content Security Policy*):** una llista de què pot carregar i executar la pàgina. Com
  que l'app i el servidor d'autorització comparteixen origen, un script maliciós dins de l'app
  seria perillós; la CSP és el que ho limita, per això és un control de seguretat i no només una
  bona pràctica.
- **Fetch Metadata:** capçaleres que el navegador afegeix (`Sec-Fetch-*`) i que diuen si una
  petició és una navegació de pàgina o un `fetch` d'un script. El consentiment només s'accepta com
  a navegació. Té límits: no ho cobreix tot ni als clients que no les envien.
- **Per què la purga no es pot fiar del rellotge del client:** `updated_at` l'escriu el mòbil; qui
  tingui un token podria posar una data antiga i fer que la purga esborrés de seguida una cosa
  recent. L'antiguitat es mesura amb `received_at`, que posa el servidor.
- **Cursor lligat a la base de dades:** una posició (un «punt de lectura») només té sentit a la BD
  que l'ha generat. Després de restaurar una còpia, un cursor antic faria que el mòbil no rebés
  res i no ho sabés; per això el cursor porta l'identificador de la BD i es refusa si no coincideix.
- **Prova de punta a punta (*end-to-end*):** l'app i el servidor es van construir per separat i
  cada banda tenia proves que passaven. Una prova que executa el codi real de l'app contra el codi
  real del servidor va trobar sis desajustos de contracte que cap prova per separat podia veure.

**Verificat realment (2026-12-02, dades sintètiques):** `npm test` 168/168, `check`, `test:worker`
1/1, `test:postgres` 4/4, `test:ops` 1/1, proves de l'app 115/115, lint i build; prova en navegador
a mida d'iPhone abans de les correccions. **No verificat:** res desplegat; migracions 006 i 007 no
aplicades a Neon; iPhone real, GitHub real per a l'app, driver real de Neon, *router* i `_headers`
de Cloudflare, temps de CPU del Worker. La segona revisió dels canvis d'autenticació està en curs.

**Preguntes de comprensió:**
1. Quan dos mòbils editen el mateix entrenament, per què no n'hi ha prou que el servidor es quedi
   la versió més nova, i què fa el mòbil que perd amb el camp `current`?
2. Si algú aconseguís un token de l'app de gimnàs, què podria fer i què no, i per què importa que
   l'abast el decideixi el servidor?
3. Per què la purga mesura l'antiguitat amb `received_at` en lloc de `updated_at`?

Cap concepte es marca com a après sense confirmació de l'usuari.

## Documents llargs dins de Jarvis (D035) — 2026-12-04

**Què s'ha construït:** documents en Markdown a Neon, amb historial de versions, cerca i sis
eines per a Claude. Detall a [DOCUMENTS](../DOCUMENTS.md). Implementat i provat en local; sense
migrar ni desplegar.

**Conceptes nous (pendents de confirmar):**
- **Llegir només el necessari:** les llistes i els resums donen títols; el text es demana document
  a document i per trams, perquè el context d'una conversa és limitat.
- **Historial de versions:** abans de canviar un text se'n desa la còpia anterior; restaurar crea
  una versió nova, no reescriu la història.
- **Bloqueig optimista (`expected_version`):** qui substitueix un text diu quina versió havia
  llegit; si mentrestant ha canviat, es rebutja en lloc de trepitjar-lo.
- **Operació atòmica:** desar la versió antiga i aplicar el canvi passen en una sola sentència
  SQL; o passen les dues coses o cap.
- **Cerca de text amb índex:** PostgreSQL guarda per a cada document la llista de paraules
  (columna calculada) i un índex; cercar no rellegeix tot el text.
- **Migració abans que el codi:** el codi nou necessita taules noves; si es desplega abans de
  migrar, falla. Per això l'ordre és còpia, migrar, verificar, desplegar.
- **Límits de creixement:** qualsevol cosa que pugui créixer sola (versions) necessita un sostre i
  una manera de buidar-la.

**Verificat realment:** vegeu [CURRENT_STATE](../CURRENT_STATE.md). **No verificat:** res a Neon
ni al Worker publicat.

**Preguntes de comprensió:**
1. Per què el resum d'un projecte retorna només els títols dels documents i no el text?
2. Què passaria si dues converses substituïssin alhora el mateix document sense `expected_version`?
3. Per què no es pot desplegar `main` abans d'aplicar la migració 008?

Cap concepte es marca com a après sense confirmació de l'usuari.

