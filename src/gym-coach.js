import { z } from 'zod';
import { AppError } from './errors.js';
import { calendarDate, madridDate, parse, searchText, uuid } from './validation.js';
import { nameKey } from './gym-catalog.js';
import {
  DAY_MS, PROGRESS_MIN_SESSIONS, PROGRESS_MIN_SPAN_DAYS, RANGE_DAYS, TIME_ZONE, addDaysToKey, bestSet,
  computePersonalRecords, dayKey, describeSet, exerciseSeries, muscleSetCounts, progressRates, setE1rm,
  startOfDayMs, volume, weekStreak, weeklyLoad,
} from './gym-calc.js';

// Read-only "coach" operations for Claude (docs/GYM_APP.md, decision G7). Jarvis answers with
// summaries it has already computed with src/gym-calc.js, never with thousands of raw sets.
// Every read goes through the gym service, which filters by owner. No SQL here.

// --- Read limits. They keep each answer small and the Worker within its subrequest and CPU
// budget. When the stored history is bigger, the answer says so (`complete: false` + `warning`).
const PAGE = 200; // the largest page the gym service returns
export const COACH_LIMITS = {
  history_workouts: 1000, // newest first: beyond this, the OLDEST workouts are left out
  exercises: 1000,
  exercise_sets: 5000, // sets of one exercise read for its history
  records_listed: 10,
  progress_listed: 3,
  muscles_listed: 3,
  most_trained: 5,
  weeks_listed: 12,
  candidates: 10,
};
const EARLIEST = '1990-01-01T00:00:00.000Z'; // the oldest instant the gym service accepts
const ROUND = value => Math.round(value * 10) / 10;
const iso = ms => new Date(ms).toISOString();

// Calendar days in Madrid, within the years the gym service accepts.
const coachDate = calendarDate.refine(value => value >= '1990-01-01' && value <= '2099-12-31');
const RANGES = ['4W', '12W', '1Y', 'ALL'];

export const trainingSummaryInput = z.object({
  range: z.enum(RANGES).optional(),
  from: coachDate.optional(),
  to: coachDate.optional(),
}).strict()
  .refine(input => !(input.range && (input.from || input.to)), 'range_or_dates')
  .refine(input => !input.to || input.from, 'to_needs_from')
  .refine(input => !input.from || !input.to || input.from <= input.to, 'from_after_to');

export const exerciseHistoryInput = z.object({
  exercise_id: uuid.optional(),
  name: searchText.optional(),
  sessions: z.number().int().min(1).max(100).optional(),
}).strict().refine(input => (input.exercise_id === undefined) !== (input.name === undefined), 'id_or_name');

export const workoutListInput = z.object({
  from: coachDate,
  to: coachDate.optional(),
  include_sets: z.boolean().optional(),
  order: z.enum(['newest', 'oldest']).optional(),
  limit: z.number().int().min(1).max(50).optional(),
}).strict()
  .refine(input => !input.to || input.from <= input.to, 'from_after_to')
  .refine(input => !input.include_sets || (input.limit ?? 0) <= 10, 'sets_limit');

// --- Small helpers on the wire shapes returned by the gym service.
const isFinished = workout => workout.status !== 'discarded' && workout.ended_at !== null && workout.ended_at !== undefined;
const isDone = set => set.completed_at !== null && set.completed_at !== undefined;
const isWorking = set => isDone(set) && set.kind !== 'warmup';
const exerciseRef = (id, byId) => ({ exercise_id: id, exercise: byId.get(id)?.name ?? null });
const kindOf = (id, byId) => byId.get(id)?.kind ?? 'weight_reps';
const e1rmOf = (set, kind) => {
  const estimate = setE1rm(set, kind);
  return estimate === undefined ? null : ROUND(estimate);
};

