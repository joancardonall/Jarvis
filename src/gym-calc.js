// Gym calculations: estimated 1RM, personal records, sets per muscle, volume, progress pace,
// weekly load and streak.
//
// Port of the gym part of the upstream "super-tracker" app (`lib/gym.ts`, `gym/stats.ts`,
// `gym/summaries.ts`, `dashboard/activity.ts`), used with the author's permission. The
// algorithms and numbers are the same; what changed is the INPUT: it is the wire shape of
// docs/GYM_APP.md (snake_case fields, ISO-8601 UTC timestamps, weights in kg, sets nested
// inside each workout) and OUTPUTS are snake_case too, with timestamps as ISO strings.
//
// Pure functions, no dependencies, no I/O. They run in Node and in Cloudflare Workers (the
// only platform feature used is `Intl.DateTimeFormat`).
//
// Rules shared by every function that reads workouts:
//   * A workout counts only if it is NOT `status: 'discarded'` and has both `started_at` and
//     `ended_at` (an unfinished workout is ignored, as upstream does).
//   * A set counts only if it is done (`completed_at` is set) and is not discarded.
//   * Warm-up sets never count for records, volume, sets per muscle or trends.
//
// Weeks start on MONDAY in the `Europe/Madrid` time zone (see TIME_ZONE). Upstream used the
// device's local zone; a fixed zone makes the server and the app agree.

import { HELPER_SET, TRACKED_MUSCLES, helperMuscles } from './gym-catalog.js';

/** @typedef {import('./gym-catalog.js').Exercise} Exercise */
/** @typedef {import('./gym-catalog.js').ExerciseKind} ExerciseKind */
/** @typedef {import('./gym-catalog.js').MuscleGroup} MuscleGroup */

/**
 * A set as it travels in the API. Only the fields the calculations read are listed.
 * @typedef {Object} WorkoutSet
 * @property {string} [id]
 * @property {string} exercise_id
 * @property {number} [exercise_order] Position of the exercise inside the workout.
 * @property {number} [set_number]
 * @property {'normal'|'warmup'|'drop'|'failure'} [kind] Missing means `normal`.
 * @property {number|null} [weight_kg] For `bodyweight_plus` this is the ADDED weight.
 * @property {number|null} [reps]
 * @property {number|null} [seconds]
 * @property {number|null} [rpe]
 * @property {string|null} [completed_at] ISO-8601; `null` means the set was not done.
 * @property {string} [status] `'discarded'` sets are ignored if present.
 */

/**
 * A workout with its sets nested, as returned by the API.
 * @typedef {Object} Workout
 * @property {string} id
 * @property {string} [name]
 * @property {string} started_at ISO-8601 UTC.
 * @property {string|null} [ended_at] ISO-8601 UTC.
 * @property {'done'|'discarded'} [status]
 * @property {WorkoutSet[]} [sets]
 */

/** Anything that can be turned into an instant: ISO string, epoch milliseconds or Date. */
/** @typedef {string|number|Date} Instant */

/**
 * Exercises as an array of wire objects or as a Map keyed by id.
 * @typedef {Exercise[]|Map<string, Exercise>} ExerciseCollection
 */

/** @typedef {'weight'|'e1rm'|'volume'|'reps'|'duration'} PRKind */

/**
 * A set that beat the previous best of its exercise in one or more metrics.
 * @typedef {Object} PersonalRecord
 * @property {string} set_id
 * @property {string} workout_id
 * @property {string} exercise_id
 * @property {string} at ISO instant when the workout started.
 * @property {PRKind[]} kinds
 */

/**
 * Best numbers of one exercise in one workout.
 * @typedef {Object} SessionPoint
 * @property {string} started_at ISO instant of the workout start.
 * @property {string} workout_id
 * @property {number} [e1rm] Best estimated 1RM of the session.
 * @property {number} [weight_kg] Heaviest weight of the session.
 * @property {number} volume Sum of kg x reps.
 * @property {number} [reps] Most reps in one set.
 */

/**
 * @typedef {Object} LiftSummary
 * @property {Exercise} exercise
 * @property {number} best Best estimated 1RM (0 when none).
 * @property {WorkoutSet} [best_set] The set that gave `best`.
 * @property {number} delta Last session e1RM minus first (0 with fewer than two points).
 * @property {number[]} points Best e1RM per session, oldest first.
 * @property {number} sessions Distinct workouts with this exercise.
 */

/**
 * @typedef {Object} ExerciseProgress
 * @property {Exercise} exercise
 * @property {number} rate_per_month e1RM change in % per 30 days (regression, shrunk).
 * @property {number} sessions
 * @property {string} from ISO instant of the first session used.
 * @property {string} to ISO instant of the last session used.
 */

