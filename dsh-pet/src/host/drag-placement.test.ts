import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import * as physics from '../shared/physics.ts';
import * as displays from '../shared/displays.ts';
import * as constants from '../shared/constants.ts';

function fixture(
  power = 1,
  scale = 1,
  areas = [{ x: 0, y: 0, width: 1800, height: 1000 }],
  view = { w: 1800, h: 1000 },
) {
  let now = 0;
  let sequence = 0;
  const frames = new Map<number, () => void>();
  const proto = runInNewContext(
    readFileSync(new URL('../../runtime/electron-helper/sprite.js', import.meta.url), 'utf8') +
      '\nPetSprite.prototype;',
    {
      S: { ...physics, ...displays, ...constants },
      VIEW: view,
      AREAS: areas,
      PANELS: areas,
      toLocal: (n: number) => n / scale,
      window: { __dshPetDebug: {} },
      console: { log() {} },
      performance: { now: () => now },
      setTimeout() {},
      requestAnimationFrame: (fn: () => void) => {
        frames.set(++sequence, fn);
        return sequence;
      },
      cancelAnimationFrame: (id: number) => frames.delete(id),
    },
  );
  const busy: boolean[] = [];
  const sprite = Object.assign(Object.create(proto), {
    pet: { id: 'operation-fixture' },
    size: 200,
    height: 112.5,
    halfW: 100,
    halfH: 56.25,
    sideAllow: 40,
    bottomPad: 20,
    pos: { x: 100, y: 200 },
    customPos: null,
    animations: { idle: [], drag: [] },
    physics: { ...physics.DEFAULT_PHYSICS, throwPower: power, gravity: 0 },
    hit: { classList: { add() {}, remove() {} }, setPointerCapture() {} },
    stage: { style: { transform: 'translateY(20px)' } },
    dragState: { active: false, dragging: false },
    dragFollowToken: 0,
    dragFollow: null,
    dragVel: { vx: 0, vy: 0 },
    throwToken: 0,
    throwRef: null,
    throwState: null,
    space: null,
    stopMove() {},
    setTip() {},
    syncInputBusy() {
      busy.push(sprite.dragState.active);
    },
    sendBounds(x: number, y: number) {
      sprite.pos = { x, y };
    },
    startSquash() {},
  });
  const event = (x: number, y: number, type: string) => ({
    button: 0,
    pointerId: 1,
    type,
    screenX: x * scale,
    screenY: y * scale,
  });
  return {
    sprite,
    busy,
    down(x = 150, y = 250) {
      sprite.onPointerDown(event(x, y, 'pointerdown'));
    },
    move(x: number, y: number, t: number) {
      now = t;
      sprite.onPointerMove(event(x, y, 'pointermove'));
    },
    up(x: number, y: number, t: number, type = 'pointerup') {
      now = t;
      sprite.onPointerUp(event(x, y, type));
    },
    frame() {
      now += 16;
      const item = [...frames][0];
      assert.ok(item);
      frames.delete(item[0]);
      item[1]();
    },
  };
}

for (const scale of [1, 1.5])
  test(`跨过起拖阈值时，身体舞台偏移保持不变（scale=${scale}）`, () => {
    const f = fixture(1, scale);
    const before = f.sprite.stage.style.transform;
    f.down();
    f.move(170, 270, 20);
    assert.equal(f.sprite.stage.style.transform, before, '不能因起拖取消脚底偏移而上跳');
    f.up(200, 300, 300);
    assert.equal(f.sprite.stage.style.transform, before, '松手也不再切换舞台偏移');
  });

for (const scale of [1, 1.5])
  test(`慢拖用最终松手坐标准确放置并保留抓取偏移（scale=${scale}）`, () => {
    const f = fixture(1, scale);
    f.down();
    f.move(170, 270, 20);
    f.move(190, 290, 120);
    f.up(200, 300, 130);
    assert.equal(f.sprite.throwRef, null);
    assert.deepEqual(f.sprite.pos, { x: 150, y: 250 });
    assert.equal(f.sprite.pos.y + f.sprite.bottomPad, 270, '身体与指针始终保留原来的30px抓取偏移');
    assert.equal(f.busy[f.busy.length - 1], false);
  });

test('连续两次慢拖不累积脚底偏移，身体保持最初抓取点', () => {
  const f = fixture();
  f.down();
  f.move(180, 280, 20);
  f.up(200, 300, 300);
  assert.deepEqual(f.sprite.pos, { x: 150, y: 250 });
  f.down(200, 300);
  f.move(230, 330, 400);
  f.up(250, 350, 700);
  assert.deepEqual(f.sprite.pos, { x: 200, y: 300 });
  assert.equal(f.sprite.pos.y + f.sprite.bottomPad - 350, -30);
});

test('高力度不把慢拖误判为快甩', () => {
  const f = fixture(4);
  f.down();
  f.move(170, 250, 20);
  f.move(230, 250, 120);
  f.up(240, 250, 130);
  assert.equal(f.sprite.throwRef, null);
  assert.equal(f.sprite.pos.x, 190);
});

