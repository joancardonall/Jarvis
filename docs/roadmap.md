# Full de ruta orientat a experiments

## Estat actual — 2026-12-02

**Redefinició de producte (D030, 2026-11-30):** el que pot fer un connector de Claude es fa
amb el connector. Jarvis és la memòria de treball de Claude. Conseqüències al roadmap: fora
la integració de Google Calendar al backend (D029, només a la branca `feat/calendar`, mai
desplegada), fora Gmail i Garmin al backend, el resum del matí passa a una tasca programada
de Claude, i el bloc d'entrenaments és una aplicació pròpia amb l'abast pendent de definir.

**D031 (memòria de treball: estat del projecte, registre, procedència i guia d'ús per a
Claude):** **desplegada** el 2026-11-30 (migració 005 a Neon i Worker publicat, comprovat el
2026-12-02); **pendent** l'avaluació manual amb Claude web i fusionar a main.

**D033 (Garmin en directe):** desplegada el 2026-12-02. **D034 (app de gimnàs):** desplegada el
2026-12-02 amb les migracions 006 i 007 i l'historial de Hevy importat; **pendent** provar-la a
l'iPhone ([DEVELOPMENT](DEVELOPMENT.md#app-de-gimnàs--d034)).

D023 (OAuth 2.1 amb GitHub per als connectors de Claude) està **desplegada i verificada**
amb Claude web/app i amb Claude Code: crear en un xat i recuperar en un altre funciona.

D024–D026 (gestió de projectes, tasques, notes, resum de projecte, resum diari, enviament
opcional per Telegram i còpia format 2) estan **desplegades** des del 2026-11-25: migració 003
aplicada a Neon i Worker publicat amb 13 eines i el Cron Trigger. **Pendent:** que Claude
web/app i Claude Code es reconnectin i provin les 13 eines, i configurar i validar Telegram
(sense Telegram, el cron no envia res).

D027–D028 (política de dades amb exportació, purga i gestió de connexions OAuth, còpia
format 3, i assignatures amb grups, lliuraments i notes acadèmiques) estan **desplegades**
des del 2026-11-25 i fusionades a main el mateix dia: migració 004 aplicada a Neon i Worker
publicat amb 19 eines. La política de dades està **aprovada** (2026-11-25): dades reals només
dins dels límits de D027. **Pendent:** provar la resta d'eines noves des dels clients reals.

**Documents llargs dins de Jarvis (D035, [DOCUMENTS](DOCUMENTS.md)):** implementats, verificats
en local i fusionats a main el 2026-12-04; **pendent** aplicar la migració 008, desplegar, pujar
la Skill i provar-ho amb Claude.

Ordre dels increments que queden (prioritat indicada per l'usuari el 2026-12-02: la primera
funcionalitat d'ús real és l'**entrenador personal**):

1. Fer l'avaluació manual de les 12 frases de D031 (passos a
   [DEVELOPMENT](DEVELOPMENT.md#memòria-de-treball--d031)) i validar D027–D028 amb clients reals.
2. **Validar l'app de gimnàs** ([GYM_APP](GYM_APP.md); desplegada el 2026-12-02, Hevy importat,
   Skill actualitzada): prova a l'iPhone (mode avió inclòs), eines d'entrenament amb Claude i una
   setmana d'ús real. Segona revisió dels canvis d'autenticació: feta, res que bloquegi.
3. Entrenador personal (D033, [COACH](COACH.md)): la part de Garmin en directe està
   **desplegada i verificada amb Claude** el 2026-12-02 (pendent de revisar les regles);
   el gimnàs (tres eines de lectura) hi està integrat al codi però no desplegat. Abast original: gimnàs + Garmin (activitats, salut, fatiga, HRV) + disponibilitat de
   Google Calendar (connector de Claude) + feines amb data de lliurament i el seu procés a
   Jarvis.
4. Aparcat: resum del matí amb una tasca programada de Claude; decidir després si el Cron
   Trigger i Telegram es mantenen.
5. Més endavant: «llegir només el necessari» (índex lleuger a l'overview quan hi hagi moltes
   dades) i, si cal, una vista de només lectura o exportació a Markdown en lloc d'una app web.

Petits pendents: límit de peticions (rate limiter), paginació real a les
llistes i mesura de CPU del Worker publicat.

Cada funcionalitat nova necessita aprovació del seu abast abans del codi.

Estat executable i verificacions a [CURRENT_STATE.md](CURRENT_STATE.md).

## Fase 0 — Decisions i experiments

