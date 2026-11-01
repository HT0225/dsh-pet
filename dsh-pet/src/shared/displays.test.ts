/**
 * 多显示器几何单元测试 —— 用**实测的不规则布局**钉住边界行为。
 *
 * 布局：右倒 T 型双屏（副屏竖置在右，上下都超出主屏），两屏 DIP 空间严丝合缝（缝隙 0）：
 *   主屏 DELL P2721Q  workArea 0,0 2560×1392      scaleFactor 1.5
 *   副屏 DELL P2721Q  workArea 2560,-532 1235×2147 scaleFactor 1.75  rotation 90
 * 关键性质：外接矩形 0,-532 3795×2147 里有 23.7% 的面积不属于任何显示器——
 * 主屏正上方 y∈[-532,0) 与正下方 y∈[1392,1615) 两块空洞。旧实现以外接矩形为边界，
 * 宠物会走进/飞进这两块区域并停在那里，用户完全看不到它。
 *
 * 坐标系：本文件直接用屏幕坐标（含负 y），验证这些函数不假定原点在 0。
 *
 * 跑法：node --experimental-strip-types --test src/shared/displays.test.ts
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import {
  boundingRect,
  clampPointToRegion,
  clampReachableBox,
  indexAtPoint,
  nearestIndex,
  rebaseCenter,
  rectAtPoint,
  regionHoleRatio,
  translateRects,
} from './displays.ts';
import { anchorPixel, planMove } from './motion.ts';
import { DEFAULT_PHYSICS, throwBounds, throwStep, throwStepRegion, throwSpace, screenOfBox } from './physics.ts';
import { HIT_BOX } from './constants.ts';
import type { PhysicsParams, Rect } from './types.ts';

const MAIN: Rect = { x: 0, y: 0, width: 2560, height: 1392 };
const SIDE: Rect = { x: 2560, y: -532, width: 1235, height: 2147 };
const AREAS = [MAIN, SIDE];

/** 实测宠物几何：size 462 的基准宠物 */
const SIZE = 462;
const PET_H = (SIZE * 9) / 16; // 259.875
const SIDE_ALLOW = (HIT_BOX.x0 / 640) * SIZE; // 144.375

const SPACE = throwSpace({ areas: AREAS, size: SIZE, sideAllow: SIDE_ALLOW });

/** 抛掷步进跑到静止（或到步数上限），返回终态。dt 固定 1/60。space 默认用双屏布局，可覆盖。
 *  lockScreen ≥ 0 = 锁定该屏（配置根字段 confineToScreen 开启时桌面端的行为）。 */
function settle(
  start: { x: number; y: number; vx: number; vy: number },
  physics: PhysicsParams = DEFAULT_PHYSICS,
  maxSteps = 4000,
  space: ReturnType<typeof throwSpace> = SPACE,
  lockScreen = -1,
): { x: number; y: number; vx: number; vy: number; screen: number; steps: number } {
  let s = { ...start };
  let screen = screenOfBox(space, start.x, start.y);
  for (let i = 0; i < maxSteps; i++) {
    const r = throwStepRegion(s, 1 / 60, space, physics, lockScreen);
    s = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
    screen = r.screen;
    if (r.atRest) return { ...s, screen, steps: i + 1 };
  }
  return { ...s, screen, steps: maxSteps };
}

/** 身体（包围盒内缩 sideAllow）是否被某块屏完整盖住 = 用户看得见 */
function bodyVisible(x: number, y: number): boolean {
  const cy = y + PET_H / 2;
  return rectAtPoint(AREAS, x + SIDE_ALLOW, cy) !== null && rectAtPoint(AREAS, x + SIZE - SIDE_ALLOW - 1, cy) !== null;
}

describe('displays —— 并集几何', () => {
  test('外接矩形与实测一致，且含 23.7% 空洞', () => {
    assert.deepEqual(boundingRect(AREAS), { x: 0, y: -532, width: 3795, height: 2147 });
    const ratio = regionHoleRatio(AREAS);
    assert.ok(Math.abs(ratio - 0.237) < 0.001, `hole ratio ${ratio}`);
  });

  test('主屏上方/下方的空洞不属于任何显示器', () => {
    assert.equal(rectAtPoint(AREAS, 1000, -100), null); // 主屏正上方
    assert.equal(rectAtPoint(AREAS, 1000, 1500), null); // 主屏正下方
    assert.equal(rectAtPoint(AREAS, 3000, -100), SIDE); // 同高度但在副屏 x 范围内：有屏
    assert.equal(rectAtPoint(AREAS, 1000, 700), MAIN);
  });

  test('缝隙为 0：主屏右缘的下一像素就是副屏', () => {
    assert.equal(indexAtPoint(AREAS, 2559, 700), 0);
    assert.equal(indexAtPoint(AREAS, 2560, 700), 1);
  });

  test('空洞里的点被拉回最近的屏', () => {
    assert.equal(nearestIndex(AREAS, 1000, -100), 0);
    const p = clampPointToRegion(AREAS, 1000, -100);
    assert.ok(rectAtPoint(AREAS, p.x, p.y), '夹取结果必须落在某块屏上');
    assert.deepEqual(p, { x: 1000, y: 0 });
    // 已在并集内的点原样返回
    assert.deepEqual(clampPointToRegion(AREAS, 3000, -400), { x: 3000, y: -400 });
  });

  test('translateRects 把屏幕坐标搬到视口相对坐标', () => {
    const hull = boundingRect(AREAS);
    const local = translateRects(AREAS, -hull.x, -hull.y);
    assert.deepEqual(local[0], { x: 0, y: 532, width: 2560, height: 1392 });
    assert.deepEqual(local[1], { x: 2560, y: 0, width: 1235, height: 2147 });
  });
});

