import { createHash } from 'node:crypto';
import { classifyExercise, nameKey, normalizeName } from '../src/gym-catalog.js';
import { createGymService, SYNC_LIMITS, SYNC_MAX_BYTES } from '../src/gym.js';

// Hevy CSV import (docs/GYM_APP.md, "Importació de Hevy"). Everything in this file works on
// values passed in: no files, no network, no database. scripts/gym-import-hevy.js does the I/O.
//
// Error and warning messages carry a row number and a code, never the content of a row, so the
// output can be shown or pasted without leaking training data.

export const HEVY_COLUMNS = ['title', 'start_time', 'end_time', 'description', 'exercise_title', 'superset_id',
  'exercise_notes', 'set_index', 'set_type', 'weight_kg', 'reps', 'distance_km', 'duration_seconds', 'rpe'];
const SET_TYPES = { normal: 'normal', warmup: 'warmup', dropset: 'drop', failure: 'failure' };
export const DEFAULT_TIME_ZONE = 'Europe/Madrid';
const MAX_ERRORS = 50;

// --- CSV (RFC 4180): quoted fields, "" inside quotes, commas and line breaks inside quotes,
// CRLF or LF line ends, an optional UTF-8 BOM. Returns records with the line where each starts.
export function parseCsv(text) {
  const records = [];
  let record = [];
  let field = '';
  let quoted = false;
  let afterQuote = false; // a closing quote must be followed by a comma or a line end
  let line = 1;
  let start = 1;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  const endField = () => { record.push(field); field = ''; afterQuote = false; };
  const endRecord = () => { endField(); records.push({ fields: record, line: start }); record = []; };
  for (; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else { quoted = false; afterQuote = true; }
      } else {
        if (char === '\n') line++;
        field += char;
      }
    } else if (char === '"') {
      if (field !== '' || afterQuote) throw csvError('unexpected_quote', line);
      quoted = true;
    } else if (char === ',') {
      endField();
    } else if (char === '\r' || char === '\n') {
      if (char === '\r' && text[i + 1] === '\n') i++;
      endRecord();
      line++;
      start = line;
    } else {
      if (afterQuote) throw csvError('unexpected_quote', line);
      field += char;
    }
  }
  if (quoted) throw csvError('unterminated_quote', start);
  // The last record has no line break after it (or the file ends with one: nothing left).
  if (field !== '' || record.length || afterQuote) endRecord();
  return records;
}
function csvError(code, line) {
  const error = new Error(code);
  error.line = line;
  return error;
}

// --- Local time without zone -> UTC instant, with Intl only.
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// "30 Nov 2026, 15:46" (seconds optional). Returns the wall-clock fields or null.
export function parseHevyTime(value) {
  const match = /^(\d{1,2}) ([A-Za-z]{3}) (\d{4}), (\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value.trim());
  if (!match) return null;
  const [, day, monthName, year, hour, minute, second = '0'] = match;
  const month = MONTHS.indexOf(monthName.toLowerCase());
  const fields = { year: Number(year), month: month + 1, day: Number(day), hour: Number(hour), minute: Number(minute),
    second: Number(second) };
  if (month < 0 || fields.hour > 23 || fields.minute > 59 || fields.second > 59 || fields.year < 1990 || fields.year > 2100) return null;
  const check = new Date(Date.UTC(fields.year, month, fields.day));
  if (check.getUTCMonth() !== month || check.getUTCDate() !== fields.day) return null; // 31 Feb
  return fields;
}

const formatters = new Map();
function formatter(timeZone) {
  if (!formatters.has(timeZone)) {
    formatters.set(timeZone, new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric',
      month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }));
  }
  return formatters.get(timeZone);
}
// Throws invalid_timezone for a name Intl does not know (e.g. a typo in --timezone).
export function checkTimeZone(timeZone) {
  try { formatter(timeZone); } catch { throw new Error('invalid_timezone'); }
  return timeZone;
}
// The wall clock of an instant in a zone, written as if it were UTC (milliseconds).
function wallClock(instant, timeZone) {
  const parts = Object.fromEntries(formatter(timeZone).formatToParts(new Date(instant)).map(part => [part.type, part.value]));
  return Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute),
    Number(parts.second));
}

