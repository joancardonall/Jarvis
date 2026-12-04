# Registre de decisions (ADR lleuger)

## D021 — Publicació de desenvolupament i client Claude Code — 2026-11-11

**Estat:** publicació executada; HTTPS i API/MCP→Neon remots verificats. CPU i client conversacional pendents.
**Decisió:** publicar el Worker de desenvolupament a Cloudflare Free amb HTTPS,
autenticació temporal i secrets runtime, mantenint només dades fictícies i les
dues operacions actuals. Preparar la connexió MCP amb Claude Code, ara disponible.
**Justificació:** validar el circuit remot des d'un client conversacional real.
**Alternatives descartades:** ampliar mòduls abans de validar el circuit, activar
Paid, autodeploy o reutilitzar credencials de connectors.
**Conseqüències:** l'autorització de publicació substitueix la restricció de D017;
no autoritza dades personals, serveis facturables ni noves funcionalitats. Claude
Code es pot validar sense retirar la compatibilitat prevista amb Codex. Cal
comprovar compte, desplegament, API/MCP remots i CPU abans de declarar-los verificats.
El login OAuth oficial de Cloudflare requereix intervenció de l'usuari.

## Acceptades funcionalment — 2026-11-08

- D001: Claude serà la interfície conversacional principal; Jarvis no tindrà chatbot propi a l'inici. **Substituïda temporalment per D010 pel que fa al client inicial.**
- D002: La informació estructurada de Jarvis persistirà en una BD pròpia i serà accessible per MCP.
- D003: La captura de memòria començarà amb ordres explícites de l'usuari.
- D004: Telegram serà el canal dels resums i recordatoris.
- D005: Jarvis farà seguiment de projectes i tasques fins i tot sense venciment, respectant pauses i evitant soroll.
- D006: L'app Jarvis substituirà Hevy per al registre futur d'entrenaments.
- D007: Objectiu de cap despesa recurrent nova i cap ordinador permanentment encès.
- D008: Primer validar el circuit conversa → persistència → recuperació → avís.

## D009 — Conversió del repositori — 2026-11-09

**Estat:** acceptada expressament per l'usuari.

**Context:** coexistien un pla de chatbot amb FastAPI/Ollama i la nova visió
centrada en Claude, dades estructurades, MCP, PWA i Telegram.

**Decisió:** la visió de `jarvis_starter` passa a ser l'únic projecte principal.
La documentació i els prompts es mouen a l'arrel. Es retiren el prototip de xat,
els seus tests, dependències, configuració Python local i el pla anterior.
No es manté un segon projecte ni una còpia d'arxiu dins del repositori.

**Conseqüències:** no hi ha aplicació executable ni stack escollit. La proposta
anterior de persistir converses deixa de ser el següent mòdul. Aquesta decisió
no aprova Workers, FastAPI, Supabase, OAuth ni cap implementació funcional.
La tria posterior de stack i increment es registra a D011–D014.

**Validació:** estructura única, enllaços locals resolubles i absència del codi
retirat i de referències operatives al pla antic.

## D010 — Codex com a client inicial — 2026-11-09

**Estat:** acceptada expressament per l'usuari; substitueix temporalment D001
pel que fa a Claude com a interfície inicial.

**Context:** l'usuari no té accés a Claude i vol utilitzar Codex de moment.

**Decisió:** Codex és el client inicial de treball i la interfície prevista per
validar el circuit de projectes. Claude deixa de ser un requisit per començar.
Jarvis conserva el domini i el contracte MCP independents del client.

**Conseqüències:** validar la connexió MCP, autenticació i permisos en el client
Codex real abans de considerar el flux operatiu. No assumir disponibilitat web,
iPhone, Calendar, API facturable ni execució programada a partir de l'accés actual.
No es configuren integracions ni es reutilitzen credencials d'aquest xat.
Backend, BD i hosting estaven oberts en aquesta decisió; resolts després a D011.
Una futura incorporació de Claude
requerirà validació pròpia, sense duplicar la lògica de domini.

**Validació pendent:** crear i recuperar un projecte persistent en una sessió
nova de Codex, amb permisos comprovats i confirmació real de l'eina.

## D011 — Worker JavaScript i PostgreSQL Neon Free — 2026-11-09

**Estat:** aprovada expressament; implementació del primer increment autoritzada.
**Decisió:** un Worker JavaScript i Neon Free; SQL explícit, sense ORM.
**Justificació:** JS conegut, execució gestionada sense PC sempre encès i cost
recurrent addicional zero dins les quotes gratuïtes.
**Alternatives descartades per aquest increment:** FastAPI (nou hosting i stack),
Supabase Free (pausa per inactivitat), ORM (complexitat prematura).
**Conseqüències:** dependència del driver Neon, quotes i possibles interrupcions;
cap garantia de disponibilitat contínua. No autoritza recursos ni desplegament.
Substitueix P002, P003 i P006; Supabase deixa de ser el candidat seleccionat.

## D012 — API i MCP compartits — 2026-11-09

**Estat:** aprovada expressament.
**Decisió:** API HTTP i MCP Streamable HTTP al mateix Worker, amb serveis de domini
i repository compartits. Primer increment: crear i recuperar projectes.
**Justificació:** mateix comportament i permisos per als dos clients.
**Alternatives descartades:** dos backends o MCP que es crida a si mateix per HTTP.
**Conseqüències:** proves creuades entre transports; SDK MCP oficial, sense LLM als
 tests. Cap tasca, Calendar, Telegram ni interfície web en aquest increment.

