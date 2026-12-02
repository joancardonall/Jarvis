import test from 'node:test';
import assert from 'node:assert/strict';
import {
  E1RM_MAX_REPS, GYM_ASSUMED_RPE, TIME_ZONE,
  addDaysToKey, bestSet, bestSetPerSession, computePersonalRecords, dayKey, describeSet, e1rm,
  exerciseSeries, fmtDuration, fmtKg, fmtTonnage, gymStats, liftTrend, muscleSetCounts,
  progressRates, setE1rm, setLabels, startOfDayMs, toMillis, volume, weekKey, weekStart,
  weekStreak, weeklyLoad, weeklyMuscleSets,
} from '../src/gym-calc.js';

// Synthetic data only. Tests ported from the upstream app keep the same expected numbers.

const DAY = 86_400_000;
const iso = (ms) => new Date(ms).toISOString();

const bench = { id: 'b', name: 'Bench', muscle_group: 'chest', kind: 'weight_reps', status: 'active' };
const dip = { id: 'd', name: 'Dip', muscle_group: 'chest', kind: 'bodyweight_plus', status: 'active' };
const exercises = [bench, dip];

/** Workout finished one hour after it starts, `day` days after the epoch. */
const w = (id, day, sets = [], extra = {}) => ({
  id, name: 'ANT', started_at: iso(day * DAY), ended_at: iso(day * DAY + 3_600_000), status: 'done', sets, ...extra,
});

let counter = 0;
/** A done set. Same defaults as the upstream helper. */
const s = (exerciseId, weight, reps, kind = 'normal', extra = {}) => ({
  id: `s${++counter}`,
  exercise_id: exerciseId,
  exercise_order: exerciseId === 'b' ? 0 : 1,
  set_number: counter,
  kind,
  weight_kg: weight,
  reps,
  seconds: null,
  rpe: null,
  completed_at: '2026-01-01T10:00:00.000Z',
  ...extra,
});

// --------------------------------------------------------------------------------------------
// e1RM and small helpers
// --------------------------------------------------------------------------------------------

test('e1rm follows Brzycki and matches the upstream reference numbers', () => {
  assert.equal(Math.round(e1rm(90, 6)), 105);
  assert.equal(Math.round(e1rm(80, 10)), 107);
  assert.equal(e1rm(100, 1), 100);
  assert.equal(e1rm(100, 5), (100 * 36) / 32);
});

test('e1rm gives nothing for zero reps, no load or reps above the Brzycki range', () => {
  assert.equal(e1rm(100, 0), undefined);
  assert.equal(e1rm(0, 5), undefined);
  assert.equal(e1rm(undefined, 5), undefined);
  assert.equal(e1rm(null, null), undefined);
  assert.equal(e1rm(100, -3), undefined);
  assert.equal(E1RM_MAX_REPS, 12);
  assert.notEqual(e1rm(100, 12), undefined);
  assert.equal(e1rm(100, 13), undefined);
  assert.equal(e1rm(45, 30), undefined);
});

test('setE1rm only applies to loaded non-warm-up weight_reps sets', () => {
  assert.equal(Math.round(setE1rm({ weight_kg: 90, reps: 6, kind: 'normal' }, 'weight_reps')), 105);
  assert.equal(Math.round(setE1rm({ weight_kg: 90, reps: 6 }, 'weight_reps')), 105); // kind missing = normal
  assert.equal(setE1rm({ weight_kg: 90, reps: 6, kind: 'warmup' }, 'weight_reps'), undefined);
  assert.equal(setE1rm({ weight_kg: 20, reps: 6, kind: 'normal' }, 'bodyweight_plus'), undefined);
  assert.equal(setE1rm({ weight_kg: 20, reps: 6, kind: 'normal' }, 'reps_only'), undefined);
  assert.equal(setE1rm({ weight_kg: 20, reps: 6, kind: 'normal' }, 'duration'), undefined);
});

