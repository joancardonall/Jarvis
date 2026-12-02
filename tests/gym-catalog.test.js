import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_REST_SECONDS, HELPER_SET, MUSCLE_GROUPS, TRACKED_MUSCLES,
  classifyExercise, guessHelpers, guessKind, guessMuscleGroup, guessRestSeconds, helperMuscles,
  nameKey, normalizeName,
} from '../src/gym-catalog.js';

// Ported from the upstream exerciseCatalog tests (same expected values), plus Hevy-style names.

const helpers = (name) => guessHelpers(name, guessMuscleGroup(name));

test('helper muscles: compound presses', () => {
  assert.deepEqual(helpers('Chest Dip'), ['shoulders', 'triceps']);
  assert.deepEqual(helpers('Bench Press (Barbell)'), ['shoulders', 'triceps']);
  assert.deepEqual(helpers('Incline Chest Press (Machine)'), ['shoulders', 'triceps']);
  assert.deepEqual(helpers('Shoulder Press (Plate Loaded)'), ['triceps']);
  assert.deepEqual(helpers('Triceps Dip'), ['chest', 'shoulders']);
  assert.deepEqual(helpers('JM press'), ['chest']);
});

test('helper muscles: pulls and legs', () => {
  assert.deepEqual(helpers('Pull Up'), ['biceps', 'upper_back']);
  assert.deepEqual(helpers('Lat Pulldown (Cable)'), ['biceps', 'upper_back']);
  assert.deepEqual(helpers('T Bar Row'), ['lats', 'biceps']);
  assert.deepEqual(helpers('Squat (Smith Machine)'), ['glutes']);
  assert.deepEqual(helpers('Romanian Deadlift (Barbell)'), ['glutes']);
  assert.deepEqual(helpers('Deadlift (Barbell)'), ['glutes', 'upper_back', 'traps']);
  assert.deepEqual(helpers('Reverse Fly (Cable)'), ['upper_back']);
});

test('isolation work has no helpers', () => {
  for (const name of ['Chest Fly', 'machine butterfly', 'Pec Deck (Machine)', 'Lateral Raise (Cable)',
    'Preacher Curl (Machine)', 'Triceps Pushdown (Cable - Straight Bar)', 'Leg Extension (Machine)',
    'Calf Press on Seated Leg Press', 'Pullover (Machine)', 'machine kelso shrug']) {
    assert.deepEqual(helpers(name), [], name);
  }
});

test('helperMuscles prefers the user choice and never lists the main muscle', () => {
  const dipExercise = { name: 'Chest Dip', muscle_group: 'chest' };
  assert.deepEqual(helperMuscles(dipExercise), ['shoulders', 'triceps']);
  assert.deepEqual(helperMuscles({ ...dipExercise, secondary_muscles: null }), ['shoulders', 'triceps']);
  assert.deepEqual(helperMuscles({ ...dipExercise, secondary_muscles: [] }), []);
  assert.deepEqual(helperMuscles({ ...dipExercise, muscle_group: 'triceps', secondary_muscles: ['triceps', 'chest'] }), ['chest']);
});

test('guessHelpers returns a fresh array each time', () => {
  const first = guessHelpers('Bench Press', 'chest');
  first.push('core');
  assert.deepEqual(guessHelpers('Bench Press', 'chest'), ['shoulders', 'triceps']);
});

// --------------------------------------------------------------------------------------------
// Hevy-style names: "Name (Equipment)"
// --------------------------------------------------------------------------------------------

