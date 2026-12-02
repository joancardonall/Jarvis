import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { parseCsv, parseHevy, localToUtc, parseHevyTime, deterministicUuid, planImport, syncBatches, importHevy,
  importArguments, formatReport, HEVY_COLUMNS } from '../scripts/hevy-import.js';
import { uuid } from '../src/validation.js';
import { memoryGym } from './memory-gym.js';
import { exercise as gymExercise } from './gym-storage.js';
import { createGymService } from '../src/gym.js';
import { computePersonalRecords, gymStats } from '../src/gym-calc.js';
import { createCoachService } from '../src/gym-coach.js';
import { ownerA, ownerB } from './helpers.js';

// Synthetic Hevy export written for these tests (invented workouts, no real data).
const fixture = await readFile(new URL('./fixtures/hevy-synthetic.csv', import.meta.url), 'utf8');
const header = HEVY_COLUMNS.join(',');
const cells = (fields = {}, columns = HEVY_COLUMNS) => columns.map(name => ({ title: 'Synthetic', start_time: '15 Jan 2030, 18:00',
  end_time: '15 Jan 2030, 19:00', exercise_title: 'Bench Press (Barbell)', set_index: '0', set_type: 'normal',
  weight_kg: '60', reps: '8', ...fields })[name] ?? '');
const quote = value => (value === '' ? '' : `"${value.replaceAll('"', '""')}"`);
const row = (fields = {}, columns = HEVY_COLUMNS) => cells(fields, columns).map(quote).join(',');
const csv = (...rows) => [header, ...rows].join('\n');
// The service clock is after every synthetic date (2030), as in the gym tests.
const clock = () => Date.UTC(2031, 0, 1);
const zone = 'Europe/Madrid';

test('CSV parser: quotes, escaped quotes, commas and line breaks inside quotes, BOM, CRLF, emoji', () => {
  const text = '﻿a,b,c\r\n"x, y","say ""hi""","two\r\nlines"\r\n💪,,"" \n';
  assert.throws(() => parseCsv(text), /unexpected_quote/); // `"" ` : text after a closing quote
  const records = parseCsv('﻿a,b,c\r\n"x, y","say ""hi""","two\r\nlines"\r\n💪,,""\r\n');
  assert.deepEqual(records.map(record => record.fields), [['a', 'b', 'c'], ['x, y', 'say "hi"', 'two\r\nlines'], ['💪', '', '']]);
  assert.deepEqual(records.map(record => record.line), [1, 2, 4]);
  assert.deepEqual(parseCsv('a,b\n1,2').map(record => record.fields), [['a', 'b'], ['1', '2']]);
  assert.throws(() => parseCsv('a,b\n"open,2\n'), /unterminated_quote/);
  assert.throws(() => parseCsv('a,b\nx"y,2\n'), /unexpected_quote/);
});

test('local times are converted to UTC in winter, in summer and at both clock changes', () => {
  const at = text => localToUtc(parseHevyTime(text), zone);
  // Winter (CET, UTC+1) and summer (CEST, UTC+2).
  assert.deepEqual(at('30 Nov 2026, 15:46'), { instant: new Date('2026-11-30T14:46:00Z'), adjustment: 'none' });
  assert.deepEqual(at('15 Jul 2030, 09:30'), { instant: new Date('2030-07-15T07:30:00Z'), adjustment: 'none' });
  // Spring change, 31 Mar 2030: 02:00 jumps to 03:00. 01:59 is still winter; 02:30 does not
  // exist and moves forward one hour (03:30 summer time); 03:00 is summer time.
  assert.deepEqual(at('31 Mar 2030, 01:59'), { instant: new Date('2030-03-31T00:59:00Z'), adjustment: 'none' });
  assert.deepEqual(at('31 Mar 2030, 02:30'), { instant: new Date('2030-03-31T01:30:00Z'), adjustment: 'gap' });
  assert.deepEqual(at('31 Mar 2030, 03:00'), { instant: new Date('2030-03-31T01:00:00Z'), adjustment: 'none' });
  // Autumn change, 27 Oct 2030: 03:00 goes back to 02:00, so 02:15 happens twice; the first
  // (summer time, UTC+2) is used. 01:59 and 03:00 are unambiguous.
  assert.deepEqual(at('27 Oct 2030, 02:15'), { instant: new Date('2030-10-27T00:15:00Z'), adjustment: 'ambiguous' });
  assert.deepEqual(at('27 Oct 2030, 01:59'), { instant: new Date('2030-10-26T23:59:00Z'), adjustment: 'none' });
  assert.deepEqual(at('27 Oct 2030, 03:00'), { instant: new Date('2030-10-27T02:00:00Z'), adjustment: 'none' });
  // Another zone, and a zone without daylight saving.
  assert.equal(localToUtc(parseHevyTime('15 Jul 2030, 09:30'), 'America/New_York').instant.toISOString(), '2030-07-15T13:30:00.000Z');
  assert.equal(localToUtc(parseHevyTime('15 Jul 2030, 09:30'), 'UTC').instant.toISOString(), '2030-07-15T09:30:00.000Z');
  // Format: day, English month, year, 24 h time; impossible dates are refused.
  assert.deepEqual(parseHevyTime('1 Feb 2030, 7:05'), { year: 2030, month: 2, day: 1, hour: 7, minute: 5, second: 0 });
  for (const bad of ['31 Feb 2030, 10:00', '15 Foo 2030, 10:00', '2030-01-15 10:00', '15 Jan 2030 10:00', '15 Jan 2030, 24:00', '']) {
    assert.equal(parseHevyTime(bad), null, bad);
  }
});