test('fmtKg, describeSet, setLabels and the other formatters', () => {
  assert.equal(fmtKg(90), '90');
  assert.equal(fmtKg(22.5), '22.5');
  assert.equal(fmtKg(22.499999), '22.5');
  assert.equal(fmtKg(undefined), '');
  assert.equal(fmtKg(null), '');
  assert.equal(fmtKg(Number.NaN), '');

  assert.equal(describeSet({ weight_kg: 90, reps: 6 }, 'weight_reps'), '90 kg × 6');
  assert.equal(describeSet({ weight_kg: null, reps: null }, 'weight_reps'), '0 kg × 0');
  assert.equal(describeSet({ weight_kg: 25, reps: 6 }, 'bodyweight_plus'), '+25 kg × 6');
  assert.equal(describeSet({ weight_kg: 0, reps: 6 }, 'bodyweight_plus'), '6 reps');
  assert.equal(describeSet({ reps: 12 }, 'reps_only'), '12 reps');
  assert.equal(describeSet({ seconds: 45 }, 'duration'), '45 s');
  assert.equal(describeSet({ seconds: null }, 'duration'), '0 s');

  assert.deepEqual(
    setLabels([{ kind: 'warmup' }, { kind: 'normal' }, {}, { kind: 'drop' }, { kind: 'failure' }, { kind: 'normal' }]),
    ['W', '1', '2', 'D', 'F', '4'],
  );
  assert.deepEqual(setLabels([]), []);

  assert.equal(fmtTonnage(9999.4), '9999 kg');
  assert.equal(fmtTonnage(12345), '12.3 t');
  assert.equal(fmtDuration(65 * 60000), '1h 5m');
  assert.equal(fmtDuration(42 * 60000), '42m');
  assert.equal(fmtDuration(-5), '0m');
});

test('volume sums kg x reps of done non-warm-up sets', () => {
  const sets = [
    s('b', 100, 5),
    s('b', 100, 5, 'warmup'),
    s('b', 60, 10, 'drop'),
    s('b', 80, 5, 'normal', { completed_at: null }), // not done
    s('b', 80, 5, 'normal', { status: 'discarded' }),
    s('d', null, 8), // bodyweight, no added weight: 0
  ];
  assert.equal(volume(sets), 100 * 5 + 60 * 10);
  assert.equal(volume([]), 0);
  assert.equal(volume([s('b', 0, 0)]), 0);
});

// --------------------------------------------------------------------------------------------
// Personal records (upstream: computePRs)
// --------------------------------------------------------------------------------------------

test('personal records skip the first session, mark only the first set reaching a best, ignore warm-ups', () => {
  const workouts = [
    w('w1', 1, [s('b', 80, 6), s('d', 20, 6)]),
    w('w2', 2, [
      s('b', 100, 1, 'warmup'), // warm-up: never a record
      s('b', 85, 6), // weight + e1rm + volume
      s('b', 85, 6), // ties the set above: no record
      s('d', 20, 8), // reps
    ]),
    w('w3', 3, [s('b', 80, 10)]), // volume + e1rm (80x10 = 107 > 85x6 = 99)
  ];
  const prs = computePersonalRecords(workouts, exercises);
  assert.deepEqual(
    prs.map((p) => [p.workout_id, p.exercise_id, p.kinds.sort().join(',')]),
    [['w2', 'b', 'e1rm,volume,weight'], ['w2', 'd', 'reps'], ['w3', 'b', 'e1rm,volume']],
  );
  assert.equal(prs[0].at, iso(2 * DAY));
  assert.ok(prs.every((p) => typeof p.set_id === 'string'));
});

test('personal records do not depend on the order workouts are received', () => {
  const workouts = [w('w1', 1, [s('b', 80, 6)]), w('w2', 2, [s('b', 85, 6)])];
  const forward = computePersonalRecords(workouts, exercises);
  const reversed = computePersonalRecords([...workouts].reverse(), exercises);
  assert.deepEqual(forward, reversed);
  assert.equal(forward.length, 1);
});

