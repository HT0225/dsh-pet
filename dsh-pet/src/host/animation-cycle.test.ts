import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as S from '../shared/pickers.ts';

function fixture(overlap: 'event' | 'interaction' | 'both' = 'both') {
  const math = Object.create(Math) as Math;
  math.random = () => 0.95;
  const proto = runInNewContext(
    readFileSync(new URL('../../runtime/electron-helper/sprite.js', import.meta.url), 'utf8') +
      '\nPetSprite.prototype;',
    { S, Math: math },
  ) as object;
  const played: string[] = [];
  const sprite = Object.assign(
    Object.create(proto) as {
      anim: string;
      sleeping: boolean;
      playOnce(name: string): void;
      handleEnded(): void;
      playIdle(): void;
    },
    {
      pet: { id: 'own-character', fixedEnabled: false },
      animations: {
        idle: ['观望'],
        turn: ['观望'],
        drag: overlap === 'event' ? ['拖拽'] : ['观望'],
        clicks: overlap === 'event' ? ['点击'] : ['观望', '点击'],
        moves: { actions: [] },
        categories: [{ id: '小动作', weight: 70, actions: ['观望', '挥手'] }],
        events: { balance: overlap === 'interaction' ? ['事件'] : ['观望'] },
      },
      weights: { idle: 20, turn: 0, move: 0 },
      anim: '观望',
      once: true,
      mode: 'idle',
      facing: 'left',
      sleeping: false,
      dragState: { active: false },
      stopMove() {},
      tryMove: () => false,
      switchTo: (name: string) => played.push(name),
      ensureSleeping: () => played.push('自身睡姿'),
    },
  );
  return { sprite, played };
}

for (const overlap of ['event', 'interaction', 'both'] as const) {
  test(`待机与${overlap}池重名时，ended 后仍继续自己的普通动作`, (t) => {
    t.mock.method(Math, 'random', () => 0.95);
    const { sprite, played } = fixture(overlap);
    for (let i = 0; i < 8; i++) sprite.handleEnded();
    assert.ok(played.includes('挥手'), '不能无限回到同一段观望');
    assert.ok(
      played.every((name) => ['观望', '挥手'].includes(name)),
      '不能借用其他角色素材',
    );
  });
}

test('独立点击回应先回待机，随后继续普通动作', (t) => {
  t.mock.method(Math, 'random', () => 0.95);
  const { sprite, played } = fixture();
  sprite.playOnce('点击');
  played.length = 0;
  sprite.handleEnded();
  assert.deepEqual(played, ['观望']);
  sprite.handleEnded();
  assert.deepEqual(played, ['观望', '挥手']);
});

test('睡着的角色不因 ended 进入普通随机动作', () => {
  const { sprite, played } = fixture();
  sprite.sleeping = true;
  sprite.handleEnded();
  assert.deepEqual(played, ['自身睡姿']);
});