describe('throwStepRegion —— 空洞是墙，屏缝不是', () => {
  test('单块屏时与 throwStep 逐位一致', () => {
    const only = [{ x: 0, y: 0, width: 1920, height: 1080 }];
    const space = throwSpace({ areas: only, size: SIZE, sideAllow: SIDE_ALLOW });
    const bounds = throwBounds({ W: 1920, H: 1080, size: SIZE, sideAllow: SIDE_ALLOW });
    let a = { x: 300, y: 200, vx: 1700, vy: -900 };
    let b = { ...a };
    for (let i = 0; i < 600; i++) {
      const ra = throwStep(a, 1 / 60, bounds, DEFAULT_PHYSICS);
      const rb = throwStepRegion(b, 1 / 60, space, DEFAULT_PHYSICS);
      assert.equal(rb.x, ra.x, `step ${i} x`);
      assert.equal(rb.y, ra.y, `step ${i} y`);
      assert.equal(rb.vx, ra.vx, `step ${i} vx`);
      assert.equal(rb.vy, ra.vy, `step ${i} vy`);
      assert.equal(rb.bounced, ra.bounced, `step ${i} bounced`);
      assert.equal(rb.atRest, ra.atRest, `step ${i} atRest`);
      a = { x: ra.x, y: ra.y, vx: ra.vx, vy: ra.vy };
      b = { x: rb.x, y: rb.y, vx: rb.vx, vy: rb.vy };
    }
  });

  test('主屏内向上甩：撞主屏天花板反弹，不飞进上方空洞', () => {
    let cur = { x: 1000, y: 200, vx: 0, vy: -2500 };
    let minY = Infinity;
    for (let i = 0; i < 240; i++) {
      const r = throwStepRegion(cur, 1 / 60, SPACE, DEFAULT_PHYSICS);
      cur = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
      minY = Math.min(minY, r.y);
      assert.equal(r.screen, 0, `step ${i} 不该离开主屏`);
    }
    assert.ok(minY >= MAIN.y, `顶到 ${minY}，不得越过主屏工作区上缘 ${MAIN.y}`);
  });

  test('主屏内向右甩（高度在副屏范围内）：跨过屏缝进副屏，不被挡住', () => {
    let cur = { x: 1800, y: 600, vx: 4200, vy: -900 };
    let reachedSide = false;
    for (let i = 0; i < 600 && !reachedSide; i++) {
      const r = throwStepRegion(cur, 1 / 60, SPACE, DEFAULT_PHYSICS);
      cur = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
      if (r.screen === 1) reachedSide = true;
    }
    assert.ok(reachedSide, '宠物应当能飞进副屏（屏缝不是墙）');
    // 之后随便怎么弹，最终落点仍须可见
    const end = settle({ x: 1800, y: 600, vx: 4200, vy: -900 });
    assert.ok(bodyVisible(end.x, end.y), `落点 ${end.x},${end.y} 必须可见`);
  });

  test('骑缝时不在两屏 AABB 的重叠盲区里逐帧对跳', () => {
    // x ∈ (主屏 maxX, 副屏 minX) 这段宽 2×sideAllow 的区间，两块屏的 AABB 都不接受它。
    // 越界即切屏的写法会在这里来回横跳；无状态判定必须让宠物匀速穿过去。
    const lo = SPACE.bounds[0].maxX;
    const hi = SPACE.bounds[1].minX;
    assert.ok(hi > lo, `盲区应存在：主屏 maxX=${lo} < 副屏 minX=${hi}`);
    let cur = { x: lo - 20, y: 600, vx: 600, vy: 0 };
    const noGravity: PhysicsParams = { ...DEFAULT_PHYSICS, gravity: 0 };
    for (let i = 0; i < 40; i++) {
      const r = throwStepRegion(cur, 1 / 60, SPACE, noGravity);
      assert.equal(r.bounced, false, `step ${i}（x=${r.x | 0}）不该在屏缝处反弹`);
      assert.equal(r.vx, 600, `step ${i} 速度不该被改动`);
      cur = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
    }
    assert.ok(cur.x > hi, `40 帧后应已穿过盲区，实际 x=${cur.x}`);
  });

  test('副屏「超出主屏的上半段」向左甩：撞空洞的墙弹回，不飞进虚空', () => {
    // y=-400 时身体中心 ≈ -270，主屏 y 范围 [0,1392) 不含它 ⇒ 左侧无屏 ⇒ 反弹
    let cur = { x: 2700, y: -400, vx: -2600, vy: 0 };
    const noGravity: PhysicsParams = { ...DEFAULT_PHYSICS, gravity: 0 };
    let minX = Infinity;
    for (let i = 0; i < 60; i++) {
      const r = throwStepRegion(cur, 1 / 60, SPACE, noGravity);
      cur = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
      minX = Math.min(minX, r.x);
      assert.ok(bodyVisible(r.x, r.y), `step ${i}：${r.x | 0},${r.y | 0} 飞进了虚空`);
    }
    assert.ok(minX >= SPACE.bounds[1].minX, `最左到 ${minX}，不得越过副屏左边界 ${SPACE.bounds[1].minX}`);
  });

  test('任意方向乱甩 200 次，落点恒可见（旧实现会落进空洞）', () => {
    let rng = 20260910;
    const rand = (): number => (rng = (rng * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
    for (let i = 0; i < 200; i++) {
      const fromSide = rand() < 0.5;
      const a = fromSide ? SIDE : MAIN;
      const x = a.x + rand() * (a.width - SIZE);
      const y = a.y + rand() * (a.height - PET_H);
      const end = settle({ x, y, vx: (rand() - 0.5) * 7000, vy: (rand() - 0.5) * 7000 });
      assert.ok(
        bodyVisible(end.x, end.y),
        `第 ${i} 次：起点 ${x | 0},${y | 0} → 落点 ${end.x | 0},${end.y | 0} 不可见`,
      );
    }
  });

  test('ceilingBounce=false 时顶部仍可飞出，但只在有屏的一侧', () => {
    const noCeil: PhysicsParams = { ...DEFAULT_PHYSICS, ceilingBounce: false };
    const end = settle({ x: 1000, y: 100, vx: 0, vy: -3000 }, noCeil);
    assert.ok(bodyVisible(end.x, end.y), `落点 ${end.x},${end.y} 必须回到可见区`);
  });
});

describe('throwStepRegion —— 任务栏条带不是墙，空洞仍是墙（面板探测）', () => {
  // 上下叠放双屏，任务栏在上屏底边（高 48）：上屏 workArea 底 1392 ≠ 下屏顶 1440，
  // 两块工作区之间隔一条 48px 条带——它属于上屏**面板**、不属于任何工作区。
  const A = { x: 0, y: 0, width: 2560, height: 1392 };
  const B = { x: 0, y: 1440, width: 2560, height: 1392 };
  const AREAS_TB = [A, B];
  const PANELS_TB = [
    { x: 0, y: 0, width: 2560, height: 1440 },
    { x: 0, y: 1440, width: 2560, height: 1440 },
  ];
  const SPACE_TB = throwSpace({ areas: AREAS_TB, panels: PANELS_TB, size: SIZE, sideAllow: SIDE_ALLOW });

  test('向下甩能穿过任务栏条带落到下屏', () => {
    let cur = { x: 1000, y: 800, vx: 0, vy: 1300 };
    let reachedBottom = false;
    for (let i = 0; i < 900 && !reachedBottom; i++) {
      const r = throwStepRegion(cur, 1 / 60, SPACE_TB, DEFAULT_PHYSICS);
      cur = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
      if (r.screen === 1) reachedBottom = true;
    }
    assert.ok(reachedBottom, '应当穿过任务栏条带落到下屏');
    const end = settle({ x: 1000, y: 800, vx: 0, vy: 1300 }, DEFAULT_PHYSICS, 2400, SPACE_TB);
    assert.equal(end.screen, 1, '最终应歇在下屏');
    assert.ok(end.y <= B.y + B.height - PET_H + 0.001 && end.y >= B.y, `落点 ${end.y} 应在下屏内（贴下屏工作区底）`);
  });

  test('向上甩能穿过任务栏条带飞进上屏', () => {
    let cur = { x: 1000, y: 2100, vx: 0, vy: -2300 };
    let reachedTop = false;
    for (let i = 0; i < 900 && !reachedTop; i++) {
      const r = throwStepRegion(cur, 1 / 60, SPACE_TB, DEFAULT_PHYSICS);
      cur = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
      if (r.screen === 0) reachedTop = true;
    }
    assert.ok(reachedTop, '应当穿过任务栏条带飞进上屏');
  });

  test('同一布局但不传 panels（退化）：任务栏条带仍是墙（旧行为）', () => {
    const spaceNoPanels = throwSpace({ areas: AREAS_TB, size: SIZE, sideAllow: SIDE_ALLOW });
    let cur = { x: 1000, y: 800, vx: 0, vy: 1300 };
    let reachedBottom = false;
    for (let i = 0; i < 400 && !reachedBottom; i++) {
      const r = throwStepRegion(cur, 1 / 60, spaceNoPanels, DEFAULT_PHYSICS);
      cur = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
      if (r.screen === 1) reachedBottom = true;
    }
    assert.equal(reachedBottom, false, '无 panels 时任务栏条带应按墙处理（旧行为）');
    assert.ok(cur.y <= A.y + A.height - PET_H + 1, `应停在任务栏上方，实际 ${cur.y}`);
  });

  test('单屏 + 底部任务栏：面板探测不造成无限下坠，仍在工作区底反弹', () => {
    const onlyPanel = [{ x: 0, y: 0, width: 2560, height: 1440 }];
    const onlyArea = [{ x: 0, y: 0, width: 2560, height: 1392 }];
    const sp = throwSpace({ areas: onlyArea, panels: onlyPanel, size: SIZE, sideAllow: SIDE_ALLOW });
    const end = settle({ x: 1000, y: 500, vx: 0, vy: 900 }, DEFAULT_PHYSICS, 2400, sp);
    assert.equal(end.screen, 0);
    assert.ok(end.y <= onlyArea[0].height - PET_H + 1, `应停在任务栏上方（工作区底），实际 y=${end.y}`);
  });

  test('T 形布局（有 panels 但仍与工作区同形）：空洞仍然是墙', () => {
    // 主屏（无任务栏）面板 == 工作区：探测结果与旧行为一致，空洞处照判无屏
    const sp = throwSpace({ areas: AREAS, panels: AREAS, size: SIZE, sideAllow: SIDE_ALLOW });
    let cur = { x: 2700, y: -400, vx: -2600, vy: 0 };
    const noGravity: PhysicsParams = { ...DEFAULT_PHYSICS, gravity: 0 };
    let minX = Infinity;
    for (let i = 0; i < 60; i++) {
      const r = throwStepRegion(cur, 1 / 60, sp, noGravity);
      cur = { x: r.x, y: r.y, vx: r.vx, vy: r.vy };
      minX = Math.min(minX, r.x);
    }
    assert.ok(minX >= sp.bounds[1].minX, `空洞侧必须仍是墙，最左 ${minX}`);
  });
});

describe('anchorPixel / planMove —— 角落与漫游不进空洞', () => {
  test('角落按外接矩形算会掉进空洞（旧行为），按主屏算则落在主屏内', () => {
    const hull = boundingRect(AREAS);
    const common = { corner: 'top-left' as const, marginX: 24, marginY: 24, size: SIZE, W: hull.width, H: hull.height };
    // 旧行为：以外接矩形为准（视口坐标 0,0 开始）——换算回屏幕坐标就是 y = -532 + 24
    const old = anchorPixel(common);
    assert.deepEqual(old, { x: 24, y: 24 });
    assert.equal(rectAtPoint(AREAS, old.x + hull.x + SIDE_ALLOW, old.y + hull.y + PET_H / 2), null, '旧角落在空洞里');
    // 新行为：传主屏工作区
    const fixed = anchorPixel({ ...common, area: MAIN });
    assert.deepEqual(fixed, { x: 24, y: 24 });
    assert.ok(bodyVisible(fixed.x, fixed.y), '新角落必须可见');
  });

  test('四个角落传主屏后都落在主屏内', () => {
    for (const corner of ['top-left', 'top-right', 'bottom-left', 'bottom-right'] as const) {
      const p = anchorPixel({ corner, marginX: 24, marginY: 24, size: SIZE, W: 0, H: 0, area: MAIN });
      assert.ok(bodyVisible(p.x, p.y), `${corner} → ${p.x},${p.y} 不可见`);
    }
  });

  test('漫游落点落在空洞里时返回 null', () => {
    const common = {
      cy: -300, // 主屏上方的高度：只有副屏在这条线上有像素
      W: 3795,
      H: 2147,
      minDist: 600,
      maxDist: 600,
      margin: 24,
      halfW: SIZE / 2,
      sideAllow: SIDE_ALLOW,
      areas: AREAS,
    };
    // 从副屏往左走 600：会走出副屏左缘进入空洞 ⇒ 不可达
    assert.equal(planMove({ ...common, cx: 2900, dir: -1 }), null);
    // 往右走 600 仍在副屏内 ⇒ 可达
    assert.ok(planMove({ ...common, cx: 2900, dir: 1 }));
  });

  test('同高度跨屏漫游允许（屏缝两侧都有屏，可以骑缝走过去）', () => {
    const plan = planMove({
      cx: 2300,
      cy: 700, // 主屏与副屏都覆盖这条线
      W: 3795,
      H: 2147,
      dir: 1,
      minDist: 500,
      maxDist: 500,
      margin: 24,
      halfW: SIZE / 2,
      sideAllow: SIDE_ALLOW,
      areas: AREAS,
    });
    assert.ok(plan, '跨屏漫游不该被屏缝挡住');
    assert.ok(Math.abs(plan.targetRatio * 3795 - 2800) < 1);
  });

  test('不传 areas 时退化为旧的单矩形判定', () => {
    const base = {
      cx: 500,
      cy: 500,
      W: 1920,
      H: 1080,
      minDist: 300,
      maxDist: 300,
      margin: 24,
      halfW: SIZE / 2,
      sideAllow: SIDE_ALLOW,
    };
    assert.ok(planMove({ ...base, dir: 1 }));
    assert.equal(planMove({ ...base, cx: 100, dir: -1 }), null);
  });
});

describe('planMove —— Y 方向偏移（自由散步 XY 随机走）', () => {
  const base = {
    cx: 960,
    cy: 540,
    W: 1920,
    H: 1080,
    dir: 1 as const,
    minDist: 300,
    maxDist: 300,
    margin: 24,
    halfW: SIZE / 2,
    halfH: (SIZE * 9) / 16 / 2,
    sideAllow: SIDE_ALLOW,
  };

  test('给了 yDist 且有空间 → targetYRatio ≠ startYRatio（Y 确实会动）', () => {
    const plan = planMove({ ...base, yDist: { min: 100, max: 200 } });
    assert.ok(plan, 'Y 偏移应可达');
    assert.notEqual(plan!.targetYRatio, plan!.startYRatio, 'Y 应有偏移');
    // 终点 Y 在视口内（不越界）
    const targetY = plan!.targetYRatio * base.H;
    assert.ok(targetY >= 0 && targetY <= base.H, `targetY=${targetY} 应在 [0,${base.H}]`);
  });

  test('不传 yDist → targetYRatio = startYRatio（纯水平，旧行为不变）', () => {
    const plan = planMove({ ...base });
    assert.ok(plan);
    assert.equal(plan!.targetYRatio, plan!.startYRatio, '没给 yDist 就不该动 Y');
  });

  test('底部没空间往下 → Y 偏移失败自动退回纯水平（targetY = start，不越界）', () => {
    // cy 靠近底部：dy 随机方向向下时会越界，planMove 应退回纯水平
    const atBottom = { ...base, cy: 1080 - 100 }; // 距底 100px
    // 多跑几遍，只要有一个 Y 向下的情况被夹住就行
    let sawFallback = false;
    for (let i = 0; i < 30; i++) {
      const plan = planMove({ ...atBottom, yDist: { min: 200, max: 400 } });
      assert.ok(plan, '即使 Y 失败也必须有水平计划');
      const tY = plan!.targetYRatio * base.H;
      assert.ok(tY <= base.H - 1, `targetY=${tY} 不该越出底部`);
      if (Math.abs(tY - atBottom.cy) < 0.5) sawFallback = true;
    }
    assert.ok(sawFallback, '底部位置至少应出现一次"Y 失败→纯水平"的退回');
  });

  test('顶部没空间往上 → 同样退回纯水平', () => {
    const atTop = { ...base, cy: 100 };
    let sawFallback = false;
    for (let i = 0; i < 30; i++) {
      const plan = planMove({ ...atTop, yDist: { min: 200, max: 400 } });
      assert.ok(plan, 'Y 失败也必须有水平计划');
      const tY = plan!.targetYRatio * base.H;
      assert.ok(tY >= -1, `targetY=${tY} 不该越出顶部`);
      if (Math.abs(tY - atTop.cy) < 0.5) sawFallback = true;
    }
    assert.ok(sawFallback, '顶部位置至少应出现一次退回纯水平');
  });

  test('给了 yDist 但没给 halfH → 跳过 Y 尝试（安全降级，纯水平）', () => {
    // 显式删掉 halfH（不用解构忽略变量，避免 lint 的 no-unused-vars）
    const noHalfH = { ...base };
    delete (noHalfH as { halfH?: number }).halfH;
    const plan = planMove({ ...noHalfH, yDist: { min: 100, max: 200 } });
    assert.ok(plan);
    assert.equal(plan!.targetYRatio, plan!.startYRatio, '缺 halfH 时不该动 Y');
  });
});

describe('planMove —— 负距离走位（上游 86181ce 回归）', () => {
  // minDist/maxDist 配成负数时，planMove 已按负距离算出目标方向；驱动端若用
  // `dir × |distance|` 重置方向，规划往左、驱动往右，走完再按落点写回 —— 表现为走完
  // 瞬移到另一侧。修复后驱动端一律按 (targetRatio - startRatio) 插值，符号不丢。
  // 这里钉住 planMove 侧的契约：负距离必须让 targetRatio 落在 dir 的反侧。
  const base = {
    cx: 960,
    cy: 540,
    W: 1920,
    H: 1080,
    margin: 24,
    halfW: SIZE / 2,
    halfH: (SIZE * 9) / 16 / 2,
    sideAllow: SIDE_ALLOW,
  };

  test('dir=1 且距离为负 → 实际往左走（targetRatio < startRatio）', () => {
    const plan = planMove({ ...base, dir: 1, minDist: -300, maxDist: -300 });
    assert.ok(plan, '负距离计划应可达');
    assert.ok(
      plan!.targetRatio < plan!.startRatio,
      `负距离必须反向：target=${plan!.targetRatio} 应小于 start=${plan!.startRatio}`,
    );
    // 位移量 = 300 / W（绝对值不受符号影响）
    assert.ok(Math.abs(plan!.totalRatio - 300 / base.W) < 1e-9, 'totalRatio 仍是位移量绝对值');
  });

  test('dir=-1 且距离为负 → 实际往右走（targetRatio > startRatio）', () => {
    const plan = planMove({ ...base, dir: -1, minDist: -300, maxDist: -300 });
    assert.ok(plan);
    assert.ok(
      plan!.targetRatio > plan!.startRatio,
      `负距离必须反向：target=${plan!.targetRatio} 应大于 start=${plan!.startRatio}`,
    );
  });

  test('驱动端插值公式：按 targetRatio 端点插值，符号与规划一致', () => {
    // 复刻两端 startMoveDrive 的修复后公式：start + (target - start) × p
    const plan = planMove({ ...base, dir: 1, minDist: -300, maxDist: -300 })!;
    const at = (p: number) => plan.startRatio + (plan.targetRatio - plan.startRatio) * p;
    assert.equal(at(0), plan.startRatio, 'p=0 停在起点');
    assert.equal(at(1), plan.targetRatio, 'p=1 正好到达规划落点');
    // 中途始终朝规划方向单调推进（不会先右后左）
    assert.ok(at(0.5) < at(0), '负距离时中途应继续往左');
    assert.ok(at(0.5) > at(1), '且尚未越过终点');
  });
});

describe('clampReachableBox —— 拖出视口松手后宠物不再失联（上游 a11a9df）', () => {
  // 视口 1920×1080，宠物 462×259.875。夹取只发生在"提交位置"这一刻：
  // 保证命中区与视口在两轴上各至少留 MIN 像素，否则宠物整只会被存到屏外、右键够不到。
  const VIEW: Rect = { x: 0, y: 0, width: 1920, height: 1080 };
  const MIN = 24;
  const box = (x: number, y: number): Rect => ({ x, y, width: SIZE, height: PET_H });

  /** 命中区与视口的交集在两轴上至少 MIN（越界时） */
  const assertReachable = (r: Rect, label: string) => {
    const ix = Math.min(r.x + r.width, VIEW.width) - Math.max(r.x, 0);
    const iy = Math.min(r.y + r.height, VIEW.height) - Math.max(r.y, 0);
    assert.ok(ix >= MIN - 1e-9, `${label}: x 轴交集 ${ix} 应 ≥ ${MIN}`);
    assert.ok(iy >= MIN - 1e-9, `${label}: y 轴交集 ${iy} 应 ≥ ${MIN}`);
  };

  test('未越界 → 原样返回同一个对象引用（调用方可据此跳过写 DOM）', () => {
    const b = box(200, 200);
    const r = clampReachableBox(b, VIEW);
    assert.equal(r, b, '未越界必须返回原对象，避免无谓的 style 写入');
  });

  test('拖到左上角外 → 两轴都夹回，仍留 MIN 可见', () => {
    const r = clampReachableBox(box(-500, -500), VIEW);
    assert.equal(r.x, -SIZE + MIN, `左缘应夹到 ${-SIZE + MIN}`);
    assert.equal(r.y, -PET_H + MIN, `上缘应夹到 ${-PET_H + MIN}`);
    assertReachable(r, '左上');
  });

  test('拖到右下角外 → 两轴都夹回，仍留 MIN 可见', () => {
    const r = clampReachableBox(box(9999, 9999), VIEW);
    assert.equal(r.x, VIEW.width - MIN, `左缘应夹到 ${VIEW.width - MIN}`);
    assert.equal(r.y, VIEW.height - MIN, `上缘应夹到 ${VIEW.height - MIN}`);
    assertReachable(r, '右下');
  });

  test('只越一侧 → 另一侧保持原值（不做多余移动）', () => {
    const r = clampReachableBox(box(-300, 400), VIEW);
    assert.equal(r.y, 400, '没越界的 y 必须原样保留');
    assertReachable(r, '只越左');
  });

  test('四边各夹一次：上/下/左/右都不会把整只推出去', () => {
    for (const [b, label] of [
      [box(800, -1000), '上'],
      [box(800, 5000), '下'],
      [box(-1000, 400), '左'],
      [box(5000, 400), '右'],
    ] as const) {
      assertReachable(clampReachableBox(b, VIEW), label);
    }
  });

  test('宽高保持不缩放（只平移，不改宠物尺寸）', () => {
    const r = clampReachableBox(box(-500, -500), VIEW);
    assert.equal(r.width, SIZE, '宽度不得改变');
    assert.equal(r.height, PET_H, '高度不得改变');
  });

  test('极窄视口 → 不出 NaN，且盒子完整覆盖视口', () => {
    const tiny: Rect = { x: 0, y: 0, width: 10, height: 10 };
    const r = clampReachableBox(box(500, 500), tiny, MIN);
    assert.ok(Number.isFinite(r.x) && Number.isFinite(r.y), '不得产生 NaN');
    // 盒子比视口大得多：夹取后应完整盖住这块小视口（交集 = 视口本身）
    assert.ok(r.x <= 0 && r.x + r.width >= 10, `x 应覆盖视口：left=${r.x}`);
    assert.ok(r.y <= 0 && r.y + r.height >= 10, `y 应覆盖视口：top=${r.y}`);
  });

  test('区间真正反向（盒子本身比视口还小）→ 居中摆放，不出 NaN', () => {
    // 视口 10px、盒子 2px、minVisible 24 → 两轴各留 24 不可能，必须退化为居中
    const tinyView: Rect = { x: 0, y: 0, width: 10, height: 10 };
    const smallBox: Rect = { x: 900, y: 900, width: 2, height: 2 };
    const r = clampReachableBox(smallBox, tinyView, MIN);
    assert.ok(Number.isFinite(r.x) && Number.isFinite(r.y), '不得产生 NaN');
    assert.equal(r.x, (0 + 10 - 2) / 2, 'x 应居中');
    assert.equal(r.y, (0 + 10 - 2) / 2, 'y 应居中');
    assert.equal(r.width, 2, '尺寸不变');
  });

  test('自定义 minVisible 生效', () => {
    const r = clampReachableBox(box(-500, 400), VIEW, 100);
    assert.equal(r.x, -SIZE + 100, 'minVisible=100 时左缘应夹到 -362');
  });
});

describe('rebaseCenter —— 显示器拓扑变化后位置不漂移（上游 9fce72d / #193）', () => {
  // 场景：外接屏在主屏**左侧**（SIDE 在 x<0 一侧），合盖后只剩主屏。
  // 视口原点 = 所有屏的外接矩形左上角，合盖时从 (−2560, 0) 变成 (0, 0)。
  // 宠物在副屏上的世界坐标不应因为「视口原点变了」而移动。
  const MAIN_SCREEN: Rect = { x: 0, y: 0, width: 2560, height: 1392 };
  const LEFT_SCREEN: Rect = { x: -1920, y: 0, width: 1920, height: 1080 };

  // 双屏时视口原点 = 最左那块屏的左上角
  const VIEW_TWO = { x: -1920, y: 0 };
  // 合盖后只剩主屏，视口原点回到 (0,0)
  const VIEW_ONE = { x: 0, y: 0 };

  test('合盖：宠物在世界坐标中的位置不变（不因视口原点平移而漂移）', () => {
    // 宠物在副屏（世界坐标 x≈-1000），双屏视口下的相对坐标 = -1000 - (-1920) = 920
    const centerInTwo = { x: 920, y: 500 };
    const worldY = centerInTwo.y + VIEW_TWO.y; // = 500

    // 合盖后只剩主屏：世界坐标 -1000 不在任何屏上（主屏从 0 开始）→ 应夹到最近屏
    const after = rebaseCenter(centerInTwo, VIEW_TWO, VIEW_ONE, [MAIN_SCREEN]);
    // 换算进新视口后的世界坐标 = after.x + VIEW_ONE.x
    const worldAfter = after.x + VIEW_ONE.x;
    // 副屏没了：必须夹到主屏左缘附近（x=0），而不是留在 -1000 之外
    assert.ok(worldAfter >= MAIN_SCREEN.x - 1, `应夹回主屏可见区：worldX=${worldAfter}`);
    assert.ok(worldAfter <= MAIN_SCREEN.x + MAIN_SCREEN.width, `不得越过主屏右缘：worldX=${worldAfter}`);
    assert.equal(after.y + VIEW_ONE.y, worldY, 'Y 世界坐标应守恒（主屏与副屏同高）');
  });

  test('A→B→A 往返不漂移（同一世界坐标回到同一相对坐标）', () => {
    const centerInTwo = { x: 920, y: 500 };
    // 先去单屏（此时副屏没了，会被夹）
    const inOne = rebaseCenter(centerInTwo, VIEW_TWO, VIEW_ONE, [MAIN_SCREEN]);
    // 再回到双屏（副屏又接上）
    const back = rebaseCenter(inOne, VIEW_ONE, VIEW_TWO, [LEFT_SCREEN, MAIN_SCREEN]);
    // 第二次往返应与第一次的落点一致（不能越漂越远）
    const again = rebaseCenter(back, VIEW_TWO, VIEW_ONE, [MAIN_SCREEN]);
    assert.equal(again.x, inOne.x, 'x 不得在一次往返后继续漂移');
    assert.equal(again.y, inOne.y, 'y 不得在一次往返后继续漂移');
  });

  test('视口未变 → 幂等（同一坐标原样返回，不产生位移）', () => {
    const center = { x: 800, y: 400 };
    const areas = [MAIN_SCREEN, LEFT_SCREEN];
    const out = rebaseCenter(center, VIEW_TWO, VIEW_TWO, areas);
    assert.deepEqual(out, center, '视口未变时必须是恒等变换');
  });

  test('屏还在 → 世界坐标严格守恒（不做任何夹取）', () => {
    // 宠物在副屏内，合盖后又接上：世界坐标必须一模一样
    const centerInTwo = { x: 500, y: 400 }; // 世界 x = 500 - 1920 = -1420（在副屏内）
    const out = rebaseCenter(centerInTwo, VIEW_TWO, VIEW_TWO, [LEFT_SCREEN, MAIN_SCREEN]);
    assert.equal(out.x, centerInTwo.x, '屏还在时不得移动');
    assert.equal(out.y, centerInTwo.y, '屏还在时不得移动');
  });

  test('旧实现会误判的对照组：直接拿旧坐标夹取会产生位移，rebaseCenter 不会', () => {
    // 宠物在副屏正中（世界 x=-960），双屏视口下相对 x=960
    const centerInTwo = { x: 960, y: 500 };
    // 旧实现：直接把 960 当新视口（原点 0）坐标去夹 → 落到主屏 x=960，世界坐标完全变了
    const oldResult = clampPointToRegion([MAIN_SCREEN], centerInTwo.x, centerInTwo.y);
    // 新实现：世界坐标守恒 −960，副屏没了才夹到主屏左缘
    const newResult = rebaseCenter(centerInTwo, VIEW_TWO, VIEW_ONE, [MAIN_SCREEN]);
    assert.notEqual(oldResult.x, newResult.x, '新旧实现必须给出不同结果（证明修复真的生效）');
    // 新结果换算回世界坐标应贴主屏左缘（最接近原位置的合法点）
    assert.ok(newResult.x + VIEW_ONE.x <= MAIN_SCREEN.x + 1, '应夹到主屏左缘');
  });
});

describe('throwStepRegion —— confineToScreen：锁定屏后屏缝也当墙', () => {
  // 起点取「屏缘内 1px + 朝缝初速」：一步就会越界，最能看清放行 / 反弹的分叉
  const overMainEdge = { x: SPACE.bounds[0].maxX - 1, y: 300, vx: 900, vy: 0 };
  const overSideEdge = { x: SPACE.bounds[1].minX + 1, y: 300, vx: -900, vy: 0 };

  test('未锁定：缝外有屏 ⇒ 原样放行（现状不变）', () => {
    const right = throwStepRegion(overMainEdge, 1 / 60, SPACE, DEFAULT_PHYSICS);
    assert.ok(right.x > SPACE.bounds[0].maxX, `应越过主屏右缘：x=${right.x}`);
    assert.ok(right.vx > 0, `横向速度不得反向：vx=${right.vx}`);
    const left = throwStepRegion(overSideEdge, 1 / 60, SPACE, DEFAULT_PHYSICS);
    assert.ok(left.x < SPACE.bounds[1].minX, `应越过副屏左缘：x=${left.x}`);
    assert.ok(left.vx < 0, `横向速度不得反向：vx=${left.vx}`);
  });

  test('锁定主屏：同一初速被主屏右缘弹回，屏幕归属不变', () => {
    const r = throwStepRegion(overMainEdge, 1 / 60, SPACE, DEFAULT_PHYSICS, 0);
    assert.equal(r.x, SPACE.bounds[0].maxX);
    assert.ok(r.vx < 0, `横向速度应反向：vx=${r.vx}`);
    assert.equal(r.screen, 0);
    assert.equal(r.bounced, true);
  });

  test('锁定副屏：副屏左缘同样当墙（飞不回主屏）', () => {
    const r = throwStepRegion(overSideEdge, 1 / 60, SPACE, DEFAULT_PHYSICS, 1);
    assert.equal(r.x, SPACE.bounds[1].minX);
    assert.ok(r.vx > 0, `横向速度应反向：vx=${r.vx}`);
    assert.equal(r.screen, 1);
  });

  test('锁定索引越界（飞行途中拔掉显示器）→ 退回不锁定', () => {
    const r = throwStepRegion(overMainEdge, 1 / 60, SPACE, DEFAULT_PHYSICS, 2);
    assert.ok(r.x > SPACE.bounds[0].maxX, `越界索引不得当墙：x=${r.x}`);
    assert.ok(r.vx > 0);
  });

  test('单块屏：锁定与不锁定逐位一致（锁定对单屏无副作用）', () => {
    const only = [{ x: 0, y: 0, width: 1920, height: 1080 }];
    const space = throwSpace({ areas: only, size: SIZE, sideAllow: SIDE_ALLOW });
    let a = { x: 300, y: 200, vx: 1700, vy: -900 };
    let b = { ...a };
    for (let i = 0; i < 600; i++) {
      const ra = throwStepRegion(a, 1 / 60, space, DEFAULT_PHYSICS);
      const rb = throwStepRegion(b, 1 / 60, space, DEFAULT_PHYSICS, 0);
      assert.equal(rb.x, ra.x, `step ${i} x`);
      assert.equal(rb.y, ra.y, `step ${i} y`);
      assert.equal(rb.vx, ra.vx, `step ${i} vx`);
      assert.equal(rb.vy, ra.vy, `step ${i} vy`);
      a = { x: ra.x, y: ra.y, vx: ra.vx, vy: ra.vy };
      b = { x: rb.x, y: rb.y, vx: rb.vx, vy: rb.vy };
      if (ra.atRest) break;
    }
  });

  test('锁定主屏：全力向右甩，全程不越过屏缝且落点可见', () => {
    const end = settle({ x: 2000, y: 300, vx: 3000, vy: 0 }, DEFAULT_PHYSICS, 4000, SPACE, 0);
    assert.ok(end.x <= SPACE.bounds[0].maxX + 1e-6, `不得越过主屏右缘：x=${end.x}`);
    assert.equal(end.screen, 0);
    assert.ok(bodyVisible(end.x, end.y), `落点必须可见：${end.x},${end.y}`);
  });
});