/**
 * @typedef {Object} MuscleProgress
 * @property {MuscleGroup} group
 * @property {number} rate_per_month Session-weighted mean of its exercises' rates.
 * @property {number} exercises
 */

/**
 * @typedef {Object} GymStats
 * @property {number} workouts Finished workouts in the range.
 * @property {number} volume Total kg x reps of working sets.
 * @property {number} avg_duration_ms
 * @property {number} prs Personal records earned by workouts in the range.
 * @property {LiftSummary[]} lifts Up to 4 loaded lifts trained in 2+ sessions, most trained first.
 * @property {{ group: MuscleGroup, sets_per_week: number }[]} muscles Every tracked muscle, busiest first.
 * @property {{ exercise: Exercise, sessions: number }[]} most_trained Top 5.
 * @property {number} weeks Length of the range in weeks (at least 1).
 * @property {number} sets_per_week Working sets per week.
 * @property {{ exercises: ExerciseProgress[], muscles: MuscleProgress[] }} progress
 */

/** @typedef {'4W'|'12W'|'1Y'|'ALL'} RangeKey */

/**
 * @typedef {Object} WeekLoad
 * @property {string} week Monday of the week as `YYYY-MM-DD` (Madrid date).
 * @property {string} start ISO instant of that Monday at 00:00 Madrid time.
 * @property {number} load Minutes x assumed RPE of the finished workouts.
 * @property {number} sessions
 */

// ---------------------------------------------------------------------------------------------
// Time: weeks start on Monday in Europe/Madrid
// ---------------------------------------------------------------------------------------------

/** Time zone used to decide which day and week a workout belongs to. */
export const TIME_ZONE = 'Europe/Madrid';

/** Milliseconds in one day (a "day" here is exactly 24 h; calendar maths uses date keys). */
export const DAY_MS = 86_400_000;

const zoneFormat = new Intl.DateTimeFormat('en-CA', {
  timeZone: TIME_ZONE,
  hourCycle: 'h23', // avoids the "24:00" some engines print with hour12:false
  year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit',
});

/**
 * Converts an ISO string, epoch milliseconds or Date to epoch milliseconds.
 * @param {Instant|null|undefined} value
 * @returns {number} `NaN` when the value is missing or not a valid date.
 */
export function toMillis(value) {
  if (value === null || value === undefined) return NaN;
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  return Date.parse(value);
}

/**
 * Madrid wall-clock fields of an instant.
 * @param {number} ms
 * @returns {{ year: number, month: number, day: number, hour: number, minute: number, second: number }}
 */
function zonedParts(ms) {
  /** @type {Record<string, number>} */
  const parts = {};
  for (const { type, value } of zoneFormat.formatToParts(ms)) parts[type] = Number(value);
  return /** @type {any} */ (parts);
}

/** Offset of Madrid from UTC at an instant, in ms (+1 h in winter, +2 h in summer). */
function zoneOffsetMs(ms) {
  const p = zonedParts(ms);
  const wallAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wallAsUtc - Math.floor(ms / 1000) * 1000;
}

const pad = (n) => String(n).padStart(2, '0');

/**
 * Madrid calendar day of an instant.
 * @param {Instant} value
 * @returns {string} `YYYY-MM-DD`
 */