## D013 — Autenticació temporal de desenvolupament — 2026-11-09

**Estat:** aprovada expressament, sense usuaris, rols ni OAuth complets.
**Decisió:** Bearer token d'alta entropia, resum SHA-256 al servidor, caducitat i
owner UUID derivat de configuració segura. Totes les consultes filtren propietari.
**Justificació:** circuit de desenvolupament segur amb identitat explícita.
**Alternatives descartades:** accés anònim, owner enviat pel client, login propi o
OAuth prematur. Sense infraestructura de gestió d'usuaris/rols.
**Conseqüències:** rotació manual; no és OAuth MCP interoperable ni login web.
Només dades fictícies; secrets propis, mai credencials de les eines del xat.
**Actualització 2026-11-24:** D023 afegeix OAuth; aquest token passa a ser opcional,
només per a scripts de verificació.

## D014 — Idempotència opcional — 2026-11-09

**Estat:** aprovada expressament; corregeix la proposta anterior d'obligatorietat.
**Decisió:** clau opcional; si es proporciona, es garanteix per propietari i clau.
**Justificació:** clients senzills sense obligació de claus; reintents segurs quan
el client els demana. Una clau amb contingut diferent és un conflicte.
**Alternatives descartades:** clau obligatòria, deduplicar per nom o només en memòria.
**Conseqüències:** sense clau cada petició crea un projecte; no repetir escriptures
automàticament sense clau. Restricció SQL i operació atòmica per concurrència.

## Proposades, NO decidides

- P001: React PWA (futur).
- P004: accés propi a Calendar (futur). El cron per al resum diari ja està decidit a D025.
- P005: OAuth per a la futura PWA (ajornat). L'OAuth per a clients MCP ja està decidit a D023.

## Format per a decisions futures

Títol / data / estat / context / decisió / justificació / alternatives descartades /
conseqüències / evidència de validació. L'estat executable es consulta a
[CURRENT_STATE.md](CURRENT_STATE.md), no s'infereix de l'aprovació.

## D015 — Documentació Markdown permanent — 2026-11-09

**Estat:** aprovada expressament.
**Decisió:** Markdown és la font de veritat de visió, decisions, contractes i estat;
cal sincronitzar-la amb codi i proves en cada tasca. Normes completes a AGENTS.md.
**Justificació:** evitar plans contradictoris i funcionalitats declarades sense evidència.
**Alternatives descartades:** decisions només al xat o estat duplicat a molts documents.
**Conseqüències:** document principal per tema, enllaços i estat explícit proposat /
aprovat / implementat / verificat; cap canvi d’abast aprovat sense consulta.

## D016 — Implementació simple de la persistència inicial — 2026-11-09

**Estat:** decisió d'implementació dins D011–D014, sense ampliar l'abast aprovat.
**Decisió:** conservar idempotència amb el projecte a la mateixa fila, protegida
per UNIQUE(owner_id, idempotency_key), amb SQL transaccional i replay sense canvis.
**Justificació:** només hi ha creació/lectura; no cal coordinar dues taules.
**Alternatives descartades:** mapa en memòria (no és durable ni concurrent),
segona taula i dues escriptures (més complexitat per a aquest increment).
**Conseqüències:** clau retinguda amb projecte, UPDATE necessari per retornar la
fila en conflicte; una futura edició haurà de revisar la resposta immutable de replay.
Evidència de concurrència i rollback a [CURRENT_STATE](CURRENT_STATE.md).

## D017 — Preparació Free autoritzada, sense publicació — 2026-11-09

**Estat:** aprovada expressament per l'usuari.
**Decisió:** preparar Cloudflare Free i Neon Free a la UE, dades fictícies, credencials
separades, migracions, connexió, persistència i restauració de desenvolupament.
Preparar la mesura de CPU; no publicar el Worker ni utilitzar dades personals.
**Justificació:** validar infraestructura i recuperació abans de confiar-hi dades.
**Alternatives descartades:** pressupost de pagament, reutilitzar credencials del
xat, compartir secrets als missatges o provar restauració sobre la BD original.
**Conseqüències:** guia manual dels panells, fitxers secrets locals ignorats i nova
aprovació abans del desplegament públic. No cal tornar a aprovar la preparació ja
autoritzada. L'estat real i les confirmacions de compte són a CURRENT_STATE.

## D018 — Recuperació lògica acotada al primer increment — 2026-11-09

**Estat:** decisió d'implementació dins la preparació autoritzada a D017.
**Decisió:** dues BD al mateix branch: jarvis_dev i jarvis_restore, amb una còpia
lògica privada de projects i checksum de la migració SQL. Restaurar només a una
BD buida i comparar íntegrament el resultat, incloses claus d'idempotència i dates.
**Justificació:** l'única dada de negoci actual és projects; restauració portable,
independent de la finestra gratuïta del proveïdor i sense dependències noves.
**Alternatives descartades:** restaurar a sobre de l'origen, confiar només en
snapshots de Neon o afegir infraestructura de backup general prematurament.
**Conseqüències:** còpia limitada a aquest esquema (màxim 10.000 projectes), no és
pg_dump complet ni recuperació de rols, configuració o pèrdua del compte Neon.
Fitxer només local, sense xifrat propi; no és encara política per dades personals.
El checksum detecta corrupció, no autentica un fitxer d'origen desconegut.
Una taula jarvis_migrations registra la revisió aplicada i el seu SHA-256 en la
mateixa transacció. No s'accepta incorporar automàticament un esquema ja existent.