test('personal records: duration, reps_only, empty input, unknown exercises, Map input', () => {
  const plank = { id: 'p', name: 'Plank', muscle_group: 'core', kind: 'duration' };
  const crunch = { id: 'c', name: 'Crunch', muscle_group: 'core', kind: 'reps_only' };
  const workouts = [
    w('w1', 1, [s('p', null, null, 'normal', { seconds: 30 }), s('c', null, 10), s('zzz', 50, 5)]),
    w('w2', 2, [s('p', null, null, 'normal', { seconds: 45 }), s('c', null, 10), s('zzz', 60, 5)]),
  ];
  const prs = computePersonalRecords(workouts, new Map([plank, crunch].map((e) => [e.id, e])));
  assert.deepEqual(prs.map((p) => [p.exercise_id, p.kinds]), [['p', ['duration']]]);
  assert.deepEqual(computePersonalRecords([], exercises), []);
  assert.deepEqual(computePersonalRecords(undefined, undefined), []);
});

test('personal records: bodyweight_plus records both added weight and reps', () => {
  const workouts = [w('w1', 1, [s('d', 10, 8)]), w('w2', 2, [s('d', 15, 8)]), w('w3', 3, [s('d', 15, 10)])];
  const prs = computePersonalRecords(workouts, exercises);
  assert.deepEqual(prs.map((p) => [p.workout_id, p.kinds]), [['w2', ['weight']], ['w3', ['reps']]]);
});

test('discarded and unfinished workouts and not-done sets are ignored by records', () => {
  const workouts = [
    w('w1', 1, [s('b', 80, 6)]),
    w('w2', 2, [s('b', 200, 6)], { status: 'discarded' }),
    w('w3', 3, [s('b', 200, 6)], { ended_at: null }),
    w('w4', 4, [s('b', 200, 6, 'normal', { completed_at: null })]),
    w('w5', 5, [s('b', 90, 6)]),
  ];
  const prs = computePersonalRecords(workouts, exercises);
  assert.deepEqual(prs.map((p) => p.workout_id), ['w5']);
});

// --------------------------------------------------------------------------------------------
// Series and per-session best (upstream: exerciseSeries)
// --------------------------------------------------------------------------------------------

test('exerciseSeries builds one point per workout', () => {
  const workouts = [w('w1', 1, [s('b', 80, 6), s('b', 70, 10)]), w('w2', 2, [s('b', 90, 4)])];
  const pts = exerciseSeries(bench, workouts);
  assert.equal(pts.length, 2);
  assert.equal(pts[0].weight_kg, 80);
  assert.equal(pts[0].volume, 80 * 6 + 70 * 10);
  assert.equal(pts[0].started_at, iso(DAY));
  assert.equal(pts[0].reps, 10);
  assert.equal(Math.round(pts[0].e1rm), 93); // best of 80x6 (92.9) and 70x10 (93.3)
  assert.equal(pts[1].e1rm, (90 * 36) / 33);
});

test('exerciseSeries ignores warm-ups, other exercises, discarded and unfinished workouts, and sorts by time', () => {
  const workouts = [
    w('late', 5, [s('b', 90, 5)]),
    w('early', 1, [s('b', 60, 5), s('b', 140, 1, 'warmup'), s('d', 10, 5)]),
    w('gone', 3, [s('b', 300, 1)], { status: 'discarded' }),
    w('open', 4, [s('b', 300, 1)], { ended_at: null }),
  ];
  const pts = exerciseSeries(bench, workouts);
  assert.deepEqual(pts.map((p) => p.workout_id), ['early', 'late']);
  assert.equal(pts[0].weight_kg, 60);
  assert.deepEqual(exerciseSeries(bench, []), []);
});

test('exerciseSeries for bodyweight_plus, reps_only and duration has no e1rm', () => {
  const pts = exerciseSeries(dip, [w('w1', 1, [s('d', 20, 6), s('d', null, 12)])]);
  assert.equal(pts[0].e1rm, undefined);
  assert.equal(pts[0].weight_kg, 20);
  assert.equal(pts[0].reps, 12);
  assert.equal(pts[0].volume, 120);
});

test('bestSet prefers e1RM, then weight, then reps, and avoids warm-ups', () => {
  const a = s('b', 80, 10); // 107
  const b = s('b', 90, 5); // 101
  assert.equal(bestSet(bench, [b, a]), a);
  const heavy = s('d', 30, 5);
  const light = s('d', 20, 12);
  assert.equal(bestSet(dip, [light, heavy]), heavy); // no e1rm, heavier wins
  const more = s('d', 20, 15);
  assert.equal(bestSet(dip, [light, more]), more); // same weight, more reps
  const warm = s('b', 200, 1, 'warmup');
  assert.equal(bestSet(bench, [warm, a]), a);
  assert.equal(bestSet(bench, [warm]), warm); // only warm-ups: use them
  assert.equal(bestSet(bench, []), undefined);
});

