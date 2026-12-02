// Name-based guesses about exercises (muscle group, helper muscles, kind, rest).
//
// Port of the `exerciseCatalog.ts` file of the upstream "super-tracker" app (used with the
// author's permission). It is a heuristic: it reads the exercise NAME, nothing else. Hevy
// exports put the equipment in brackets after the name ("Bench Press (Barbell)"); the
// patterns below are written so the bracket text does not change the result.
//
// Field names follow the wire contract of docs/GYM_APP.md (snake_case).

/**
 * @typedef {'chest'|'shoulders'|'triceps'|'biceps'|'lats'|'upper_back'|'traps'|'quads'
 *   |'hamstrings'|'glutes'|'calves'|'core'|'full_body'|'other'} MuscleGroup
 */

/** @typedef {'weight_reps'|'bodyweight_plus'|'reps_only'|'duration'} ExerciseKind */

/**
 * Exercise as it travels in the API (only the fields the calculations need).
 * `secondary_muscles` is `null`/missing when the user never chose: the guess by name is used.
 * @typedef {Object} Exercise
 * @property {string} id
 * @property {string} name
 * @property {ExerciseKind} kind
 * @property {MuscleGroup} muscle_group
 * @property {MuscleGroup[]|null} [secondary_muscles]
 * @property {number|null} [rest_seconds] `null` when not set (the contract allows it).
 * @property {'active'|'archived'} [status]
 */

/**
 * What the name tells us about an exercise.
 * @typedef {Object} ExerciseGuess
 * @property {string} name Name with trimmed ends and single spaces.
 * @property {MuscleGroup} muscle_group `other` when nothing matched.
 * @property {MuscleGroup[]} secondary_muscles Helper muscles (half a set each).
 * @property {ExerciseKind} kind
 * @property {number} rest_seconds
 */

/** @type {{ value: MuscleGroup, label: string, region: string }[]} */
export const MUSCLE_GROUPS = [
  { value: 'chest', label: 'Chest', region: 'Push' },
  { value: 'shoulders', label: 'Shoulders', region: 'Push' },
  { value: 'triceps', label: 'Triceps', region: 'Push' },
  { value: 'lats', label: 'Lats', region: 'Pull' },
  { value: 'upper_back', label: 'Upper back', region: 'Pull' },
  { value: 'traps', label: 'Traps', region: 'Pull' },
  { value: 'biceps', label: 'Biceps', region: 'Pull' },
  { value: 'quads', label: 'Quads', region: 'Legs' },
  { value: 'hamstrings', label: 'Hamstrings', region: 'Legs' },
  { value: 'glutes', label: 'Glutes', region: 'Legs' },
  { value: 'calves', label: 'Calves', region: 'Legs' },
  { value: 'core', label: 'Core', region: 'Other' },
  { value: 'full_body', label: 'Full body', region: 'Other' },
  { value: 'other', label: 'Other', region: 'Other' },
];

/**
 * Groups that are always listed in weekly-volume reports (even at zero: a gap is information).
 * Full body and other are too vague to judge.
 * @type {MuscleGroup[]}
 */
export const TRACKED_MUSCLES = MUSCLE_GROUPS
  .filter((m) => m.region !== 'Other' || m.value === 'core')
  .map((m) => m.value);

/** Rest after a set when nothing better is known (upstream uses 180 s everywhere). */
export const DEFAULT_REST_SECONDS = 180;

/** Each working set counts 1 for the main muscle and this much for every helper muscle. */
export const HELPER_SET = 0.5;

