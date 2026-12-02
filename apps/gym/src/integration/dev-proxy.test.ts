import { describe, expect, it } from 'vitest'
import config from '../../vite.config'

// Regression: Vite's shorthand proxy (`'/api': target`) rewrites the Host header to the target, so the local Worker
// saw http://127.0.0.1:8787 while the browser was on http://localhost:5173. Every same-origin request was then
// refused (403 origin_forbidden) and the callback was not "<origin>/gym/callback". Checked by hand against
// `wrangler dev` (apps/gym/README.md); this test keeps the setting from being simplified away.
describe('development proxy to the local Worker', () => {
  it('keeps the browser origin (Host header) for every proxied path', () => {
    const proxy = (config as { server?: { proxy?: Record<string, unknown> } }).server?.proxy ?? {}
    expect(Object.keys(proxy).sort()).toEqual(['/api', '/oauth'])
    for (const entry of Object.values(proxy)) {
      expect(entry).toMatchObject({ target: 'http://127.0.0.1:8787', changeOrigin: false })
    }
  })
})
