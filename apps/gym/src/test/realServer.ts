// A stand-in for the Jarvis gym endpoints that applies the server's REAL rules: the gym service of the repository
// (src/gym.js: validation, ranges, `future_updated_at`, last-write-wins) over the in-memory repository of the root
// tests (tests/memory-gym.js). Its clock is separate from the phone's, so tests can make the phone's clock wrong.
// Test-only (excluded from the app build). Synthetic data only. Needs `npm ci` at the repository root.

import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
if (!existsSync(`${ROOT}node_modules/zod`)) {
  throw new Error(`This test uses the real gym validation of the Jarvis Worker: run "npm ci" in ${ROOT} first.`)
}
const { createGymService } = await import('../../../../src/gym.js')
const { memoryGym } = await import('../../../../tests/memory-gym.js')

export const OWNER = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'

type Rows = { id: string; [key: string]: unknown }[]

export interface RealServer {
  fetch: typeof fetch
  /** Server clock (epoch ms). Change it freely. */
  now: number
  rows: { exercises: Rows; templates: Rows; workouts: Rows; sets: Rows }
  /** Every POST /sync response body, in order. */
  responses: { accepted: Record<string, string[]>; stale: Record<string, string[]>; rejected: { type: string; id: string; reason: string }[] }[]
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

export function createRealServer(now: number): RealServer {
  const repository = memoryGym()
  const server: RealServer = {
    now,
    rows: repository.gymRows,
    responses: [],
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'https://jarvis.example/gym/')
      const method = (init?.method ?? 'GET').toUpperCase()
      try {
        if (method === 'POST' && url.pathname === '/api/v1/gym/sync') {
          const result = await service.sync(OWNER, JSON.parse(String(init?.body)))
          server.responses.push(result)
          return json(result)
        }
        if (method === 'GET' && url.pathname === '/api/v1/gym/changes') {
          const cursor = url.searchParams.get('cursor')
          const limit = Number(url.searchParams.get('limit') ?? 100)
          return json(await service.changes(OWNER, { ...(cursor ? { cursor } : {}), limit }))
        }
      } catch (error) {
        const e = error as { status?: number; code?: string }
        return json({ error: e.code ?? 'internal' }, e.status ?? 500)
      }
      return json({ error: 'route_not_found' }, 404)
    }) as typeof fetch,
  }
  const service = createGymService(repository, () => server.now)
  return server
}
