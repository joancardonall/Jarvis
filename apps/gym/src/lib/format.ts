import type { SetKind } from '../db/schema'

// Set descriptions, labels, kg, tonnage and durations are formatted by the shared module (src/gym-calc.js, through
// src/calc), so the app and the coach tools print a set the same way. Only app-only formats live here.
export { describeSet, fmtDuration, fmtKg, fmtTonnage, setLabels } from '../calc'

export const SET_KIND_OPTIONS: [SetKind, string, string][] = [
  ['normal', 'Normal set', ''],
  ['warmup', 'Warm-up', 'W'],
  ['drop', 'Drop set', 'D'],
  ['failure', 'Failure', 'F'],
]

/** Live stopwatch: "4:07" or "1:04:07". */
export function fmtClock(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

export function fmtRest(seconds: number): string {
  const m = Math.floor(seconds / 60)
  return `${m}:${String(seconds % 60).padStart(2, '0')}`
}
