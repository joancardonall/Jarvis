/// <reference types="vitest/config" />
import { copyFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { VitePWA } from 'vite-plugin-pwa'
import { defineConfig, normalizePath, type Plugin } from 'vite'

const BASE = '/gym/'
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url))
// Local `wrangler dev` of the Jarvis Worker.
const LOCAL_WORKER = 'http://127.0.0.1:8787'

// The only files outside apps/gym the app may use: the shared calculations at the repository root (one source of
// truth with the coach tools, imported directly, never copied).
const APP_ROOT = normalizePath(here('.')).replace(/\/$/, '')
const SHARED_MODULES = [normalizePath(here('../../src/gym-calc.js')), normalizePath(here('../../src/gym-catalog.js'))]

/** Fails the build if anything else from outside apps/gym (e.g. the Worker's src/) ends up in the bundle. */
function sharedModulesOnly(): Plugin {
  return {
    name: 'jarvis-gym-shared-modules-only',
    apply: 'build',
    load(id) {
      const file = normalizePath(id.split('?')[0])
      if (file.startsWith('\0') || file.includes('/node_modules/') || file.startsWith(`${APP_ROOT}/`)) return null
      if (SHARED_MODULES.includes(file)) return null
      this.error(`The gym app may only import src/gym-calc.js and src/gym-catalog.js from outside apps/gym, not ${file}`)
    },
  }
}

/** Writes dist/_headers (security headers for Cloudflare static assets) next to dist/gym/. */
function cloudflareHeaders(): Plugin {
  return {
    name: 'jarvis-gym-cloudflare-headers',
    apply: 'build',
    async closeBundle() {
      await copyFile(here('./headers/_headers'), here('./dist/_headers'))
    },
  }
}

export default defineConfig({
  base: BASE,
  define: {
    __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? 'dev'),
  },
  build: {
    outDir: 'dist/gym',
    emptyOutDir: true,
    // Never inline assets as data: URLs; the CSP only allows files from our own origin.
    assetsInlineLimit: 0,
    rolldownOptions: {
      // Two real pages, one bundle: /gym/ and /gym/callback.
      input: { main: here('./index.html'), callback: here('./callback.html') },
    },
  },
  server: {
    // The dev server only serves the app itself and the two shared modules from outside it.
    fs: { strict: true, allow: [APP_ROOT, ...SHARED_MODULES] },
    // The browser talks only to the Vite origin (http://localhost:5173). The proxy must keep that Host header so the
    // local Worker sees the same origin as the browser: then the same-origin rule and the exact gym callback
    // (`<origin>/gym/callback` → a gym-only token) work locally exactly as in production, with no exception in the
    // Worker. `wrangler dev` builds request.url from the Host header (checked in apps/gym/README.md).
    proxy: {
      '/api': { target: LOCAL_WORKER, changeOrigin: false },
      '/oauth': { target: LOCAL_WORKER, changeOrigin: false },
    },
  },
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      // Registered from src/main.tsx through virtual:pwa-register: no inline script in the HTML.
      injectRegister: false,
      scope: BASE,
      manifest: {
        id: BASE,
        name: 'Jarvis Gym',
        short_name: 'Gym',
        description: 'Gym training log that syncs with Jarvis',
        start_url: BASE,
        scope: BASE,
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#000000',
        theme_color: '#000000',
        icons: [
          { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // The plugin adds manifest.webmanifest itself.
        globPatterns: ['**/*.{js,css,html,png,woff2}'],
        // App shell only. Navigations inside /gym/ get the cached index.html (offline start); the callback page,
        // /api/ and /oauth/ always go to the network. No runtime caching: API and OAuth answers are never stored.
        navigateFallback: `${BASE}index.html`,
        navigateFallbackAllowlist: [/^\/gym\//],
        navigateFallbackDenylist: [/^\/gym\/callback/, /^\/api\//, /^\/oauth\//],
        runtimeCaching: [],
        cleanupOutdatedCaches: true,
      },
    }),
    cloudflareHeaders(),
    sharedModulesOnly(),
  ],
  test: {
    environment: 'node',
  },
})
