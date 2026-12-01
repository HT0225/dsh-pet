import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveRoleCapabilities } from './role-capabilities.ts';

test('capabilities enumerate only own animation declarations, deduplicate and keep text independent', () => {
  const result = deriveRoleCapabilities({
    idle: ['idle', 'idle'],
    turn: ['turn'],
    drag: [],
    clicks: ['idle'],
    moves: { default: { minDist: 30 }, actions: [{ name: 'walk', params: { note: 'not-a-clip' } }] },
    categories: [{ actions: ['random'] }],
    events: { balance: ['balance'], sleep: ['old-sleep'] },
    sleep: [{ start: ['sleep-start'], loop: ['sleep-loop'], end: ['sleep-end'] }],
  });
  assert.deepEqual(result.names, [
    'idle',
    'turn',
    'walk',
    'random',
    'balance',
    'old-sleep',
    'sleep-start',
    'sleep-loop',
    'sleep-end',
  ]);
  assert.equal(result.counts.idle, 1);
  assert.equal(result.configured.sayBubble, true);
  assert.equal(result.configured.sayAnimation, false);
  assert.equal(result.configured.sleep, 'sequence');
  assert.equal(result.names.includes('not-a-clip'), false);
  assert.equal(result.truncated, false);
});

test('sleep capability never assembles stages from different incomplete suites', () => {
  const result = deriveRoleCapabilities({
    sleep: [
      { start: ['start'], loop: ['loop-a'] },
      { loop: ['loop-b'], end: ['end'] },
    ],
  });
  assert.equal(result.configured.sleep, 'loop');
  assert.equal(result.counts.sleepStart, 1);
  assert.equal(result.counts.sleepEnd, 1);
});

test('malformed names are counted without exposing paths, and bounded declarations stay explicitly incomplete', () => {
  const result = deriveRoleCapabilities({
    idle: ['../private', 'C:\\private', 'ok'],
    events: {},
    moves: { actions: [] },
  });
  assert.deepEqual(result.names, ['ok']);
  assert.equal(result.invalidNames, 2);
  assert.equal(result.configured.sleep, 'fallback');
  const huge = deriveRoleCapabilities({ idle: Array.from({ length: 300 }, (_, i) => 'clip-' + i) });
  assert.equal(huge.names.length, 256);
  assert.equal(huge.truncated, true);
});
