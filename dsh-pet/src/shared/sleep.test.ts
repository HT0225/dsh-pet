import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  pickSleepSequence,
  pickSleepFallback,
  createSleepState,
  enterSleep,
  finishSleep,
  wakeSleep,
  sleepIsQuiet,
  failSleep,
  disposeSleep,
} from './sleep.ts';

test('先选一整套，再为该套各段只取一次候选，不跨套消耗随机数', () => {
  const values = [0.9, 0.1, 0.8, 0.2];
  const actual = pickSleepSequence(
    {
      sleep: [
        { start: ['a'], loop: ['b'], end: ['c'] },
        { start: ['d', 'e'], loop: ['f', 'g'], end: ['h', 'i'] },
      ],
    },
    () => values.shift()!,
  );
  assert.deepEqual(actual, { start: 'd', loop: 'g', end: 'h' });
  assert.equal(values.length, 0);
});

test('套可省略过渡，非法套不拼接；旧单段只从本角色自己的池回落', () => {
  assert.deepEqual(
    pickSleepSequence({ sleep: [{ start: [], loop: ['bad'] }, { loop: 'own-loop' }] }, () => 0),
    { loop: 'own-loop' },
  );
  assert.equal(pickSleepSequence({ sleep: [{ start: ['s'], end: ['e'] }] }), null);
  assert.equal(
    pickSleepFallback({ events: { sleep: [['legacy-a', 'legacy-b']] }, idle: ['idle'] }, [], () => 0.9),
    'legacy-b',
  );
  assert.equal(
    pickSleepFallback({ categories: [{ actions: ['play', '自己的睡姿'] }], idle: ['own-idle'] }),
    '自己的睡姿',
  );
  assert.equal(pickSleepFallback({ idle: ['own-idle'] }), 'own-idle');
  assert.equal(pickSleepFallback({ idle: [] }), null);
});

test('阶段优先于名称：同名start/end/idle仍依次经过三段且ending继续免打扰', () => {
  const initial = createSleepState();
  const started = enterSleep(initial, { start: 'idle', loop: 'loop', end: 'idle' }, 'fallback');
  assert.equal(initial.phase, 'awake');
  assert.equal(started.state.phase, 'starting');
  assert.deepEqual(started.playback, { name: 'idle', once: true, ticket: 1 });
  const looping = finishSleep(started.state, 1);
  assert.equal(looping.state.phase, 'looping');
  assert.equal(looping.playback?.once, false);
  const ending = wakeSleep(looping.state, true);
  assert.equal(ending.state.phase, 'ending');
  assert.equal(sleepIsQuiet(ending.state), true);
  const awake = finishSleep(ending.state, ending.playback!.ticket);
  assert.equal(awake.state.phase, 'awake');
  assert.equal(awake.resumeIdle, true);
  assert.equal(sleepIsQuiet(awake.state), false);
});

test('start未完成即可wake，ending中重睡使旧ended票据失效，重复命令幂等', () => {
  const suite = { start: 'start', loop: 'loop', end: 'end' };
  const start = enterSleep(createSleepState(), suite, 'fallback');
  assert.equal(enterSleep(start.state, { loop: 'other' }, null).state, start.state);
  const end = wakeSleep(start.state, true);
  assert.equal(finishSleep(end.state, start.playback!.ticket).state, end.state);
  assert.equal(wakeSleep(end.state, true).state, end.state);
  const again = enterSleep(end.state, suite, 'fallback');
  assert.equal(again.state.phase, 'starting');
  assert.equal(finishSleep(again.state, end.playback!.ticket).state, again.state);
  const awake = wakeSleep(again.state, false);
  assert.equal(awake.state.phase, 'awake');
  assert.equal(wakeSleep(awake.state).state, awake.state);
});

test('阶段最终失败仅回退一次，回退再失败安静停留不制造请求，end失败回idle', () => {
  const start = enterSleep(createSleepState(), { start: 'bad', loop: 'loop', end: 'end' }, 'legacy');
  const stale = failSleep(start.state, 0, 'safe');
  assert.equal(stale.state, start.state);
  const recovered = failSleep(start.state, start.playback!.ticket, 'safe');
  assert.equal(recovered.state.phase, 'looping');
  assert.deepEqual(recovered.playback, { name: 'safe', once: false, ticket: 2 });
  const exhausted = failSleep(recovered.state, 2, 'must-not-retry');
  assert.equal(exhausted.playback, null);
  assert.equal(exhausted.state.clip, null);
  assert.equal(sleepIsQuiet(exhausted.state), true);
  const end = wakeSleep(enterSleep(createSleepState(), { loop: 'loop', end: 'bad-end' }, null).state, true);
  const failedEnd = failSleep(end.state, end.playback!.ticket, 'legacy');
  assert.equal(failedEnd.state.phase, 'awake');
  assert.equal(failedEnd.resumeIdle, true);
});

test('dispose清状态并撤销所有旧结束和失败票据', () => {
  const start = enterSleep(createSleepState(), { start: 'start', loop: 'loop' }, null);
  const disposed = disposeSleep(start.state);
  assert.equal(disposed.phase, 'awake');
  assert.equal(finishSleep(disposed, start.playback!.ticket).state, disposed);
  assert.equal(failSleep(disposed, start.playback!.ticket, 'fallback').state, disposed);
});

test('失败套的阶段名不再作为安全回退，越界随机值不会选出undefined', () => {
  const animations = {
    events: { sleep: ['bad-loop'] },
    categories: [{ actions: ['bad-start', '自己的睡姿'] }],
    idle: ['safe-idle'],
  };
  assert.equal(pickSleepFallback(animations, ['bad-loop', 'bad-start']), '自己的睡姿');
  assert.equal(pickSleepFallback(animations, ['bad-loop', 'bad-start', '自己的睡姿']), 'safe-idle');
  assert.deepEqual(
    pickSleepSequence({ sleep: [{ loop: ['one'] }, { loop: ['two'] }] }, () => 1),
    { loop: 'two' },
  );
});