## D019 — Permisos operatius mínims — 2026-11-09

**Estat:** concreció de D013 i D017, sense usuaris o rols d'aplicació.
**Decisió:** crear rols PostgreSQL per SQL sense membresies administratives:
jarvis_migrator té CREATE/USAGE al schema i és propietari de les seves taules;
jarvis_runtime té SELECT, INSERT i només UPDATE(idempotency_key) a projects.
**Justificació:** Neon pot crear rols administratius des del panell; l'upsert
necessita actualitzar exclusivament la columna de la clau, no tot el projecte.
**Alternatives descartades:** rol inicial de Neon al Worker o UPDATE de totes les
columnes. No es crea un servei de gestió d'usuaris/rols de producte.
**Conseqüències:** secrets generats en fitxers privats; rotació manual i verificació
de privilegis. Els dos canvis de permisos de les BD no són una transacció global:
un error parcial exigeix inspecció, no reexecució cega ni esborrat automàtic.

## D020 — Configuració oficial Neon sobre el projecte confirmat — 2026-11-09

**Estat:** flux CLI demanat i destí confirmat expressament per l'usuari.
**Decisió:** init/deploy només amb PostgreSQL sobre Jarvis `plain-heart-00084011`,
Frankfurt Free, branch production; no l'ID diferent del prompt original.
**Justificació:** reutilitzar el projecte correcte i validar de punta a punta sense
canviar l'arquitectura del backend ni afegir serveis.
**Alternatives descartades:** executar a cegues l'ID del prompt, usar Ohio, activar
Functions/Auth o posar la credencial inicial de Neon al runtime.
**Conseqüències:** neon.ts és configuració del proveïdor, no TypeScript del producte;
CLI i skill oficial instal·lats, paquets de configuració només dev. Driver HTTP
existent preservat: no s'afegeix Hyperdrive ni ORM. Credencial administrativa
baixada a .env.local usada només per preparació; runtime separat a .dev.vars.
Pla revisat i deploy sense canvis, sense serveis addicionals o upgrades.
Nova aprovació encara necessària per publicar Cloudflare. Evidència a CURRENT_STATE.


## D022 — Renovació de credencial per a Claude web/app — 2026-11-18

**Estat:** autoritzada i executada el 2026-11-18; nou token verificat amb SDK
MCP oficial. Actualització del connector Claude web/app encara pendent de l’usuari.
Evidència d’execució a CURRENT_STATE.
**Decisió:** renovar el token temporal i la caducitat mantenint owner, BD i codi;
actualitzar els dos secrets d'autenticació del Worker existent i preparar el
connector de Claude web/app amb capçalera Bearer, sense introduir OAuth.
**Justificació:** diagnòstic real: salut 200, token local caducat el 16 de novembre
i initialize MCP amb aquesta credencial retorna 401. El servidor no està apagat.
**Alternatives descartades:** eliminar autenticació, allargar el token antic,
regenerar owner (perdria accés als projectes) o afegir OAuth fora d'abast.
**Conseqüències:** còpia privada recuperable abans de substituir fitxers; revocació
del token antic i nova caducitat de set dies. Login Cloudflare propi si cal;
cap valor de token al xat, logs o Git. La connexió de Claude es verifica separadament
de la prova del servidor amb el SDK. Sense canvis de producte, merge o push.


## D023 — OAuth 2.1 propi amb inici de sessió de GitHub — 2026-11-24

**Estat:** aprovada expressament per l'usuari el 2026-11-24, amb implementació completa,
adaptació de directrius i commit/push de la branca. **Implementada i provada localment;
no desplegada ni validada amb GitHub o Claude reals.** Evidència a
[CURRENT_STATE](CURRENT_STATE.md).
**Context:** el connector de Claude web/app no funciona amb el token fix de D013: en
rebre un 401 busca OAuth (protocol estàndard per delegar accés sense compartir
contrasenyes), que Jarvis no oferia. A més, el token caducava cada 7 dies i calia
enganxar-lo a mà.
**Decisió:** el Worker fa també de servidor d'autorització OAuth 2.1. La identitat es
delega a GitHub i només s'accepta un compte, identificat pel seu ID numèric
(`209090554`, usuari `joancardonall`). Pantalla de consentiment pròpia, PKCE S256
obligatori, registre dinàmic de clients sense estat, access tokens d'1 hora i refresh
tokens de 30 dies amb rotació. Estat a Neon (taula `oauth_grants`, migració 002), només
com a hashes SHA-256. El propietari de les dades continua sent el mateix UUID.
Flux a [ARCHITECTURE](ARCHITECTURE.md), contracte a [API_CONTRACT](API_CONTRACT.md),
amenaces a [SECURITY_PRIVACY](SECURITY_PRIVACY.md).
**Justificació:** és el mecanisme que Claude espera; elimina la rotació manual; cap
contrasenya desada a Jarvis; cap servei ni dependència nova; tot el codi és llegible
i provable amb el simulador i amb el client OAuth oficial del SDK MCP.
**Alternatives descartades:**
- Llibreria `@cloudflare/workers-oauth-provider`: mantinguda per Cloudflare, però
  exigeix un servei nou (KV), no es pot provar amb les proves Node actuals i el seu
  registre de clients escriu a l'emmagatzematge sense autenticació.
- Contrasenya pròpia: tota la seguretat dependria d'un secret endevinable i d'un
  limitador d'intents que no tenim.
- Tokens sense estat (signats, sense BD): no permeten codis d'un sol ús, rotació ni
  revocació individual.