// Converts a wall-clock time in `timeZone` to a UTC instant. At a daylight-saving change a local
// time can exist twice (autumn: 02:30 happens in summer time and again in winter time) or not at
// all (spring: clocks jump from 02:00 to 03:00). The rule is the one JavaScript's Temporal calls
// "compatible", so it is predictable and the same every run:
//   ambiguous  -> the FIRST occurrence (the earlier instant, still in summer time);
//   gap        -> moved FORWARD by the length of the gap (02:30 -> 03:30 summer time).
// Returns { instant: Date, adjustment: 'none' | 'ambiguous' | 'gap' }.
export function localToUtc(fields, timeZone) {
  const wall = Date.UTC(fields.year, fields.month - 1, fields.day, fields.hour, fields.minute, fields.second ?? 0);
  // UTC offsets a day before and a day after: transitions are months apart, so these are the
  // offsets on both sides of any change near this time.
  const before = wallClock(wall - 86400000, timeZone) - (wall - 86400000);
  const after = wallClock(wall + 86400000, timeZone) - (wall + 86400000);
  const candidates = [...new Set([wall - before, wall - after])].sort((a, b) => a - b);
  const valid = candidates.filter(instant => wallClock(instant, timeZone) === wall);
  if (valid.length === 1) return { instant: new Date(valid[0]), adjustment: 'none' };
  if (valid.length > 1) return { instant: new Date(valid[0]), adjustment: 'ambiguous' };
  return { instant: new Date(wall - before), adjustment: 'gap' };
}
export function localDate(instant, timeZone) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(instant);
}

