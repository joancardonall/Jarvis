// In-memory stand-in for the Jarvis endpoints the app calls, written from the contract in docs/GYM_APP.md.
// Test-only (excluded from the app build). Synthetic data only.

import type { WireExercise, WireTemplate, WireWorkout } from '../sync/wire'

type Stored<T> = { item: T; seq: number }
type Handler = (req: { method: string; url: URL; headers: Headers; body: string }) => Response | Promise<Response>

export interface FakeServer {
  fetch: typeof fetch
  exercises: Map<string, Stored<WireExercise>>
  templates: Map<string, Stored<WireTemplate>>
  workouts: Map<string, Stored<WireWorkout>>
  requests: { method: string; path: string; body: string; auth: string | null }[]
  /** Valid access tokens. */
  accessTokens: Set<string>
  /** Return this response (or throw a network error with 'network') for the next calls matching the path. */
  failNext: (path: string, outcome: number | 'network', times?: number) => void
  /** Overrides a route completely. */
  override: (method: string, path: string, handler: Handler) => void
  /** Adds a record as if another device had uploaded it. */
  seed: (type: 'exercise' | 'template' | 'workout', item: WireExercise | WireTemplate | WireWorkout) => void
  pageLimit: number
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

export function createFakeServer(): FakeServer {
  let seq = 0
  const exercises = new Map<string, Stored<WireExercise>>()
  const templates = new Map<string, Stored<WireTemplate>>()
  const workouts = new Map<string, Stored<WireWorkout>>()
  const requests: FakeServer['requests'] = []
  const accessTokens = new Set<string>(['access-token-1'])
  const failures: { path: string; outcome: number | 'network'; times: number }[] = []
  const overrides = new Map<string, Handler>()

  function upsert<T extends { id: string; updated_at: string }>(map: Map<string, Stored<T>>, item: T): 'accepted' | 'stale' {
    const current = map.get(item.id)
    if (current && Date.parse(item.updated_at) <= Date.parse(current.item.updated_at)) return 'stale'
    map.set(item.id, { item, seq: ++seq })
    return 'accepted'
  }

  function sync(body: string): Response {
    let parsed: { exercises?: WireExercise[]; templates?: WireTemplate[]; workouts?: WireWorkout[] }
    try {
      parsed = JSON.parse(body)
    } catch {
      return json({ error: 'invalid_gym_sync' }, 422)
    }
    if (new TextEncoder().encode(body).length > 256 * 1024) return json({ error: 'payload_too_large' }, 413)
    if ((parsed.exercises?.length ?? 0) > 200 || (parsed.templates?.length ?? 0) > 100 || (parsed.workouts?.length ?? 0) > 25) {
      return json({ error: 'invalid_gym_sync' }, 422)
    }
    const accepted = { exercises: [] as string[], templates: [] as string[], workouts: [] as string[] }
    const stale = { exercises: [] as string[], templates: [] as string[], workouts: [] as string[] }
    const rejected: { type: string; id: string; reason: string }[] = []
    for (const e of parsed.exercises ?? []) {
      if (e.name === 'REJECT ME') {
        rejected.push({ type: 'exercise', id: e.id, reason: 'invalid_exercise' })
        continue
      }
      ;(upsert(exercises, e) === 'accepted' ? accepted : stale).exercises.push(e.id)
    }
    for (const t of parsed.templates ?? []) {
      if (t.exercises.some((x) => !exercises.has(x.exercise_id))) {
        rejected.push({ type: 'template', id: t.id, reason: 'unknown_exercise' })
        continue
      }
      ;(upsert(templates, t) === 'accepted' ? accepted : stale).templates.push(t.id)
    }
    for (const w of parsed.workouts ?? []) {
      if (w.sets.length > 300) {
        rejected.push({ type: 'workout', id: w.id, reason: 'too_many_sets' })
        continue
      }
      if (w.sets.some((s) => !exercises.has(s.exercise_id))) {
        rejected.push({ type: 'workout', id: w.id, reason: 'unknown_exercise' })
        continue
      }
      ;(upsert(workouts, w) === 'accepted' ? accepted : stale).workouts.push(w.id)
    }
    return json({ accepted, stale, rejected, server_time: new Date().toISOString() })
  }

  const server: FakeServer = {
    exercises,
    templates,
    workouts,
    requests,
    accessTokens,
    pageLimit: 200,
    failNext(path, outcome, times = 1) {
      failures.push({ path, outcome, times })
    },
    override(method, path, handler) {
      overrides.set(`${method} ${path}`, handler)
    },
    seed(type, item) {
      if (type === 'exercise') upsert(exercises, item as WireExercise)
      else if (type === 'template') upsert(templates, item as WireTemplate)
      else upsert(workouts, item as WireWorkout)
    },
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), 'https://jarvis.example')
      const method = (init?.method ?? 'GET').toUpperCase()
      const headers = new Headers(init?.headers)
      const body = init?.body === undefined || init.body === null ? '' : String(init.body)
      requests.push({ method, path: url.pathname, body, auth: headers.get('Authorization') })

      const failure = failures.find((f) => f.path === url.pathname && f.times > 0)
      if (failure) {
        failure.times--
        if (failure.outcome === 'network') throw new TypeError('Failed to fetch')
        return json({ error: 'injected' }, failure.outcome)
      }
      const custom = overrides.get(`${method} ${url.pathname}`)
      if (custom) return custom({ method, url, headers, body })

      if (url.pathname.startsWith('/api/v1/gym/')) {
        const token = headers.get('Authorization')?.replace(/^Bearer /, '')
        if (!token || !accessTokens.has(token)) return json({ error: 'unauthorized' }, 401)
      }
      if (method === 'POST' && url.pathname === '/api/v1/gym/sync') return sync(body)
      if (method === 'GET' && url.pathname === '/api/v1/gym/changes') {
        const cursorText = url.searchParams.get('cursor')
        if (cursorText !== null && !/^c\d+$/.test(cursorText)) return json({ error: 'invalid_cursor' }, 422)
        const after = cursorText === null ? 0 : Number(cursorText.slice(1))
        const limit = Math.min(Number(url.searchParams.get('limit') ?? 100), server.pageLimit)
        const all = [
          ...[...exercises.values()].map((s) => ({ type: 'exercises' as const, ...s })),
          ...[...templates.values()].map((s) => ({ type: 'templates' as const, ...s })),
          ...[...workouts.values()].map((s) => ({ type: 'workouts' as const, ...s })),
        ]
          .filter((s) => s.seq > after)
          .sort((a, b) => a.seq - b.seq)
        const page = all.slice(0, limit)
        const last = page.at(-1)?.seq ?? after
        return json({
          exercises: page.filter((p) => p.type === 'exercises').map((p) => p.item),
          templates: page.filter((p) => p.type === 'templates').map((p) => p.item),
          workouts: page.filter((p) => p.type === 'workouts').map((p) => p.item),
          next_cursor: `c${last}`,
          has_more: all.length > page.length,
          server_time: new Date().toISOString(),
        })
      }
      return json({ error: 'route_not_found' }, 404)
    }) as typeof fetch,
  }
  return server
}