- Identificar el compte pel nom d'usuari: es pot reanomenar i algú altre el pot reutilitzar.
- Client ID Metadata Documents (CIMD): obligaria el Worker a descarregar URLs externes
  (risc SSRF, peticions a destins triats per un tercer); Claude ja funciona amb registre dinàmic.
- Cloudflare Access o un proveïdor d'identitat extern: servei addicional i menys control.
**Conseqüències:** més superfície pública (set rutes noves sense token) i codi de
seguretat propi que cal mantenir i revisar; tres secrets nous i una OAuth App a GitHub;
sense limitador de peticions, endpoint de revocació, CORS ni scopes granulars (limitacions
a SECURITY_PRIVACY). Canviar `OAUTH_SIGNING_KEY` revoca totes les connexions. El token fix
queda com a via opcional. Substitueix la restricció «sense OAuth» de D013 i D022.
Publicar continua sent una acció explícita de l'usuari (login de Wrangler i secrets).
**Evidència de validació:** proves i límits a [CURRENT_STATE](CURRENT_STATE.md).


## D024 — Circuit complet de projectes: tasques i memòria explícita — 2026-11-25

**Estat:** aprovada per l'usuari el 2026-11-25 dins d'una llista de deu increments, amb
implementació sense interrupcions. **Implementada i provada localment; no desplegada.**
Publicar, migrar la BD real i fusionar a main continuen requerint l'usuari.
Evidència a [CURRENT_STATE](CURRENT_STATE.md).
**Context:** amb només crear i recuperar per UUID, Jarvis no es podia fer servir en el dia a
dia: no es podia preguntar «quins projectes tinc?» ni guardar pendents o decisions.
**Decisió:** llistar, cercar i editar projectes (estat, prioritat, data de revisió, posposar);
tasques amb venciment i prioritat; notes com a memòria explícita (decisió, decisió pendent,
fet, preferència, nota) amb procedència; resum d'un projecte en una crida. Les mateixes
operacions per MCP (13 eines) i per l'API HTTP, sobre uns serveis compartits.
Contractes a [API_CONTRACT](API_CONTRACT.md) i [MCP_CONTRACT](MCP_CONTRACT.md), dades a
[DATA_MODEL](DATA_MODEL.md).
**Regles de disseny adoptades:**
- Res s'esborra: els projectes s'arxiven, les tasques es cancel·len i «oblidar» una nota la
  desactiva. Evita pèrdues per un error del model i manté el rol runtime sense `DELETE`.
- Les dates de venciment són dies de calendari (`YYYY-MM-DD`) i «avui» es calcula a
  Europe/Madrid, no a UTC.
- Cada escriptura és una sola sentència SQL, atòmica sense transaccions interactives.
- L'aïllament per propietari s'aplica dues vegades: al filtre de cada consulta i amb una clau
  forana composta `(project_id, owner_id)` a la BD.
- Una sola taula `notes` amb un camp `kind` en lloc de taules separades per a decisions,
  fets i preferències: mateix cicle de vida i mateixa cerca.
**Alternatives descartades:** esborrat real (irreversible i exigeix una política que encara
no existeix); dates amb hora i zona per tasca (complexitat sense cas d'ús); cerca semàntica o
vectorial (no-objectiu de la visió sense un problema mesurat); una eina MCP genèrica de
consulta (les normes exigeixen eines concretes, sense SQL lliure); un ORM.
**Conseqüències:** de 2 a 13 eines i tres taules noves; sense paginació real (límit i avís de
truncament); cerca literal simple; cal reconnectar els clients perquè vegin les eines noves.
Continua prohibit posar-hi dades personals reals fins que hi hagi política de dades.

## D025 — Resum diari per regles i enviament per Telegram amb cron — 2026-11-25

**Estat:** aprovada el 2026-11-25 a la mateixa llista. **Implementada i provada amb Telegram
simulat; no desplegada ni provada amb Telegram ni amb el cron reals.** L'activació requereix
que l'usuari creï un bot i en pugi el token com a secret.
**Decisió:** un resum diari calculat amb regles transparents i plantilles, sense IA: tasques
vençudes, d'avui i dels pròxims set dies, i com a màxim tres seguiments de projectes (revisió
vençuda, decisió pendent, inactivitat segons prioritat). Consultable com a eina i enviable
per Telegram cada matí amb un Cron Trigger de Cloudflare (un «cron» és una tasca que el
proveïdor executa sola a hores fixes). Regles a [AUTOMATIONS](AUTOMATIONS.md).
**Justificació:** és el segon criteri d'èxit de la visió («rebre a Telegram un resum
programat»); Cron Triggers forma part del pla Free; les regles són explicables i barates.
**Decisions de detall:**
- El cron s'expressa en UTC, que no té canvi d'hora: el Worker es desperta quatre cops cada
  matí i decideix ell si a Madrid ja és l'hora. Evita canviar la configuració dos cops l'any.
- **Com a màxim un missatge al dia:** un registre a la BD per propietari i dia. Si hi ha un
  dubte (el Worker mor a mig enviament), no s'envia. Es prefereix perdre un resum a rebre'n dos.