const HEVY_NAMES = [
  // [name, muscle group, helpers, kind]
  ['Bench Press (Barbell)', 'chest', ['shoulders', 'triceps'], 'weight_reps'],
  ['Incline Bench Press (Dumbbell)', 'chest', ['shoulders', 'triceps'], 'weight_reps'],
  ['Squat (Barbell)', 'quads', ['glutes'], 'weight_reps'],
  ['Leg Press (Machine)', 'quads', ['glutes'], 'weight_reps'],
  ['Romanian Deadlift (Barbell)', 'hamstrings', ['glutes'], 'weight_reps'],
  ['Deadlift (Barbell)', 'hamstrings', ['glutes', 'upper_back', 'traps'], 'weight_reps'],
  ['Overhead Press (Barbell)', 'shoulders', ['triceps'], 'weight_reps'],
  ['Lateral Raise (Dumbbell)', 'shoulders', [], 'weight_reps'],
  ['Bent Over Row (Barbell)', 'upper_back', ['lats', 'biceps'], 'weight_reps'],
  ['Lat Pulldown (Cable)', 'lats', ['biceps', 'upper_back'], 'weight_reps'],
  ['Pull Up (Weighted)', 'lats', ['biceps', 'upper_back'], 'bodyweight_plus'],
  ['Pull Up (Assisted)', 'lats', ['biceps', 'upper_back'], 'weight_reps'],
  ['Bicep Curl (Dumbbell)', 'biceps', [], 'weight_reps'],
  ['Triceps Pushdown (Cable - Straight Bar)', 'triceps', [], 'weight_reps'],
  ['Chest Dip (Weighted)', 'chest', ['shoulders', 'triceps'], 'bodyweight_plus'],
  ['Hip Thrust (Barbell)', 'glutes', ['hamstrings'], 'weight_reps'],
  ['Hip Abduction (Machine)', 'glutes', [], 'weight_reps'],
  ['Hip Adduction (Machine)', 'other', [], 'weight_reps'], // no adductor group: stays "other"
  ['Seated Calf Raise (Machine)', 'calves', [], 'weight_reps'],
  ['Leg Curl (Machine)', 'hamstrings', [], 'weight_reps'],
  ['Face Pull (Cable)', 'shoulders', ['upper_back'], 'weight_reps'],
  ['Shrug (Dumbbell)', 'traps', [], 'weight_reps'],
  ['Cable Crunch', 'core', [], 'weight_reps'],
  ['Chest Fly (Dumbbell)', 'chest', [], 'weight_reps'],
];

test('Hevy-style names classify to the right muscle, helpers and kind', () => {
  assert.ok(HEVY_NAMES.length >= 15);
  for (const [name, group, secondary, kind] of HEVY_NAMES) {
    const guess = classifyExercise(name);
    assert.equal(guess.muscle_group, group, `${name}: muscle`);
    assert.deepEqual(guess.secondary_muscles, secondary, `${name}: helpers`);
    assert.equal(guess.kind, kind, `${name}: kind`);
    assert.equal(guess.name, name);
    assert.equal(guess.rest_seconds, DEFAULT_REST_SECONDS);
  }
});

test('the equipment in brackets does not change the classification', () => {
  for (const equipment of ['Barbell', 'Dumbbell', 'Machine', 'Smith Machine', 'Cable', 'Plate Loaded', 'Kettlebell', 'Band']) {
    assert.equal(guessMuscleGroup(`Squat (${equipment})`), 'quads', equipment);
    assert.equal(guessMuscleGroup(`Bench Press (${equipment})`), 'chest', equipment);
    assert.equal(guessMuscleGroup(`Bicep Curl (${equipment})`), 'biceps', equipment);
    assert.equal(guessMuscleGroup(`Seated Row (${equipment})`), 'upper_back', equipment);
  }
});

test('classifyExercise returns "other" for unknown names and a clean name', () => {
  const guess = classifyExercise('  Farmer   Walk (Dumbbell) ');
  assert.deepEqual(guess, {
    name: 'Farmer Walk (Dumbbell)', muscle_group: 'other', secondary_muscles: [], kind: 'weight_reps', rest_seconds: 180,
  });
  assert.equal(guessMuscleGroup('Farmer Walk'), undefined);
  assert.equal(guessMuscleGroup(''), undefined);
  assert.equal(guessMuscleGroup(undefined), undefined);
  assert.equal(classifyExercise('').muscle_group, 'other');
});

