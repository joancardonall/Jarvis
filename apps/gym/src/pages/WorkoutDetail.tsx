import { useLiveQuery } from 'dexie-react-hooks'
import { useEffect, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { ExercisePicker } from '../components/ExercisePicker'
import { ChevronLeftIcon } from '../components/icons'
import { NumField } from '../components/NumField'
import { PRBadges, TrophyIcon } from '../components/PRBadge'
import { Sheet } from '../components/Sheet'
import { Page } from '../components/ui'
import { setE1rm } from '../calc'
import { db } from '../db/db'
import type { Exercise, WorkoutSet } from '../db/schema'
import { summarize, type ExerciseBlock } from '../gym/summaries'
import { useGymData } from '../gym/useGymData'
import {
  addExercise,
  addSet,
  discardWorkout,
  dropEmptySets,
  removeExercise,
  removeSet,
  saveWorkoutAsTemplate,
  updateSet,
  updateWorkoutInfo,
} from '../gym/workouts'
import { SET_KIND_OPTIONS, describeSet, fmtDuration, fmtTonnage, setLabels } from '../lib/format'
import { requestSync } from '../sync/engine'
import { outboxKey } from '../sync/outbox'
import { rejectionMessage } from '../sync/rejections'
import { MAX_NAME_LENGTH, MAX_NOTES_LENGTH } from '../sync/wire'

export function WorkoutDetail() {
  const { id } = useParams()
  const navigate = useNavigate()
  const [editing, setEditing] = useState(false)
  const s = useLiveQuery(async () => {
    const w = id ? await db.workouts.get(id) : undefined
    if (!w || w.status !== 'done') return null
    const sets = await db.sets.where('workoutId').equals(w.id).toArray()
    const exercises = new Map((await db.exercises.bulkGet([...new Set(sets.map((x) => x.exerciseId))])).filter(Boolean).map((e) => [e!.id, e!]))
    return summarize(w, sets, exercises)
  }, [id])
  const outbox = useLiveQuery(async () => (id ? ((await db.outbox.get(outboxKey('workout', id))) ?? null) : null), [id])

  const gym = useGymData()

  if (s === null) return <Page title="Not found">{null}</Page>
  if (!s) return null
  const w = s.workout
  const prCount = gym?.prCountByWorkout.get(w.id) ?? 0

  function finishEditing() {
    setEditing(false)
    // Rows added but never filled are dropped, like unticked sets when a workout is finished.
    void dropEmptySets(w.id).then(() => requestSync())
  }

  return (
    <Page
      title={w.name}
      eyebrow={new Date(w.startedAt).toLocaleString('en-GB', {
        hour: '2-digit',
        minute: '2-digit',
        weekday: 'long',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })}
      action={
        editing ? (
          <button onClick={finishEditing} className="mb-1 h-10 rounded-xl bg-accent px-5 font-bold text-white">
            Done
          </button>
        ) : (
          <Link to="/history" aria-label="Back" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-line text-muted">
            <ChevronLeftIcon size={20} />
          </Link>
        )
      }
    >
      {outbox && (
        <p className={`rounded-xl px-3.5 py-2.5 text-xs font-semibold ${outbox.state === 'rejected' ? 'bg-danger/10 text-danger' : 'bg-[#f5b84d]/10 text-[#f5b84d]'}`}>
          {outbox.state === 'rejected'
            ? `Not on Jarvis: ${rejectionMessage(outbox.reason)} It is kept on this phone.`
            : 'Not yet on Jarvis. It is kept on this phone and uploads when there is a connection.'}
        </p>
      )}

      {editing ? (
        <WorkoutEditor key={w.id} summary={s} />
      ) : (
        <>
          <div className="grid grid-cols-3 gap-2">
            <Tile value={fmtDuration(s.durationMs)} label="duration" />
            <Tile value={fmtTonnage(s.volume)} label="volume" />
            <Tile value={String(prCount)} label={prCount === 1 ? 'PR' : 'PRs'} highlight={prCount > 0} />
          </div>

          {w.notes && <p className="whitespace-pre-line rounded-2xl bg-surface p-4 text-sm text-muted">{w.notes}</p>}

          <div className="flex flex-col gap-5 rounded-[20px] bg-surface p-4">
            {s.blocks.map((block) => ({ ...block, sets: block.sets.filter((x) => x.done) })).filter((b) => b.sets.length).map((b, i) => {
              const labels = setLabels(b.sets)
              const showE1rm = b.exercise.kind === 'weight_reps'
              return (
                <section key={i}>
                  <div className="mb-1 flex items-baseline justify-between">
                    <Link to={`/gym/exercises/${b.exercise.id}`} className="text-[16px] font-bold">
                      {b.exercise.name}
                    </Link>
                    {showE1rm && <span className="text-[13px] font-bold">1RM</span>}
                  </div>
                  <ul className="flex flex-col gap-1">
                    {b.sets.map((set, j) => {
                      const est = setE1rm(set, b.exercise.kind)
                      return (
                        <li key={set.id} className="grid grid-cols-[28px_minmax(0,1fr)_auto] items-baseline text-[15px] text-muted">
                          <span className={labels[j].match(/\d/) ? '' : 'font-semibold text-faint'}>{labels[j]}</span>
                          <span>
                            {describeSet(set, b.exercise.kind)}
                            {gym?.prBySet.get(set.id) && <PRBadges kinds={gym.prBySet.get(set.id)!.kinds} />}
                            {set.notes && <span className="block text-xs text-faint">{set.notes}</span>}
                          </span>
                          <span>{est ? Math.round(est) : ''}</span>
                        </li>
                      )
                    })}
                  </ul>
                </section>
              )
            })}
          </div>

          <button onClick={() => setEditing(true)} className="h-11 rounded-xl bg-raised text-sm font-semibold">
            Edit workout
          </button>
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={async () => {
                const tid = await saveWorkoutAsTemplate(w.id)
                navigate(`/template/${tid}`)
              }}
              className="h-11 rounded-xl bg-raised text-sm font-semibold"
            >
              Save as template
            </button>
            <button
              onClick={async () => {
                if (!window.confirm('Delete this workout? It disappears from the app and from Jarvis’ statistics.')) return
                await discardWorkout(w.id)
                void requestSync()
                navigate('/history', { replace: true })
              }}
              className="h-11 rounded-xl bg-danger/10 text-sm font-semibold text-danger"
            >
              Delete
            </button>
          </div>
        </>
      )}
    </Page>
  )
}

/** Edits a finished workout in place. Every change is saved immediately and queued for upload. */
function WorkoutEditor({ summary }: { summary: ReturnType<typeof summarize> }) {
  const w = summary.workout
  const [name, setName] = useState(w.name)
  const [notes, setNotes] = useState(w.notes ?? '')
  const [picker, setPicker] = useState(false)
  const [kindSheet, setKindSheet] = useState<WorkoutSet | null>(null)
  // Leaving the editor any other way (back, another tab) also drops the rows that were never filled.
  useEffect(() => () => void dropEmptySets(w.id), [w.id])
  const field = 'flex h-9 items-center justify-center rounded-[10px] bg-raised text-[16px] font-semibold'

  return (
    <>
      <input
        value={name}
        maxLength={MAX_NAME_LENGTH}
        aria-label="Workout name"
        onChange={(e) => setName(e.target.value)}
        onBlur={() => name.trim() && name !== w.name && void updateWorkoutInfo(w.id, { name: name.trim() })}
        className="h-12 rounded-xl bg-raised px-4 text-lg font-bold text-text outline-none focus:outline-2 focus:outline-accent"
      />
      <textarea
        value={notes}
        maxLength={MAX_NOTES_LENGTH}
        aria-label="Notes"
        placeholder="Notes"
        rows={2}
        onChange={(e) => setNotes(e.target.value)}
        onBlur={() => notes !== (w.notes ?? '') && void updateWorkoutInfo(w.id, { notes: notes.trim() || undefined })}
        className="rounded-xl bg-raised px-4 py-3 text-[15px] text-text placeholder:text-faint outline-none focus:outline-2 focus:outline-accent"
      />

      {summary.blocks.map((b) => (
        <EditBlock key={b.sets[0].exerciseOrder} block={b} field={field} onKind={setKindSheet} />
      ))}

      <button onClick={() => setPicker(true)} className="h-12 rounded-2xl bg-accent/15 font-bold text-accent">
        Add exercise
      </button>
      <ExercisePicker open={picker} onClose={() => setPicker(false)} onPick={(id) => addExercise(w.id, id)} />

      <Sheet open={!!kindSheet} onClose={() => setKindSheet(null)} title="Set type">
        {kindSheet && (
          <div className="flex flex-col gap-2">
            {SET_KIND_OPTIONS.map(([k, label, tag]) => (
              <button
                key={k}
                onClick={async () => {
                  await updateSet(kindSheet.id, { kind: k })
                  setKindSheet(null)
                }}
                className={`flex h-12 items-center gap-3 rounded-xl px-4 text-left font-semibold ${
                  (kindSheet.kind ?? 'normal') === k ? 'bg-accent/15 text-accent' : 'bg-raised'
                }`}
              >
                <span className="w-5 text-center text-faint">{tag || '#'}</span>
                {label}
              </button>
            ))}
            <button
              onClick={async () => {
                await removeSet(kindSheet.id)
                setKindSheet(null)
              }}
              className="mt-2 h-12 rounded-xl bg-danger/10 font-semibold text-danger"
            >
              Delete set
            </button>
          </div>
        )}
      </Sheet>
    </>
  )
}

function EditBlock({ block, field, onKind }: { block: ExerciseBlock; field: string; onKind: (s: WorkoutSet) => void }) {
  const ex: Exercise = block.exercise
  const labels = setLabels(block.sets)
  const order = block.sets[0].exerciseOrder
  const workoutId = block.sets[0].workoutId
  const usesWeight = ex.kind === 'weight_reps' || ex.kind === 'bodyweight_plus'
  const repsKey = ex.kind === 'duration' ? 'seconds' : 'reps'
  return (
    <section className="rounded-[20px] bg-surface p-4">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 className="truncate text-[16px] font-bold text-accent">{ex.name}</h2>
        <button
          onClick={() => window.confirm(`Remove ${ex.name} from this workout?`) && void removeExercise(workoutId, order)}
          className="h-8 shrink-0 rounded-lg bg-danger/10 px-3 text-xs font-semibold text-danger"
        >
          Remove
        </button>
      </div>
      <div className="grid grid-cols-[40px_minmax(0,1fr)_minmax(0,1fr)] gap-2 pb-1 text-center text-[12px] font-semibold uppercase tracking-wider text-faint">
        <span>Set</span>
        <span>{usesWeight ? (ex.kind === 'bodyweight_plus' ? '+kg' : 'kg') : ''}</span>
        <span>{repsKey === 'seconds' ? 'Sec' : 'Reps'}</span>
      </div>
      <ul className="flex flex-col gap-1.5">
        {block.sets.map((s, i) => (
          <li key={s.id} className="grid grid-cols-[40px_minmax(0,1fr)_minmax(0,1fr)] items-center gap-2">
            <button onClick={() => onKind(s)} aria-label={`Set ${labels[i]} type`} className={field}>
              {labels[i]}
            </button>
            {usesWeight ? (
              <NumField className={field} value={s.weight} decimal label="Weight" onCommit={(v) => updateSet(s.id, { weight: v })} />
            ) : (
              <span />
            )}
            <NumField
              className={field}
              value={s[repsKey]}
              label={repsKey === 'seconds' ? 'Seconds' : 'Reps'}
              onCommit={(v) => updateSet(s.id, { [repsKey]: v })}
            />
          </li>
        ))}
      </ul>
      <button onClick={() => addSet(workoutId, order, ex.id)} className="mt-2 h-9 w-full rounded-[10px] bg-[#15181b] text-sm font-semibold text-[#c9cdd2]">
        + Add set
      </button>
    </section>
  )
}

function Tile({ value, label, highlight = false }: { value: string; label: string; highlight?: boolean }) {
  return (
    <div className="rounded-2xl bg-surface p-3">
      <div className={`flex items-center gap-1.5 text-[20px] font-bold ${highlight ? 'text-[#4ade80]' : ''}`}>
        {highlight && <TrophyIcon size={16} />}
        {value}
      </div>
      <div className="text-[11px] text-faint">{label}</div>
    </div>
  )
}
