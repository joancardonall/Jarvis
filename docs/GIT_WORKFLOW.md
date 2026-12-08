# Flux de treball Git

- No desenvolupar directament a main. Crear una branca per tasca:
  feat/ per funcionalitats, fix/ per correccions i docs/ per documentació.
- Abans de començar, revisar la branca, els commits recents i els canvis
  pendents. No sobreescriure feina d'un altre agent.
- Un sol agent alhora a la carpeta principal. Si treballem en paral·lel,
  utilitzar git worktree: una carpeta de treball separada per agent.
- Es poden fer commits a la branca de la tasca. Han de ser petits,
  amb un canvi lògic cadascun, i sense secrets.
- Revisar el diff i executar les comprovacions rellevants abans del commit.
- Fusionar a main i fer push requereixen aprovació explícita de l'usuari.
- No descartar canvis ni reescriure l'historial compartit sense aprovació.
- Els missatges de commit no porten línies d'atribució a eines o agents d'IA
  (`Co-Authored-By`, "Generated with…"). GitHub compta `Co-Authored-By` com a
  col·laborador del repositori.

## Historial reescrit el 2026-12-08

Per treure Claude de la llista de col·laboradors de GitHub es va eliminar la línia
`Co-Authored-By: Claude …` de 102 missatges de commit (98 a les branques de GitHub i 4 a la
branca local `feat/calendar`), amb aprovació de l'usuari. Només
van canviar els missatges: fitxers, autors i dates són idèntics. Conseqüències:

- Tots els identificadors de commit van canviar, tret dels quatre primers commits del
  repositori, que no tenien aquesta línia. Un identificador
  anterior al 2026-12-08 (en notes, converses o enllaços) ja no és vàlid; els que cita la
  documentació estan actualitzats.
- Una còpia del repositori clonada abans d'aquesta data s'ha de tornar a clonar; no s'ha
  de fusionar ni pujar des d'ella, perquè hi reintroduiria l'historial antic.