test('the synthetic export is grouped into workouts with mapped sets', () => {
  const { workouts, errors, stats } = parseHevy(fixture);
  assert.deepEqual(errors, []);
  assert.deepEqual(stats, { rows: 12, distance_rows: 1, superset_rows: 3, exercise_notes: 1, ambiguous_times: 2, skipped_times: 1,
    missing_end_times: 0 });
  // Sorted by start; a workout is every row with the same start time and title.
  assert.deepEqual(workouts.map(item => [item.title, item.started_at, item.ended_at, item.external_id]), [
    ['Synthetic Push 💪', '2030-01-15T17:00:00.000Z', '2030-01-15T18:05:00.000Z', 'hevy:2030-01-15T17:00:00.000Z'],
    ['Synthetic Pull', '2030-03-31T01:30:00.000Z', '2030-03-31T01:30:00.000Z', 'hevy:2030-03-31T01:30:00.000Z'],
    ['Synthetic Legs', '2030-07-15T07:30:00.000Z', '2030-07-15T08:40:00.000Z', 'hevy:2030-07-15T07:30:00.000Z'],
    ['Synthetic Late', '2030-10-27T00:15:00.000Z', '2030-10-27T00:45:00.000Z', 'hevy:2030-10-27T00:15:00.000Z']]);
  const [push, pull, legs] = workouts;
  assert.equal(push.notes, 'Invented session, with a comma\nand a second line');
  // Exercise order = first appearance; an exercise that comes back keeps its order and its sets
  // continue their numbering. set_type dropset -> drop; empty cells -> null; "100.0" -> 100.
  assert.deepEqual(push.exercises.map(item => [item.name, item.order]), [['Bench Press (Barbell)', 0], ['Triceps Pushdown (Cable)', 1]]);
  assert.deepEqual(push.sets.map(set => [set.exercise_order, set.set_number, set.kind, set.weight_kg, set.reps, set.rpe, set.notes]), [
    [0, 1, 'warmup', 40, 12, null, 'Keep elbows "tucked"'], [0, 2, 'normal', 62.5, 8, 8, null],
    [1, 1, 'normal', 25, 12, null, null], [0, 3, 'failure', 2.26796, 15, 9.5, null]]);
  assert.deepEqual(pull.exercises.map(item => item.name), ['Pull Up', 'Bent Over Row (Barbell)']); // "pull up" is the same exercise
  assert.deepEqual(pull.sets.map(set => [set.exercise_order, set.set_number, set.kind, set.weight_kg]), [[0, 1, 'normal', null],
    [1, 1, 'drop', 60], [0, 2, 'normal', -10]]);
  assert.deepEqual(legs.sets.map(set => [set.weight_kg, set.reps, set.seconds, set.rpe]), [[100, 5, null, 8.5], [100, 5, null, null],
    [null, null, 60, null], [null, null, 600, null]]);
  // The same file with Windows line ends gives the same workouts (the embedded line break keeps its own form).
  const windows = parseHevy(fixture.replaceAll('\n', '\r\n'));
  assert.deepEqual(windows.errors, []);
  assert.deepEqual(windows.workouts.map(item => [item.external_id, item.sets.length]), workouts.map(item => [item.external_id, item.sets.length]));
  // Another time zone moves every instant.
  assert.equal(parseHevy(fixture, { timeZone: 'UTC' }).workouts[0].started_at, '2030-01-15T18:00:00.000Z');
});