// --------------------------------------------------------------------------------------------
// Muscle group rules
// --------------------------------------------------------------------------------------------

test('muscle group rules respect their order (specific before general)', () => {
  assert.equal(guessMuscleGroup('Leg Curl'), 'hamstrings'); // not biceps
  assert.equal(guessMuscleGroup('Hammer Curl'), 'biceps');
  assert.equal(guessMuscleGroup('Close Grip Bench Press'), 'triceps'); // not chest
  assert.equal(guessMuscleGroup('Reverse Fly'), 'shoulders'); // not chest
  assert.equal(guessMuscleGroup('Calf Press on Seated Leg Press'), 'calves'); // not quads
  assert.equal(guessMuscleGroup('Hanging Leg Raise'), 'core');
  assert.equal(guessMuscleGroup('Back Extension'), 'hamstrings');
  assert.equal(guessMuscleGroup('SQUAT'), 'quads'); // case-insensitive
  // Upstream quirk kept on purpose: a rowing ergometer is read as a "row" (upper back).
  assert.equal(guessMuscleGroup('Rowing Machine'), 'upper_back');
  // Upstream quirk kept on purpose: "kickback" is tried for glutes before triceps.
  assert.equal(guessMuscleGroup('Triceps Kickback (Dumbbell)'), 'glutes');
});

// --------------------------------------------------------------------------------------------
// Kind, rest, names
// --------------------------------------------------------------------------------------------

test('guessKind: duration only when the source logged seconds and it is not a loaded lift', () => {
  assert.equal(guessKind('Plank', true), 'duration');
  assert.equal(guessKind('Plank'), 'weight_reps');
  assert.equal(guessKind('Bench Press (Barbell)', true), 'weight_reps');
  assert.equal(guessKind('Bicep Curl (Cable)', true), 'weight_reps');
  assert.equal(guessKind('Seated Row (Cable)', true), 'weight_reps');
});

test('guessKind: bodyweight movements are bodyweight_plus unless a machine or assistance is used', () => {
  assert.equal(guessKind('Pull Up'), 'bodyweight_plus');
  assert.equal(guessKind('Chin Up'), 'bodyweight_plus');
  assert.equal(guessKind('Push Up'), 'bodyweight_plus');
  assert.equal(guessKind('Muscle Up'), 'bodyweight_plus');
  assert.equal(guessKind('Triceps Dip'), 'bodyweight_plus');
  assert.equal(guessKind('Dip (Assisted)'), 'weight_reps');
  assert.equal(guessKind('Pull Up (Machine)'), 'weight_reps');
  assert.equal(guessKind('Push Up (Cable)'), 'weight_reps');
  assert.equal(guessKind('Sit Up'), 'weight_reps'); // reps_only is never guessed (as upstream)
});

test('guessRestSeconds, constants and name helpers', () => {
  assert.equal(guessRestSeconds('weight_reps'), 180);
  assert.equal(guessRestSeconds(), 180);
  assert.equal(HELPER_SET, 0.5);
  assert.equal(normalizeName('  Bench   Press \n (Barbell) '), 'Bench Press (Barbell)');
  assert.equal(nameKey('  Bench   PRESS (Barbell)'), 'bench press (barbell)');
  assert.equal(nameKey(undefined), '');
});

test('tracked muscles are the 12 specific groups; other and full_body are not tracked', () => {
  assert.deepEqual(TRACKED_MUSCLES, [
    'chest', 'shoulders', 'triceps', 'lats', 'upper_back', 'traps', 'biceps',
    'quads', 'hamstrings', 'glutes', 'calves', 'core',
  ]);
  assert.equal(MUSCLE_GROUPS.length, 14);
  assert.ok(!TRACKED_MUSCLES.includes('other'));
  assert.ok(!TRACKED_MUSCLES.includes('full_body'));
});