test('bestSetPerSession gives one best set per workout, oldest first', () => {
  const workouts = [
    w('w2', 2, [s('b', 90, 5), s('b', 70, 5)]),
    w('w1', 1, [s('b', 60, 10), s('b', 80, 6)]),
    w('w3', 3, [s('d', 10, 5)]),
  ];
  const rows = bestSetPerSession(bench, workouts);
  assert.deepEqual(rows.map((r) => [r.workout_id, r.set.weight_kg]), [['w1', 80], ['w2', 90]]);
});

test('liftTrend reports best, delta, points and sessions inside the range', () => {
  const workouts = [
    w('w0', 0, [s('b', 200, 1)]), // before the range
    w('w1', 1, [s('b', 80, 6)]),
    w('w2', 2, [s('b', 90, 6)]),
    w('w3', 3, [s('b', 85, 6)]),
  ];
  const t = liftTrend(bench, workouts, iso(DAY), iso(3 * DAY));
  assert.equal(t.sessions, 3);
  assert.equal(t.points.length, 3);
  assert.equal(Math.round(t.best), 105);
  assert.equal(t.best_set.weight_kg, 90);
  assert.ok(Math.abs(t.delta - ((85 * 36) / 31 - (80 * 36) / 31)) < 1e-9);
  const empty = liftTrend(bench, [], 0, DAY);
  assert.deepEqual(empty, { exercise: bench, best: 0, best_set: undefined, delta: 0, points: [], sessions: 0 });
});

// --------------------------------------------------------------------------------------------
// gymStats (upstream: gymStats)
// --------------------------------------------------------------------------------------------

test('gymStats summarises a range', () => {
  const workouts = [
    w('w1', 1, [s('b', 80, 6)]),
    w('w2', 8, [s('b', 85, 6)]),
    w('w3', 15, [s('b', 90, 6), s('d', 25, 6)]),
  ];
  const st = gymStats('4W', workouts, exercises, 16 * DAY);
  assert.equal(st.workouts, 3);
  assert.equal(st.lifts[0].exercise.id, 'b');
  assert.equal(Math.round(st.lifts[0].best), 105);
  assert.ok(st.lifts[0].delta > 0);
  assert.equal(st.most_trained[0].sessions, 3);
  assert.equal(st.muscles[0].group, 'chest');
  assert.equal(st.prs, 2);
  assert.equal(st.volume, 80 * 6 + 85 * 6 + 90 * 6 + 25 * 6);
  assert.equal(st.avg_duration_ms, 3_600_000);
  assert.equal(st.weeks, 4);
});

test('gymStats counts half sets for helper muscles of compound lifts', () => {
  const workouts = [w('w1', 1, [
    s('b', 80, 6), s('b', 80, 6), s('d', 10, 8), s('d', 10, 8, 'warmup'),
    s('f', 20, 12),
  ])];
  const fly = { ...bench, id: 'f', name: 'Chest Fly' };
  const st = gymStats('4W', workouts, [...exercises, fly], 2 * DAY);
  const per = new Map(st.muscles.map((m) => [m.group, m.sets_per_week * st.weeks]));
  // 2 bench + 1 dip + 1 fly working sets; the fly is isolation; the warm-up never counts.
  assert.equal(per.get('chest'), 4);
  assert.equal(per.get('triceps'), 1.5);
  assert.equal(per.get('shoulders'), 1.5);
  assert.equal(st.sets_per_week * st.weeks, 4);
});

test('gymStats uses the per-exercise helper choice over the guess', () => {
  const custom = [{ ...bench, secondary_muscles: ['triceps'] }];
  const st = gymStats('4W', [w('w1', 1, [s('b', 80, 6)])], custom, 2 * DAY);
  const per = new Map(st.muscles.map((m) => [m.group, m.sets_per_week * st.weeks]));
  assert.equal(per.get('triceps'), 0.5);
  assert.equal(per.get('shoulders'), 0);
  // An explicit empty list also wins over the guess.
  const none = gymStats('4W', [w('w1', 1, [s('b', 80, 6)])], [{ ...bench, secondary_muscles: [] }], 2 * DAY);
  assert.equal(new Map(none.muscles.map((m) => [m.group, m.sets_per_week])).get('triceps'), 0);
});

