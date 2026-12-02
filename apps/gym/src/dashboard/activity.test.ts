import { describe, expect, it } from 'vitest'
import type { Workout } from '../db/schema'
import { GYM_ASSUMED_RPE, firstActiveMonth, monthGrid, weekStart, weekStreak, weeklyLoad } from './activity'

// Thursday 15 Oct 2026, 18:00 local (Monday is the 12th)
const NOW = new Date(2026, 9, 15, 18).getTime()
const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime()
const workout = (t: number, min = 60): Workout => ({
  id: String(t), name: 'ANT', startedAt: t, endedAt: t + min * 60000, source: 'app', status: 'done', updatedAt: t,
})

describe('dashboard activity', () => {
  it('starts weeks on Monday', () => {
    expect(new Date(weekStart(NOW)).getDate()).toBe(12)
  })

  it('lays out a month Monday-first with padding and counts', () => {
    // October 2026 starts on a Thursday and has 31 days.
    const m = monthGrid(2026, 9, [workout(at(2026, 10, 12)), workout(at(2026, 10, 12, 19)), workout(at(2026, 9, 30))], NOW)
    expect(m.weeks[0].slice(0, 3)).toEqual([null, null, null])
    expect(new Date(m.weeks[0][3]!.date).getDate()).toBe(1)
    expect(m.weeks.every((w) => w.length === 7)).toBe(true)
    expect(m.weeks.flat().filter(Boolean)).toHaveLength(31)
    expect(m).toMatchObject({ sessions: 2, activeDays: 1 })
    const oct12 = m.weeks.flat().find((c) => c && new Date(c.date).getDate() === 12)!
    expect(oct12.gym).toEqual(['ANT', 'ANT'])
    expect(m.weeks.flat().find((c) => c && new Date(c.date).getDate() === 20)!.future).toBe(true)
  })

  it('finds the first month with training', () => {
    expect(firstActiveMonth([workout(at(2026, 3, 2)), workout(at(2026, 9, 1))], NOW)).toEqual({ year: 2026, month: 2 })
    expect(firstActiveMonth([], NOW)).toEqual({ year: 2026, month: 9 })
  })

  it('sums load per week', () => {
    const load = weeklyLoad([workout(at(2026, 10, 13), 60), workout(at(2026, 10, 7), 30)], NOW, 2)
    expect(load[1]).toMatchObject({ load: 60 * GYM_ASSUMED_RPE, sessions: 1 })
    expect(load[0]).toMatchObject({ load: 30 * GYM_ASSUMED_RPE, sessions: 1 })
  })

  it('counts the week streak without breaking on an empty current week', () => {
    const ws = [workout(at(2026, 10, 6)), workout(at(2026, 9, 29)), workout(at(2026, 9, 15))]
    expect(weekStreak(ws, NOW)).toBe(2)
    expect(weekStreak([...ws, workout(at(2026, 10, 14))], NOW)).toBe(3)
  })
})