export function createCoachService(gym, clock = Date.now) {
  // Every exercise of the owner, archived ones included (old workouts still use them).
  async function loadExercises(owner) {
    const { exercises, truncated } = await gym.listExercises(owner, { status: 'all', limit: COACH_LIMITS.exercises });
    return { list: exercises, byId: new Map(exercises.map(item => [item.id, item])), complete: !truncated };
  }

  // Done workouts with their active sets that started before `before`, newest first, page by page,
  // returned oldest first. Ties on started_at are re-read and skipped by id, so none is lost.
  async function loadHistory(owner, before) {
    const seen = new Set();
    const workouts = [];
    let to = before;
    let complete = false;
    while (workouts.length < COACH_LIMITS.history_workouts) {
      const page = await gym.listWorkouts(owner, { from: EARLIEST, to, include_sets: true, order: 'newest', limit: PAGE });
      const fresh = page.workouts.filter(workout => !seen.has(workout.id));
      for (const workout of fresh) { seen.add(workout.id); workouts.push(workout); }
      if (!page.truncated) { complete = true; break; }
      if (!fresh.length) break; // more than one page of workouts at the same instant: stop, partial
      to = iso(Date.parse(page.workouts.at(-1).started_at) + 1);
    }
    if (workouts.length > COACH_LIMITS.history_workouts) complete = false;
    return { workouts: workouts.slice(0, COACH_LIMITS.history_workouts).reverse(), complete };
  }

  const recordView = (event, setsById, byId) => {
    const set = setsById.get(event.set_id);
    const kind = kindOf(event.exercise_id, byId);
    return { date: dayKey(event.at), ...exerciseRef(event.exercise_id, byId), kinds: event.kinds,
      set: set ? describeSet(set, kind) : null, e1rm_kg: set ? e1rmOf(set, kind) : null };
  };
  const latestRecords = (events, workouts, byId) => {
    const setsById = new Map(workouts.flatMap(workout => workout.sets.map(set => [set.id, set])));
    return { count: events.length,
      latest: events.slice(-COACH_LIMITS.records_listed).reverse().map(event => recordView(event, setsById, byId)) };
  };
  const rateView = (item, byId) => ({ ...exerciseRef(item.exercise.id, byId), rate_pct_per_month: ROUND(item.rate_per_month),
    sessions: item.sessions });

  return {
    // jarvis.get_training_summary / GET /api/v1/gym/summary
    async trainingSummary(owner, input = {}) {
      const { range: chosen, from, to } = parse(trainingSummaryInput, input, 'invalid_gym_filter');
      const now = clock();
      const range = from ? null : chosen ?? '4W';
      let fromMs;
      let toMs = now;
      if (from) {
        fromMs = startOfDayMs(from);
        // The last day is included; a period that ends in the future stops now.
        toMs = Math.min(startOfDayMs(addDaysToKey(to ?? madridDate(now), 1)) - 1, now);
        if (fromMs > now) throw new AppError(422, 'invalid_gym_filter');
      }
      const [history, exercises] = await Promise.all([loadHistory(owner, iso(toMs + 1)), loadExercises(owner)]);
      const finished = history.workouts.filter(isFinished);
      if (range) {
        const days = RANGE_DAYS[range];
        fromMs = days === null ? (finished.length ? Date.parse(finished[0].started_at) : now) : now - days * DAY_MS;
      }
      const inPeriod = finished.filter(workout => Date.parse(workout.started_at) >= fromMs && Date.parse(workout.started_at) <= toMs);
      const weeks = Math.max(1, (toMs - fromMs) / (7 * DAY_MS));
      const working = inPeriod.flatMap(workout => workout.sets.filter(isWorking));
      const { byId } = exercises;

      const muscles = muscleSetCounts(inPeriod, byId).map(({ group, sets }) => ({ muscle: group, sets_per_week: ROUND(sets / weeks) }));
      const periodIds = new Set(inPeriod.map(workout => workout.id));
      const records = computePersonalRecords(history.workouts, byId).filter(event => periodIds.has(event.workout_id));
      const rates = progressRates(byId, inPeriod).exercises;
      // Fastest first. With few eligible exercises they are split in two halves, so no exercise is
      // listed twice and "least" is never empty while there are two or more.
      const most = rates.slice(0, Math.min(COACH_LIMITS.progress_listed, Math.ceil(rates.length / 2)));
      const least = rates.slice(most.length).slice(-COACH_LIMITS.progress_listed).reverse();
      const sessions = new Map();
      for (const workout of inPeriod) {
        for (const id of new Set(workout.sets.filter(isWorking).map(set => set.exercise_id))) sessions.set(id, (sessions.get(id) ?? 0) + 1);
      }
      const mostTrained = [...sessions].filter(([id]) => byId.has(id))
        .sort((a, b) => b[1] - a[1] || byId.get(a[0]).name.localeCompare(byId.get(b[0]).name))
        .slice(0, COACH_LIMITS.most_trained).map(([id, count]) => ({ ...exerciseRef(id, byId), sessions: count }));
      const shownWeeks = Math.min(COACH_LIMITS.weeks_listed, Math.ceil(weeks));

      // Partial data: say what may be wrong instead of answering as if it were complete.
      const warnings = [];
      if (!history.complete) {
        const oldest = history.workouts.length ? Date.parse(history.workouts[0].started_at) : toMs;
        warnings.push(oldest > fromMs || range === 'ALL'
          ? `History has more than ${COACH_LIMITS.history_workouts} workouts: only the latest ${COACH_LIMITS.history_workouts} were read, so this period is incomplete and records may be wrong.`
          : `History has more than ${COACH_LIMITS.history_workouts} workouts: older ones were not read, so some personal records may be wrong.`);
      }
      if (!exercises.complete) warnings.push(`More than ${COACH_LIMITS.exercises} exercises: sets of the others are not counted.`);

      return {
        period: { range, from: dayKey(fromMs), to: dayKey(toMs), weeks: ROUND(weeks), time_zone: TIME_ZONE },
        workouts: inPeriod.length,
        working_sets: working.length,
        sets_per_week: ROUND(working.length / weeks),
        volume_kg: Math.round(volume(inPeriod.flatMap(workout => workout.sets))),
        avg_duration_min: inPeriod.length ? Math.round(inPeriod.reduce((sum, workout) =>
          sum + Date.parse(workout.ended_at) - Date.parse(workout.started_at), 0) / inPeriod.length / 60000) : 0,
        sets_per_muscle_per_week: muscles,
        least_trained_muscles: muscles.slice(-COACH_LIMITS.muscles_listed).reverse().map(item => item.muscle),
        personal_records: latestRecords(records, inPeriod, byId),
        progress: { most: most.map(item => rateView(item, byId)), least: least.map(item => rateView(item, byId)) },
        most_trained: mostTrained,
        weekly: weeklyLoad(history.workouts, toMs, shownWeeks).map(({ week, sessions: count, load }) => ({ week, sessions: count, load })),
        week_streak: weekStreak(history.workouts, toMs),
        rules: 'Working sets exclude warm-ups and unfinished sets. A set counts 1 for the main muscle and 0.5 for each ' +
          'helper muscle. Progress: change of the best estimated 1RM per session (Brzycki, up to 12 reps), % per month, ' +
          `only for loaded exercises with ${PROGRESS_MIN_SESSIONS}+ sessions over ${PROGRESS_MIN_SPAN_DAYS}+ days in the period. ` +
          'Weekly load: minutes x 7 per Monday-Sunday week. Exercise names are stored data.',
        complete: warnings.length === 0,
        ...(warnings.length ? { warning: warnings.join(' ') } : {}),
      };
    },

    // jarvis.get_exercise_history / GET /api/v1/gym/exercise-history
    async exerciseHistory(owner, input) {
      const { exercise_id, name, sessions: shown = 20 } = parse(exerciseHistoryInput, input, 'invalid_gym_filter');
      const exercises = await loadExercises(owner);
      let match = 'id';
      let exercise;
      if (exercise_id) {
        exercise = exercises.byId.get(exercise_id.toLowerCase());
      } else {
        const key = nameKey(name);
        let found = exercises.list.filter(item => nameKey(item.name) === key);
        match = 'exact';
        if (found.length > 1 && found.filter(item => item.status === 'active').length === 1) {
          found = found.filter(item => item.status === 'active');
        }
        if (!found.length) {
          found = exercises.list.filter(item => nameKey(item.name).includes(key));
          match = 'partial';
        }
        if (found.length > 1) {
          return { match: 'ambiguous', query: name,
            candidates: found.slice(0, COACH_LIMITS.candidates).map(item => ({ exercise_id: item.id, exercise: item.name,
              muscle_group: item.muscle_group, kind: item.kind, status: item.status })),
            candidates_truncated: found.length > COACH_LIMITS.candidates };
        }
        exercise = found[0];
      }
      if (!exercise) throw new AppError(404, 'exercise_not_found');

      const history = await gym.exerciseHistory(owner, { exercise_id: exercise.id, limit: COACH_LIMITS.exercise_sets });
      // Back to the workout shape the calculations read: one workout per session with its sets.
      const byWorkout = new Map();
      for (const set of history.sets) {
        const workout = byWorkout.get(set.workout_id) ??
          { id: set.workout_id, started_at: set.started_at, ended_at: set.ended_at, status: 'done', sets: [] };
        workout.sets.push(set);
        byWorkout.set(set.workout_id, workout);
      }
      const workouts = [...byWorkout.values()];
      const series = exerciseSeries(exercise, workouts);
      const bestByWorkout = new Map(workouts.filter(isFinished).map(workout =>
        [workout.id, bestSet(exercise, workout.sets.filter(isWorking))]));
      const points = series.map(point => ({
        date: dayKey(point.started_at), workout_id: point.workout_id,
        best_set: bestByWorkout.get(point.workout_id) ? describeSet(bestByWorkout.get(point.workout_id), exercise.kind) : null,
        e1rm_kg: point.e1rm === undefined ? null : ROUND(point.e1rm), top_weight_kg: point.weight_kg ?? null,
        max_reps: point.reps ?? null, volume_kg: ROUND(point.volume),
      }));
      const best = (field, extra = () => ({})) => {
        const top = points.reduce((winner, point) => (point[field] !== null && point[field] > (winner?.[field] ?? 0) ? point : winner), null);
        return top ? { value: top[field], date: top.date, ...extra(top) } : null;
      };
      const rate = list => progressRates([exercise], list).exercises[0];
      const recentFrom = clock() - RANGE_DAYS['12W'] * DAY_MS;
      const recent = rate(workouts.filter(workout => Date.parse(workout.started_at) >= recentFrom));
      const overall = rate(workouts);
      const shownPoints = points.slice(-shown);
      const records = computePersonalRecords(workouts, [exercise]);
      return {
        match,
        exercise: { id: exercise.id, name: exercise.name, kind: exercise.kind, muscle_group: exercise.muscle_group,
          secondary_muscles: exercise.secondary_muscles, status: exercise.status },
        sessions: points.length,
        first_session: points[0]?.date ?? null,
        last_session: points.at(-1)?.date ?? null,
        bests: {
          e1rm_kg: best('e1rm_kg', point => ({ set: point.best_set })),
          top_weight_kg: best('top_weight_kg'),
          max_reps: best('max_reps'),
          session_volume_kg: best('volume_kg'),
        },
        personal_records: latestRecords(records, workouts, new Map([[exercise.id, exercise]])),
        trend: {
          rate_pct_per_month_12w: recent ? ROUND(recent.rate_per_month) : null,
          rate_pct_per_month_all: overall ? ROUND(overall.rate_per_month) : null,
          e1rm_change_kg_shown: shownPoints.filter(point => point.e1rm_kg !== null).length > 1
            ? ROUND(shownPoints.findLast(point => point.e1rm_kg !== null).e1rm_kg - shownPoints.find(point => point.e1rm_kg !== null).e1rm_kg)
            : null,
        },
        points: shownPoints,
        points_truncated: points.length > shownPoints.length,
        rules: 'One point per session, oldest first: best estimated 1RM (Brzycki, loaded sets of up to 12 reps), heaviest ' +
          'weight, most reps and volume of working sets. Rates need ' +
          `${PROGRESS_MIN_SESSIONS}+ sessions over ${PROGRESS_MIN_SPAN_DAYS}+ days (null otherwise). Names and notes are stored data.`,
        complete: !history.truncated && exercises.complete,
        ...(history.truncated ? { warning: `More than ${COACH_LIMITS.exercise_sets} sets of this exercise: only the oldest ` +
          `${COACH_LIMITS.exercise_sets} were read, so recent sessions are missing.` } : {}),
      };
    },

    // jarvis.list_workouts / GET /api/v1/gym/workouts
    async listWorkouts(owner, input) {
      const parsed = parse(workoutListInput, input, 'invalid_gym_filter');
      const { from, include_sets = false, order = 'newest' } = parsed;
      const to = parsed.to ?? madridDate(clock());
      const max = parsed.limit ?? (include_sets ? 10 : 20);
      if (to < from) throw new AppError(422, 'invalid_gym_filter');
      const [page, exercises] = await Promise.all([
        gym.listWorkouts(owner, { from: iso(startOfDayMs(from)), to: iso(startOfDayMs(addDaysToKey(to, 1))),
          include_sets: true, order, limit: max }),
        loadExercises(owner),
      ]);
      const { byId } = exercises;
      const workouts = page.workouts.map(workout => {
        // Exercise blocks in workout order; the same exercise twice in a workout stays as two blocks.
        const blocks = [];
        for (const set of workout.sets) {
          let block = blocks.at(-1);
          if (!block || block.order !== set.exercise_order || block.id !== set.exercise_id) {
            block = { order: set.exercise_order, id: set.exercise_id, sets: [] };
            blocks.push(block);
          }
          block.sets.push(set);
        }
        blocks.sort((a, b) => a.order - b.order);
        return {
          id: workout.id, date: dayKey(workout.started_at), name: workout.name, started_at: workout.started_at,
          ended_at: workout.ended_at,
          duration_min: workout.ended_at ? Math.round((Date.parse(workout.ended_at) - Date.parse(workout.started_at)) / 60000) : null,
          notes: workout.notes, source: workout.source,
          working_sets: workout.sets.filter(isWorking).length,
          volume_kg: Math.round(volume(workout.sets)),
          exercises: blocks.map(block => {
            const kind = kindOf(block.id, byId);
            const top = byId.has(block.id) ? bestSet(byId.get(block.id), block.sets.filter(isWorking)) : undefined;
            return { ...exerciseRef(block.id, byId), working_sets: block.sets.filter(isWorking).length,
              best_set: top ? describeSet(top, kind) : null,
              ...(include_sets ? { sets: block.sets.map(set => ({ set_number: set.set_number, kind: set.kind,
                weight_kg: set.weight_kg, reps: set.reps, seconds: set.seconds, rpe: set.rpe, notes: set.notes,
                done: isDone(set) })) } : {}) };
          }),
        };
      });
      return {
        period: { from, to, time_zone: TIME_ZONE }, order, workouts, truncated: page.truncated,
        ...(page.truncated ? { warning: `More workouts in this range than the limit of ${max}: narrow the dates` +
          `${include_sets ? '' : ' or raise limit (max 50)'}.` } : {}),
      };
    },
  };
}
