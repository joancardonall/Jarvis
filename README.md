# Jarvis

Plataforma personal de dades i seguiment. La [visió completa](docs/PRODUCT_VISION.md)
inclou memòria personal, projectes, tasques, universitat, entrenaments,
integracions i seguiment proactiu per Telegram. Són objectius; l'abast executable
es consulta exclusivament a [CURRENT_STATE](docs/CURRENT_STATE.md).

## Què fa ara

Cloudflare Worker JavaScript amb API HTTP i MCP Streamable HTTP, SQL explícit sobre Neon
PostgreSQL i autenticació OAuth 2.1 amb inici de sessió de GitHub (D023), pensat per
connectar Claude. Jarvis gestiona projectes (llistar, cercar, pausar, arxivar,
prioritzar), tasques amb venciment, notes de memòria explícita (decisions, preguntes
obertes, fets, preferències), la vista d'un projecte i un resum diari per regles que es pot
enviar per Telegram: 13 eines MCP i les rutes API equivalents, amb idempotència opcional i
aïllament per propietari. D027–D028 (versió 0.3.0) hi afegeix assignatures amb
grups i professorat, lliuraments com a tasques de l'assignatura, exportació de totes les
dades i operacions de política de dades per al desenvolupador (purga del que s'ha
descartat i gestió de connexions OAuth): 19 eines. Política de dades aprovada (D027).
Des de D030 (2026-11-30), Jarvis és la **memòria de treball de Claude**: calendari, correu i
documents es fan amb els connectors de Claude. D031 (versió 0.4.0, desplegada el
2026-11-30) hi afegeix l'estat actual de cada projecte, un registre
de sessions, la procedència de les notes i una guia perquè Claude sàpiga quan fer servir Jarvis
(instruccions MCP i una Skill a `skill/`). D033 (Garmin en directe) està desplegat des del
2026-12-02. **D034 (app de gimnàs, branca `feat/gym-app`)** hi afegeix l'app web instal·lable
«Jarvis Gym» (`apps/gym/`, servida pel Worker a `/gym/`, amb sincronització sense cobertura),
tokens d'OAuth limitats a l'app, tres eines d'entrenador (26 eines en total) i la importació de
Hevy: està **implementada i verificada en local, no desplegada** (vegeu
[GYM_APP](docs/GYM_APP.md)).

Amb Node >=22.19.0 i npm:

```sh
npm ci
npm run gym:install
npm run check
npm test
npm run gym:build
npm run test:worker
npm run build
```

L'app de gimnàs es compila amb `npm run gym:build` (i es prova amb `npm run gym:test`);
`test:worker`, `build` i `dev` la necessiten compilada.

Les proves PostgreSQL dedicades i la configuració d'execució estan a la
[guia de desenvolupament](docs/DEVELOPMENT.md). **Estat:** desplegat = D023–D028 i D033 (23 eines;
migracions fins a la 005 a Neon); D034 (26 eines, migracions 006 i 007) pendent de desplegar; falta que Claude web/app i Claude Code
provin la resta d'eines noves i Telegram no està configurat. La política de dades (D027)
està aprovada des del 2026-11-25: dades reals només dins dels seus límits. `npm run dev`
arrenca en loopback; sense secrets, només salut és operativa.

## Documents principals

- [Visió](docs/PRODUCT_VISION.md) i [casos d'ús](docs/USE_CASES.md).
- [Estat real](docs/CURRENT_STATE.md), [decisions](docs/DECISIONS.md) i [roadmap](docs/roadmap.md).
- [Arquitectura](docs/ARCHITECTURE.md) i [model de dades](docs/DATA_MODEL.md).
- [API](docs/API_CONTRACT.md) i [MCP](docs/MCP_CONTRACT.md).
- [App de gimnàs](docs/GYM_APP.md) (D034) i [entrenador amb Garmin](docs/COACH.md) (D033).
- [Seguretat](docs/SECURITY_PRIVACY.md) i [automatitzacions](docs/AUTOMATIONS.md).
- [Execució i proves](docs/DEVELOPMENT.md), [aprenentatge](docs/learning/learning-log.md)
  i [normes de desenvolupament](AGENTS.md).

La documentació Markdown és la font de veritat del projecte i s'ha de mantenir
sincronitzada amb decisions, codi i proves. Es distingeixen proposat, aprovat,
implementat i verificat. Les integracions i els desplegaments requereixen
validació i permisos propis. Cap cost addicional sense autorització. Commits a la
branca de tasca permesos; merge i push amb aprovació segons el
[flux Git](docs/GIT_WORKFLOW.md).