test('gymStats lists every tracked muscle even with no data, and handles empty input', () => {
  const st = gymStats('12W', [], [], 100 * DAY);
  assert.equal(st.workouts, 0);
  assert.equal(st.volume, 0);
  assert.equal(st.avg_duration_ms, 0);
  assert.equal(st.weeks, 12);
  assert.equal(st.sets_per_week, 0);
  assert.equal(st.muscles.length, 12);
  assert.ok(st.muscles.every((m) => m.sets_per_week === 0));
  assert.deepEqual(st.lifts, []);
  assert.deepEqual(st.most_trained, []);
  assert.deepEqual(st.progress, { exercises: [], muscles: [] });
  const all = gymStats('ALL', [], [], 100 * DAY);
  assert.equal(all.weeks, 1);
});

test('gymStats respects the range, discarded workouts and unknown exercises', () => {
  const workouts = [
    w('old', 1, [s('b', 100, 5)]),
    w('new', 40, [s('b', 100, 5), s('ghost', 100, 5)]),
    w('gone', 41, [s('b', 100, 5)], { status: 'discarded' }),
  ];
  const four = gymStats('4W', workouts, exercises, 42 * DAY);
  assert.equal(four.workouts, 1);
  assert.equal(four.volume, 100 * 5 * 2); // the unknown exercise still counts as volume (as upstream)
  assert.equal(four.most_trained.length, 1);
  const all = gymStats('ALL', workouts, exercises, 42 * DAY);
  assert.equal(all.workouts, 2);
  assert.equal(all.weeks, 41 / 7);
});

test('gymStats accepts ISO strings for now and a Map of exercises', () => {
  const st = gymStats('4W', [w('w1', 1, [s('b', 80, 6)])], new Map([['b', bench]]), iso(2 * DAY));
  assert.equal(st.workouts, 1);
});

test('gymStats: most trained ties are broken by name', () => {
  const squat = { id: 'q', name: 'Aaa', muscle_group: 'quads', kind: 'weight_reps' };
  const st = gymStats('4W', [w('w1', 1, [s('b', 80, 6), s('q', 80, 6)])], [bench, squat], 2 * DAY);
  assert.deepEqual(st.most_trained.map((m) => m.exercise.name), ['Aaa', 'Bench']);
});

// --------------------------------------------------------------------------------------------
// Sets per muscle
// --------------------------------------------------------------------------------------------

test('muscleSetCounts returns raw totals with helper half-sets, busiest first', () => {
  const workouts = [w('w1', 1, [s('b', 80, 6), s('b', 80, 6), s('d', 10, 8)])];
  const counts = new Map(muscleSetCounts(workouts, exercises).map((m) => [m.group, m.sets]));
  assert.equal(counts.get('chest'), 3);
  assert.equal(counts.get('triceps'), 1.5);
  assert.equal(counts.get('quads'), 0);
  assert.equal(muscleSetCounts(workouts, exercises)[0].group, 'chest');
});

test('weeklyMuscleSets splits sets by Madrid week', () => {
  // Madrid: Sunday 11 Oct 23:30 (21:30Z) is the old week, Monday 12 Oct 00:10 (22:10Z the day before) the new one.
  const sunday = { ...w('w1', 0, [s('b', 80, 6)]), started_at: '2026-10-11T21:30:00.000Z', ended_at: '2026-10-11T22:00:00.000Z' };
  const monday = { ...w('w2', 0, [s('b', 80, 6), s('b', 80, 6)]), started_at: '2026-10-11T22:10:00.000Z', ended_at: '2026-10-11T23:00:00.000Z' };
  const weeks = weeklyMuscleSets([sunday, monday], exercises, { now: '2026-10-14T10:00:00Z', weeks: 2 });
  assert.deepEqual(weeks.map((x) => x.week), ['2026-10-05', '2026-10-12']);
  const chest = (week) => week.muscles.find((m) => m.group === 'chest').sets;
  assert.equal(chest(weeks[0]), 1);
  assert.equal(chest(weeks[1]), 2);
  assert.equal(weeklyMuscleSets([], exercises).length, 4);
});

