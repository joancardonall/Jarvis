import { useLiveQuery } from 'dexie-react-hooks'
import { useMemo, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Sparkline } from '../components/charts'
import { GearIcon } from '../components/icons'
import { Card, Page, SectionTitle } from '../components/ui'
import { gymStats, liftTrend } from '../calc'
import { GYM_ASSUMED_RPE, weekStreak, weeklyLoad } from '../dashboard/activity'
import { LoadChart, MonthCalendar } from '../dashboard/charts'
import { db } from '../db/db'
import { META_PINNED_LIFTS } from '../db/schema'
import { useGymData } from '../gym/useGymData'
import { formatDayHeader } from '../lib/time'

export function Home() {
  const gym = useGymData()
  const meta = useLiveQuery(async () => {
    const value = (await db.meta.get(META_PINNED_LIFTS))?.value
    const pinned = Array.isArray(value) ? value.filter((x): x is string => typeof x === 'string') : []
    return { pinned, now: Date.now() }
  })

  const view = useMemo(() => {
    if (!gym || !meta) return null
    const { pinned, now } = meta
    const load = weeklyLoad(gym.workouts, now, 8)
    return {
      now,
      load,
      thisWeek: load[load.length - 1],
      streak: weekStreak(gym.workouts, now),
      // Pinned lifts if any; otherwise the most-trained loaded lifts of the last 12 weeks.
      lifts: pinned.length
        ? pinned.flatMap((id) => {
            const ex = gym.exercises.get(id)
            return ex ? [liftTrend(ex, gym.workouts, gym.sets, now - 84 * 86_400_000, now)] : []
          })
        : gymStats('12W', gym.workouts, gym.sets, gym.exercises, gym.prs, now).lifts.slice(0, 3),
      pinnedMode: pinned.length > 0,
    }
  }, [gym, meta])

  return (
    <Page
      eyebrow={formatDayHeader()}
      title="This week"
      action={
        <Link to="/account" aria-label="Account and sync" className="flex h-10 w-10 items-center justify-center rounded-xl border border-line text-muted">
          <GearIcon size={20} />
        </Link>
      }
    >
      <div className="grid grid-cols-3 gap-2">
        <Tile value={view ? view.thisWeek.sessions : '–'} label={view?.thisWeek.sessions === 1 ? 'workout' : 'workouts'} />
        <Tile value={view ? compactLoad(view.thisWeek.load) : '–'} label="load (min × RPE)" />
        <Tile value={view?.streak ?? '–'} label={view?.streak === 1 ? 'week streak' : 'weeks streak'} />
      </div>

      {view && gym && (
        <>
          <Card>
            <SectionTitle>Consistency</SectionTitle>
            <MonthCalendar workouts={gym.workouts} now={view.now} />
          </Card>

          <Card>
            <SectionTitle>Training load</SectionTitle>
            <LoadChart weeks={view.load} />
            <p className="mt-2 text-[10px] text-dim">Minutes × RPE. Workouts count at RPE {GYM_ASSUMED_RPE}.</p>
          </Card>

          {view.lifts.length > 0 && (
            <Link to="/gym" className="block">
              <Card>
                <SectionTitle aside="e1RM · 12 weeks">Strength</SectionTitle>
                {!view.pinnedMode && <p className="-mt-2 mb-3 text-[11px] text-dim">Most trained lifts. Pin your key lifts from any exercise page.</p>}
                <ul className="flex flex-col gap-3">
                  {view.lifts.map((l) => (
                    <li key={l.exercise.id} className="grid grid-cols-[minmax(0,1fr)_64px_60px] items-center gap-2.5">
                      <span className="truncate text-sm font-semibold">{l.exercise.name}</span>
                      <Sparkline values={l.points} />
                      <span className="text-right">
                        <span className="text-[17px] font-bold">{l.best ? Math.round(l.best) : '–'}</span>
                        <span className={`block text-[11px] ${l.delta > 0.5 ? 'text-[#4ade80]' : l.delta < -0.5 ? 'text-danger' : 'text-faint'}`}>
                          {l.delta > 0.5 ? '+' : ''}
                          {Math.abs(l.delta) < 0.5 ? '±0' : Math.round(l.delta)} kg
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
            </Link>
          )}
        </>
      )}
    </Page>
  )
}

const compactLoad = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

function Tile({ value, label }: { value: ReactNode; label: string }) {
  return (
    <div className="rounded-2xl bg-surface p-3">
      <div className="text-[26px] font-bold leading-tight">{value}</div>
      <div className="mt-0.5 truncate text-[11px] text-faint">{label}</div>
    </div>
  )
}