- Un dia sense res a dir no envia cap missatge.
- Text pla, a un únic xat configurat, només de sortida: el bot no llegeix ni respon.
**Alternatives descartades:** resum redactat per un model (cost i dependència, no-objectiu);
Durable Objects o Queues per garantir l'entrega (serveis nous); un únic cron fix (es desviaria
una hora mig any); bot bidireccional (obriria una entrada no autenticada cap a les dades).
**Conseqüències:** els títols de tasques i projectes surten cap a un tercer (Telegram): no
posar-hi informació sensible. Tres secrets opcionals nous. Calendari i entrenaments encara no
formen part del resum. Substitueix la part de cron de P004.

## D026 — Còpia lògica format 2 i permisos runtime per columnes — 2026-11-25

**Estat:** aprovada el 2026-11-25 a la mateixa llista. **Implementada i verificada amb
PostgreSQL 17 local** (`npm run test:ops`); no executada sobre Neon.
**Decisió:** la còpia lògica passa a cobrir projectes, tasques i notes en fitxers amb data
que mai es sobreescriuen, i la restauració reconstrueix tot l'esquema en una BD buida. El rol
runtime rep permisos per columnes: pot inserir i editar camps concrets, però no esborrar
files, canviar-ne el propietari ni tocar l'esquema.
**Justificació:** la còpia anterior (D018–D019) només cobria projectes; amb tasques i notes
hauria deixat fora la major part de les dades. Els permisos per columnes fan que un error de
codi no pugui moure dades entre propietaris.
**Alternatives descartades:** `pg_dump` (exigeix eines i credencials més àmplies al dispositiu);
incloure `oauth_grants` i el registre de resums a la còpia (és estat operatiu: restaurar
sessions antigues seria un risc); `DELETE` per al runtime.
**Conseqüències:** el fitxer antic de format 1 ja no es pot restaurar amb aquest codi. Després
d'una restauració cal tornar a connectar els clients. La còpia continua sent un fitxer local
en clar: no és una política de còpies per a dades personals.


## D027 — Política de dades personals: esborrat en dos temps, exportació i connexions — 2026-11-25

**Estat:** l'usuari va demanar el 2026-11-25 continuar amb aquest bloc. Els **mecanismes estan
implementats i desplegats** des del 2026-11-25 (migració 004 a Neon, Worker publicat), pendents
de validar amb clients reals. Els **valors de la política estan aprovats**: l'usuari els va
confirmar tal com es van proposar el 2026-11-25 («confirmo la política»).
Política completa a [SECURITY_PRIVACY](SECURITY_PRIVACY.md); ordres a [DEVELOPMENT](DEVELOPMENT.md).
**Context:** des de D024 Jarvis pot contenir informació personal, però «oblidar» només
amagava i no hi havia manera d'esborrar de debò, d'exportar les dades ni de veure o tancar
les connexions dels clients sense escriure SQL.
**Decisió:**
- **Esborrat en dos temps.** L'aplicació només descarta (desactivar, cancel·lar, arxivar).
  L'esborrat definitiu el fa el desenvolupador amb `npm run data:purge`, amb el rol migrador,
  mai el Worker ni el model. Per defecte l'ordre només previsualitza.
- **Retenció aprovada:** 30 dies entre el descart i la purga; còpies locals de més de
  90 dies s'esborren a mà.
- **Exportació completa** per eina MCP i per API.
- **Connexions OAuth** llistables i revocables amb ordres; la purga també neteja les caducades.
- **Còpies compatibles cap endavant:** format 3, i el format 2 continua sent restaurable.
- **Dades que no s'hi han de desar:** contrasenyes, credencials, dades bancàries, dades de
  salut i dades sensibles de terceres persones.
**Justificació:** un model pot equivocar-se o ser enganyat per un text maliciós; si no pot
esborrar, el pitjor que pot fer és amagar. L'esborrat real existeix, però exigeix una ordre
deliberada al teu ordinador. La previsualització evita esborrar a cegues.
**Alternatives descartades:** donar `DELETE` al rol del Worker o una eina MCP d'esborrat
(un error o una injecció destruirien dades); purga automàtica per cron (esborraria sense
que ningú ho mirés); xifrar les còpies amb una clau pròpia (més peces a custodiar; el
disc del portàtil ja és el límit de confiança actual).
**Després de la revisió independent (2026-11-25):** `--confirm` exigeix `--days` explícit i
els arguments es llegeixen de manera estricta; el que també pertany a una cosa viva es
desvincula en lloc d'esborrar-se; l'exportació baixa a 1.000 files per taula i no es declara
de lectura, perquè els clients demanin permís.
**Conseqüències:** esborrar de debò requereix el portàtil i les credencials de migració;
arxivar un projecte o una assignatura i purgar-lo esborra tot el que contenia; les còpies
antigues conserven el que s'hagi purgat fins que s'esborrin els fitxers; l'exportació és
de lectura però ho retorna tot, i convé deixar-la amb confirmació als clients.

## D028 — Universitat: assignatures, grups i lliuraments — 2026-11-25