// --------------------------------------------------------------------------------------------
// Progress rates (upstream: progressRates)
// --------------------------------------------------------------------------------------------

test('progressRates ranks lifts by fitted e1RM change per month and needs enough sessions', () => {
  const row = { ...bench, id: 'r', name: 'Row', muscle_group: 'upper_back' };
  const days = [0, 7, 14, 21, 28];
  const workouts = days.map((d, i) => w(`p${d}`, d, [
    s('b', 100 + i * 2.5, 5), // bench climbing
    { ...s('r', 80 - i, 8), exercise_order: 1 }, // row slipping
    ...(d === 0 ? [s('d', 20, 6)] : []), // too few sessions for a dip trend, and not loaded anyway
  ]));
  const p = progressRates([bench, row, dip], workouts);
  assert.deepEqual(p.exercises.map((e) => e.exercise.id), ['b', 'r']);
  assert.ok(p.exercises[0].rate_per_month > 0);
  assert.ok(p.exercises[1].rate_per_month < 0);
  assert.deepEqual(p.muscles.map((m) => m.group), ['chest', 'upper_back']);
  assert.equal(p.exercises[0].sessions, 5);
  assert.equal(p.exercises[0].from, iso(0));
  assert.equal(p.exercises[0].to, iso(28 * DAY));
});

test('progressRates: shrink and exact value for a perfectly linear lift', () => {
  // e1RM 100, 110, 120, 130, 140 on days 0, 10, 20, 30, 40 (1 rep, so e1RM = weight).
  const workouts = [0, 10, 20, 30, 40].map((d, i) => w(`p${i}`, d, [s('b', 100 + i * 10, 1)]));
  const p = progressRates([bench], workouts);
  // slope 1 kg/day -> 30 kg/month over mean 120 = 25 %, shrunk by 5 / 9.
  assert.ok(Math.abs(p.exercises[0].rate_per_month - 25 * (5 / 9)) < 1e-9);
});

test('progressRates needs 4 sessions over 21 days and skips vague muscle groups', () => {
  const fewDays = [0, 5, 10, 15].map((d, i) => w(`a${i}`, d, [s('b', 100 + i, 5)]));
  assert.deepEqual(progressRates([bench], fewDays).exercises, []); // spans 15 days
  const fewSessions = [0, 10, 30].map((d, i) => w(`b${i}`, d, [s('b', 100 + i, 5)]));
  assert.deepEqual(progressRates([bench], fewSessions).exercises, []);
  const vague = { ...bench, muscle_group: 'full_body' };
  const enough = [0, 10, 20, 30].map((d, i) => w(`c${i}`, d, [s('b', 100 + i, 5)]));
  const p = progressRates([vague], enough);
  assert.equal(p.exercises.length, 1);
  assert.deepEqual(p.muscles, []);
  assert.deepEqual(progressRates([], []), { exercises: [], muscles: [] });
});

test('progressRates ignores bodyweight_plus exercises and flat lifts give rate 0', () => {
  const flat = [0, 10, 20, 30].map((d, i) => w(`f${i}`, d, [s('b', 100, 5), s('d', 10 + i, 5)]));
  const p = progressRates(exercises, flat);
  assert.deepEqual(p.exercises.map((e) => e.exercise.id), ['b']);
  assert.equal(p.exercises[0].rate_per_month, 0);
});

// --------------------------------------------------------------------------------------------
// Time zone and weeks
// --------------------------------------------------------------------------------------------

test('the time zone is Europe/Madrid and toMillis accepts ISO, numbers and Dates', () => {
  assert.equal(TIME_ZONE, 'Europe/Madrid');
  assert.equal(toMillis('2026-10-15T16:00:00.000Z'), Date.UTC(2026, 9, 15, 16));
  assert.equal(toMillis(5), 5);
  assert.equal(toMillis(new Date(7)), 7);
  assert.ok(Number.isNaN(toMillis(null)));
  assert.ok(Number.isNaN(toMillis(undefined)));
  assert.ok(Number.isNaN(toMillis('not a date')));
});