// Order matters: the first rule whose pattern matches wins, so specific patterns come before
// general ones (e.g. "leg curl" must be tried before the generic "curl" of biceps).
/** @type {[RegExp, MuscleGroup][]} */
const MUSCLE_RULES = [
  [/calf|calves/, 'calves'],
  [/leg curl|hamstring|romanian|\brdl\b|stiff.?leg|good.?morning|nordic|deadlift|back ext/, 'hamstrings'],
  // "abduct" covers abductor and Hevy's "Hip Abduction (Machine)". Adduction (inner thigh) has no
  // muscle group of its own and stays as it was ("adductor" -> quads, "Hip Adduction" -> other).
  [/hip thrust|glute|abduct|kickback|pull.?through/, 'glutes'],
  [/squat|leg press|leg ext|lunge|step.?up|hack|adductor|sissy/, 'quads'],
  [/crunch|\babs?\b|plank|sit.?up|leg raise|core|rollout|wood.?chop/, 'core'],
  [/shrug|kelso/, 'traps'],
  [/reverse fly|rear delt|face pull|lateral raise|shoulder press|military|overhead press|viking|standing press|upright row|\bohp\b|press militar|incline shoulder|arnold/, 'shoulders'],
  [/tricep|pushdown|carter|katana|skull|\bjm press\b|close grip|kickback|dip \(?tri/, 'triceps'],
  [/curl|bicep/, 'biceps'],
  [/bench|chest|pec|fly|flye|butterfly|push.?up|\bdip\b/, 'chest'],
  [/pull.?up|chin.?up|pulldown|pullover|\blat\b|straight.?arm/, 'lats'],
  [/row/, 'upper_back'],
  [/bike|cycling|run|elliptical|burpee|thruster|clean|snatch/, 'full_body'],
];

/**
 * Best guess of an exercise's main muscle group from its name.
 * @param {string} name
 * @returns {MuscleGroup|undefined} `undefined` when nothing matches.
 */
export function guessMuscleGroup(name) {
  const lower = String(name ?? '').toLowerCase();
  for (const [pattern, group] of MUSCLE_RULES) if (pattern.test(lower)) return group;
  return undefined;
}

// Flies and pec-deck work are chest isolation: "bench|press" must not make them compound.
const NOT_PRESS = /fly|flye|butterfly|pec ?dec|crossover/;

// Compound lifts: [name pattern, required main muscle, helper muscles]. Isolation work matches
// nothing and has no helpers.
/** @type {[RegExp, MuscleGroup, MuscleGroup[]][]} */
const HELPER_RULES = [
  [/bench|press|push.?up|\bdips?\b/, 'chest', ['shoulders', 'triceps']],
  [/\bdips?\b/, 'triceps', ['chest', 'shoulders']],
  [/jm press|close.?grip/, 'triceps', ['chest']],
  [/upright row/, 'shoulders', ['traps']],
  [/press|military|\bohp\b|arnold/, 'shoulders', ['triceps']],
  [/reverse fly|rear delt|face pull/, 'shoulders', ['upper_back']],
  [/pull.?up|chin.?up|pulldown/, 'lats', ['biceps', 'upper_back']],
  [/row/, 'upper_back', ['lats', 'biceps']],
  [/squat|leg press|hack|lunge|step.?up/, 'quads', ['glutes']],
  [/romanian|\brdl\b|stiff.?leg|good.?morning/, 'hamstrings', ['glutes']],
  [/deadlift/, 'hamstrings', ['glutes', 'upper_back', 'traps']],
  [/hip thrust/, 'glutes', ['hamstrings']],
];

/**
 * Suggested helper muscles for a lift, from its name and main muscle.
 * @param {string} name
 * @param {MuscleGroup} main
 * @returns {MuscleGroup[]}
 */
export function guessHelpers(name, main) {
  const lower = String(name ?? '').toLowerCase();
  if (main === 'chest' && NOT_PRESS.test(lower)) return [];
  for (const [pattern, muscle, helpers] of HELPER_RULES) {
    if (muscle === main && pattern.test(lower)) return [...helpers];
  }
  return [];
}

/**
 * The helper muscles that count for an exercise: the user's choice if one was made (even an
 * empty list), otherwise the guess by name. Never includes the main muscle.
 * @param {Pick<Exercise, 'name'|'muscle_group'> & { secondary_muscles?: MuscleGroup[]|null }} exercise
 * @returns {MuscleGroup[]}
 */
export function helperMuscles(exercise) {
  const chosen = exercise.secondary_muscles ?? guessHelpers(exercise.name, exercise.muscle_group);
  return chosen.filter((group) => group !== exercise.muscle_group);
}

// Bodyweight movements logged as added weight ("+25 kg"), unless a machine/band takes weight off.
const BODYWEIGHT_PLUS = /pull.?up|chin.?up|\bdips?\b|muscle.?up|push.?up/;

/**
 * Guesses how the exercise is logged. `reps_only` is never guessed (as upstream): the user
 * picks it by hand.
 * @param {string} name
 * @param {boolean} [hasSeconds] True when the source logged a duration for this exercise.
 * @returns {ExerciseKind}
 */
export function guessKind(name, hasSeconds = false) {
  const lower = String(name ?? '').toLowerCase();
  if (hasSeconds && !/press|curl|row/.test(lower)) return 'duration';
  if (BODYWEIGHT_PLUS.test(lower) && !/machine|assisted|cable/.test(lower)) return 'bodyweight_plus';
  return 'weight_reps';
}

/**
 * Default rest after a set for an exercise kind. Upstream uses one value for everything.
 * @param {ExerciseKind} [_kind]
 * @returns {number} Seconds.
 */
export function guessRestSeconds(_kind) {
  return DEFAULT_REST_SECONDS;
}

/**
 * Trims the name and collapses repeated spaces.
 * @param {string} name
 * @returns {string}
 */
export function normalizeName(name) {
  return String(name ?? '').trim().replace(/\s+/g, ' ');
}

/**
 * Key to find an exercise by name ignoring case and extra spaces.
 * @param {string} name
 * @returns {string}
 */
export function nameKey(name) {
  return normalizeName(name).toLowerCase();
}

/**
 * One call that classifies a name, e.g. "Bench Press (Barbell)" from a Hevy export.
 * Helper muscles are returned as an explicit list (possibly empty).
 * @param {string} name
 * @param {{ has_seconds?: boolean }} [options]
 * @returns {ExerciseGuess}
 */
export function classifyExercise(name, options = {}) {
  const clean = normalizeName(name);
  const muscleGroup = guessMuscleGroup(clean) ?? 'other';
  const kind = guessKind(clean, Boolean(options.has_seconds));
  return {
    name: clean,
    muscle_group: muscleGroup,
    secondary_muscles: guessHelpers(clean, muscleGroup),
    kind,
    rest_seconds: guessRestSeconds(kind),
  };
}
