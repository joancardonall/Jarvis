import { useLiveQuery } from 'dexie-react-hooks'
import { Link, NavLink, useLocation, useNavigate } from 'react-router-dom'
import { db } from '../db/db'
import { getActiveWorkoutId } from '../gym/workouts'
import { fmtClock } from '../lib/format'
import { useNow } from '../lib/hooks'
import { useSyncStatus } from '../sync/useSyncStatus'
import { CloudIcon, DumbbellIcon, HistoryIcon, HomeIcon, PlusIcon } from './icons'

const tabs = [
  { to: '/', label: 'Home', Icon: HomeIcon, end: true },
  { to: '/history', label: 'History', Icon: HistoryIcon },
  { to: '/train', label: 'Train', Icon: PlusIcon },
  { to: '/gym', label: 'Gym', Icon: DumbbellIcon },
]

export function TabBar() {
  const { pathname } = useLocation()
  if (pathname.startsWith('/workout')) return null
  return (
    <div className="pb-safe fixed inset-x-0 bottom-0 z-20 border-t border-[#16191c] bg-black/90 backdrop-blur-md">
      <SyncStrip />
      <ActiveWorkoutPill />
      <nav>
        <ul className="mx-auto grid max-w-lg grid-cols-4">
          {tabs.map(({ to, label, Icon, end }) => (
            <li key={to}>
              <NavLink
                to={to}
                end={end}
                className={({ isActive }) =>
                  `flex h-16 flex-col items-center justify-center gap-1 text-[10px] font-semibold transition-colors ${
                    isActive ? 'text-text' : 'text-[#5e656d]'
                  }`
                }
              >
                <Icon />
                {label}
              </NavLink>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  )
}

/**
 * Permanent warning while something recorded on this phone is not yet safe on Jarvis. iOS may clear the data of a
 * web app that is rarely opened, so the user must always be able to see it. Hidden when everything is uploaded.
 */
function SyncStrip() {
  const status = useSyncStatus()
  if (!status) return null
  const rejected = status.rejected.length
  const pending = status.pending
  if (!rejected && !pending) return null
  const text = rejected
    ? `${rejected} change${rejected > 1 ? 's' : ''} refused by Jarvis — tap to review`
    : !status.signedIn
      ? `${pending} change${pending > 1 ? 's' : ''} only on this phone — sign in to upload`
      : status.running
        ? `Uploading ${pending} change${pending > 1 ? 's' : ''}…`
        : `${pending} change${pending > 1 ? 's' : ''} not yet on Jarvis`
  return (
    <Link
      to="/account"
      className={`mx-auto flex h-10 w-full max-w-lg items-center gap-2 border-b border-[#16191c] px-5 text-[13px] font-semibold ${
        rejected ? 'text-danger' : 'text-[#f5b84d]'
      }`}
    >
      <CloudIcon size={18} />
      <span className="truncate">{text}</span>
    </Link>
  )
}

/** Shown above the tabs while a workout is running. */
function ActiveWorkoutPill() {
  const navigate = useNavigate()
  const active = useLiveQuery(async () => {
    const id = await getActiveWorkoutId()
    return id ? ((await db.workouts.get(id)) ?? null) : null
  })
  const now = useNow(1000, !!active)
  if (!active) return null
  return (
    <button
      onClick={() => navigate('/workout')}
      className="mx-auto flex h-12 w-full max-w-lg items-center justify-between border-b border-[#16191c] px-5"
    >
      <span className="flex items-center gap-2 font-bold">
        <span className="h-2 w-2 animate-pulse rounded-full bg-done" />
        {active.name}
      </span>
      <span className="text-sm text-muted tabular-nums">{fmtClock(now - active.startedAt)}</span>
    </button>
  )
}