test('weeks start on Monday (upstream: 15 Oct 2026 is a Thursday, Monday is the 12th)', () => {
  const now = '2026-10-15T16:00:00.000Z'; // Thursday 18:00 in Madrid
  assert.equal(weekKey(now), '2026-10-12');
  assert.equal(weekKey('2026-10-12T10:00:00Z'), '2026-10-12');
  assert.equal(weekKey('2026-10-11T10:00:00Z'), '2026-10-05'); // Sunday
});

test('week boundary around midnight in summer time (UTC+2)', () => {
  // Sunday 11 Oct 23:59 Madrid = 21:59Z; Monday 12 Oct 00:00 Madrid = 22:00Z (still Sunday in UTC).
  assert.equal(weekKey('2026-10-11T21:59:59.999Z'), '2026-10-05');
  assert.equal(weekKey('2026-10-11T22:00:00.000Z'), '2026-10-12');
  assert.equal(dayKey('2026-10-11T22:00:00.000Z'), '2026-10-12');
  assert.equal(iso(weekStart('2026-10-11T22:00:00.000Z')), '2026-10-11T22:00:00.000Z');
});

test('week boundary around midnight in winter time (UTC+1)', () => {
  // Sunday 11 Jan 23:59 Madrid = 22:59Z; Monday 12 Jan 00:00 Madrid = 23:00Z.
  assert.equal(weekKey('2026-01-11T22:59:59.999Z'), '2026-01-05');
  assert.equal(weekKey('2026-01-11T23:00:00.000Z'), '2026-01-12');
  assert.equal(iso(weekStart('2026-01-14T12:00:00Z')), '2026-01-11T23:00:00.000Z');
});

test('week boundaries across the spring clock change (29 Mar 2026, 02:00 becomes 03:00)', () => {
  assert.equal(weekKey('2026-03-29T21:59:00Z'), '2026-03-23'); // Sunday 23:59 local
  assert.equal(weekKey('2026-03-29T22:00:00Z'), '2026-03-30'); // Monday 00:00 local
  assert.equal(weekKey('2026-03-29T00:30:00Z'), '2026-03-23'); // Sunday 01:30 local, before the change
  assert.equal(iso(startOfDayMs('2026-03-23')), '2026-03-22T23:00:00.000Z'); // winter offset
  assert.equal(iso(startOfDayMs('2026-03-30')), '2026-03-29T22:00:00.000Z'); // summer offset
  assert.equal(iso(startOfDayMs('2026-03-29')), '2026-03-28T23:00:00.000Z'); // the 23-hour day starts in winter time
});

test('week boundaries across the autumn clock change (25 Oct 2026, 03:00 becomes 02:00)', () => {
  assert.equal(weekKey('2026-10-25T21:59:00Z'), '2026-10-19'); // Sunday 22:59 local (UTC+1 now)
  assert.equal(weekKey('2026-10-25T22:59:00Z'), '2026-10-19'); // Sunday 23:59 local
  assert.equal(weekKey('2026-10-25T23:00:00Z'), '2026-10-26'); // Monday 00:00 local
  assert.equal(iso(startOfDayMs('2026-10-25')), '2026-10-24T22:00:00.000Z'); // the 25-hour day starts in summer time
  assert.equal(iso(startOfDayMs('2026-10-26')), '2026-10-25T23:00:00.000Z');
});

test('addDaysToKey is calendar arithmetic across months, years and clock changes', () => {
  assert.equal(addDaysToKey('2026-03-30', -7), '2026-03-23');
  assert.equal(addDaysToKey('2026-03-23', 7), '2026-03-30');
  assert.equal(addDaysToKey('2026-12-28', 7), '2027-01-04');
  assert.equal(addDaysToKey('2028-02-28', 1), '2028-02-29');
  assert.equal(weekKey('2027-01-01T12:00:00Z'), '2026-12-28'); // Friday
});

// --------------------------------------------------------------------------------------------
// Weekly load and streak (upstream: dashboard/activity, gym part)
// --------------------------------------------------------------------------------------------

