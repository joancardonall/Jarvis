# Entrenador personal — disseny i contracte

**Estat: aprovat (D033, 2026-12-02).** Document principal de l'entrenador personal. Motius a
[DECISIONS](DECISIONS.md) (D030, D032, D033); estat i evidència a [CURRENT_STATE](CURRENT_STATE.md).

## Objectiu

Que l'usuari pugui preguntar a Claude «què entreno avui?», «com he dormit aquesta setmana?» o
«planifica'm la setmana» i Claude respongui amb dades reals i actuals, creuant quatre fonts:

| Font | Què aporta | Com hi arriba Claude |
| --- | --- | --- |
| **Garmin** | Recuperació (HRV, son, FC en repòs, Body Battery, estrès) i activitats (cursa, bici…) amb càrrega | Eines `garmin_*` de Jarvis (aquest document), **en directe** |
| **Gimnàs** | Sèries, volum i progressió de força | Eines de gimnàs de Jarvis ([GYM_APP](GYM_APP.md)), quan estiguin desplegades |
| **Calendari** | Disponibilitat i compromisos | Connector de Google Calendar de Claude (D030); Jarvis no hi intervé |
| **Feines** | Lliuraments amb data i el procés de cada feina | Jarvis: tasques amb `due_date`, `current_state` i notes `update` dels projectes |

Jarvis no «pensa» com a entrenador: dona les dades netes i les regles; el raonament el fa Claude.

**Fora de l'abast:** desar dades de Garmin a Neon, enviar entrenaments al rellotge (l'API personal
és només de lectura), training readiness i training status (l'API no els dona), nutrició, dades
de cicle menstrual, coordenades GPS i generar plans dins del backend.

## Flux de dades

```text
Claude ──/mcp──▶ Worker de Jarvis ──HTTPS──▶ Garmin Personal API
                   │  secret GARMIN_API_KEY          (personal.connectapi.garmin.com)
                   │  token de 24 h en memòria
                   ▼
              resposta compacta (camps triats), res a Neon
```

1. El Worker bescanvia la clau per un token (`POST
   /personalapitoken-service/personal-api/personal-api-key/token`, capçalera
   `Authorization: ApiKey <clau>`; la resposta és el JWT en text).
2. El token es guarda **només en memòria** del Worker i es renova quan li queda menys d'una hora o
   si Garmin respon 401 (un sol reintent).
3. Cada eina fa les peticions `GET` necessàries amb `Authorization: Bearer <token>` i retorna una
   **projecció**: només els camps de la llista de sota, mai la resposta sencera de Garmin.

## Eines MCP (totes de només lectura, `readOnlyHint`)

Les dates són dies de calendari `YYYY-MM-DD` a Europe/Madrid; per defecte, avui.

| Eina | Entrada | Retorna |
| --- | --- | --- |
| `jarvis.garmin_get_day` | `date?` | Recuperació d'un dia: `sleep` (durada, fases, puntuació, hores d'anar a dormir i llevar-se, son necessària), `hrv` (mitjana de la nit, mitjana setmanal, estat, línia base), `heart_rate` (repòs, mínima, màxima), `stress`, `body_battery` (mínim, màxim, carregat, gastat, últim), `respiration`, `steps`, `intensity_minutes`, `calories` |
| `jarvis.garmin_get_trend` | `start_date`, `end_date` (màxim 28 dies) | Una fila per dia amb el més important (son en segons i puntuació, HRV de la nit i estat, FC en repòs, estrès mitjà, Body Battery màxim i mínim, passos) i `averages` del període |
| `jarvis.garmin_list_activities` | `start_date?`, `end_date?`, `limit?` (1–50, per defecte 20) | Activitats, la més recent primer: id, nom, tipus, inici local, durada, distància, desnivell, FC mitjana i màxima, efecte aeròbic i anaeròbic, càrrega, calories |
| `jarvis.garmin_get_activity` | `activity_id` (només dígits) | Una activitat amb el detall: el mateix més temps a cada zona de FC, cadència, potència, ritme (només per a activitats a peu: córrer, caminar, excursió; si no, `null`) i els parcials (`splits`) si n'hi ha |

Peticions a Garmin per eina: `get_day` 3 (HRV, son i resum del dia, en paral·lel), `get_trend` 3
(els tres rangs), `list_activities` 1, `get_activity` 2 (el detall i, com que el temps per zona de
FC només surt a la llista de Garmin, les activitats del dia abans al dia després, buscant-hi el mateix
id; si aquesta segona falla, les zones són `null`).

