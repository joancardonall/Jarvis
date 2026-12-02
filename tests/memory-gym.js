// Deterministic simulator of src/gym-repository.js; never presented as PostgreSQL validation.
// The shared scenario in tests/gym-storage.js runs against this and against real PostgreSQL.
export function memoryGym() {
  const exercises = [];
  const templates = [];
  const workouts = [];
  const sets = [];
  // Simulated receive marker: one "transaction id" per sync call and one shared sequence.
  // Everything is committed at once here, so every row is always final (no running transactions).
  let xid = 100n;
  let seq = 0n;
  // Like migration 007: every simulated database has its own random identifier.
  const epoch = crypto.randomUUID();
  const time = value => new Date(value).getTime();
  const own = (list, owner, id) => list.find(row => row.id === id && row.owner_id === owner);
  const mark = (row, now, txid) => Object.assign(row, { received_at: now, cursor_xid: String(txid), cursor_seq: String(++seq) });
  const afterCursor = (row, owner, after) => row.owner_id === owner && (BigInt(row.cursor_xid) > BigInt(after.xid) ||
    (BigInt(row.cursor_xid) === BigInt(after.xid) && BigInt(row.cursor_seq) > BigInt(after.seq)));
  const byMarker = (a, b) => (BigInt(a.cursor_xid) === BigInt(b.cursor_xid)
    ? (BigInt(a.cursor_seq) < BigInt(b.cursor_seq) ? -1 : 1) : (BigInt(a.cursor_xid) < BigInt(b.cursor_xid) ? -1 : 1));
  const page = (list, owner, after, limit) => list.filter(row => afterCursor(row, owner, after)).sort(byMarker).slice(0, limit);
  const copy = value => structuredClone(value);

  // Same decision order as the SQL statements.
  const decide = (list, item, owner, checks = []) => {
    const existing = list.find(row => row.id === item.id);
    if (existing && existing.owner_id !== owner) return 'id_conflict';
    if (existing && time(existing.updated_at) >= time(item.updated_at)) return 'stale';
    for (const check of checks) { const reason = check(); if (reason) return reason; }
    return 'accepted';
  };
  const save = (list, item, owner, fields, now, txid) => {
    let row = list.find(candidate => candidate.id === item.id);
    if (!row) { row = { id: item.id, owner_id: owner }; list.push(row); }
    Object.assign(row, copy(fields), { updated_at: new Date(item.updated_at) });
    mark(row, now, txid);
  };
  const missingExercise = (owner, ids) => (ids.some(id => !own(exercises, owner, id)) ? 'unknown_exercise' : null);

  return {
    gymRows: { exercises, templates, workouts, sets },
    async syncGym(owner, { exercises: newExercises = [], templates: newTemplates = [], workouts: newWorkouts = [] }, now) {
      const txid = ++xid;
      const outcomes = [];
      for (const item of newExercises) {
        const outcome = decide(exercises, item, owner);
        if (outcome === 'accepted') {
          save(exercises, item, owner, { name: item.name, kind: item.kind, muscle_group: item.muscle_group,
            secondary_muscles: item.secondary_muscles, rest_seconds: item.rest_seconds, status: item.status }, now, txid);
        }
        outcomes.push({ type: 'exercise', id: item.id, outcome });
      }
      for (const item of newTemplates) {
        const outcome = decide(templates, item, owner, [() => missingExercise(owner, item.exercises.map(entry => entry.exercise_id))]);
        if (outcome === 'accepted') {
          save(templates, item, owner, { name: item.name, folder: item.folder, exercises: item.exercises, status: item.status }, now, txid);
        }
        outcomes.push({ type: 'template', id: item.id, outcome });
      }
      for (const item of newWorkouts) {
        const outcome = decide(workouts, item, owner, [
          () => missingExercise(owner, item.sets.map(set => set.exercise_id)),
          () => (item.template_id && !own(templates, owner, item.template_id) ? 'unknown_template' : null),
          () => (item.sets.some(set => sets.some(row => row.id === set.id && (row.owner_id !== owner || row.workout_id !== item.id)))
            ? 'id_conflict' : null),
          () => (item.external_id !== null && workouts.some(row => row.owner_id === owner && row.external_id === item.external_id &&
            row.id !== item.id) ? 'external_id_conflict' : null),
        ]);
        if (outcome === 'accepted') {
          save(workouts, item, owner, { name: item.name, started_at: new Date(item.started_at),
            ended_at: item.ended_at && new Date(item.ended_at), template_id: item.template_id, notes: item.notes,
            source: item.source, external_id: item.external_id, status: item.status }, now, txid);
          for (const set of item.sets) {
            let row = sets.find(candidate => candidate.id === set.id);
            if (!row) { row = { id: set.id, owner_id: owner, workout_id: item.id }; sets.push(row); }
            Object.assign(row, { ...set, completed_at: set.completed_at && new Date(set.completed_at),
              status: 'active', received_at: now });
          }
          const kept = new Set(item.sets.map(set => set.id));
          for (const row of sets) {
            if (row.owner_id === owner && row.workout_id === item.id && row.status === 'active' && !kept.has(row.id)) {
              Object.assign(row, { status: 'discarded', received_at: now });
            }
          }
        }
        outcomes.push({ type: 'workout', id: item.id, outcome });
      }
      // Stored version of each stale item (same rule as the SQL: this owner's row, not written by this call).
      const storedStale = (list, type) => {
        const ids = new Set(outcomes.filter(entry => entry.type === type && entry.outcome === 'stale').map(entry => entry.id));
        return copy(list.filter(row => ids.has(row.id) && row.owner_id === owner && row.cursor_xid !== String(txid)));
      };
      const staleWorkouts = storedStale(workouts, 'workout');
      const staleIds = new Set(staleWorkouts.map(row => row.id));
      const current = { exercises: storedStale(exercises, 'exercise'), templates: storedStale(templates, 'template'),
        workouts: staleWorkouts, sets: copy(sets.filter(row => row.owner_id === owner && row.status === 'active' &&
          staleIds.has(row.workout_id))) };
      return { outcomes, current };
    },
    async gymChanges(owner, { after, limit }) {
      const changedWorkouts = page(workouts, owner, after, limit);
      const ids = new Set(changedWorkouts.map(row => row.id));
      return {
        epoch,
        exercises: copy(page(exercises, owner, after, limit)),
        templates: copy(page(templates, owner, after, limit)),
        workouts: copy(changedWorkouts),
        sets: copy(sets.filter(row => row.owner_id === owner && row.status === 'active' && ids.has(row.workout_id))
          .sort((a, b) => a.workout_id.localeCompare(b.workout_id) || a.exercise_order - b.exercise_order ||
            a.set_number - b.set_number || a.id.localeCompare(b.id))),
      };
    },
    async listGymWorkouts(owner, { from, to, status = 'done', limit, newestFirst = false }) {
      const direction = newestFirst ? -1 : 1;
      return copy(workouts.filter(row => row.owner_id === owner && time(row.started_at) >= time(from) &&
        time(row.started_at) < time(to) && (status === null || row.status === status))
        .sort((a, b) => direction * (time(a.started_at) - time(b.started_at) || a.id.localeCompare(b.id))).slice(0, limit));
    },
    async listGymSets(owner, workoutIds) {
      return copy(sets.filter(row => row.owner_id === owner && workoutIds.includes(row.workout_id) && row.status === 'active')
        .sort((a, b) => a.workout_id.localeCompare(b.workout_id) || a.exercise_order - b.exercise_order ||
          a.set_number - b.set_number || a.id.localeCompare(b.id)));
    },
    async listGymExercises(owner, { status = null, limit }) {
      return copy(exercises.filter(row => row.owner_id === owner && (status === null || row.status === status))
        .sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id)).slice(0, limit));
    },
    async exportGymTable(owner, table, limit) {
      const byName = (a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()) || a.id.localeCompare(b.id);
      const started = new Map(workouts.map(row => [row.id, time(row.started_at)]));
      const sorted = {
        gym_exercises: () => exercises.filter(row => row.owner_id === owner).sort(byName),
        gym_templates: () => templates.filter(row => row.owner_id === owner).sort(byName),
        gym_workouts: () => workouts.filter(row => row.owner_id === owner)
          .sort((a, b) => time(a.started_at) - time(b.started_at) || a.id.localeCompare(b.id)),
        gym_sets: () => sets.filter(row => row.owner_id === owner)
          .sort((a, b) => started.get(a.workout_id) - started.get(b.workout_id) || a.workout_id.localeCompare(b.workout_id) ||
            a.exercise_order - b.exercise_order || a.set_number - b.set_number || a.id.localeCompare(b.id)),
      }[table];
      if (!sorted) throw new Error('unknown_table');
      return copy(sorted().slice(0, limit));
    },
    async listGymExerciseSets(owner, exerciseId, { limit }) {
      const done = new Map(workouts.filter(row => row.owner_id === owner && row.status === 'done').map(row => [row.id, row]));
      return copy(sets.filter(row => row.owner_id === owner && row.exercise_id === exerciseId && row.status === 'active' &&
        done.has(row.workout_id))
        .map(row => ({ ...row, started_at: done.get(row.workout_id).started_at, ended_at: done.get(row.workout_id).ended_at }))
        .sort((a, b) => time(a.started_at) - time(b.started_at) || a.workout_id.localeCompare(b.workout_id) ||
          a.exercise_order - b.exercise_order || a.set_number - b.set_number || a.id.localeCompare(b.id)).slice(0, limit));
    },
  };
}
