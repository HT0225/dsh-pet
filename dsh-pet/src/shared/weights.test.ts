import { test } from 'node:test';
import assert from 'node:assert/strict';
import { effectiveWeightView, parseEditedWeights } from './weights.ts';

test('legacy thresholds are clipped in order, never normalized', () => {
  assert.deepEqual(effectiveWeightView({ idle: 80, turn: 50, move: 30 }, { mode: 'wander' }), {
    idle: 80,
    turn: 20,
    move: 0,
    action: 0,
  });
  assert.deepEqual(effectiveWeightView({ idle: 80, turn: 50, move: 30 }, { fixedEnabled: true }), {
    idle: 80,
    turn: 0,
    move: 0,
    action: 20,
  });
  assert.deepEqual(effectiveWeightView({ idle: 10, turn: 5, move: 45 }, { mode: 'idle' }), {
    idle: 10,
    turn: 0,
    move: 0,
    action: 90,
  });
  assert.deepEqual(effectiveWeightView({ idle: 10, turn: 5, move: 45 }, { mode: 'wander' }), {
    idle: 10,
    turn: 5,
    move: 45,
    action: 40,
  });
});

test('only explicitly edited finite numeric percentages with total at most100 are accepted', () => {
  assert.deepEqual(parseEditedWeights({ idle: 10, turn: 5, move: 45 }), { idle: 10, turn: 5, move: 45 });
  for (const input of [
    null,
    [],
    { idle: '10', turn: 5, move: 45 },
    { idle: NaN, turn: 0, move: 0 },
    { idle: -1, turn: 0, move: 0 },
    { idle: 101, turn: 0, move: 0 },
    { idle: 80, turn: 30, move: 0 },
    { idle: 10, turn: 5, move: 45, other: true },
    { idle: 10, turn: 5 },
  ]) {
    assert.equal(parseEditedWeights(input), null);
  }
});
