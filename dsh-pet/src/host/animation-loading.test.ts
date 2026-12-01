import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as pickers from '../shared/pickers.ts';

class Video {
  src = '';
  readyState = 0;
  currentTime = 0;
  loop = false;
  rejectPlay = false;
  throwOnPlay = false;
  onerror: (() => void) | null = null;
  onended: (() => void) | null = null;
  style = {};
  classes = new Set<string>();
  classList = { add: (name: string) => this.classes.add(name), remove: (name: string) => this.classes.delete(name) };
  listeners = new Set<() => void>();
  loads = 0;
  plays = 0;
  pauses = 0;
  load() {
    this.loads++;
  }
  play() {
    this.plays++;
    if (this.throwOnPlay) throw new Error('isolated play error');
    return this.rejectPlay ? Promise.reject(new Error('isolated play rejection')) : Promise.resolve();
  }
  pause() {
    this.pauses++;
  }
  addEventListener(_name: string, fn: () => void) {
    this.listeners.add(fn);
  }
  removeEventListener(_name: string, fn: () => void) {
    this.listeners.delete(fn);
  }
  ready() {
    this.readyState = 2;
    for (const fn of [...this.listeners]) fn();
  }
}

function fixture() {
  let now = 1000;
  const warnings: string[] = [];
  const timers = new Map<number, { fn: () => void; ms: number }>();
  let nextId = 0;
  const proto = runInNewContext(
    readFileSync(new URL('../../runtime/electron-helper/sprite.js', import.meta.url), 'utf8') +
      '\nPetSprite.prototype;',
    {
      window: {
        setTimeout: (fn: () => void, ms: number) => {
          const id = ++nextId;
          timers.set(id, { fn, ms });
          return id;
        },
        clearTimeout: (id: number) => timers.delete(id),
      },
      console: { warn: (message: string) => warnings.push(message) },
      performance: { now: () => now },
      S: { ...pickers, ANIMATION_EXT: '.webm' },
    },
  ) as { playOnce(name: string): void; switchTo(name: string, once: boolean): void; dispose(): void };
  const a = new Video();
  const b = new Video();
  a.classes.add('is-front');
  const sprite = Object.assign(Object.create(proto) as typeof proto, {
    pet: { id: 'own-character' },
    assetBase: '/own-character/',
    front: 0,
    gen: 0,
    pending: null,
    facing: 'left',
    mode: 'idle',
    dragState: { active: false },
    animations: { idle: ['own-idle'], turn: [], drag: [], clicks: ['finished-click'], categories: [], events: {} },
    weights: { idle: 100, turn: 0, move: 0 },
    videoA: a,
    videoB: b,
    ac: { abort: () => {} },
    el: { remove: () => {} },
    closeMenu() {},
    stopThrow() {},
    stopDragFollow() {},
    stopSquash() {},
    stopMove() {},
    stopFollow() {},
    bubbleTimer: null,
    whisperTimer: null,
  });
  return {
    sprite,
    a,
    b,
    timers,
    warnings,
    time: (value: number) => {
      now = value;
    },
    async settle() {
      for (let i = 0; i < 8; i++) await Promise.resolve();
    },
    tick(ms: number) {
      const found = [...timers].find(([, timer]) => timer.ms === ms);
      assert.ok(found, `missing ${ms}ms timer`);
      timers.delete(found[0]);
      found[1].fn();
    },
  };
}

test('前台循环视频意外 ended 后回到起点续播，不推进普通动作链', async () => {
  const f = fixture();
  let advanced = 0;
  Object.assign(f.sprite, { handleEnded: () => advanced++ });
  f.sprite.switchTo('own-loop', false);
  f.b.ready();
  f.b.currentTime = 7;
  f.b.onended?.();
  await f.settle();
  assert.equal(f.b.plays, 2, '必须在初次播放后续播一次');
  assert.equal(f.b.currentTime, 0);
  assert.equal(advanced, 0);
  assert.equal(f.b.src, '/own-character/own-loop.webm');
});

test('旧循环视频在新目标加载或显示后都不能复活', async () => {
  const f = fixture();
  f.sprite.switchTo('old-loop', false);
  f.b.ready();
  const oldEnded = f.b.onended;
  f.sprite.playOnce('new');
  oldEnded?.();
  assert.equal(f.b.plays, 1);
  f.a.ready();
  oldEnded?.();
  await f.settle();
  assert.equal(f.b.plays, 1);
  assert.equal(f.a.plays, 1);
});