test('malformed rows are reported by row number, never by content, and refuse the whole file', () => {
  const secret = 'SECRET-CONTENT';
  const { errors, workouts } = parseHevy(csv(row(), row({ set_type: 'amrap', exercise_title: secret }), row({ weight_kg: 'heavy' }),
    row({ start_time: '2030-01-15' }), row({ rpe: '7.3' }), row({ reps: '-1' }), row({ title: '' }), `${secret},only,three`,
    row({ set_index: '' }), row({ end_time: '15 Jan 2030, 17:00', start_time: '16 Jan 2030, 18:00' })));
  assert.deepEqual(errors, [{ row: 3, code: 'unknown_set_type' }, { row: 4, code: 'invalid_weight_kg' },
    { row: 5, code: 'invalid_start_time' }, { row: 6, code: 'invalid_rpe' }, { row: 7, code: 'invalid_reps' },
    { row: 8, code: 'missing_title' }, { row: 9, code: 'wrong_number_of_columns' }, { row: 10, code: 'invalid_set_index' },
    { row: 11, code: 'end_before_start' }]);
  assert.ok(workouts.length <= 1);
  const report = formatReport({ ok: false, errors }, { timeZone: zone }).join('\n');
  assert.match(report, /row 3: unknown_set_type/);
  assert.equal(report.includes(secret), false);
  // Header, empty file, inconsistent rows, two workouts at the same instant, a broken quote.
  assert.deepEqual(parseHevy('title,start_time\n').errors, [{ row: 1, code: 'unexpected_header' }]);
  assert.deepEqual(parseHevy(`${header},extra\n`).errors, [{ row: 1, code: 'unexpected_header' }]);
  assert.deepEqual(parseHevy(`${header}\n`).errors, [{ row: 1, code: 'no_workouts' }]);
  assert.deepEqual(parseHevy(csv(row(), row({ end_time: '15 Jan 2030, 19:30' }))).errors, [{ row: 3, code: 'inconsistent_workout_rows' }]);
  assert.deepEqual(parseHevy(csv(row(), row({ title: 'Other title' }))).errors, [{ row: 3, code: 'two_workouts_with_the_same_start' }]);
  assert.deepEqual(parseHevy(`${header}\n"Synthetic,15 Jan 2030\n`).errors, [{ line: 2, code: 'unterminated_quote' }]);
  // A column order different from the export is fine: columns are found by name.
  const reordered = [...HEVY_COLUMNS].reverse();
  const text = [reordered.join(','), row({}, reordered)].join('\n');
  assert.deepEqual(parseHevy(text).errors, []);
  assert.throws(() => parseHevy(fixture, { timeZone: 'Europe/Nowhere' }), /invalid_timezone/);
});

