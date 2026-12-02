import { useLiveQuery } from 'dexie-react-hooks'
import { Link } from 'react-router-dom'
import { TrophyIcon } from '../components/PRBadge'
import { EmptyState, Page } from '../components/ui'
import { db } from '../db/db'
import { bestSet, summarize, type WorkoutSummary } from '../gym/summaries'
import { finishedOnly, useGymData } from '../gym/useGymData'
import { describeSet, fmtDuration, fmtTonnage } from '../lib/format'
import type { WorkoutSet } from '../db/schema'

export function History() {
  const entries = useLiveQuery(async (): Promise<WorkoutSummary[]> => {
    const [allWorkouts, allSets, exercises] = await Promise.all([db.workouts.toArray(), db.sets.toArray(), db.exercises.toArray()])
    const { workouts, sets } = finishedOnly(allWorkouts, allSets)
    const exMap = new Map(exercises.map((e) => [e.id, e]))
    const byWorkout = new Map<string, WorkoutSet[]>()
    for (const s of sets) byWorkout.set(s.workoutId, [...(byWorkout.get(s.workoutId) ?? []), s])
    return workouts.map((w) => summarize(w, byWorkout.get(w.id) ?? [], exMap)).sort((a, b) => b.workout.startedAt - a.workout.startedAt)
  })

  const gym = useGymData()
  const months = new Map<string, WorkoutSummary[]>()
  for (const e of entries ?? []) {
    const m = new Date(e.workout.startedAt).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
    months.set(m, [...(months.get(m) ?? []), e])
  }

  return (
    <Page title="History">
      {entries && entries.length === 0 && (
        <EmptyState title="No workouts yet" body="Finished workouts show up here, together with the ones already on Jarvis once you sign in." />
      )}
      {[...months.entries()].map(([month, list]) => (
        <section key={month} className="flex flex-col gap-3">
          <h2 className="pt-2 text-[13px] font-semibold uppercase tracking-wider text-faint">
            {month} <span className="text-dim">· {list.length}</span>
          </h2>
          {list.map((s) => (
            <WorkoutCard key={s.workout.id} s={s} prs={gym?.prCountByWorkout.get(s.workout.id) ?? 0} />
          ))}
        </section>
      ))}
    </Page>
  )
}

function WorkoutCard({ s, prs }: { s: WorkoutSummary; prs: number }) {
  const d = new Date(s.workout.startedAt)
  return (
    <Link to={`/history/${s.workout.id}`} className="flex flex-col gap-2 rounded-[18px] border border-line p-4 active:bg-surface">
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-[17px] font-bold">{s.workout.name}</span>
        <span className="shrink-0 text-xs text-faint">
          {d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })}
        </span>
      </div>
      <div className="flex gap-4 text-[13px] text-muted">
        <span>{fmtDuration(s.durationMs)}</span>
        <span>{fmtTonnage(s.volume)}</span>
        <span>{s.blocks.length} exercises</span>
        {prs > 0 && (
          <span className="flex items-center gap-1 font-semibold text-[#4ade80]">
            <TrophyIcon size={12} />
            {prs} PR{prs > 1 ? 's' : ''}
          </span>
        )}
      </div>
      <div className="mt-1 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 text-[13px]">
        <span className="font-semibold text-faint">Exercise</span>
        <span className="font-semibold text-faint">Best set</span>
        {s.blocks.slice(0, 6).map((b, i) => {
          const best = bestSet(b)
          return (
            <div key={i} className="contents">
              <span className="truncate text-muted">
                {b.sets.length} × {b.exercise.name}
              </span>
              <span className="text-right text-muted">{best ? describeSet(best, b.exercise.kind) : ''}</span>
            </div>
          )
        })}
        {s.blocks.length > 6 && <span className="text-faint">+{s.blocks.length - 6} more</span>}
      </div>
    </Link>
  )
}