**Estat:** demanada per l'usuari el 2026-11-25. **Implementada i desplegada el 2026-11-25**
(migració 004 a Neon, verificada des de Node); pendent de validar amb clients reals. Contractes a [API_CONTRACT](API_CONTRACT.md) i [MCP_CONTRACT](MCP_CONTRACT.md).
**Decisió:** assignatures amb codi, període i notes; grups per assignatura (teoria,
seminari, laboratori, altres) amb professor, horari i lloc. **Un lliurament o un examen és
una tasca lligada a l'assignatura, i el context acadèmic són notes lligades a
l'assignatura**: no hi ha taules noves per a això. Cobreix UC-04 i UC-05.
**Justificació:** reutilitzar tasques i notes fa que els lliuraments surtin al resum diari,
a les cerques i a l'exportació sense codi nou, i que tinguin les mateixes regles
(venciment, prioritat, idempotència, aïllament per propietari).
**Decisions de detall:** un grup s'identifica per assignatura, tipus i etiqueta, de manera
que tornar-lo a desar l'actualitza en lloc de duplicar-lo (un reintent és inofensiu sense
clau d'idempotència) i el torna a mostrar si estava amagat. L'horari és text lliure. Res s'esborra: l'assignatura s'arxiva.
**Alternatives descartades:** taula pròpia de lliuraments (duplicaria les tasques); horari
estructurat per franges (complexitat sense ús fins que hi hagi Calendar); model de
qualificacions (fora de la visió).
**Conseqüències:** de 13 a 19 eines MCP; migració 004; el professorat són noms de terceres
persones: només dades públiques de la universitat. Calendar continua sent un bloc a part.


## D029 — Agenda de Google Calendar al backend — descartada — 2026-11-30

**Estat:** **descartada** el 2026-11-30 per D030. Es va implementar el 2026-11-25 a la branca
`feat/calendar` (lectura de només lectura de Google Calendar dins del resum diari, provada amb
Google simulat i revisada), però **mai es va fusionar ni desplegar** i no es van crear
credencials de Google. La decisió completa i la seva documentació només existeixen en aquella
branca, que es conserva sense fusionar com a referència.
**Motiu del descart:** el connector de Google Calendar de Claude ja llegeix i modifica el
calendari dins de la conversa, i el resum del matí es farà amb una tasca programada de
Claude que combina aquest connector i Jarvis (D030). Mantenir credencials de Google al
Worker no aportava res que el connector no faci.

## D030 — Connectors primer: Jarvis és la memòria de treball de Claude — 2026-11-30

**Estat:** **aprovada** per l'usuari el 2026-11-30: «Qualsevol cosa que es pugui fer amb un
connector de Claude la fem amb el connector; tampoc volem estar fent feina inútil».
**Context:** en revisar la definició de producte es va veure que diverses integracions
previstes (Calendar, Gmail, Garmin) duplicaven connectors que Claude ja té i que milloren
sols, i que el resum del matí també el pot fer Claude amb una tasca programada.
**Decisió:**
- **Claude és el cervell; els connectors de Claude són els ulls i les mans** (calendari,
  correu, documents, web); **Jarvis és la memòria de treball**: estat estructurat de
  projectes, tasques, decisions i universitat, coneixement processat amb el seu origen, i
  regles que la IA no es pot saltar.
- Abans de construir una integració o funcionalitat cal comprovar si un connector o una
  funció de Claude ja la cobreix. Si sí, no es construeix.
- **Resum del matí:** una tasca programada de Claude (*routine*) que llegeix el calendari amb
  el connector i les tasques amb Jarvis. El Cron Trigger i Telegram (D025) continuen
  desplegats, però el seu futur queda obert.
- **Descartat:** integració de Google Calendar al backend (D029), integracions de Gmail i
  Garmin al backend.
- **Entrenaments:** Hevy no té connector, per això hi haurà una aplicació pròpia senzilla per
  registrar entrenaments. És un bloc separat i **el seu abast encara s'ha de definir**.
**Justificació:** menys codi a mantenir i menys credencials de tercers al servidor; Jarvis
es concentra en el que cap connector fa: una memòria estructurada, fiable i compartida entre
clients (Claude, ChatGPT, Codex parlen MCP).
**Alternatives descartades:** integrar cada servei al backend (feina duplicada); substituir
Jarvis per Notion amb el seu connector (bona interfície, però sense regles pròpies sobre les
dades, sense idempotència i amb les dades fora del nostre control); un *second brain* de
notes com Obsidian (serveix per pensar i escriure, no per fer seguiment de tasques i estats).
**Conseqüències:** el roadmap perd les integracions de backend; la qualitat de Jarvis depèn
de quan i com Claude el fa servir, que passa a ser una peça de disseny pròpia (D031).

## D031 — Memòria de treball: estat del projecte, registre, procedència i guia d'ús — 2026-11-30

**Estat:** **aprovada** per l'usuari el 2026-11-30 (idees 1–4 del projecte d'un amic i regles
de comportament). **Implementada i provada localment** a la branca `feat/working-memory`;
**no desplegada** (migració 005 no aplicada a Neon).
**Context:** el projecte *Project Memory MCP* d'un amic (memòria de projecte en fitxers
Markdown per a Claude) va inspirar quatre millores. El problema principal que tenia el seu
autor és que Claude sovint no feia servir les eines quan tocava.
**Decisió:**
1. **Estat actual del projecte:** `projects.current_state` (fins a 2.000 caràcters) i
   `current_state_updated_at`. Text curt «on som, què bloqueja, següent pas» que se
   sobreescriu i que és el primer que es llegeix en reprendre.
2. **Procedència estructurada a les notes:** `source_type` (`conversation`, `gmail`,
   `calendar`, `drive`, `notion`, `web`, `other`), `source_ref` (enllaç o identificador, fins
   a 500) i `source_date`. Claude processa un correu o document una vegada amb el connector,
   desa el resum amb la referència i torna a l'original només si cal.
3. **Registre del projecte:** tipus de nota `update` (què va passar en una sessió).
   `get_project_overview` en retorna les 5 últimes a part (`recent_updates`).
4. **Guia d'ús per a Claude, en tres capes:** `instructions` del servidor MCP (s'envien en
   connectar), descripcions de les eines que comencen per «Use when…», i una *Skill* de
   Claude a `skill/` per pujar a claude.ai.
