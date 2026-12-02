// Home calendar (month grid, Monday-first, device local time). Pure functions over finished workouts; callers pass
// only finished workouts (see finishedOnly in src/gym/useGymData.ts). Weekly load and streak are training numbers
// and come from the shared module (src/calc, Monday-based weeks in Europe/Madrid).

import type { Workout } from '../db/schema'

/** Local midnight of the given day. */
export function dayStart(t: number): number {
  const d = new Date(t)
  d.setHours(0, 0, 0, 0)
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
