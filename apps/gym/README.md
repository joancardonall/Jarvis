# Jarvis Gym

App web instal·lable (PWA) per registrar entrenaments de gimnàs des de l'iPhone, **sense
cobertura**, i sincronitzar-los amb Jarvis. La interfície és en anglès. El document principal
del disseny i del contracte amb el servidor és [docs/GYM_APP.md](../../docs/GYM_APP.md).

## Origen i autoria

Basada en **SUPER TRACKER**, de l'Iago (<https://github.com/iagoiagoiagoiago/super-tracker>),
utilitzada amb el permís escrit del seu autor. El repositori original no té fitxer de
llicència. D'aquí només se'n conserva la part de gimnàs (lògica, càlculs, pantalles i sistema
de disseny); tot el BJJ, l'importador de Strong, la còpia JSON i la configuració de Vercel
s'han tret.

## Ordres (des de `apps/gym/`)

| Ordre | Què fa |
| --- | --- |
| `npm install` | Instal·la les dependències (versions exactes, `package-lock.json`) |
| `npm run dev` | Servidor de desenvolupament a `http://localhost:5173/gym/`. Reenvia `/api` i `/oauth` al Worker local (`wrangler dev`, port 8787) |
| `npm test` | Proves (Vitest + fake-indexeddb, dades sintètiques) |
| `npm run lint` | Revisió estàtica (oxlint) |
| `npm run build` | Comprova els tipus i genera `dist/gym/…` i `dist/_headers` |

## Com està organitzada

| Carpeta | Contingut |
| --- | --- |
| `src/calc/` | Càlculs (1RM de Brzycki, rècords, volum, sèries per múscul, ritme de progrés). L'app només hi entra per `src/calc/index.ts`; més endavant se substituirà pel mòdul compartit `src/gym-calc.js` |
| `src/db/` | Esquema local (Dexie/IndexedDB, base de dades `jarvis-gym`) |
| `src/gym/` | Entrenaments, exercicis i plantilles: cada canvi posa `updatedAt` i entra a la cua d'enviaments |
| `src/sync/` | Contracte amb el servidor (`wire.ts`: tipus, validació i conversió local ↔ servidor), cua d'enviaments, lots i motor de sincronització |
| `src/auth/` | Inici de sessió OAuth (PKCE S256, `state`), tokens i renovació d'un sol vol |
| `src/pages/`, `src/components/`, `src/dashboard/` | Pantalles i components |
| `headers/_headers` | Capçaleres de seguretat (CSP) per als *static assets* de Cloudflare |

Regles que no es poden trencar: el mòbil mai espera la xarxa per registrar una sèrie; res
s'esborra (estat `archived`/`discarded`); els tokens no surten mai d'IndexedDB i de la capçalera
`Authorization`; tot el que arriba del servidor es valida abans de desar-lo.