export function dayKey(value) {
  const p = zonedParts(toMillis(value));
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/**
 * Adds days to a `YYYY-MM-DD` key. Pure calendar arithmetic, so daylight-saving days
 * (23 h or 25 h long) cannot shift the result.
 * @param {string} key
 * @param {number} days
 * @returns {string}
 */
export function addDaysToKey(key, days) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * Monday (Madrid date) of the week containing an instant.
 * @param {Instant} value
 * @returns {string} `YYYY-MM-DD`
 */
export function weekKey(value) {
  const key = dayKey(value);
  const [y, m, d] = key.split('-').map(Number);
  const dow = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; // Monday = 0
  return addDaysToKey(key, -dow);
}

/**
 * The instant at which a Madrid calendar day starts (00:00 local time).
 * @param {string} key `YYYY-MM-DD`
 * @returns {number} Epoch milliseconds.
 */
export function startOfDayMs(key) {
  const [y, m, d] = key.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  const first = guess - zoneOffsetMs(guess);
  // The offset may differ at `first` when a clock change falls in between; look once more.
  const second = guess - zoneOffsetMs(first);
  return second;
}

/**
 * Monday 00:00 (Madrid) of the week containing an instant.
 * @param {Instant} value
 * @returns {number} Epoch milliseconds.
 */
export function weekStart(value) {
  return startOfDayMs(weekKey(value));
}

// ---------------------------------------------------------------------------------------------
// Estimated one-rep max and set helpers
// ---------------------------------------------------------------------------------------------

/** Above this many reps the estimate is unreliable (45 kg x 30 would "estimate" 231 kg), so none is given. */
export const E1RM_MAX_REPS = 12;

/**
 * Estimated one-rep max, Brzycki formula: weight x 36 / (37 - reps).
 * Matches Strong's numbers (90 kg x 6 = 105, 80 kg x 10 = 107). Only for loaded sets of 1-12 reps.
 * @param {number|null|undefined} weightKg
 * @param {number|null|undefined} reps
 * @returns {number|undefined} `undefined` when it does not apply (no load, 0 reps, over 12 reps).
 */
export function e1rm(weightKg, reps) {
  if (!weightKg || !reps || reps < 1 || reps > E1RM_MAX_REPS) return undefined;
  if (reps === 1) return weightKg;
  return (weightKg * 36) / (37 - reps);
}

/**
 * e1RM of a set, or `undefined` when it does not apply (bodyweight-plus, warm-ups, no load).
 * @param {Pick<WorkoutSet, 'weight_kg'|'reps'|'kind'>} set
 * @param {ExerciseKind} exerciseKind
 * @returns {number|undefined}
 */
export function setE1rm(set, exerciseKind) {
  if (exerciseKind !== 'weight_reps' || set.kind === 'warmup') return undefined;
  return e1rm(set.weight_kg, set.reps);
}

/**
 * Formats kg without trailing zeros: 90 gives "90", 22.5 gives "22.5".
 * @param {number|null|undefined} kg
 * @returns {string} Empty string when missing or not a number.
 */
export function fmtKg(kg) {
  if (kg === undefined || kg === null || Number.isNaN(kg)) return '';
  return String(Math.round(kg * 100) / 100);
}

/**
 * "90 kg x 6", "+25 kg x 6", "12 reps", "45 s": the way Strong prints a set.
 * @param {Pick<WorkoutSet, 'weight_kg'|'reps'|'seconds'>} set
 * @param {ExerciseKind} exerciseKind
 * @returns {string}
 */
export function describeSet(set, exerciseKind) {
  const reps = set.reps ?? 0;
  switch (exerciseKind) {
    case 'weight_reps':
      return `${fmtKg(set.weight_kg ?? 0)} kg × ${reps}`;
    case 'bodyweight_plus':
      return set.weight_kg ? `+${fmtKg(set.weight_kg)} kg × ${reps}` : `${reps} reps`;
    case 'reps_only':
      return `${reps} reps`;
    case 'duration':
      return `${set.seconds ?? 0} s`;
    default:
      return '';
  }
}

/**
 * Label of each set in a list: a number for normal sets, W / D / F otherwise.
 * Failure sets are numbered too (they are working sets) but print "F".
 * @param {Pick<WorkoutSet, 'kind'>[]} sets
 * @returns {string[]}
 */
export function setLabels(sets) {
  let n = 0;
  return sets.map((set) => {
    const kind = set.kind ?? 'normal';
    if (kind === 'warmup') return 'W';
    if (kind === 'drop') return 'D';
    n++;
    return kind === 'failure' ? 'F' : String(n);
  });
}

/**
 * Total lifted weight (kg x reps) of done non-warm-up sets.
 * @param {Pick<WorkoutSet, 'weight_kg'|'reps'|'kind'|'completed_at'>[]} sets
 * @returns {number}
 */
export function volume(sets) {
  return sets.reduce(
    (sum, set) => (isDone(set) && set.kind !== 'warmup' ? sum + setVolume(set) : sum),
    0,
  );
}

/**
 * Tonnage for display: "850 kg" or "12.3 t" from 10 000 kg.
 * @param {number} kg
 * @returns {string}
 */
export function fmtTonnage(kg) {
  return kg >= 10000 ? `${(kg / 1000).toFixed(1)} t` : `${Math.round(kg)} kg`;
}

/**
 * Duration for display: "1h 5m" or "42m".
 * @param {number} ms
 * @returns {string}
 */
export function fmtDuration(ms) {
  const totalMin = Math.max(0, Math.round(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}

/** @param {Pick<WorkoutSet, 'weight_kg'|'reps'>} set */
function setVolume(set) {
  return (set.weight_kg ?? 0) * (set.reps ?? 0);
}

/**
 * A set is "done" when it has a completion time and was not discarded.
 * @param {Pick<WorkoutSet, 'completed_at'> & { status?: string }} set
 */
export function isDone(set) {
  return Boolean(set) && set.completed_at !== null && set.completed_at !== undefined
    && set.status !== 'discarded';
}

/**
 * A workout counts when it was not discarded and has a valid start and end. Shared with the coach
 * (src/gym-coach.js) so both apply exactly the same rule.
 * @param {Workout|null|undefined} workout
 */
export function isFinished(workout) {
  return Boolean(workout) && workout.status !== 'discarded'
    && Number.isFinite(toMillis(workout.started_at)) && Number.isFinite(toMillis(workout.ended_at));
}

// ---------------------------------------------------------------------------------------------
// Preparing the input
// ---------------------------------------------------------------------------------------------

/**
 * A finished workout with parsed times and only its done sets.
 * @typedef {Object} FinishedWorkout
 * @property {Workout} workout
 * @property {number} startedAt Epoch ms.
 * @property {number} endedAt Epoch ms.
 * @property {WorkoutSet[]} sets Done sets (warm-ups included), in the order received.
 */

/**
 * Keeps finished, not-discarded workouts and their done sets. Every calculation starts here, so
 * the "what counts" rules live in one place.
 * @param {Workout[]|null|undefined} workouts
 * @returns {FinishedWorkout[]}
 */
function finishedWorkouts(workouts) {
  /** @type {FinishedWorkout[]} */
  const out = [];
  for (const workout of workouts ?? []) {
    if (!isFinished(workout)) continue;
    out.push({ workout, startedAt: toMillis(workout.started_at), endedAt: toMillis(workout.ended_at),
      sets: (workout.sets ?? []).filter(isDone) });
  }
  return out;
}

/** Done sets that are not warm-ups. @param {FinishedWorkout} finished */
const workingSets = (finished) => finished.sets.filter((set) => set.kind !== 'warmup');

/**
 * @param {ExerciseCollection|null|undefined} exercises
 * @returns {Map<string, Exercise>}
 */
function toExerciseMap(exercises) {
  if (exercises instanceof Map) return exercises;
  return new Map((exercises ?? []).map((exercise) => [exercise.id, exercise]));
}

const iso = (ms) => new Date(ms).toISOString();

// ---------------------------------------------------------------------------------------------
// Personal records
// ---------------------------------------------------------------------------------------------

/**
 * Metrics a set can set a record in, by exercise kind.
 * @param {WorkoutSet} set
 * @param {Exercise} exercise
 * @returns {Partial<Record<PRKind, number>>}
 */
function recordMetrics(set, exercise) {
  switch (exercise.kind) {
    case 'weight_reps':
      return { weight: set.weight_kg ?? 0, e1rm: setE1rm(set, exercise.kind) ?? 0, volume: setVolume(set) };
    case 'bodyweight_plus':
      return { weight: set.weight_kg ?? 0, reps: set.reps ?? 0 };
    case 'reps_only':
      return { reps: set.reps ?? 0 };
    case 'duration':
      return { duration: set.seconds ?? 0 };
    default:
      return {};
  }
}

const byPosition = (a, b) =>
  (a.exercise_order ?? 0) - (b.exercise_order ?? 0) || (a.set_number ?? 0) - (b.set_number ?? 0);

/**
 * Walks every finished workout in order and records which sets beat the exercise's previous best.
 * Only the first set reaching a new best within a workout gets the record. An exercise's first
 * session sets the baseline and earns no records (otherwise every new exercise would be all PRs).
 * @param {Workout[]} workouts
 * @param {ExerciseCollection} exercises
 * @returns {PersonalRecord[]} Oldest first.
 */
export function computePersonalRecords(workouts, exercises) {
  const exerciseById = toExerciseMap(exercises);
  /** @type {Map<string, Partial<Record<PRKind, number>>>} */
  const best = new Map();
  /** @type {Map<string, PersonalRecord & { atMs: number }>} */
  const events = new Map();

  const ordered = finishedWorkouts(workouts).sort((a, b) => a.startedAt - b.startedAt);
  for (const finished of ordered) {
    const sets = workingSets(finished).sort(byPosition);

    // Best value of each metric per exercise inside this workout.
    /** @type {Map<string, Partial<Record<PRKind, { value: number, set: WorkoutSet }>>>} */
    const sessionBest = new Map();
    for (const set of sets) {
      const exercise = exerciseById.get(set.exercise_id);
      if (!exercise) continue;
      const current = sessionBest.get(exercise.id) ?? {};
      for (const [kind, value] of Object.entries(recordMetrics(set, exercise))) {
        if (value > 0 && (!current[kind] || value > current[kind].value)) current[kind] = { value, set };
      }
      sessionBest.set(exercise.id, current);
    }

    // Compare with the best of previous workouts, then update the running best.
    for (const [exerciseId, current] of sessionBest) {
      const previous = best.get(exerciseId);
      const next = { ...(previous ?? {}) };
      for (const [kind, { value, set }] of Object.entries(current)) {
        if (previous && value > (previous[kind] ?? 0)) {
          const key = set.id ?? `${finished.workout.id}:${set.exercise_order}:${set.set_number}`;
          const event = events.get(key) ?? {
            set_id: set.id ?? key,
            workout_id: finished.workout.id,
            exercise_id: exerciseId,
            at: iso(finished.startedAt),
            atMs: finished.startedAt,
            kinds: [],
          };
          event.kinds.push(/** @type {PRKind} */ (kind));
          events.set(key, event);
        }
        next[kind] = Math.max(value, next[kind] ?? 0);
      }
      best.set(exerciseId, next);
    }
  }
  return [...events.values()]
    .sort((a, b) => a.atMs - b.atMs)
    .map(({ atMs, ...event }) => event);
}

// ---------------------------------------------------------------------------------------------
// Per-exercise series
// ---------------------------------------------------------------------------------------------

/**
 * One point per workout, times as epoch ms (internal; the public wrapper converts to ISO).
 * @param {Exercise} exercise
 * @param {FinishedWorkout[]} finished
 */
function seriesPoints(exercise, finished) {
  const points = [];
  for (const item of finished) {
    /** @type {{ t: number, workout_id: string, e1rm?: number, weight_kg?: number, volume: number, reps?: number }|undefined} */
    let point;
    for (const set of workingSets(item)) {
      if (set.exercise_id !== exercise.id) continue;
      point ??= { t: item.startedAt, workout_id: item.workout.id, volume: 0 };
      const estimate = setE1rm(set, exercise.kind);
      if (estimate && estimate > (point.e1rm ?? 0)) point.e1rm = estimate;
      if (set.weight_kg && set.weight_kg > (point.weight_kg ?? 0)) point.weight_kg = set.weight_kg;
      if (set.reps && set.reps > (point.reps ?? 0)) point.reps = set.reps;
      point.volume += setVolume(set);
    }
    if (point) points.push(point);
  }
  return points.sort((a, b) => a.t - b.t);
}

/**
 * One point per workout: best e1RM, heaviest weight, total volume and most reps for this
 * exercise. Warm-ups, discarded and unfinished workouts are left out.
 * @param {Exercise} exercise
 * @param {Workout[]} workouts
 * @returns {SessionPoint[]} Oldest first.
 */
export function exerciseSeries(exercise, workouts) {
  return seriesPoints(exercise, finishedWorkouts(workouts)).map(({ t, ...point }) => ({
    started_at: iso(t),
    ...point,
  }));
}

/**
 * The set shown as "best" of an exercise block: highest e1RM, else heaviest, else most reps.
 * Warm-ups are excluded unless the block has nothing else.
 * @param {Exercise} exercise
 * @param {WorkoutSet[]} sets Sets of this exercise (e.g. one workout).
 * @returns {WorkoutSet|undefined}
 */
export function bestSet(exercise, sets) {
  const working = sets.filter((set) => set.kind !== 'warmup');
  const pool = working.length ? working : sets;
  return pool.reduce((best, set) => {
    if (!best) return set;
    const a = setE1rm(set, exercise.kind) ?? 0;
    const b = setE1rm(best, exercise.kind) ?? 0;
    if (a !== b) return a > b ? set : best;
    if ((set.weight_kg ?? 0) !== (best.weight_kg ?? 0)) return (set.weight_kg ?? 0) > (best.weight_kg ?? 0) ? set : best;
    return (set.reps ?? 0) > (best.reps ?? 0) ? set : best;
  }, /** @type {WorkoutSet|undefined} */ (undefined));
}

/**
 * Best set of each workout for one exercise (the "per-session best"), oldest first.
 * @param {Exercise} exercise
 * @param {Workout[]} workouts
 * @returns {{ workout_id: string, started_at: string, set: WorkoutSet }[]}
 */
export function bestSetPerSession(exercise, workouts) {
  const out = [];
  for (const item of finishedWorkouts(workouts).sort((a, b) => a.startedAt - b.startedAt)) {
    const own = workingSets(item).filter((set) => set.exercise_id === exercise.id);
    const set = bestSet(exercise, own);
    if (set) out.push({ workout_id: item.workout.id, started_at: iso(item.startedAt), set });
  }
  return out;
}

/** Best set (highest e1RM) and its value across done working sets. @param {Exercise} exercise @param {WorkoutSet[]} sets */
function bestE1rmSet(exercise, sets) {
  let best = 0;
  /** @type {WorkoutSet|undefined} */
  let bestSetFound;
  for (const set of sets) {
    const estimate = setE1rm(set, exercise.kind) ?? 0;
    if (estimate > best) {
      best = estimate;
      bestSetFound = set;
    }
  }
  return { best, bestSet: bestSetFound };
}

/**
 * e1RM trend of one exercise between `from` and `now` (best e1RM per session).
 * @param {Exercise} exercise
 * @param {Workout[]} workouts
 * @param {Instant} from
 * @param {Instant} now
 * @returns {LiftSummary}
 */
export function liftTrend(exercise, workouts, from, now) {
  const fromMs = toMillis(from);
  const nowMs = toMillis(now);
  const inRange = finishedWorkouts(workouts).filter((w) => w.startedAt >= fromMs && w.startedAt <= nowMs);
  const own = inRange.flatMap((item) => workingSets(item).filter((set) => set.exercise_id === exercise.id));
  const points = seriesPoints(exercise, inRange).flatMap((p) => (p.e1rm ? [p.e1rm] : []));
  const { best, bestSet: bestSetFound } = bestE1rmSet(exercise, own);
  const sessions = inRange.filter((item) => workingSets(item).some((set) => set.exercise_id === exercise.id)).length;
  return {
    exercise,
    best,
    best_set: bestSetFound,
    delta: points.length > 1 ? points[points.length - 1] - points[0] : 0,
    points,
    sessions,
  };
}

// ---------------------------------------------------------------------------------------------
// Sets per muscle
// ---------------------------------------------------------------------------------------------

/**
 * Working sets per muscle group over the given workouts (raw totals, not per week).
 * Every tracked muscle is listed, even at zero: a gap is information. Each working set counts 1
 * for the exercise's main muscle and `HELPER_SET` (0.5) for each helper muscle: dips give
 * chest 1, shoulders 0.5, triceps 0.5. The user's `secondary_muscles` choice wins over the guess.
 * @param {Workout[]} workouts
 * @param {ExerciseCollection} exercises
 * @returns {{ group: MuscleGroup, sets: number }[]} Busiest first.
 */
export function muscleSetCounts(workouts, exercises) {
  const exerciseById = toExerciseMap(exercises);
  return countMuscleSets(finishedWorkouts(workouts).flatMap(workingSets), exerciseById)
    .map(([group, sets]) => ({ group, sets }))
    .sort((a, b) => b.sets - a.sets);
}

/**
 * @param {WorkoutSet[]} sets Working sets.
 * @param {Map<string, Exercise>} exerciseById
 * @returns {[MuscleGroup, number][]}
 */
function countMuscleSets(sets, exerciseById) {
  /** @type {Map<MuscleGroup, number>} */
  const perGroup = new Map(TRACKED_MUSCLES.map((group) => [group, 0]));
  /** @type {Map<string, MuscleGroup[]>} */
  const helpers = new Map();
  for (const set of sets) {
    const exercise = exerciseById.get(set.exercise_id);
    if (!exercise) continue;
    perGroup.set(exercise.muscle_group, (perGroup.get(exercise.muscle_group) ?? 0) + 1);
    if (!helpers.has(exercise.id)) helpers.set(exercise.id, helperMuscles(exercise));
    for (const helper of helpers.get(exercise.id)) perGroup.set(helper, (perGroup.get(helper) ?? 0) + HELPER_SET);
  }
  return [...perGroup.entries()];
}

/**
 * Working sets per muscle for each of the last `weeks` Madrid weeks (Monday to Sunday), oldest
 * first, ending with the week of `now`.
 * @param {Workout[]} workouts
 * @param {ExerciseCollection} exercises
 * @param {{ now?: Instant, weeks?: number }} [options] Defaults: now, 4 weeks.
 * @returns {{ week: string, start: string, muscles: { group: MuscleGroup, sets: number }[] }[]}
 */
export function weeklyMuscleSets(workouts, exercises, options = {}) {
  const exerciseById = toExerciseMap(exercises);
  const weeks = options.weeks ?? 4;
  const current = weekKey(options.now ?? Date.now());
  const finished = finishedWorkouts(workouts);
  const out = [];
  for (let i = weeks - 1; i >= 0; i--) {
    const week = addDaysToKey(current, -7 * i);
    const inWeek = finished.filter((item) => weekKey(item.startedAt) === week);
    out.push({
      week,
      start: iso(startOfDayMs(week)),
      muscles: countMuscleSets(inWeek.flatMap(workingSets), exerciseById)
        .map(([group, sets]) => ({ group, sets }))
        .sort((a, b) => b.sets - a.sets),
    });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Progress rates
// ---------------------------------------------------------------------------------------------

/** An exercise needs this many sessions, spread over at least this many days, to get a progress rate. */
export const PROGRESS_MIN_SESSIONS = 4;
export const PROGRESS_MIN_SPAN_DAYS = 21;
/** Rates are shrunk toward 0 by n / (n + this), so a lift backed by few sessions can't top the list on luck. */
export const PROGRESS_SHRINK = 4;

/**
 * Least-squares slope of y over x.
 * @param {{ x: number, y: number }[]} points
 */
function slope(points) {
  const n = points.length;
  const mx = points.reduce((a, p) => a + p.x, 0) / n;
  const my = points.reduce((a, p) => a + p.y, 0) / n;
  let num = 0;
  let den = 0;
  for (const p of points) {
    num += (p.x - mx) * (p.y - my);
    den += (p.x - mx) ** 2;
  }
  return den ? num / den : 0;
}

/**
 * How fast each loaded lift's estimated 1RM is moving, as % per month. A regression over every
 * session is far less noisy than first-vs-last (one bad day does not flip the result). Only
 * `weight_reps` exercises with at least 4 sessions over at least 21 days get a rate.
 * @param {ExerciseCollection} exercises
 * @param {Workout[]} workouts Already limited to the period you care about.
 * @returns {{ exercises: ExerciseProgress[], muscles: MuscleProgress[] }} Fastest first.
 */
export function progressRates(exercises, workouts) {
  const exerciseById = toExerciseMap(exercises);
  const finished = finishedWorkouts(workouts);
  const sessions = sessionsPerExercise(finished);

  /** @type {ExerciseProgress[]} */
  const out = [];
  for (const [id, workoutIds] of sessions) {
    const exercise = exerciseById.get(id);
    if (!exercise || exercise.kind !== 'weight_reps' || workoutIds.size < PROGRESS_MIN_SESSIONS) continue;
    const points = seriesPoints(exercise, finished).flatMap((p) => (p.e1rm ? [{ x: p.t / DAY_MS, y: p.e1rm }] : []));
    if (points.length < PROGRESS_MIN_SESSIONS || points[points.length - 1].x - points[0].x < PROGRESS_MIN_SPAN_DAYS) continue;
    const mean = points.reduce((a, p) => a + p.y, 0) / points.length;
    out.push({
      exercise,
      rate_per_month: ((slope(points) * 30) / mean) * 100 * (points.length / (points.length + PROGRESS_SHRINK)),
      sessions: points.length,
      from: iso(points[0].x * DAY_MS),
      to: iso(points[points.length - 1].x * DAY_MS),
    });
  }
  out.sort((a, b) => b.rate_per_month - a.rate_per_month);

  // Per muscle: mean of its exercises' rates weighted by sessions (vague groups are skipped).
  /** @type {Map<MuscleGroup, { sum: number, weight: number, n: number }>} */
  const byGroup = new Map();
  for (const p of out) {
    const group = p.exercise.muscle_group;
    if (group === 'other' || group === 'full_body') continue;
    const current = byGroup.get(group) ?? { sum: 0, weight: 0, n: 0 };
    current.sum += p.rate_per_month * p.sessions;
    current.weight += p.sessions;
    current.n++;
    byGroup.set(group, current);
  }
  const muscles = [...byGroup.entries()]
    .map(([group, v]) => ({ group, rate_per_month: v.sum / v.weight, exercises: v.n }))
    .sort((a, b) => b.rate_per_month - a.rate_per_month);

  return { exercises: out, muscles };
}

/**
 * Which workouts each exercise appears in (working sets only).
 * @param {FinishedWorkout[]} finished
 * @returns {Map<string, Set<string>>}
 */
function sessionsPerExercise(finished) {
  /** @type {Map<string, Set<string>>} */
  const sessions = new Map();
  for (const item of finished) {
    for (const set of workingSets(item)) {
      const ids = sessions.get(set.exercise_id) ?? new Set();
      ids.add(item.workout.id);
      sessions.set(set.exercise_id, ids);
    }
  }
  return sessions;
}

// ---------------------------------------------------------------------------------------------
// Summary of a period
// ---------------------------------------------------------------------------------------------

/** Length of each range in days (`null` = since the first workout). */
export const RANGE_DAYS = { '4W': 28, '12W': 84, '1Y': 365, ALL: null };

/**
 * Summary of a period: workouts, volume, best lifts, sets per muscle per week, most trained
 * exercises and progress pace. The period is the last N days before `now` (ALL = since the first
 * workout). Personal records are computed over the full history and then counted for the period.
 * @param {RangeKey} range
 * @param {Workout[]} workouts
 * @param {ExerciseCollection} exercises
 * @param {Instant} [now] Defaults to the current time.
 * @returns {GymStats}
 */
export function gymStats(range, workouts, exercises, now = Date.now()) {
  const exerciseById = toExerciseMap(exercises);
  const nowMs = toMillis(now);
  const allFinished = finishedWorkouts(workouts);
  const days = RANGE_DAYS[range];
  const firstEver = allFinished.length ? Math.min(...allFinished.map((w) => w.startedAt)) : nowMs;
  const from = days === null ? firstEver : nowMs - days * DAY_MS;
  const inRange = allFinished.filter((w) => w.startedAt >= from && w.startedAt <= nowMs);
  const rangeSets = inRange.flatMap(workingSets);
  const weeks = Math.max(1, (nowMs - from) / (7 * DAY_MS));

  const totalVolume = rangeSets.reduce((n, set) => n + setVolume(set), 0);
  const avgDurationMs = inRange.length
    ? inRange.reduce((n, w) => n + (w.endedAt - w.startedAt), 0) / inRange.length
    : 0;

  const sessions = sessionsPerExercise(inRange);
  const trained = [...sessions.entries()]
    .map(([id, ids]) => ({ exercise: exerciseById.get(id), sessions: ids.size }))
    .filter((x) => x.exercise);

  const mostTrained = trained
    .map((x) => ({ exercise: /** @type {Exercise} */ (x.exercise), sessions: x.sessions }))
    .sort((a, b) => b.sessions - a.sessions || a.exercise.name.localeCompare(b.exercise.name))
    .slice(0, 5);

  // Best lifts: loaded exercises trained in at least two sessions, most trained first.
  /** @type {LiftSummary[]} */
  const lifts = [];
  for (const { exercise, sessions: n } of trained
    .filter((x) => x.exercise.kind === 'weight_reps' && x.sessions >= 2)
    .sort((a, b) => b.sessions - a.sessions)) {
    const series = seriesPoints(exercise, inRange).filter((p) => p.e1rm);
    if (series.length < 2) continue;
    const { best, bestSet: bestSetFound } = bestE1rmSet(exercise, rangeSets.filter((s) => s.exercise_id === exercise.id));
    const points = series.map((p) => p.e1rm);
    lifts.push({ exercise, best, best_set: bestSetFound, delta: points[points.length - 1] - points[0], points, sessions: n });
    if (lifts.length === 4) break;
  }

  const muscles = countMuscleSets(rangeSets, exerciseById)
    .map(([group, count]) => ({ group, sets_per_week: count / weeks }))
    .sort((a, b) => b.sets_per_week - a.sets_per_week);

  const inRangeIds = new Set(inRange.map((w) => w.workout.id));
  const records = computePersonalRecords(workouts, exerciseById).filter((p) => inRangeIds.has(p.workout_id));

  return {
    workouts: inRange.length,
    volume: totalVolume,
    sets_per_week: rangeSets.length / weeks,
    avg_duration_ms: avgDurationMs,
    prs: records.length,
    lifts,
    muscles,
    most_trained: mostTrained,
    weeks,
    progress: progressRates(exerciseById, inRange.map((w) => w.workout)),
  };
}

// ---------------------------------------------------------------------------------------------
// Weekly load and streak (gym only)
// ---------------------------------------------------------------------------------------------

/** Gym workouts have no RPE, so their load assumes this session RPE (as upstream). */
export const GYM_ASSUMED_RPE = 7;

/**
 * Training load per week (minutes x assumed RPE 7) and session count, oldest first, ending with
 * the week of `now`. Weeks without workouts are listed with zeros.
 * @param {Workout[]} workouts
 * @param {Instant} [now] Defaults to the current time.
 * @param {number} [weeks] Defaults to 8.
 * @returns {WeekLoad[]}
 */
export function weeklyLoad(workouts, now = Date.now(), weeks = 8) {
  const current = weekKey(now);
  /** @type {Map<string, WeekLoad>} */
  const byWeek = new Map();
  for (let i = weeks - 1; i >= 0; i--) {
    const week = addDaysToKey(current, -7 * i);
    byWeek.set(week, { week, start: iso(startOfDayMs(week)), load: 0, sessions: 0 });
  }
  for (const item of finishedWorkouts(workouts)) {
    const entry = byWeek.get(weekKey(item.startedAt));
    if (!entry) continue;
    entry.load += Math.round((item.endedAt - item.startedAt) / 60000) * GYM_ASSUMED_RPE;
    entry.sessions++;
  }
  return [...byWeek.values()];
}

/**
 * Consecutive weeks (including the current one if it already has a workout) with at least one
 * finished workout. The current week only breaks the streak once it is over.
 * @param {Workout[]} workouts
 * @param {Instant} [now] Defaults to the current time.
 * @returns {number}
 */
export function weekStreak(workouts, now = Date.now()) {
  const active = new Set(finishedWorkouts(workouts).map((item) => weekKey(item.startedAt)));
  let week = weekKey(now);
  if (!active.has(week)) week = addDaysToKey(week, -7);
  let streak = 0;
  while (active.has(week)) {
    streak++;
    week = addDaysToKey(week, -7);
  }
  return streak;
}