- Auditoria i conversió completades.
- Arquitectura mínima i primer increment aprovats: D011–D014.
- Primer increment crear/recuperar implementat i verificat localment; evidència i
  límits a [CURRENT_STATE](CURRENT_STATE.md). Preparació Neon Free autoritzada
  a D017; connexió, migració, permisos i restauració Neon remots verificats,
  inclòs API/MCP via Worker local i públic. Publicació
  autoritzada a D021 i executada. La fase no es declara tancada per proves simulades.
- Validar Codex posteriorment sense bloquejar les proves MCP de desenvolupament.

## Fase 1 — Circuit complet de projectes

- Projectes, tasques i decisions persistents: **fet i desplegat** (D024: projectes amb estat
  i prioritat, tasques, notes de memòria, resum de projecte); validació amb els clients reals
  **pendent**.
- API i MCP autenticats (OAuth amb GitHub, D023, desplegat i verificat amb Claude web/app i
  Claude Code). D024 passa de 2 a 13 eines (més que les 4–8 previstes inicialment, per cobrir
  tasques i memòria): **desplegades**. D027–D028 en porten 19: **fet en codi, pendent de
  desplegar**.
- Política de dades (D027: descartar a l'app, purga definitiva per part del desenvolupador,
  exportació, revocació de connexions sense SQL, còpia format 3): **fet en codi, pendent de
  desplegar i de la confirmació de l'usuari**.
- Vista web mínima per comprovar dades (no dashboard extens): **pendent** (increment 4, PWA).
- Crear des d'un client, recuperar en xat nou, modificar i verificar persistència: fet amb
  projectes (D023); amb tasques i notes, **pendent** de validar amb clients reals.

**Sortida:** demostració de punta a punta i proves d'integritat.

## Fase 2 — Proactivitat

- Regles d'inactivitat, prioritats, projectes pausats i supressió de duplicats: **fet en
  codi i desplegat** (D025: resum diari per regles, sense IA).
- Cron i bot Telegram amb missatge diari real: **fet en codi i provat amb Telegram simulat**;
  el Cron Trigger està desplegat, però el bot no està configurat i el missatge real
  **pendent**.
- Ajustar utilitat del resum amb ús durant 7 dies: **pendent** (després del desplegament).

**Sortida:** 7 resums sense pèrdues/duplicats injustificats i amb baix soroll.

## Fase 3 — Universitat i Calendar

- Model mínim d'assignatures, grups, professors i treballs: **fet** (D028:
  assignatures, grups per tipus i etiqueta, lliuraments i exàmens com a tasques, context
  acadèmic com a notes, al resum diari amb el nom de l'assignatura); **desplegat** el
  2026-11-25, pendent de validar amb clients reals.
  Sense horari estructurat ni qualificacions.
- Calendari: amb el connector de Claude, **no** amb integració pròpia (D030; la integració de
  backend D029 es va descartar sense desplegar).
- Gestió de dates ambigües i errors parcials.

## Fase 4 — Entrenaments

- Aplicació pròpia ràpida (Hevy no té connector): exercicis, plantilles, entrenaments i sèries,
  a partir de SUPER TRACKER (només gimnàs). **Aprovada i implementada** (D034), verificada en
  local; **no desplegada**. Document principal: [GYM_APP](GYM_APP.md).
- Importació de l'historial Hevy: **implementada** (`npm run gym:import-hevy`); lectura del
  fitxer real en memòria verificada; **cap importació real feta**.
- Progressió i consulta per MCP: **implementades** (tres eines de lectura); no desplegades.
- **Pendent:** desplegar, validar a l'iPhone real (instal·lació, inici de sessió, mode avió),
  la importació real i una setmana d'ús real al gimnàs. Més endavant: que Claude proposi
  plantilles (eina d'escriptura, amb confirmació) i pes corporal/nutrició si es vol.

## Fase 5 — Garmin i ampliacions

- Gmail i els fitxers que ja viuen a Drive o Notion: amb els connectors de Claude (D030). Els
  documents personals llargs es desen a Jarvis (D035).
- Garmin: **fet** amb la Personal API oficial en directe (D033); una còpia a Neon només si la
  consulta en directe no n'hi ha prou.

## No fer fins que hi hagi necessitat demostrada

Chatbot propi, multiagents, RAG vectorial, sincronització genèrica universal, automatitzacions amb LLM sempre actiu.

Client inicial: Codex segons D010; Claude Code i Claude web/app amb OAuth
segons D023, tots dos verificats el 2026-11-25.