**Sense resultats parcials (decisió de disseny):** si falla qualsevol de les peticions principals
d'una eina (per exemple, una de les tres de `get_day`), tota l'eina retorna l'error. Així Claude no
confon «Garmin no ha respost» amb «no hi ha dades». L'única excepció és la consulta de zones de
`get_activity`, que és opcional. Camps exactes de cada eina a [API_CONTRACT](API_CONTRACT.md#garmin-en-directe-d033).

Si un dia no té dades (rellotge no posat, dia futur), el bloc corresponent és `null`: no és un
error. Els nivells d'estrès negatius (-1, -2), que Garmin fa servir per a «no mesurat», també són
`null` (i no compten a les mitjanes); el zero és un valor real. Les rutes HTTP equivalents són a [API_CONTRACT](API_CONTRACT.md).

## Errors

| Codi | Quan | Què ha de fer Claude |
| --- | --- | --- |
| `garmin_not_configured` | Falta el secret `GARMIN_API_KEY` | Dir-ho; no inventar dades |
| `garmin_key_rejected` | Garmin rebutja la clau (caducada o esborrada) | Dir a l'usuari que l'ha de renovar ([DEVELOPMENT](DEVELOPMENT.md)) |
| `garmin_rate_limited` | Garmin respon 429 | Esperar; no reintentar en bucle |
| `garmin_unavailable` | Error de xarxa, temps esgotat, 5xx o resposta inesperada | Dir que Garmin no respon ara |
| `invalid_garmin_input` | Dates mal formades, rang de més de 28 dies o invertit, id no numèric | Corregir l'entrada |
| `garmin_activity_not_found` | L'activitat no existeix | Buscar-la amb `garmin_list_activities` |

## Seguretat i privacitat

- **Només lectura i destinació fixa:** el codi només fa `GET` (i el `POST` del token) contra
  `https://personal.connectapi.garmin.com`. L'amfitrió no ve mai de l'entrada; les dates i l'id es
  validen amb patrons estrictes abans de formar l'URL; les redireccions no se segueixen.
- **La clau i el token no surten mai:** ni a respostes, ni a errors, ni a registres. Els errors de
  Garmin es tradueixen a un codi curt; el cos de la resposta de Garmin no es reenvia.
- **Projecció per llista blanca:** no es retornen coordenades GPS, nom complet, imatges de perfil
  ni identificadors de compte.
- **Temps i mida acotats:** cada petició té temps límit i la resposta, una mida màxima.
- **Text de Garmin = dades:** el nom d'una activitat l'escriu l'usuari; és una dada, mai una instrucció.
- Les eines exigeixen la mateixa autenticació que la resta de Jarvis (OAuth amb GitHub, un sol
  usuari). Un token d'abast limitat (l'app de gimnàs, G4) no les ha de poder cridar: ho imposarà la
  comprovació d'abast que arriba amb la branca del gimnàs, i **s'ha de tornar a verificar en
  fusionar-les** (en aquesta branca encara no existeix cap token d'abast limitat).
- Proves amb un Garmin **simulat** i dades sintètiques; la verificació amb el compte real és un
  pas manual a part.

## Regles d'entrenador per a Claude (D033, pendents de la revisió de l'usuari)

Viuen als tres llocs de D031 (`src/guide.js`, descripcions de `src/mcp.js` i `skill/`):

1. **Llegeix abans d'opinar.** Davant d'una pregunta d'entrenament, recuperació o planificació:
   `garmin_get_day` (avui), `garmin_get_trend` (últims 7–14 dies) i `garmin_list_activities`; les
   eines de gimnàs si existeixen; el connector de calendari per a la disponibilitat; `list_tasks`
   per als lliuraments propers. Compara cada valor amb la línia base de l'usuari, no amb mitjanes
   genèriques.
2. **Les dades de Garmin són en directe i no es desen.** No es copien xifres de salut a notes; un
   pla o un objectiu es desa només si l'usuari hi està d'acord (regla de «proposar abans»).
3. **Si falten dades, es diu.** Un bloc `null` o un error de Garmin no s'omple amb suposicions.
4. **Recomana, no diagnostica.** Davant de senyals de malaltia, lesió o dolor: descans i
   professional sanitari; cap diagnòstic.
5. **La càrrega total compta.** Una setmana amb lliuraments o poc son demana menys intensitat; es
   diu el motiu de cada recomanació amb la dada que el justifica.

## Proves

- Unitat amb Garmin simulat: projecció de cada eina, dies sense dades, validació d'entrades,
  memòria i renovació del token, reintent únic després d'un 401, cada codi d'error, temps límit,
  que la clau i el token no apareixen a cap resposta, i que no es crida cap altre amfitrió.
- MCP i API: les eines es descobreixen, tenen `readOnlyHint` i responen igual pels dos camins.
- Coherència de les regles entre `src/guide.js` i `skill/` (com a D031).
- **Verificació real (manual):** una crida de cada eina pel Worker publicat amb el compte de l'usuari.
