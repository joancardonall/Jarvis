# Visió de producte — Jarvis

Estat: **acordat funcionalment; arquitectura mínima aprovada; redefinida el 2026-11-30 (D030)**.
Data original: 2026-11-08.

## Rols (D030, 2026-11-30)

- **Claude és el cervell:** interpreta, decideix quan llegir i desar, i parla amb l'usuari.
- **Els connectors de Claude són els ulls i les mans:** calendari, correu, documents i web es
  llegeixen i es modifiquen amb els connectors, no amb integracions pròpies.
- **Jarvis és la memòria de treball de Claude:** l'estat estructurat de projectes, tasques,
  decisions i universitat, el coneixement processat amb el seu origen, i regles que la IA no
  es pot saltar. Si un connector ja fa una cosa, Jarvis no la construeix.

## Missió

Un sistema personal que conserva el context de la vida quotidiana, organitza compromisos i projectes, registra dades pròpies i fa seguiment proactiu perquè l'usuari no hagi de recordar-ho tot ni repetir informació entre converses.

Tots els àmbits següents són objectius de producte. La seva presència aquí no
implica implementació ni autorització del següent mòdul.

## Experiència desitjada

- Al matí arriba un resum de l'agenda d'avui, venciments de la setmana i projectes que requereixen atenció. Des de D030 el fa una **tasca programada de Claude** que combina el connector de calendari i Jarvis; el canal de Telegram (D025) queda obert.
- L'usuari parla amb **Codex** per crear o modificar projectes, tasques, decisions, dades acadèmiques i esdeveniments del calendari.
- Un xat nou pot recuperar context exacte de Jarvis mitjançant **MCP**, sense confiar en la memòria interna del model.
- Una **aplicació pròpia senzilla** permet registrar entrenaments, perquè Hevy no té connector (abast pendent de definir).
- Jarvis detecta pendents sense data concreta, però respecta projectes pausats i evita notificacions repetitives.

## Àmbits

1. Projectes personals: bicicleta, candidatures laborals, desenvolupament, viatges i altres.
2. Universitat: assignatures, professorat de teoria i seminari, treballs, lliuraments i context acadèmic.
3. Memòria explícita: fets, preferències, objectius, decisions i notes amb procedència.
4. Organització: tasques, terminis, estats, decisions pendents i seguiment.
5. Entrenaments: rutines, exercicis, sèries, repeticions, pesos, historial i progressió; Garmin en una fase posterior.
6. Integracions: amb els connectors de Claude (calendari, correu, documents), no al backend (D030). Garmin només si algun dia cal i no hi ha connector.

## No-objectius inicials

- No crear un chatbot competidor de Codex ni pagar una API LLM addicional.
- No implementar una base vectorial o multiagents sense un problema mesurat.
- No replicar Hevy al 100%; prioritzar el registre ràpid i fiable al mòbil.
- No copiar totes les dades de Google Calendar si es poden consultar com a font original.
- No prometre captura automàtica de totes les converses ni agents 24/7.

## Restriccions

- Cap cost recurrent nou com a objectiu; vigilar límits i suspensions dels serveis gratuïts.
- Sense ordinador personal encès permanentment.
- Accés web i iPhone.
- Aprenentatge real d'arquitectura, dades, backend, seguretat i integració IA.
- Arquitectura mínima aprovada: vegeu [decisions](DECISIONS.md). Estat executable i límits de l’increment a [CURRENT_STATE](CURRENT_STATE.md).

## Criteris d'èxit del primer lliurable

Des d'un xat Codex: crear projecte i tasques via MCP; consultar-los en un xat nou; veure'ls a la PWA o una vista mínima; rebre a Telegram un resum programat amb un pendent real; editar una dada i observar el canvi en el següent resum. Sense intervenció manual de sincronització.

## Principi de disseny

**El model interpreta; el servidor valida; la base de dades conserva; els processos programats fan seguiment.**