// --- Deterministic ids. SHA-256 of a fixed prefix, the owner and a key, shaped as a version 4
// UUID (version and variant bits set) so the server's UUID validation accepts it. The same file
// and owner always give the same ids, so a second run (or a run after a crash) finds the rows
// the first one stored instead of creating copies.
export function deterministicUuid(owner, ...parts) {
  const bytes = createHash('sha256').update(['jarvis-hevy-import-v1', owner.toLowerCase(), ...parts].join('\u0000')).digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// --- Cells.
const DECIMAL = /^-?\d+(\.\d+)?$/;
const INTEGER = /^\d+(\.0+)?$/; // Hevy may write "60.0" for a whole number
function decimal(value, min, max) {
  if (value === '') return { value: null };
  if (!DECIMAL.test(value)) return { error: true };
  const number = Number(value);
  return number >= min && number <= max ? { value: number } : { error: true };
}
function integer(value, min, max) {
  if (value === '') return { value: null };
  if (!INTEGER.test(value)) return { error: true };
  const number = Number(value);
  return number >= min && number <= max ? { value: number } : { error: true };
}

// Reads the whole file. Returns { workouts, errors, stats }. `errors` is a list of
// { row, code } (row 1 is the header, as in a spreadsheet); any error means nothing is written.
export function parseHevy(text, { timeZone = DEFAULT_TIME_ZONE } = {}) {
  checkTimeZone(timeZone);
  const errors = [];
  const stats = { rows: 0, distance_rows: 0, superset_rows: 0, exercise_notes: 0, ambiguous_times: 0, skipped_times: 0,
    missing_end_times: 0 };
  let records;
  try { records = parseCsv(text); } catch (error) { return { workouts: [], errors: [{ line: error.line, code: error.message }], stats }; }
  // Lines that are completely empty (e.g. a blank line at the end) are ignored.
  records = records.map((record, index) => ({ ...record, row: index + 1 }))
    .filter(record => !(record.fields.length === 1 && record.fields[0] === ''));
  const header = records.shift();
  if (!header || header.fields.length !== HEVY_COLUMNS.length ||
      [...header.fields].map(name => name.trim()).sort().join() !== [...HEVY_COLUMNS].sort().join()) {
    return { workouts: [], errors: [{ row: 1, code: 'unexpected_header' }], stats };
  }
  const position = Object.fromEntries(header.fields.map((name, index) => [name.trim(), index]));
  const groups = new Map();
  const fail = (row, code) => { errors.push({ row, code }); };

  for (const { fields, row } of records) {
    stats.rows++;
    if (fields.length !== HEVY_COLUMNS.length) { fail(row, 'wrong_number_of_columns'); continue; }
    const cell = name => fields[position[name]];
    if (fields.some(value => value.includes('\u0000'))) { fail(row, 'invalid_character'); continue; }
    const title = normalizeName(cell('title'));
    const exerciseName = normalizeName(cell('exercise_title'));
    const start = parseHevyTime(cell('start_time'));
    const end = cell('end_time').trim() === '' ? null : parseHevyTime(cell('end_time'));
    const setIndex = integer(cell('set_index').trim(), 0, 999);
    const kind = SET_TYPES[cell('set_type').trim().toLowerCase()];
    const weight = decimal(cell('weight_kg').trim(), -500, 1000);
    const reps = integer(cell('reps').trim(), 0, 1000);
    const seconds = integer(cell('duration_seconds').trim(), 0, 86400);
    const rpe = decimal(cell('rpe').trim(), 1, 10);
    const distance = decimal(cell('distance_km').trim(), 0, 100000);
    const description = cell('description').trim();
    const exerciseNotes = cell('exercise_notes').trim();
    const before = errors.length;
    if (!title) fail(row, 'missing_title');
    else if (title.length > 100) fail(row, 'title_too_long');
    if (!exerciseName) fail(row, 'missing_exercise_title');
    else if (exerciseName.length > 100) fail(row, 'exercise_title_too_long');
    if (!start) fail(row, 'invalid_start_time');
    if (cell('end_time').trim() !== '' && !end) fail(row, 'invalid_end_time');
    if (setIndex.error || setIndex.value === null) fail(row, 'invalid_set_index');
    if (!kind) fail(row, 'unknown_set_type');
    if (weight.error) fail(row, 'invalid_weight_kg');
    if (reps.error) fail(row, 'invalid_reps');
    if (seconds.error) fail(row, 'invalid_duration_seconds');
    if (rpe.error || (rpe.value !== null && !Number.isInteger(rpe.value * 2))) fail(row, 'invalid_rpe');
    if (distance.error) fail(row, 'invalid_distance_km');
    if (description.length > 2000) fail(row, 'description_too_long');
    if (exerciseNotes.length > 1000) fail(row, 'exercise_notes_too_long');
    if (errors.length > before) continue;

    // A 0 km distance carries nothing that is lost, so it is not counted as a dropped distance.
    if (distance.value !== null && distance.value > 0) stats.distance_rows++;
    if (cell('superset_id').trim() !== '') stats.superset_rows++;
    // A workout is every row with the same start time and title.
    const key = `${cell('start_time').trim()}\u0000${title}`;
    let group = groups.get(key);
    if (!group) {
      group = { title, startCell: cell('start_time').trim(), endCell: cell('end_time').trim(), start, end, description,
        firstRow: row, exercises: new Map(), sets: [] };
      groups.set(key, group);
    } else if (group.endCell !== cell('end_time').trim() || group.description !== description) {
      fail(row, 'inconsistent_workout_rows');
      continue;
    }
    const exerciseKey = nameKey(exerciseName);
    let entry = group.exercises.get(exerciseKey);
    if (!entry) {
      entry = { key: exerciseKey, name: exerciseName, order: group.exercises.size, count: 0, notes: '' };
      group.exercises.set(exerciseKey, entry);
    }
    entry.count++;
    // Hevy repeats the exercise note on every row of the exercise; Jarvis keeps it once, on the
    // first set of that exercise in the workout.
    const note = entry.count === 1 && exerciseNotes ? exerciseNotes : null;
    if (note) stats.exercise_notes++;
    group.sets.push({ exerciseKey, exerciseName, exercise_order: entry.order, set_number: entry.count, kind,
      weight_kg: weight.value, reps: reps.value, seconds: seconds.value, rpe: rpe.value, notes: note, row });
  }

  const workouts = [];
  const externalIds = new Map();
  for (const group of groups.values()) {
    const started = localToUtc(group.start, timeZone);
    const ended = group.end && localToUtc(group.end, timeZone);
    for (const time of [started, ended].filter(Boolean)) {
      if (time.adjustment === 'ambiguous') stats.ambiguous_times++;
      if (time.adjustment === 'gap') stats.skipped_times++;
    }
    const before = errors.length;
    if (ended && ended.instant < started.instant) fail(group.firstRow, 'end_before_start');
    if (group.sets.length > SYNC_LIMITS.sets) fail(group.firstRow, 'too_many_sets_in_workout');
    if (group.exercises.size > 1000) fail(group.firstRow, 'too_many_exercises_in_workout');
    if (group.sets.some(item => item.set_number > 999)) fail(group.firstRow, 'too_many_sets_for_one_exercise');
    const external_id = `hevy:${started.instant.toISOString()}`;
    if (externalIds.has(external_id)) fail(group.firstRow, 'two_workouts_with_the_same_start');
    externalIds.set(external_id, true);
    if (errors.length > before) continue;
    // A workout without an end time (empty end_time) ends when it started. Hevy only exports
    // finished workouts, and the shared calculations (src/gym-calc.js, the coach) ignore a workout
    // without an end, while the app counted it: with ended_at = started_at both agree. Counted
    // and shown in the preview.
    if (!ended) stats.missing_end_times++;
    workouts.push({ title: group.title, started_at: started.instant.toISOString(),
      ended_at: (ended ? ended.instant : started.instant).toISOString(),
      notes: group.description || null, external_id, exercises: [...group.exercises.values()], sets: group.sets,
      firstRow: group.firstRow });
  }
  workouts.sort((a, b) => a.started_at.localeCompare(b.started_at));
  if (!errors.length && !workouts.length) errors.push({ row: 1, code: 'no_workouts' });
  errors.sort((a, b) => (a.row ?? a.line) - (b.row ?? b.line));
  return { workouts, errors, stats };
}

export function formatErrors(errors) {
  const lines = errors.slice(0, MAX_ERRORS).map(error => (error.row !== undefined
    ? `  row ${error.row}: ${error.code}` : `  line ${error.line}: ${error.code}`));
  if (errors.length > MAX_ERRORS) lines.push(`  ... and ${errors.length - MAX_ERRORS} more`);
  return lines;
}

// --- Plan: what would be written, given what the owner already has.
// existingExercises: rows with { id, name, status }; existingExternalIds: Set of external_id.
export function planImport(parsed, { owner, existingExercises, existingExternalIds }) {
  // Find exercises by name ignoring case and extra spaces. When two share a name, an active one
  // wins, then the lowest id, so the choice is stable.
  const byName = new Map();
  const byId = new Map(existingExercises.map(row => [row.id, row]));
  for (const row of [...existingExercises].sort((a, b) => (a.status === 'active' ? 0 : 1) - (b.status === 'active' ? 0 : 1) ||
    a.id.localeCompare(b.id))) {
    if (!byName.has(nameKey(row.name))) byName.set(nameKey(row.name), row);
  }
  const pending = parsed.workouts.filter(item => !existingExternalIds.has(item.external_id));
  const exerciseIds = new Map();
  const created = new Map();
  const matched = new Map();
  // Every exercise of the file, in order of first appearance (workouts are sorted by start).
  // "Has a duration" means a positive one: Hevy can write 0 for an exercise timed as nothing.
  const seconds = new Set(parsed.workouts.flatMap(item => item.sets.filter(set => set.seconds !== null && set.seconds > 0)
    .map(set => set.exerciseKey)));
  for (const item of parsed.workouts) {
    for (const entry of item.exercises) {
      if (exerciseIds.has(entry.key)) continue;
      const existing = byName.get(entry.key);
      // The id a previous run would have created (deterministic). The app cannot rename exercises, so
      // this is only a safety net for a stored name that no longer matches the file's (another sync
      // client with a full token wrote a different name): the exercise is reused, never duplicated.
      const own = byId.get(deterministicUuid(owner, 'exercise', entry.key));
      const found = existing ?? own;
      if (found) {
        exerciseIds.set(entry.key, found.id);
        matched.set(entry.key, { name: found.name, file_name: entry.name });
        continue;
      }
      const guess = classifyExercise(entry.name, { has_seconds: seconds.has(entry.key) });
      const id = deterministicUuid(owner, 'exercise', entry.key);
      exerciseIds.set(entry.key, id);
      // secondary_muscles and rest_seconds stay null ("not chosen"): the app then uses the same
      // guess by name and the default rest, and the user can set them later.
      created.set(entry.key, { id, name: guess.name, kind: guess.kind, muscle_group: guess.muscle_group,
        secondary_muscles: null, rest_seconds: null, status: 'active', updated_at: item.started_at });
    }
  }
  // Only exercises used by a workout that will be written are created.
  const used = new Set(pending.flatMap(item => item.exercises.map(entry => entry.key)));
  const exercises = [...created.entries()].filter(([key]) => used.has(key)).map(([, value]) => value);
  const workouts = pending.map(item => ({
    id: deterministicUuid(owner, 'workout', item.external_id),
    name: item.title, started_at: item.started_at, ended_at: item.ended_at, template_id: null, notes: item.notes,
    source: 'hevy', external_id: item.external_id, status: 'done',
    // A fixed value (not "now"): a second run sends the same version and the server keeps the
    // stored one; an edit made later in the app is newer and always wins.
    updated_at: item.ended_at, // always set: parseHevy gives a missing end the start time
    sets: item.sets.map(set => ({
      id: deterministicUuid(owner, 'set', item.external_id, String(set.exercise_order), String(set.set_number)),
      exercise_id: exerciseIds.get(set.exerciseKey), exercise_order: set.exercise_order, set_number: set.set_number,
      kind: set.kind, weight_kg: set.weight_kg, reps: set.reps, seconds: set.seconds, rpe: set.rpe, notes: set.notes,
      // Hevy only exports sets that were done. The shared calculations count a set only when it has
      // a completion time, so every imported set takes the end of its workout.
      completed_at: item.ended_at })),
  }));
  return {
    exercises, workouts,
    summary: {
      workouts_in_file: parsed.workouts.length,
      workouts_present: parsed.workouts.length - pending.length,
      workouts_to_write: workouts.length,
      sets_to_write: workouts.reduce((sum, item) => sum + item.sets.length, 0),
      first_start: parsed.workouts[0]?.started_at ?? null,
      last_start: parsed.workouts.at(-1)?.started_at ?? null,
      exercises_in_file: exerciseIds.size,
      new_exercises: exercises.map(item => ({ name: item.name, muscle_group: item.muscle_group, kind: item.kind })),
      matched_exercises: [...matched.values()],
    },
  };
}

// Sync bodies within the contract limits: exercises first (the workouts reference them), then
// workouts, at most 25 per body and never over the 256 KiB body limit of POST /gym/sync.
export function syncBatches(plan) {
  const batches = [];
  for (let index = 0; index < plan.exercises.length; index += SYNC_LIMITS.exercises) {
    batches.push({ exercises: plan.exercises.slice(index, index + SYNC_LIMITS.exercises) });
  }
  let current = [];
  const size = list => new TextEncoder().encode(JSON.stringify({ workouts: list })).length;
  for (const item of plan.workouts) {
    if (current.length && (current.length === SYNC_LIMITS.workouts || size([...current, item]) > SYNC_MAX_BYTES)) {
      batches.push({ workouts: current });
      current = [];
    }
    current.push(item);
  }
  if (current.length) batches.push({ workouts: current });
  return batches;
}

// Preview (confirm = false) or write. `repository` is the same object the Worker uses
// (gymOperations): reads find what exists, and writes go through createGymService().sync, the
// exact validation and SQL of POST /api/v1/gym/sync.
export async function importHevy({ text, timeZone = DEFAULT_TIME_ZONE, owner, repository, confirm = false, clock = Date.now }) {
  const parsed = parseHevy(text, { timeZone });
  if (parsed.errors.length) return { ok: false, errors: parsed.errors, stats: parsed.stats };
  const existingExercises = await repository.listGymExercises(owner, { status: null, limit: 1000000 });
  const existingWorkouts = await repository.listGymWorkouts(owner, { from: '1990-01-01T00:00:00.000Z',
    to: '2101-01-01T00:00:00.000Z', status: null, limit: 10000000 });
  const plan = planImport(parsed, { owner, existingExercises,
    existingExternalIds: new Set(existingWorkouts.map(row => row.external_id).filter(Boolean)) });
  const result = { ok: true, confirmed: confirm, summary: plan.summary, stats: parsed.stats, plan };
  if (!confirm) return result;
  const gym = createGymService(repository, clock);
  const totals = { accepted: { exercises: 0, workouts: 0 }, stale: { exercises: 0, workouts: 0 }, rejected: [] };
  for (const body of syncBatches(plan)) {
    const outcome = await gym.sync(owner, body);
    for (const list of ['exercises', 'workouts']) {
      totals.accepted[list] += outcome.accepted[list].length;
      totals.stale[list] += outcome.stale[list].length;
    }
    totals.rejected.push(...outcome.rejected);
  }
  return { ...result, written: totals };
}

// Command-line arguments: one CSV path, optionally `--timezone <Area/City>` and `--confirm`.
// Strict like data:purge: an unknown flag, a repeated one or a missing value stops the command.
export function importArguments(args) {
  let file = null;
  let timeZone = null;
  let confirm = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--confirm' && !confirm) confirm = true;
    else if (arg === '--timezone' && timeZone === null && /^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/.test(args[index + 1] ?? '')) {
      timeZone = args[++index];
    } else if (!arg.startsWith('-') && file === null && arg.length > 0) file = arg;
    else throw new Error('invalid_import_arguments');
  }
  if (file === null) throw new Error('invalid_import_arguments');
  return { file, timeZone: checkTimeZone(timeZone ?? DEFAULT_TIME_ZONE), confirm };
}

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;
// Text shown to the user. Only aggregates and exercise names: never weights, reps or notes.
export function formatReport(result, { timeZone }) {
  if (!result.ok) {
    return ['Import refused: the file has problems. Nothing was written.', ...formatErrors(result.errors),
      'Rows are counted as in a spreadsheet (row 1 is the header). No row content is shown.'];
  }
  const { summary, stats } = result;
  const lines = [];
  lines.push(result.confirmed ? `Import from Hevy (time zone ${timeZone}).` : `PREVIEW, nothing written (time zone ${timeZone}).`);
  lines.push(`  Workouts in file: ${summary.workouts_in_file} (already in Jarvis: ${summary.workouts_present}, to write: ${summary.workouts_to_write})`);
  lines.push(`  Sets to write: ${summary.sets_to_write}`);
  lines.push(`  Dates: ${localDate(new Date(summary.first_start), timeZone)} to ${localDate(new Date(summary.last_start), timeZone)}`);
  lines.push(`  Exercises in file: ${summary.exercises_in_file} (already in Jarvis: ${summary.matched_exercises.length}, ` +
    `new: ${summary.new_exercises.length})`);
  if (summary.new_exercises.length) {
    lines.push('New exercises, classified from the name (muscle group / kind; change them later in the app if wrong):');
    const width = Math.max(...summary.new_exercises.map(item => item.name.length));
    for (const item of summary.new_exercises) lines.push(`  ${item.name.padEnd(width)}  ${item.muscle_group} / ${item.kind}`);
  }
  if (summary.matched_exercises.length) {
    lines.push('Matched to exercises already in Jarvis (by name, ignoring case):');
    for (const item of summary.matched_exercises) {
      lines.push(`  ${item.file_name}${item.name === item.file_name ? '' : ` -> ${item.name}`}`);
    }
  }
  const notes = [];
  if (stats.distance_rows) {
    notes.push(`${plural(stats.distance_rows, 'row')} with distance_km: Jarvis has no distance column, so those distances ` +
      'are NOT imported (the rest of each set is).');
  }
  if (stats.superset_rows) {
    notes.push(`${plural(stats.superset_rows, 'row')} with superset_id: supersets are not stored; those sets are imported as ordinary sets.`);
  }
  if (stats.missing_end_times) {
    notes.push(`${plural(stats.missing_end_times, 'workout')} without an end time: imported as ending when it started ` +
      '(counted as finished, with no duration).');
  }
  if (stats.exercise_notes) notes.push(`${plural(stats.exercise_notes, 'exercise note')} kept as the note of the first set of that exercise.`);
  if (stats.skipped_times) notes.push(`${plural(stats.skipped_times, 'time')} in the hour skipped by the spring clock change: moved one hour forward.`);
  if (stats.ambiguous_times) {
    notes.push(`${plural(stats.ambiguous_times, 'time')} in the hour repeated by the autumn clock change: the first one (summer time) was used.`);
  }
  if (notes.length) lines.push('Notes:', ...notes.map(note => `  ${note}`));
  if (!result.confirmed) {
    lines.push(summary.workouts_to_write ? 'Repeat with --confirm to write.' : 'Nothing to write: everything in the file is already in Jarvis.');
    return lines;
  }
  const { written } = result;
  const rejected = type => written.rejected.filter(item => item.type === type).length;
  lines.push('Written through the gym sync rules:');
  lines.push(`  exercises: accepted ${written.accepted.exercises}, already present ${written.stale.exercises}, rejected ${rejected('exercise')}`);
  lines.push(`  workouts:  accepted ${written.accepted.workouts}, already present ${written.stale.workouts}, rejected ${rejected('workout')}`);
  for (const item of written.rejected) lines.push(`  rejected ${item.type} ${item.id ?? '(no id)'}: ${item.reason}`);
  if (!summary.workouts_to_write) lines.push('Nothing to write: everything in the file is already in Jarvis.');
  return lines;
}
