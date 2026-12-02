import assert from 'node:assert/strict';
import { createGymService } from '../src/gym.js';

// Synthetic training data only. Instants live in 2030; the service clock is fixed after them.
export const gymNow = Date.UTC(2030, 5, 1);
export const at = (day, hour = 10, minute = 0) => new Date(Date.UTC(2030, 0, day, hour, minute)).toISOString();
const time = value => new Date(value).getTime();

export const exercise = (fields = {}) => ({ id: crypto.randomUUID(), name: 'Synthetic Press', kind: 'weight_reps',
  muscle_group: 'chest', secondary_muscles: ['triceps'], rest_seconds: 120, status: 'active', updated_at: at(1), ...fields });
export const template = (exerciseId, fields = {}) => ({ id: crypto.randomUUID(), name: 'Synthetic Push', folder: null,
  exercises: [{ exercise_id: exerciseId, sets: 3, rest_seconds: null }], status: 'active', updated_at: at(1), ...fields });
export const set = (exerciseId, fields = {}) => ({ id: crypto.randomUUID(), exercise_id: exerciseId, exercise_order: 0,
  set_number: 1, kind: 'normal', weight_kg: 80, reps: 10, seconds: null, rpe: null, notes: null, completed_at: at(2, 10, 5), ...fields });
export const workout = (sets, fields = {}) => ({ id: crypto.randomUUID(), name: 'Synthetic Push', started_at: at(2),
  ended_at: at(2, 11), template_id: null, notes: null, source: 'app', external_id: null, status: 'done', updated_at: at(2, 11),
  sets, ...fields });

// Walks GET /changes page by page and returns every item received, in order.
export async function allChanges(gym, owner, limit = 100, cursor = undefined) {
  const items = [];
  for (let pages = 0; pages < 1000; pages++) {
    const page = await gym.changes(owner, { limit, ...(cursor === undefined ? {} : { cursor }) });
    const count = page.exercises.length + page.templates.length + page.workouts.length;
    assert.ok(count <= limit);
    items.push(...page.exercises.map(item => ({ type: 'exercise', item })), ...page.templates.map(item => ({ type: 'template', item })),
      ...page.workouts.map(item => ({ type: 'workout', item })));
    cursor = page.next_cursor;
    if (!page.has_more) return { items, cursor };
    assert.ok(count > 0, 'a page with has_more must make progress');
  }
  throw new Error('changes never finished');
}

