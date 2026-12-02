const DAY = 24 * 60 * 60 * 1000

function daysAgo(ts: number, now = Date.now()): number {
  return Math.floor((now - ts) / DAY)
}

export function relativeDays(ts: number, now = Date.now()): string {
  const d = daysAgo(ts, now)
  if (d <= 0) return 'today'
  if (d === 1) return 'yesterday'
  return `${d} days ago`
}

export function formatDayHeader(date = new Date()): string {
  return date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
}
