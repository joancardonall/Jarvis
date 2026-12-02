# Jarvis Gym

App web instal·lable (PWA) per registrar entrenaments de gimnàs des de l'iPhone, **sense
cobertura**, i sincronitzar-los amb Jarvis. La interfície és en anglès. El document principal
del disseny i del contracte amb el servidor és [docs/GYM_APP.md](../../docs/GYM_APP.md).

**Estat (2026-12-02):** implementada i verificada en local amb dades sintètiques (proves de l'app
115/115, lint i build correctes); **no desplegada** i no provada en un iPhone real. Procediment de
desplegament i d'importació de Hevy a [DEVELOPMENT](../../docs/DEVELOPMENT.md#app-de-gimnàs--d034).

## Origen i autoria

Basada en **SUPER TRACKER**, de l'Iago (<https://github.com/iagoiagoiagoiago/super-tracker>),
utilitzada amb el permís escrit del seu autor. El repositori original no té fitxer de
llicència. D'aquí només se'n conserva la part de gimnàs (lògica, càlculs, pantalles i sistema
de disseny); tot el BJJ, l'importador de Strong, la còpia JSON i la configuració de Vercel
s'han tret.

## Ordres (des de `apps/gym/`)

| Ordre | Què fa |
| --- | --- |
| `npm ci` | Instal·la les dependències (versions exactes, `package-lock.json`); des de l'arrel, `npm run gym:install` |
| `npm run dev` | Servidor de desenvolupament a `http://localhost:5173/gym/`. Reenvia `/api` i `/oauth` al Worker local (`wrangler dev`, port 8787) conservant l'adreça del navegador (vegeu més avall) |
| `npm test` | Proves (Vitest + fake-indexeddb, dades sintètiques), inclosa la prova de contracte contra el Worker real (`src/integration/`), que necessita `npm ci` a l'arrel |
| `npm run lint` | Revisió estàtica (oxlint) |
| `npm run build` | Comprova els tipus i genera `dist/gym/…` i `dist/_headers` (des de l'arrel, `npm run gym:build`; `test:worker`, `build` i `dev` de l'arrel la necessiten compilada) |

## Com està organitzada

| Carpeta | Contingut |
| --- | --- |
| `src/calc/` | Adaptador cap als càlculs compartits de l'arrel (`src/gym-calc.js` i `src/gym-catalog.js`, els mateixos que fan servir les eines d'entrenador de Claude). Aquí no hi ha cap càlcul: només converteix dades locals ↔ format del servidor. El build falla si l'app importa qualsevol altre fitxer de fora d'`apps/gym` |
| `src/integration/` | Prova de punta a punta: el codi real de l'app (sessió, sincronització) contra el Worker real (`createApp`) amb els repositoris en memòria de les proves de l'arrel |
| `src/db/` | Esquema local (Dexie/IndexedDB, base de dades `jarvis-gym`) |
| `src/gym/` | Entrenaments, exercicis i plantilles: cada canvi posa `updatedAt` i entra a la cua d'enviaments |
| `src/sync/` | Contracte amb el servidor (`wire.ts`: tipus, validació i conversió local ↔ servidor), cua d'enviaments, lots i motor de sincronització |
| `src/auth/` | Inici de sessió OAuth (PKCE S256, `state`), tokens i renovació d'un sol vol |
| `src/pages/`, `src/components/`, `src/dashboard/` | Pantalles i components |
| `headers/_headers` | Capçaleres de seguretat (CSP) per als *static assets* de Cloudflare. **La CSP és un control de seguretat** (l'app comparteix origen amb l'OAuth): no s'hi afegeixen orígens de tercers ni `'unsafe-inline'` sense revisar-ho contra [SECURITY_PRIVACY](../../docs/SECURITY_PRIVACY.md#app-de-gimnàs-d034) |

## Desenvolupament local

Hi ha dues maneres, i totes dues donen un token limitat a l'app (`gym`) com a producció:

1. **Igual que producció:** `npm run gym:build` i `npm run dev` a l'arrel; l'app és a
   `http://127.0.0.1:8787/gym/`, servida pel mateix Worker.
2. **Amb recàrrega automàtica:** `npm run dev` a l'arrel (Worker al port 8787) i `npm run dev`
   aquí. El *proxy* de Vite conserva la capçalera `Host` (`changeOrigin: false`), i `wrangler dev`
   construeix l'adreça de la petició a partir d'aquesta capçalera: el Worker veu
   `http://localhost:5173`, l'origen del navegador. Així la regla del mateix origen i l'adreça de
   retorn exacta `<origen>/gym/callback` funcionen sense cap excepció al servidor. Comprovat a mà el
   2026-12-02 amb `wrangler` 4.158.0 i Vite 8.3.4. L'inici de sessió real amb GitHub necessita que
   l'app OAuth de GitHub de desenvolupament accepti `http://localhost:5173/oauth/callback`.

Regles que no es poden trencar: el mòbil mai espera la xarxa per registrar una sèrie; res
s'esborra (estat `archived`/`discarded`); els tokens no surten mai d'IndexedDB i de la capçalera
`Authorization`; tot el que arriba del servidor es valida abans de desar-lo.
