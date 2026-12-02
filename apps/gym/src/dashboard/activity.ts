// Home dashboard aggregations (calendar, weekly load, streak). Pure functions over finished workouts; weeks start
// on Monday, local time. Callers pass only finished workouts (see finishedOnly in src/gym/useGymData.ts).

import type { Workout } from '../db/schema'

const DAY = 86_400_000

/** Workouts have no session RPE, so their load assumes this one. */
export const GYM_ASSUMED_RPE = 7

/** Local midnight of the given day. */
export function dayStart(t: number): number {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

/** Monday 00:00 (local) of the week containing t. */
export function weekStart(t: number): number {
  const d = new Date(dayStart(t))
  const dow = (d.getDay() + 6) % 7
  d.setDate(d.getDate() - dow)
  return d.getTime()
}

const addDays = (t: number, n: number) => {
  const d = new Date(t)
  d.setDate(d.getDate() + n)
  return d.getTime()
}

type Finished = Pick<Workout, 'name' | 'startedAt' | 'endedAt'>

export interface DayCell {
  date: number
  /** Names of the workouts that day. */
  gym: string[]
  future: boolean
}

export interface MonthView {
  year: number
  /** 0–11 */
  month: number
  /** Rows of 7 (Monday first); null pads days outside the month. */
  weeks: (DayCell | null)[][]
  sessions: number
  activeDays: number
}

/** Calendar for one month, Monday-first, with each day's workouts. */
export function monthGrid(year: number, month: number, workouts: Finished[], now: number): MonthView {
  const first = new Date(year, month, 1).getTime()
  const daysInMonth = new Date(year, month + 1, 0).getDate()
  const lead = (new Date(first).getDay() + 6) % 7
  const cells: (DayCell | null)[] = Array.from({ length: lead }, () => null)
  const byDay = new Map<number, DayCell>()
  for (let d = 1; d <= daysInMonth; d++) {
    const date = new Date(year, month, d).getTime()
    const cell: DayCell = { date, gym: [], future: date > now }
    byDay.set(date, cell)
    cells.push(cell)
  }
  while (cells.length % 7) cells.push(null)

  let sessions = 0
  for (const w of workouts) {
    const c = w.endedAt ? byDay.get(dayStart(w.startedAt)) : undefined
    if (c) {
      c.gym.push(w.name)
      sessions++
    }
  }
  const weeks: (DayCell | null)[][] = []
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7))
  const activeDays = [...byDay.values()].filter((c) => c.gym.length).length
  return { year, month, weeks, sessions, activeDays }
}

/** First month (year, month) that has any training, for limiting how far back the calendar goes. */
export function firstActiveMonth(workouts: Finished[], now: number): { year: number; month: number } {
  const ts = workouts.filter((w) => w.endedAt).map((w) => w.startedAt)
  const d = new Date(ts.length ? Math.min(...ts) : now)
  return { year: d.getFullYear(), month: d.getMonth() }
}

export interface WeekLoad {
  start: number
  load: number
  sessions: number
}

/** Training load per week (minutes × assumed RPE), oldest first, ending with the current week. */
export function weeklyLoad(workouts: Finished[], now: number, weeks = 8): WeekLoad[] {
  const current = weekStart(now)
  const out: WeekLoad[] = Array.from({ length: weeks }, (_, i) => ({
    start: addDays(current, -7 * (weeks - 1 - i)),
    load: 0,
    sessions: 0,
  }))
  const idx = (t: number) => out.findIndex((w) => w.start === weekStart(t))
  for (const w of workouts) {
    if (!w.endedAt) continue
    const i = idx(w.startedAt)
    if (i < 0) continue
    out[i].load += Math.round((w.endedAt - w.startedAt) / 60000) * GYM_ASSUMED_RPE
    out[i].sessions++
  }
  return out
}

/** Consecutive weeks (including the current one if it already has a session) with at least one workout. */
export function weekStreak(workouts: Finished[], now: number): number {
  const active = new Set<number>()
  for (const w of workouts) if (w.endedAt) active.add(weekStart(w.startedAt))
  let week = weekStart(now)
  // The current week only breaks the streak once it's over.
  if (!active.has(week)) week = addDays(week, -7)
  let n = 0
  while (active.has(week)) {
    n++
    week = addDays(week, -7)
  }
  return n
}

export { DAY }