**Regles de comportament aprovades** (a les tres capes):
1. Desar **sense preguntar** les tasques amb una data que diu l'usuari i les decisions que
   confirma explícitament; després dir breument què s'ha desat.
2. Tota la resta (fets, preferències, preguntes obertes, edicions, canvis d'estat, arxivar):
   proposar i desar només si l'usuari hi està d'acord. Una petició directa ja és l'acord.
3. `current_state` i la nota `update` **només** quan l'usuari diu «tanca la sessió» (o
   «tanquem», «acabem per avui»), per a cada projecte treballat, dient quins.
4. En reprendre («on ho vam deixar?») o nomenar un projecte: `get_project_overview` primer.
5. Jarvis mana sobre la memòria de xat de Claude; si discrepen, guanya Jarvis i Claude ho diu.
6. Calendari, correu i documents amb els connectors; a Jarvis només el resultat processat amb
   `source_type`/`source_ref`.
**Justificació:** les tres capes es reforcen perquè cap no està garantida: un client pot
ignorar les `instructions`, la Skill s'ha de pujar a mà, i les descripcions només es llegeixen
quan el model ja dubta d'una eina. Les regles 1 i 3 eviten els dos errors oposats: perdre
dades importants i omplir Jarvis de soroll.
**Què no s'ha agafat del projecte de l'amic:** fitxers al disc en lloc de base de dades (el
Worker no té disc i perdríem les regles de la BD); sincronització automàtica amb l'API de
Claude (de pagament i contrària a D030); token fix i túnel temporal (el nostre OAuth és més
segur); cerca semàntica amb *embeddings* i la idea 5, «llegir només el necessari», que queda
per més endavant.
**Decisions de detall:** la procedència entra a l'empremta d'idempotència només si no és el
valor per defecte, perquè els reintents de peticions antigues continuïn funcionant; repetir
el mateix `current_state` no en mou la data; `source_ref` refusa esquemes executables
(`javascript:`, `data:`…) i una font `web` ha de ser una adreça `http(s)`; tornar a
`conversation` buida la referència antiga. Revisió independent feta: cap defecte de codi
bloquejant; les correccions de seguretat de les instruccions estan aplicades.
**Conseqüències:** migració 005, còpia format 4 (els formats 2 i 3 es continuen restaurant),
versió 0.4.0, les mateixes 19 eines. Les instruccions **no són una frontera de seguretat**:
els permisos els imposa el codi. Encara no s'ha verificat amb cap client real si llegeix les
`instructions` ni si segueix les regles: cal l'avaluació manual de
[DEVELOPMENT](DEVELOPMENT.md).

## D032 — Dades de salut i entrenament pròpies permeses — 2026-11-30

**Estat:** **aprovada** per l'usuari el 2026-11-30 («m'és igual que estiguin les meves dades de
salut, pot estar tot»). Modifica D027. Encara no hi ha cap funcionalitat que desi aquestes dades.
**Context:** la visió inclou que Jarvis faci d'entrenador personal amb les mètriques de salut,
els entrenaments i els objectius de l'usuari (app d'entrenaments pròpia i dades de Garmin), i
D027 prohibia les dades de salut.
**Decisió:** es poden desar les dades de salut i entrenament **de l'usuari** (son, freqüència
cardíaca, pes, activitats, entrenaments, objectius). Continuen prohibides les contrasenyes,
credencials, dades bancàries i dades sensibles d'altres persones.
**Justificació:** sense aquestes dades no es pot fer el seguiment d'entrenament que demana la
visió; és informació de l'usuari, que n'accepta el risc.
**Alternatives descartades:** limitar-ho al registre de gimnàs sense mètriques corporals (no
permetria relacionar recuperació i rendiment).
**Conseqüències:** la base de dades i les còpies locals contindran dades de salut; viatgen al
client d'IA quan es consulten i a Telegram si s'inclouen al resum; cada bloc que les desi ha de
revisar-ne l'exposició a [SECURITY_PRIVACY](SECURITY_PRIVACY.md).


## D033 — Entrenador personal: Garmin en directe amb la Personal API oficial — 2026-12-02

**Estat:** **aprovada** per l'usuari el 2026-12-02 («fes opció A», «pots fer tot el que
necessitis»). Excepció acotada a D030. Disseny i contracte a [COACH](COACH.md).
**Context:** la primera funcionalitat d'ús real és l'entrenador personal: Claude ha de creuar la
recuperació i les activitats de Garmin, el gimnàs ([GYM_APP](GYM_APP.md)), el calendari (connector
de Claude) i les feines amb data desades a Jarvis. D030 diu que el que fa un connector no es
construeix a Jarvis, i hi ha connectors de Garmin de tercers (AthleteData, Fitness AI Connector).
**Decisió:**
1. Jarvis llegeix Garmin amb la **Garmin Personal API** oficial (clau personal, només lectura),
   verificada amb el compte de l'usuari i des d'un Worker de Cloudflare el 2026-12-02.
2. **Consulta en directe (opció A):** quatre eines de només lectura pregunten a Garmin quan Claude
   les crida. **No es desa cap dada de Garmin a Neon**, ni hi ha sincronització ni migració.
3. La clau és un secret del Worker (`GARMIN_API_KEY`); mai a la base de dades, al repositori ni a
   cap resposta. Caduca el 2027-12 com a màxim i la renova l'usuari.