// Thursday 15 Oct 2026, 18:00 Madrid. Madrid is UTC+2 on these dates.
const NOW = '2026-10-15T16:00:00.000Z';
const at = (y, m, d, h = 12) => iso(Date.UTC(y, m - 1, d, h - 2));
const session = (startIso, minutes = 60, extra = {}) => ({
  id: startIso, name: 'ANT', started_at: startIso,
  ended_at: iso(Date.parse(startIso) + minutes * 60000), status: 'done', sets: [], ...extra,
});

test('weeklyLoad sums minutes x assumed RPE per week, oldest first', () => {
  const load = weeklyLoad([session(at(2026, 10, 13), 60), session(at(2026, 10, 7), 45)], NOW, 2);
  assert.deepEqual(load.map((x) => x.week), ['2026-10-05', '2026-10-12']);
  assert.equal(load[1].load, 60 * GYM_ASSUMED_RPE);
  assert.equal(load[1].sessions, 1);
  assert.equal(load[0].load, 45 * GYM_ASSUMED_RPE);
  assert.equal(GYM_ASSUMED_RPE, 7);
});

test('weeklyLoad lists empty weeks, ignores discarded/unfinished/out-of-range workouts and defaults to 8 weeks', () => {
  const load = weeklyLoad([
    session(at(2026, 10, 13), 60, { status: 'discarded' }),
    session(at(2026, 10, 13), 60, { ended_at: null }),
    session(at(2026, 1, 13), 60), // far outside the window
  ], NOW);
  assert.equal(load.length, 8);
  assert.ok(load.every((x) => x.load === 0 && x.sessions === 0));
  assert.deepEqual(weeklyLoad([], NOW, 0), []);
  assert.equal(weeklyLoad([], NOW, 1)[0].start, '2026-10-11T22:00:00.000Z');
});

test('weeklyLoad puts workouts on the right side of a Madrid midnight and a clock change', () => {
  const sundayNight = session('2026-03-29T21:30:00.000Z', 30); // Sun 29 Mar 23:30 Madrid
  const mondayJustAfter = session('2026-03-29T22:10:00.000Z', 30); // Mon 30 Mar 00:10 Madrid
  const load = weeklyLoad([sundayNight, mondayJustAfter], '2026-04-01T10:00:00Z', 3);
  assert.deepEqual(load.map((x) => x.week), ['2026-03-16', '2026-03-23', '2026-03-30']);
  assert.deepEqual(load.map((x) => x.sessions), [0, 1, 1]);
  assert.deepEqual(load.map((x) => x.start), [
    '2026-03-15T23:00:00.000Z',
    '2026-03-22T23:00:00.000Z',
    '2026-03-29T22:00:00.000Z',
  ]);
});

test('weekStreak counts consecutive weeks without breaking on an empty current week', () => {
  const ws = [session(at(2026, 10, 6)), session(at(2026, 9, 29)), session(at(2026, 9, 15))];
  assert.equal(weekStreak(ws, NOW), 2);
  assert.equal(weekStreak([...ws, session(at(2026, 10, 14))], NOW), 3);
  assert.equal(weekStreak([], NOW), 0);
  assert.equal(weekStreak([session(at(2026, 8, 1))], NOW), 0);
});

test('weekStreak ignores discarded and unfinished workouts and works across the clock changes', () => {
  const ws = [
    session(at(2026, 10, 6), 60, { status: 'discarded' }),
    session(at(2026, 9, 29), 60, { ended_at: null }),
  ];
  assert.equal(weekStreak(ws, NOW), 0);
  // One workout per week over the spring change: 16, 23 and 30 March, 6 April.
  const spring = ['2026-03-17T10:00:00Z', '2026-03-24T10:00:00Z', '2026-03-31T10:00:00Z', '2026-04-07T10:00:00Z'].map((d) => session(d));
  assert.equal(weekStreak(spring, '2026-04-08T10:00:00Z'), 4);
  // And over the autumn one: 19 Oct, 26 Oct and 2 Nov.
  const autumn = ['2026-10-20T10:00:00Z', '2026-10-27T10:00:00Z', '2026-11-03T10:00:00Z'].map((d) => session(d));
  assert.equal(weekStreak(autumn, '2026-11-04T10:00:00Z'), 3);
});