test('低力度快甩保留真实飞行和边缘反弹', () => {
  const f = fixture(0.1);
  f.down();
  f.move(200, 250, 20);
  f.move(500, 250, 120);
  f.up(530, 250, 130);
  assert.notEqual(f.sprite.throwRef, null);
  let bounced = false;
  for (let i = 0; i < 500 && f.sprite.throwRef !== null; i++) {
    f.frame();
    if (f.sprite.throwState?.vx < 0) bounced = true;
  }
  assert.ok(bounced, '必须继续走真实逐屏物理反弹');
});

test('取消事件不使用虚假零坐标，回退最后捕获目标且释放busy', () => {
  const f = fixture();
  f.down();
  f.move(250, 350, 20);
  f.move(260, 360, 120);
  f.up(0, 0, 300, 'pointercancel');
  assert.equal(f.sprite.throwRef, null);
  assert.deepEqual(f.sprite.pos, { x: 210, y: 310 });
  assert.equal(f.busy[f.busy.length - 1], false);
});

for (const power of [0.25, 1, 3])
  test(`力度${power}不改变同一慢拖/快甩手势分类`, () => {
    const slow = fixture(power);
    slow.down();
    slow.move(170, 250, 20);
    slow.move(230, 250, 120);
    slow.up(240, 250, 130);
    assert.equal(slow.sprite.throwRef, null);
    const fast = fixture(power);
    fast.down();
    fast.move(200, 250, 20);
    fast.move(500, 250, 120);
    fast.up(530, 250, 130);
    assert.notEqual(fast.sprite.throwRef, null);
    fast.frame();
    assert.ok(fast.sprite.throwState.vx > 0);
  });

test('无松手事件使用捕获目标，点击/重复取消不会改位置', () => {
  const f = fixture();
  f.down();
  f.move(250, 350, 20);
  f.sprite.onPointerUp();
  assert.deepEqual(f.sprite.pos, { x: 200, y: 300 });
  assert.equal(f.sprite.throwRef, null);
  f.sprite.onPointerUp();
  assert.deepEqual(f.sprite.pos, { x: 200, y: 300 });
  f.down();
  f.up(160, 260, 200);
  assert.deepEqual(f.sprite.pos, { x: 200, y: 300 });
});

test('超大宠物在小工作区的反向边界区间居中兜底', () => {
  const f = fixture(1, 1, [{ x: 0, y: 0, width: 120, height: 60 }]);
  f.down();
  f.move(250, 350, 20);
  f.up(250, 350, 300);
  assert.equal(f.sprite.pos.x + f.sprite.halfW, 60);
  assert.equal(f.sprite.pos.y + f.sprite.halfH, 30);
});

test('无可用屏区域时，VIEW外松手仍回退到可见视口', () => {
  const f = fixture(1, 1, []);
  f.down();
  f.move(3500, 3500, 20);
  f.up(3500, 3500, 300);
  assert.equal(f.sprite.throwRef, null);
  const body = physics.bodyPixelBox({ ...f.sprite.pos, size: f.sprite.size, bottomPad: f.sprite.bottomPad });
  assert.ok(body.left >= 0 && body.right <= 1800);
  assert.ok(body.top >= 0 && body.bottom <= 1000);
});

for (const view of [
  { w: 0, h: 1000 },
  { w: 1800, h: Number.NaN },
])
  test(`无可用区域且VIEW无效时保留位置（${view.w},${view.h}）`, () => {
    const f = fixture(1, 1, [], view);
    f.down();
    f.move(3500, 3500, 20);
    f.up(3500, 3500, 300);
    assert.deepEqual(f.sprite.pos, { x: 100, y: 200 });
    assert.equal(f.sprite.customPos, null);
    assert.equal(f.busy[f.busy.length - 1], false);
  });

test('无可用区域时快甩降级为VIEW内安全放置', () => {
  const f = fixture(1, 1, []);
  f.down();
  f.move(200, 250, 20);
  f.move(500, 250, 120);
  f.up(530, 250, 130);
  assert.equal(f.sprite.throwRef, null);
  assert.deepEqual(f.sprite.pos, { x: 480, y: 200 });
  assert.equal(f.busy[f.busy.length - 1], false);
});

for (const view of [
  { w: 0, h: 1000 },
  { w: 1800, h: Number.NaN },
])
  for (const areas of [[], [{ x: 0, y: 0, width: 1800, height: 1000 }]])
    test(`VIEW无效时任何快甩保留原位置（${view.w},${view.h},areas=${areas.length}）`, () => {
      const f = fixture(1, 1, areas, view);
      f.down();
      f.move(200, 250, 20);
      f.move(500, 250, 120);
      f.up(530, 250, 130);
      assert.equal(f.sprite.throwRef, null);
      assert.deepEqual(f.sprite.pos, { x: 100, y: 200 });
      assert.equal(f.sprite.customPos, null);
      assert.equal(f.busy[f.busy.length - 1], false);
    });

test('空洞/边缘落点夹到真实工作区而非外接矩形', () => {
  const areas = [
    { x: 0, y: 0, width: 800, height: 600 },
    { x: 900, y: -200, width: 900, height: 900 },
  ];
  const f = fixture(1, 1, areas);
  f.down();
  f.move(850, -100, 20);
  f.up(850, -100, 300);
  assert.equal(f.sprite.throwRef, null);
  const center = { x: f.sprite.pos.x + 100, y: f.sprite.pos.y + 56.25 };
  assert.ok(displays.rectAtPoint(areas, center.x, center.y));
  assert.equal(f.busy[f.busy.length - 1], false);
});