// pg adapter for gymOperations' `transaction`: the statements run on one client between BEGIN and
// COMMIT (repeatable read for reads), exactly like Neon's non-interactive transactions.
export function pgTransaction(acquire) {
  return async (statements, { readOnly = false } = {}) => {
    const { client, release } = await acquire();
    try {
      await client.query(readOnly ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
      const results = [];
      for (const { text, values } of statements) results.push((await client.query(text, values)).rows);
      await client.query('COMMIT');
      return results;
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { release(); }
  };
}

// One storage scenario for the gym sync, executed against the in-memory simulator and against
// real PostgreSQL (also with the runtime role), so the simulator cannot drift from the SQL.
export async function exerciseGymStorage(storage, owner, stranger) {
  const gym = createGymService(storage, () => gymNow);
  const sync = body => gym.sync(owner, body);
  const ids = list => list.map(item => item.id);

  // Exercises: created, replayed (stale), older (stale), newer (replaced as a whole).
  const bench = exercise({ name: 'Synthetic Bench' });
  const squat = exercise({ name: 'Synthetic Squat', muscle_group: 'quads', secondary_muscles: null, rest_seconds: null });
  let result = await sync({ exercises: [bench, squat] });
  assert.deepEqual(result.accepted.exercises, ids([bench, squat]));
  assert.deepEqual(result.rejected, []);
  assert.equal(result.server_time, new Date(gymNow).toISOString());
  assert.deepEqual(result.current, { exercises: [], templates: [], workouts: [] }); // nothing was stale
  result = await sync({ exercises: [bench, squat] });
  assert.deepEqual([result.accepted.exercises, result.stale.exercises], [[], ids([bench, squat])]);
  result = await sync({ exercises: [{ ...bench, name: 'Older edit', updated_at: at(1, 9) }] });
  assert.deepEqual(result.stale.exercises, [bench.id]);
  // A stale answer comes with the stored version, so the phone can replace its losing edit.
  assert.deepEqual(result.current, { exercises: [{ ...bench, updated_at: new Date(bench.updated_at).toISOString() }],
    templates: [], workouts: [] });
  const renamed = { ...bench, name: 'Synthetic Bench Press', secondary_muscles: ['triceps', 'shoulders'], rest_seconds: 90,
    updated_at: at(1, 11) };
  assert.deepEqual((await sync({ exercises: [renamed] })).accepted.exercises, [bench.id]);
  let exercises = (await gym.listExercises(owner)).exercises;
  assert.deepEqual(exercises.map(item => item.name), ['Synthetic Bench Press', 'Synthetic Squat']);
  assert.deepEqual(exercises[0], { ...renamed, updated_at: new Date(renamed.updated_at).toISOString() });
  assert.deepEqual([exercises[1].secondary_muscles, exercises[1].rest_seconds], [null, null]);
  // Another owner can never take over an id: reported, and the original stays untouched.
  result = await gym.sync(stranger, { exercises: [{ ...bench, name: 'Stolen', updated_at: at(3) }] });
  assert.deepEqual(result.rejected, [{ type: 'exercise', id: bench.id, reason: 'id_conflict' }]);
  assert.equal((await gym.listExercises(owner)).exercises[0].name, 'Synthetic Bench Press');
  assert.deepEqual((await gym.listExercises(stranger)).exercises, []);

  // Templates: every referenced exercise must exist for this owner.
  const strangerExercise = exercise({ name: 'Stranger exercise' });
  await gym.sync(stranger, { exercises: [strangerExercise] });
  const push = template(bench.id, { exercises: [{ exercise_id: bench.id, sets: 3, rest_seconds: 120 },
    { exercise_id: squat.id, sets: 2, rest_seconds: null }], folder: 'Synthetic folder' });
  const broken = template(crypto.randomUUID());
  const foreign = template(strangerExercise.id);
  result = await sync({ templates: [push, broken, foreign] });
  assert.deepEqual(result.accepted.templates, [push.id]);
  assert.deepEqual(result.rejected, [{ type: 'template', id: broken.id, reason: 'unknown_exercise' },
    { type: 'template', id: foreign.id, reason: 'unknown_exercise' }]);

  // Workouts carry all their sets.
  const [s1, s2, s3] = [1, 2, 3].map(number => set(bench.id, { set_number: number, weight_kg: 80 + number * 2.5 }));
  const w1 = workout([s1, s2, s3], { template_id: push.id, notes: 'Synthetic notes' });
  assert.deepEqual((await sync({ workouts: [w1] })).accepted.workouts, [w1.id]);
  const listed = async () => (await gym.listWorkouts(owner, { from: at(1), to: at(28), include_sets: true, status: 'all' })).workouts;
  let [stored] = await listed();
  assert.deepEqual(stored.sets.map(item => item.id), ids([s1, s2, s3]));
  assert.equal(stored.sets[0].weight_kg, 82.5);
  assert.equal(stored.template_id, push.id);
  // Same version again: stale, and its different sets are ignored.
  result = await sync({ workouts: [{ ...w1, sets: [s1] }] });
  assert.deepEqual(result.stale.workouts, [w1.id]);
  assert.equal((await listed())[0].sets.length, 3);
  // `current` holds the stored workout with ALL its active sets, in the GET /changes shape.
  assert.deepEqual(result.current.workouts, [stored]);
  assert.deepEqual([result.current.exercises, result.current.templates], [[], []]);
  // Newer version: s1 edited, s2 missing (discarded, not deleted), s4 new.
  const s4 = set(squat.id, { exercise_order: 1, set_number: 1, kind: 'warmup', weight_kg: 2.26796, reps: 12, rpe: 7.5 });
  const edited = { ...w1, updated_at: at(2, 12), name: 'Synthetic Push edited', sets: [{ ...s1, reps: 8 }, s3, s4] };
  assert.deepEqual((await sync({ workouts: [edited] })).accepted.workouts, [w1.id]);
  [stored] = await listed();
  assert.equal(stored.name, 'Synthetic Push edited');
  assert.deepEqual(stored.sets.map(item => item.id), ids([s1, s3, s4]));
  assert.deepEqual([stored.sets[0].reps, stored.sets[2].weight_kg, stored.sets[2].rpe, stored.sets[2].kind], [8, 2.26796, 7.5, 'warmup']);
  // A set that comes back is active again.
  const restored = { ...edited, updated_at: at(2, 13), sets: [...edited.sets, s2] };
  await sync({ workouts: [restored] });
  assert.equal((await listed())[0].sets.length, 4);
  await sync({ workouts: [{ ...restored, updated_at: at(2, 14), sets: [{ ...s1, reps: 8 }, s3, s4] }] });

  // Rejections: each item on its own, nothing stored for the rejected ones.
  const stolenSet = workout([{ ...s1 }], { started_at: at(3), ended_at: at(3, 11), updated_at: at(3, 11) });
  const unknownTemplate = workout([set(bench.id)], { template_id: crypto.randomUUID(), started_at: at(4), ended_at: at(4, 11) });
  const foreignExercise = workout([set(strangerExercise.id)], { started_at: at(5), ended_at: at(5, 11) });
  const fine = workout([set(squat.id, { weight_kg: 100, reps: 5 })], { started_at: at(6), ended_at: at(6, 11), updated_at: at(6, 11) });
  result = await sync({ workouts: [stolenSet, unknownTemplate, foreignExercise, fine] });
  assert.deepEqual(result.accepted.workouts, [fine.id]);
  assert.deepEqual(result.rejected, [{ type: 'workout', id: stolenSet.id, reason: 'id_conflict' },
    { type: 'workout', id: unknownTemplate.id, reason: 'unknown_template' },
    { type: 'workout', id: foreignExercise.id, reason: 'unknown_exercise' }]);
  assert.deepEqual((await listed()).map(item => item.id), [w1.id, fine.id]);
  result = await gym.sync(stranger, { workouts: [{ ...w1, updated_at: at(9), sets: [] }] });
  assert.deepEqual(result.rejected, [{ type: 'workout', id: w1.id, reason: 'id_conflict' }]);
  assert.deepEqual(result.current.workouts, []); // another owner's row is never returned
  result = await gym.sync(stranger, { workouts: [{ ...w1, updated_at: at(1), sets: [] }] }); // older than the stored one
  assert.deepEqual([result.rejected, result.current.workouts], [[{ type: 'workout', id: w1.id, reason: 'id_conflict' }], []]);

  // external_id is unique per owner (a reimport does not duplicate), not across owners.
  const imported = workout([set(bench.id, { weight_kg: 60 })], { source: 'hevy', external_id: 'hevy:2030-01-07T09:00:00Z',
    started_at: at(7, 9), ended_at: at(7, 10), updated_at: at(7, 10) });
  assert.deepEqual((await sync({ workouts: [imported] })).accepted.workouts, [imported.id]);
  const duplicate = { ...imported, id: crypto.randomUUID(), sets: [set(bench.id)] };
  assert.deepEqual((await sync({ workouts: [duplicate] })).rejected,
    [{ type: 'workout', id: duplicate.id, reason: 'external_id_conflict' }]);
  const strangerImport = { ...duplicate, id: crypto.randomUUID(), sets: [set(strangerExercise.id)] };
  assert.deepEqual((await gym.sync(stranger, { workouts: [strangerImport] })).accepted.workouts, [strangerImport.id]);

  // One batch can create an exercise and use it straight away (exercises are saved first).
  const row = exercise({ name: 'Synthetic Row', muscle_group: 'upper_back', updated_at: at(8) });
  const pull = workout([set(row.id, { weight_kg: 70 })], { name: 'Synthetic Pull', started_at: at(8), ended_at: at(8, 11), updated_at: at(8, 11) });
  result = await sync({ workouts: [pull], exercises: [row] });
  assert.deepEqual([result.accepted.exercises, result.accepted.workouts], [[row.id], [pull.id]]);

  // A discarded workout keeps its rows but leaves the default lists and the exercise history.
  await sync({ workouts: [{ ...fine, status: 'discarded', updated_at: at(6, 12) }] });
  assert.deepEqual((await gym.listWorkouts(owner, { from: at(1), to: at(28) })).workouts.map(item => item.id), [w1.id, imported.id, pull.id]);
  assert.deepEqual((await gym.listWorkouts(owner, { from: at(6), to: at(7), status: 'discarded' })).workouts.map(item => item.id), [fine.id]);
  assert.equal((await gym.listWorkouts(owner, { from: at(1), to: at(28) })).workouts[0].sets, undefined);
  assert.equal((await gym.listWorkouts(owner, { from: at(1), to: at(28), limit: 1 })).truncated, true);
  // Newest first: a limit keeps the latest workouts.
  const newest = await gym.listWorkouts(owner, { from: at(1), to: at(28), order: 'newest', limit: 2 });
  assert.deepEqual([newest.workouts.map(item => item.id), newest.truncated], [[pull.id, imported.id], true]);

  // Exercise history: active sets in done workouts, oldest first, with the workout start.
  const history = await gym.exerciseHistory(owner, { exercise_id: bench.id });
  assert.deepEqual(history.sets.map(item => [item.workout_id, item.started_at, item.ended_at, item.weight_kg]),
    [[w1.id, at(2), at(2, 11), 82.5], [w1.id, at(2), at(2, 11), 87.5], [imported.id, at(7, 9), at(7, 10), 60]]);
  assert.deepEqual((await gym.exerciseHistory(owner, { exercise_id: squat.id })).sets.map(item => item.id), [s4.id]);
  assert.deepEqual((await gym.exerciseHistory(stranger, { exercise_id: bench.id })).sets, []);
  assert.deepEqual((await gym.listExercises(owner, { status: 'all' })).exercises.map(item => item.name),
    ['Synthetic Bench Press', 'Synthetic Row', 'Synthetic Squat']);

  // Changes: each item once, in its latest version, only this owner's, workouts with active sets.
  const everything = await allChanges(gym, owner);
  assert.deepEqual(everything.items.map(entry => `${entry.type}:${entry.item.id}`).sort(),
    [bench, squat, row].map(item => `exercise:${item.id}`).concat([`template:${push.id}`],
      [w1, fine, imported, pull].map(item => `workout:${item.id}`)).sort());
  const latest = everything.items.find(entry => entry.item.id === w1.id).item;
  assert.deepEqual(latest.sets.map(item => item.id), ids([s1, s3, s4]));
  assert.equal(latest.updated_at, at(2, 14));
  assert.equal(everything.items.find(entry => entry.item.id === fine.id).item.status, 'discarded');
  // Received order: the edit of w1 came after the first save of `fine`... and so on; it is the
  // server's receive order, so the most recently stored item is last.
  assert.equal(everything.items.at(-1).item.id, fine.id);
  // Nothing new: the same cursor returns nothing and stays valid.
  const quiet = await gym.changes(owner, { cursor: everything.cursor });
  assert.deepEqual([quiet.exercises, quiet.templates, quiet.workouts, quiet.has_more, quiet.next_cursor],
    [[], [], [], false, everything.cursor]);
  // A later edit appears after the old cursor, exactly once.
  await sync({ exercises: [{ ...renamed, status: 'archived', updated_at: at(9) }] });
  const later = await allChanges(gym, owner, 100, everything.cursor);
  assert.deepEqual(later.items.map(entry => [entry.item.id, entry.item.status]), [[bench.id, 'archived']]);
  assert.deepEqual((await gym.listExercises(owner)).exercises.map(item => item.name), ['Synthetic Row', 'Synthetic Squat']);
  const strangerChanges = await allChanges(gym, stranger);
  assert.deepEqual(strangerChanges.items.map(entry => entry.item.id).sort(), [strangerExercise.id, strangerImport.id].sort());

  // Many items received in the same request (same transaction, same instant), read in small
  // pages: every one exactly once, none skipped, none repeated.
  const batch = Array.from({ length: 30 }, (_, index) => exercise({ name: `Synthetic batch ${String(index).padStart(2, '0')}`,
    updated_at: at(10) }));
  const batchWorkouts = Array.from({ length: 5 }, (_, index) => workout([set(batch[index].id), set(batch[index].id, { set_number: 2 })],
    { started_at: at(11, index + 6), ended_at: at(11, index + 7), updated_at: at(11, index + 7) }));
  result = await sync({ exercises: batch, workouts: batchWorkouts });
  assert.equal(result.accepted.exercises.length + result.accepted.workouts.length, 35);
  const paged = await allChanges(gym, owner, 7, later.cursor);
  assert.deepEqual(paged.items.map(entry => entry.item.id), [...ids(batch), ...ids(batchWorkouts)]);
  assert.ok(paged.items.filter(entry => entry.type === 'workout').every(entry => entry.item.sets.length === 2));
  for (const size of [1, 3, 35, 200]) {
    const pages = await allChanges(gym, owner, size, later.cursor);
    assert.deepEqual(pages.items.map(entry => entry.item.id), [...ids(batch), ...ids(batchWorkouts)], `page size ${size}`);
  }
  assert.ok(time(at(11)) < gymNow);
  return { bench, squat, w1, push };
}