test('替换最终失败后，仍在前台的旧循环可恢复，迟到新目标仍可接管', async () => {
  const f = fixture();
  f.sprite.switchTo('visible-loop', false);
  f.b.ready();
  const oldEnded = f.b.onended;
  f.sprite.playOnce('missing-replacement');
  f.a.onerror?.();
  oldEnded?.();
  assert.equal(f.b.plays, 1, '重试等待期间旧回调不能恢复');
  f.tick(2000);
  f.a.onerror?.();
  f.tick(4000);
  f.a.onerror?.();
  await f.settle();
  assert.equal(f.b.plays, 2, '最终失败应主动恢复加载期间已ended的旧前台，不能等待第二次事件');
  f.a.ready();
  oldEnded?.();
  await f.settle();
  assert.equal(f.b.plays, 2, '迟到新目标接管后，旧回调再次失效');
  assert.equal(f.a.plays, 1);
});

test('失败恢复授权不泄漏给后续换源、复用的视频元素或销毁回调', async () => {
  const f = fixture();
  f.sprite.switchTo('first-loop', false);
  f.b.ready();
  const firstEnded = f.b.onended;
  f.sprite.playOnce('missing');
  f.a.onerror?.();
  f.tick(2000);
  f.a.onerror?.();
  f.tick(4000);
  f.a.onerror?.();
  firstEnded?.();
  await f.settle();
  assert.equal(f.b.plays, 2);
  f.sprite.switchTo('second-loop', false);
  firstEnded?.();
  assert.equal(f.b.plays, 2, '新的请求会撤回旧恢复授权');
  f.a.ready();
  f.sprite.switchTo('third-loop', false);
  f.b.ready();
  firstEnded?.();
  assert.equal(f.b.plays, 3, '复用同一个视频元素不使旧播放闭包重新生效');
  const thirdEnded = f.b.onended;
  f.sprite.dispose();
  thirdEnded?.();
  await f.settle();
  assert.equal(f.b.plays, 3);
});

for (const endedDuringLoad of [true, false]) {
  test(`旧一次性动作在替换最终失败后仍进入自身下一动作（加载中结束=${endedDuringLoad}）`, async () => {
    const f = fixture();
    f.sprite.playOnce('finished-click');
    f.b.ready();
    const oldEnded = f.b.onended;
    f.sprite.playOnce('missing');
    if (endedDuringLoad) oldEnded?.();
    f.a.onerror?.();
    f.tick(2000);
    f.a.onerror?.();
    f.tick(4000);
    f.a.onerror?.();
    if (!endedDuringLoad) oldEnded?.();
    await f.settle();
    assert.equal(f.a.src, '/own-character/own-idle.webm', '真实结束链应选择本角色待机，而非停在末帧');
    assert.equal(f.a.loads, 4, '缺失目标三次加载后仅启动一次后续动作');
    f.a.ready();
    oldEnded?.();
    assert.equal(f.b.plays, 1, '迟到旧结束事件不能影响新前台');
    assert.equal(f.a.loads, 4);
  });
}

test('销毁后的迟到循环 ended 无法重启视频', async () => {
  const f = fixture();
  f.sprite.switchTo('loop', false);
  f.b.ready();
  const ended = f.b.onended;
  f.sprite.dispose();
  ended?.();
  await f.settle();
  assert.equal(f.b.plays, 1);
  assert.equal(f.b.onended, null);
});

test('密集重复 ended 不会制造循环重播风暴，换源后恢复预算独立', async () => {
  const f = fixture();
  f.sprite.switchTo('loop', false);
  f.b.ready();
  f.b.onended?.();
  f.b.onended?.();
  await f.settle();
  for (let i = 0; i < 10; i++) f.b.onended?.();
  assert.equal(f.b.plays, 2);
  assert.equal(f.warnings.length, 1);
  assert.equal(f.timers.size, 0);
  f.sprite.switchTo('other-loop', false);
  f.a.ready();
  f.a.onended?.();
  await f.settle();
  assert.equal(f.a.plays, 2);
});

