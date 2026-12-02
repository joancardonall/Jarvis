// The phone's clock is not trustworthy: it can be wrong, or be corrected backwards or forwards while the app is in
// use. Two small rules keep every version the app produces acceptable to Jarvis (src/gym.js):
//
// - `nextUpdatedAt`: a new version is always newer than the previous one, even if the clock went backwards. The
//   server keeps the version with the newest `updated_at`, so an edit stamped "earlier" would be thrown away.
// - `clampInstant`: an instant the server refuses as out of range (years outside 1990–2100) is moved to the nearest
//   accepted value when it is sent, instead of producing an item the server would refuse for ever.

/** First and last instants the server accepts (src/gym.js: UTC years 1990 to 2100, millisecond precision). */
export const MIN_WIRE_INSTANT = Date.UTC(1990, 0, 1)
export const MAX_WIRE_INSTANT = Date.UTC(2100, 11, 31, 23, 59, 59, 999)

/** The server refuses an `updated_at` more than this far ahead of its own clock (`future_updated_at`). */
export const MAX_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000

/** Timestamp for a new local version: now, but never at or before the previous version. */
export function nextUpdatedAt(previous: number | undefined, now = Date.now()): number {
  return previous === undefined || !Number.isFinite(previous) ? now : Math.max(now, previous + 1)
}

/** Moves an instant into the range the server accepts and drops sub-millisecond fractions. */
export function clampInstant(ms: number): number {
  return Math.min(MAX_WIRE_INSTANT, Math.max(MIN_WIRE_INSTANT, Math.floor(ms)))
}