4. Les regles d'entrenador de Claude s'afegeixen als tres llocs de D031 (`src/guide.js`,
   descripcions de `src/mcp.js`, `skill/`). Calendari: connector de Claude (D030, sense canvis).
**Justificació de l'excepció a D030:** els connectors de tercers fan passar les dades de salut per
una empresa externa, amb preu no publicat i sense explicar com accedeixen a Garmin; la via oficial
és directa entre Garmin i el Worker de l'usuari i les condicions de Garmin la limiten a ús propi.
**Alternatives descartades:** connector de tercers (privacitat i cost); llibreries no oficials
(`garminconnect`, `garth`: demanen la contrasenya, prohibit per D027, i es trenquen); còpia diària
a Neon (opció B: més codi i dades duplicades; es pot afegir després si la consulta en directe no
n'hi ha prou); intervals.icu com a pont (un servei intermedi innecessari).
**Conseqüències:** l'entrenador depèn que Garmin respongui (si falla, Claude ho diu i no inventa);
les dades de salut viatgen al client d'IA quan es consulten (ja acceptat a D032); sense training
readiness ni training status (l'API no els dona); cal renovar la clau abans que caduqui; les
regles d'entrenador les ha redactat l'agent i queden **pendents de la revisió de l'usuari**.

## D034 — App de gimnàs pròpia servida pel Worker — 2026-12-02

**Decisió (aprovada per l'usuari el 2026-12-02):** app mòbil pròpia per registrar entrenaments,
a partir de SUPER TRACKER (amb permís del seu autor), perquè Hevy no té connector per a Claude
(D030). Document principal i contracte: [GYM_APP](GYM_APP.md). S'aproven les seves decisions
**G1** (l'app viu a `apps/gym/` i la serveix el mateix Worker a `/gym/`), **G2** (excepció de
tecnologia només per a l'app: React, TypeScript, Tailwind, Dexie, vite-plugin-pwa), **G3**
(sense cobertura primer, cua d'enviaments, Jarvis font de veritat, res s'esborra), **G4** (tokens
de l'app limitats a `/api/v1/gym/*`, columna `audience` a `oauth_grants`) i **G7** (eines
d'entrenador de només lectura). **No s'apliquen G5** (la interfície es queda en anglès) **ni G6**
(la importació de Hevy és una ordre del desenvolupador, `npm run gym:import-hevy`, a partir del
CSV exportat, que no entra mai a Git).
**Alternatives descartades:** les de la taula de decisions de GYM_APP; servir l'app des d'un
domini diferent del de l'inici de sessió (ho va proposar la revisió de seguretat: tancaria del
tot el risc d'un script dins de l'app que condueixi el consentiment, però obliga a obrir CORS i
a dos desplegaments).
**Conseqüències:** migracions 006 (taules `gym_*`) i 007 (identificador de la BD per al cursor de
sincronització); 26 eines MCP amb D033; la política de
seguretat de continguts (CSP) de l'app passa a ser un control de seguretat, no només higiene; cal
construir l'app (`npm run gym:build`) abans de desplegar; còpia format 5.

## D035 — Documents llargs dins de Jarvis — 2026-12-04

**Estat:** **aprovada** per l'usuari el 2026-12-04 («aprovat, implementa-ho»). Excepció acotada a
D030. Disseny i contracte a [DOCUMENTS](DOCUMENTS.md).
**Context:** l'usuari vol que Jarvis guardi molta més informació sobre ell (perfil, preferències,
experiència, detall dels projectes, cerca de pràctiques) i no vol crear documents fora de la seva
base de dades. Les notes estan limitades a 4.000 caràcters i D030 enviava els textos llargs a
Drive o Claude Docs amb un enllaç (`source_ref`).
**Decisió:**
1. Jarvis desa **documents en Markdown** a Neon (taula `documents`, fins a 100.000 caràcters), de
   tres tipus: `profile` (sobre l'usuari, sense projecte), `reference` (detall llarg) i `note`
   (lliure). Un document pot penjar d'un projecte o d'una assignatura: els documents d'un projecte
   en són la «carpeta».
2. **Historial de versions** (`document_versions`): cada canvi de títol o contingut desa abans la
   versió anterior. El rol del Worker no esborra ni modifica versions.
3. **Llegir només el necessari:** les llistes, les cerques i els resums de projecte retornen
   títols i metadades, mai el text; el text es llegeix document a document i per trams.
4. Sis eines MCP (i rutes HTTP equivalents) i regles de comportament als tres llocs de D031.
5. D030 continua vigent per al correu, el calendari i els documents que ja viuen en un connector.
**Justificació de l'excepció a D030:** l'usuari vol tota la seva informació personal en un sol
lloc que controla, accessible des de qualsevol client de Claude, amb exportació i còpia pròpies;
és el paper de Jarvis com a memòria.
**Alternatives descartades:** continuar amb Drive/Claude Docs i `source_ref` (l'usuari no ho vol);
Obsidian amb còpia a Neon (dos originals i sincronització); apujar el límit de les notes (el
resum d'un projecte les llegeix totes i gastaria context); enllaços `[[ ]]`, adjunts i cerca
semàntica (sense necessitat demostrada).
**Conseqüències:** més dades personals en un sol lloc (mateixa protecció, més en joc); més text
viatja al model quan es llegeix; un text enganxat d'una font externa pot contenir instruccions
(les regles el tracten com a dada); migració 008, còpia de seguretat i purga ampliades; el límit
de mida de les peticions puja per als documents; la Skill s'ha de tornar a pujar.