test('间隔足够的下一次意外 ended 仍可正常续播', async () => {
  const f = fixture();
  f.sprite.switchTo('loop', false);
  f.b.ready();
  f.b.onended?.();
  await f.settle();
  f.time(2000);
  f.b.currentTime = 7;
  f.b.onended?.();
  await f.settle();
  assert.equal(f.b.plays, 3);
  assert.equal(f.b.currentTime, 0);
  assert.equal(f.warnings.length, 0);
});

for (const failure of ['rejectPlay', 'throwOnPlay'] as const) {
  test(`循环恢复 ${failure} 不产生未处理异常或无限重试`, async () => {
    const f = fixture();
    f.sprite.switchTo('loop', false);
    f.b.ready();
    f.b[failure] = true;
    f.b.onended?.();
    await f.settle();
    f.time(5000);
    f.b.onended?.();
    await f.settle();
    assert.equal(f.b.plays, 2);
    assert.equal(f.warnings.length, 1);
    assert.equal(f.timers.size, 0);
  });
}

test('新素材尚未就绪时，旧前台 ended 不覆盖新目标', () => {
  const { sprite, a, b } = fixture();
  let ended = 0;
  Object.assign(sprite, {
    handleEnded: () => {
      ended++;
    },
  });
  sprite.playOnce('old');
  b.ready();
  sprite.playOnce('new');
  b.onended?.();
  assert.equal(ended, 0, '旧前台事件必须失效');
  a.ready();
  a.onended?.();
  assert.equal(ended, 1, '新前台仍能推进动画链');
});

test('加载失败后只重试当前角色的同一素材，成功后清理定时器', () => {
  const { sprite, a, b, tick, timers } = fixture();
  sprite.playOnce('sleep');
  b.onerror?.();
  assert.equal(a.classes.has('is-front'), true, '重试前保留前台');
  tick(2000);
  assert.equal(b.loads, 2);
  assert.equal(b.src, '/own-character/sleep.webm');
  b.ready();
  assert.equal(b.plays, 1);
  assert.equal(timers.size, 0);
});

test('超过 10 秒的迟到首帧仍能恢复并取消重试', () => {
  const { sprite, b, tick, timers } = fixture();
  sprite.playOnce('slow');
  tick(10000);
  b.ready();
  assert.equal(b.plays, 1);
  assert.equal(b.loads, 1);
  assert.equal(timers.size, 0);
});

test('连续超时也只重试两次，预算耗尽后仍接受最后一次的迟到首帧', () => {
  const { sprite, b, tick, timers } = fixture();
  sprite.playOnce('slow');
  tick(10000);
  tick(2000);
  tick(10000);
  tick(4000);
  tick(10000);
  assert.equal(b.loads, 3);
  assert.equal(timers.size, 0);
  b.ready();
  assert.equal(b.plays, 1);
  assert.equal(b.listeners.size, 0);
});

test('持续失败最多自动重试两次，销毁后迟到回调不能复活视频', () => {
  const { sprite, a, b, tick, timers } = fixture();
  sprite.playOnce('missing');
  b.onerror?.();
  tick(2000);
  b.onerror?.();
  tick(4000);
  b.onerror?.();
  assert.equal(b.loads, 3);
  assert.equal(timers.size, 0);
  const lateReady = [...b.listeners][0];
  sprite.dispose();
  lateReady();
  assert.equal(b.plays, 0);
  assert.equal(b.listeners.size, 0);
  assert.equal(a.pauses, 1);
});

test('重试等待期间更换目标或销毁会取消旧请求', () => {
  const { sprite, b, timers } = fixture();
  sprite.playOnce('old');
  b.onerror?.();
  sprite.playOnce('new');
  assert.equal(
    [...timers.values()].some((t) => t.ms === 2000),
    false,
  );
  b.onerror?.();
  sprite.dispose();
  assert.equal(timers.size, 0);
  assert.equal(b.listeners.size, 0);
});

test('替换尚未就绪的目标后，loadeddata 只显示新目标一次，不暂停它自己', () => {
  const { sprite, a, b } = fixture();
  sprite.playOnce('old');
  sprite.playOnce('latest');
  assert.equal(b.listeners.size, 1, '替换目标应移除旧就绪监听');
  b.ready();
  assert.equal(b.plays, 1);
  assert.equal(b.pauses, 0);
  assert.equal(a.classes.has('is-front'), false);
  assert.equal(b.classes.has('is-front'), true);
  assert.equal(b.listeners.size, 0);
});