test('ids are deterministic, valid UUIDs, and differ per owner', () => {
  const id = deterministicUuid(ownerA, 'workout', 'hevy:2030-01-15T17:00:00.000Z');
  assert.equal(id, deterministicUuid(ownerA.toUpperCase(), 'workout', 'hevy:2030-01-15T17:00:00.000Z'));
  assert.notEqual(id, deterministicUuid(ownerB, 'workout', 'hevy:2030-01-15T17:00:00.000Z'));
  assert.notEqual(id, deterministicUuid(ownerA, 'exercise', 'hevy:2030-01-15T17:00:00.000Z'));
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(uuid.safeParse(id).success, true);
  const parsed = parseHevy(fixture);
  const first = planImport(parsed, { owner: ownerA, existingExercises: [], existingExternalIds: new Set() });
  const second = planImport(parseHevy(fixture), { owner: ownerA, existingExercises: [], existingExternalIds: new Set() });
  assert.deepEqual(second, first);
  const ids = [...first.exercises, ...first.workouts, ...first.workouts.flatMap(item => item.sets)].map(item => item.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('plan: matches existing exercises by name, classifies new ones and fits the sync limits', () => {
  const parsed = parseHevy(fixture);
  const existing = [{ id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', name: 'squat (barbell)', status: 'active' },
    { id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', name: 'Squat  (Barbell)', status: 'archived' }];
  const plan = planImport(parsed, { owner: ownerA, existingExercises: existing, existingExternalIds: new Set(['hevy:2030-10-27T00:15:00.000Z']) });
  assert.deepEqual(plan.summary.matched_exercises, [{ name: 'squat (barbell)', file_name: 'Squat (Barbell)' }]);
  assert.deepEqual(plan.summary.new_exercises, [
    { name: 'Bench Press (Barbell)', muscle_group: 'chest', kind: 'weight_reps' },
    { name: 'Triceps Pushdown (Cable)', muscle_group: 'triceps', kind: 'weight_reps' },
    { name: 'Pull Up', muscle_group: 'lats', kind: 'bodyweight_plus' },
    { name: 'Bent Over Row (Barbell)', muscle_group: 'upper_back', kind: 'weight_reps' },
    { name: 'Plank', muscle_group: 'core', kind: 'duration' },
    { name: 'Running', muscle_group: 'full_body', kind: 'duration' }]);
  assert.deepEqual([plan.summary.workouts_in_file, plan.summary.workouts_present, plan.summary.workouts_to_write, plan.summary.sets_to_write],
    [4, 1, 3, 11]);
  const legs = plan.workouts.find(item => item.name === 'Synthetic Legs');
  assert.equal(legs.sets[0].exercise_id, 'cccccccc-cccc-4ccc-8ccc-cccccccccccc');
  assert.deepEqual([legs.source, legs.status, legs.template_id, legs.updated_at], ['hevy', 'done', null, legs.ended_at]);
  assert.deepEqual(plan.exercises.map(item => [item.secondary_muscles, item.rest_seconds]).every(([a, b]) => a === null && b === null), true);

  // Many workouts are split into bodies of at most 25 workouts and 256 KiB; exercises go first.
  const many = csv(...Array.from({ length: 60 }, (_, index) => Array.from({ length: 30 }, (_, set) =>
    row({ title: `Synthetic ${index}`, start_time: `${(index % 28) + 1} Jan ${2030 + Math.floor(index / 28)}, 10:00`,
      end_time: `${(index % 28) + 1} Jan ${2030 + Math.floor(index / 28)}, 11:00`, set_index: String(set),
      exercise_title: `Synthetic Exercise ${set % 7}`, exercise_notes: 'n'.repeat(900) }))).flat());
  const bulk = planImport(parseHevy(many), { owner: ownerA, existingExercises: [], existingExternalIds: new Set() });
  const batches = syncBatches(bulk);
  assert.deepEqual(Object.keys(batches[0]), ['exercises']);
  assert.ok(batches.slice(1).every(body => body.workouts.length <= 25 && JSON.stringify(body).length <= 256 * 1024));
  assert.equal(batches.slice(1).reduce((sum, body) => sum + body.workouts.length, 0), 60);
});

test('import: preview writes nothing, confirm writes through the sync rules, a second run finds everything', async () => {
  const repository = memoryGym();
  const preview = await importHevy({ text: fixture, owner: ownerA, repository, clock });
  assert.equal(preview.confirmed, false);
  assert.deepEqual(Object.values(repository.gymRows).map(list => list.length), [0, 0, 0, 0]);
  const shown = formatReport(preview, { timeZone: zone }).join('\n');
  assert.match(shown, /^PREVIEW, nothing written/);
  assert.match(shown, /Workouts in file: 4 \(already in Jarvis: 0, to write: 4\)/);
  assert.match(shown, /Sets to write: 12/);
  assert.match(shown, /Dates: 2030-01-15 to 2030-10-27/);
  assert.match(shown, /Plank\s+core \/ duration/);
  assert.match(shown, /1 row with distance_km/);
  assert.match(shown, /Repeat with --confirm/);
  // Only aggregates and names: no weights or notes from the rows.
  for (const hidden of ['62.5', '2.26796', 'tucked', 'Invented session']) assert.equal(shown.includes(hidden), false, hidden);

  const written = await importHevy({ text: fixture, owner: ownerA, repository, confirm: true, clock });
  assert.deepEqual(written.written, { accepted: { exercises: 7, workouts: 4 }, stale: { exercises: 0, workouts: 0 }, rejected: [] });
  const gym = createGymService(repository, clock);
  const listed = await gym.listWorkouts(ownerA, { from: '2030-01-01T00:00:00.000Z', to: '2031-01-01T00:00:00.000Z', include_sets: true });
  assert.equal(listed.workouts.length, 4);
  assert.equal(listed.workouts.reduce((sum, item) => sum + item.sets.length, 0), 12);
  assert.deepEqual(listed.workouts[0].sets.map(set => set.weight_kg), [40, 62.5, 2.26796, 25]);
  assert.ok(listed.workouts.every(item => item.source === 'hevy' && item.external_id.startsWith('hevy:')));
  // The phone receives everything through GET /changes.
  const changes = await gym.changes(ownerA, { limit: 200 });
  assert.deepEqual([changes.exercises.length, changes.workouts.length], [7, 4]);

  // Second run: everything is already there; nothing is sent and nothing changes.
  const again = await importHevy({ text: fixture, owner: ownerA, repository, confirm: true, clock });
  assert.deepEqual([again.summary.workouts_present, again.summary.workouts_to_write, again.summary.new_exercises.length], [4, 0, 0]);
  assert.deepEqual(again.written, { accepted: { exercises: 0, workouts: 0 }, stale: { exercises: 0, workouts: 0 }, rejected: [] });
  assert.match(formatReport(again, { timeZone: zone }).join('\n'), /Nothing to write/);
  assert.deepEqual(Object.values(repository.gymRows).map(list => list.length), [7, 0, 4, 12]);

  // After a crash between bodies the existence check can be out of date: the deterministic ids
  // make the server answer "stale" instead of creating copies.
  const plan = planImport(parseHevy(fixture), { owner: ownerA, existingExercises: [], existingExternalIds: new Set() });
  const replay = await Promise.all(syncBatches(plan).map(body => gym.sync(ownerA, body)));
  assert.deepEqual(replay.flatMap(result => [...result.accepted.exercises, ...result.accepted.workouts, ...result.rejected]), []);
  assert.equal(replay.reduce((sum, result) => sum + result.stale.exercises.length + result.stale.workouts.length, 0), 11);
  assert.deepEqual(Object.values(repository.gymRows).map(list => list.length), [7, 0, 4, 12]);

  // An exercise renamed after the import (the app cannot rename; another sync client could) is still recognised by its id.
  const renamed = repository.gymRows.exercises.find(row => row.name === 'Plank');
  await gym.sync(ownerA, { exercises: [{ ...gymExercise(), id: renamed.id, name: 'Front Plank', kind: 'duration', muscle_group: 'core',
    updated_at: '2030-12-01T00:00:00.000Z' }] });
  const afterRename = await importHevy({ text: fixture, owner: ownerA, repository, clock });
  assert.deepEqual(afterRename.summary.new_exercises, []);

  // Another owner gets its own rows; existing names of an owner are matched, others created.
  const other = memoryGym();
  const bench = gymExercise({ name: 'BENCH PRESS (BARBELL)' });
  await createGymService(other, clock).sync(ownerB, { exercises: [bench] });
  const theirs = await importHevy({ text: fixture, owner: ownerB, repository: other, confirm: true, clock });
  assert.equal(theirs.written.accepted.exercises, 6);
  assert.ok(other.gymRows.sets.some(set => set.exercise_id === bench.id));
});

test('a workout without an end time ends when it started; 0 s and 0 km carry no duration or distance', async () => {
  const missingEnd = csv(row({ end_time: '' }), row({ end_time: '', set_index: '1' }),
    row({ title: 'Synthetic Timed', start_time: '16 Jan 2030, 18:00', end_time: '16 Jan 2030, 19:00', exercise_title: 'Synthetic Hold',
      weight_kg: '20', reps: '10', duration_seconds: '0', distance_km: '0' }),
    row({ title: 'Synthetic Timed', start_time: '16 Jan 2030, 18:00', end_time: '16 Jan 2030, 19:00', exercise_title: 'Synthetic Hold',
      set_index: '1', weight_kg: '20', reps: '10', duration_seconds: '0.0', distance_km: '0.0' }));
  const parsed = parseHevy(missingEnd);
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual([parsed.workouts[0].started_at, parsed.workouts[0].ended_at], ['2030-01-15T17:00:00.000Z', '2030-01-15T17:00:00.000Z']);
  assert.equal(parsed.stats.missing_end_times, 1);
  assert.equal(parsed.stats.distance_rows, 0); // a 0 km distance loses nothing
  const plan = planImport(parsed, { owner: ownerA, existingExercises: [], existingExternalIds: new Set() });
  assert.equal(plan.exercises.find(item => item.name === 'Synthetic Hold').kind, 'weight_reps'); // 0 s is not a duration
  assert.ok(plan.workouts[0].sets.every(set => set.completed_at === '2030-01-15T17:00:00.000Z'));
  const preview = await importHevy({ text: missingEnd, owner: ownerA, repository: memoryGym(), clock });
  assert.match(formatReport(preview, { timeZone: zone }).join('\n'), /1 workout without an end time: imported as ending when it started/);
  assert.doesNotMatch(formatReport(preview, { timeZone: zone }).join('\n'), /distance_km/);
});

test('an imported history counts in the shared calculations and in the coach summary', async () => {
  const repository = memoryGym();
  // The fixture plus one workout without an end time (it must count as well).
  const text = `${fixture.trimEnd()}\n${row({ title: 'Synthetic No End', start_time: '20 Nov 2030, 18:00', end_time: '',
    exercise_title: 'Bench Press (Barbell)', weight_kg: '70', reps: '6' })}\n`;
  const imported = await importHevy({ text, owner: ownerA, repository, confirm: true, clock });
  assert.deepEqual(imported.written.rejected, []);
  const gym = createGymService(repository, clock);
  const { workouts } = await gym.listWorkouts(ownerA, { from: '2030-01-01T00:00:00.000Z', to: '2031-01-01T00:00:00.000Z',
    include_sets: true, limit: 200 });
  const { exercises } = await gym.listExercises(ownerA);
  assert.equal(workouts.length, 5);
  // Through src/gym-calc.js, as the app computes it.
  const stats = gymStats('ALL', workouts, exercises, clock());
  assert.equal(stats.workouts, 5);
  assert.ok(stats.volume > 0, 'volume');
  assert.ok(stats.prs > 0, 'records');
  assert.ok(stats.muscles.some(item => item.sets_per_week > 0), 'sets per muscle');
  assert.ok(computePersonalRecords(workouts, exercises).length > 0);
  // Through the coach tool Claude uses.
  const summary = await createCoachService(gym, clock).trainingSummary(ownerA, { range: 'ALL' });
  assert.equal(summary.workouts, 5);
  assert.ok(summary.working_sets > 0 && summary.volume_kg > 0, 'working sets and volume');
  assert.ok(summary.sets_per_muscle_per_week.some(item => item.sets_per_week > 0), 'sets per muscle');
  assert.ok(summary.personal_records.count > 0, 'records');
});

test('import refuses a malformed file before reading or writing anything', async () => {
  const calls = [];
  const repository = new Proxy({}, { get: (_, name) => async () => { calls.push(name); return []; } });
  const result = await importHevy({ text: csv(row(), row({ set_type: 'superset' })), owner: ownerA, repository, confirm: true, clock });
  assert.deepEqual([result.ok, result.errors], [false, [{ row: 3, code: 'unknown_set_type' }]]);
  assert.deepEqual(calls, []);
});

test('import arguments are strict, like data:purge', () => {
  assert.deepEqual(importArguments(['file.csv']), { file: 'file.csv', timeZone: zone, confirm: false });
  assert.deepEqual(importArguments(['--confirm', 'file.csv', '--timezone', 'UTC']), { file: 'file.csv', timeZone: 'UTC', confirm: true });
  for (const args of [[], ['--confirm'], ['a.csv', 'b.csv'], ['a.csv', '--force'], ['a.csv', '--confirm', '--confirm'],
    ['a.csv', '--timezone'], ['a.csv', '--timezone', '--confirm'], ['a.csv', '--timezone=UTC'], ['a.csv', '--Confirm'],
    ['a.csv', '--timezone', 'UTC', '--timezone', 'UTC'], ['-'], ['a.csv', '']]) {
    assert.throws(() => importArguments(args), /invalid_import_arguments/, args.join(' '));
  }
  assert.throws(() => importArguments(['a.csv', '--timezone', 'Europe/Nowhere']), /invalid_timezone/);
});
