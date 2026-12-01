/**
 * buildToolItems —— 右键菜单的配置驱动组装（纯函数）。
 *
 * 为什么单独测：这是「设置页改菜单 → 菜单立刻变样」的唯一翻译层，
 * 顺序/显隐/label/形态分发/balance 门槛/动画树根标题/缺省回落全部压在这一个函数上；
 * sprite.js 是手写 JS 不进测试 glob，这里红了设置页再对也没用。
 */
import { strict as assert } from 'node:assert';
import { describe, test } from 'node:test';

import { buildMenuTree, buildToolItems, type MenuBranch, type MenuLeaf } from './menu.ts';
import { DEFAULT_MENU_ITEMS, type Animations, type MenuItemConfig } from './types.ts';

/** 最小合法 animations（buildMenuTree 需要 moves.actions 结构） */
const ANIM: Animations = {
  idle: ['待机A'],
  turn: [],
  drag: [],
  clicks: [],
  moves: { default: { minDist: 100, maxDist: 300, margin: 100, leadSec: 0.2, tailSec: 0.2 }, actions: [] },
  categories: [],
  events: {},
} as unknown as Animations;

const opts = (over: Partial<{ windowed: boolean; balanceEnabled: boolean }> = {}) => ({
  windowed: over.windowed ?? false,
  balanceEnabled: over.balanceEnabled ?? true,
  animations: ANIM,
});

/** 取组装结果的一级 label 列表（断言顺序用） */
const labels = (items: MenuItemConfig[] | undefined, o = opts()) => buildToolItems(items, o).map((n) => n.label);

describe('buildMenuTree —— 每只宠物的同名动画只展示一次', () => {
  test('所有池和档内候选统一去重，空壳分类隐藏，但独立动作和顺序保留', () => {
    const animations: Animations = {
      ...ANIM,
      idle: ['待机A', '待机A'],
      turn: ['待机A', '转头'],
      drag: ['待机A', '转头', '拖拽'],
      clicks: ['待机A', '开心', '开心'],
      moves: { ...ANIM.moves, actions: [{ name: '待机A' }, { name: '走路' }, { name: '走路' }] },
      categories: [
        { id: '小动作', weight: 70, actions: ['待机A', '开心', '玩球'] },
        { id: '仅重复兜底', weight: 10, actions: ['转头', '拖拽'] },
      ],
      events: { balance: ['待机A', ['开心', '余额回应', '余额回应']], whisper: ['余额回应', '碎碎念'] },
    };
    const before = JSON.stringify(animations);
    assert.deepEqual(buildMenuTree(animations), [
      {
        label: '动作',
        children: [
          { label: '待机', children: [{ label: '待机A', anim: '待机A' }] },
          { label: '转向', children: [{ label: '转头', anim: '转头' }] },
          { label: '拖拽', children: [{ label: '拖拽', anim: '拖拽' }] },
          { label: '点击回应', children: [{ label: '开心', anim: '开心' }] },
          { label: '移动', children: [{ label: '走路', anim: '走路' }] },
          { label: '小动作', children: [{ label: '玩球', anim: '玩球' }] },
          { label: '余额档位', children: [{ label: '余额回应', anim: '余额回应' }] },
          { label: '碎碎念', children: [{ label: '碎碎念', anim: '碎碎念' }] },
        ],
      },
    ]);
    assert.equal(JSON.stringify(animations), before, '不能为菜单去重而修改播放池或权重');
  });
});

describe('buildToolItems —— 菜单项配置驱动', () => {
  test('缺省/空数组 → 默认菜单（配置缺失绝不等于菜单消失）', () => {
    assert.deepEqual(
      labels(undefined),
      DEFAULT_MENU_ITEMS.filter((m) => m.id !== 'sleep').map((m) => m.label),
    );
    assert.deepEqual(
      labels([]),
      DEFAULT_MENU_ITEMS.filter((m) => m.id !== 'sleep').map((m) => m.label),
    );
  });

  test('数组顺序 = 菜单顺序（可把重载配置挪到最前）', () => {
    const items: MenuItemConfig[] = [
      { id: 'reload', label: '重启', visible: true },
      { id: 'chat', label: '聊天', visible: true },
    ];
    assert.deepEqual(labels(items), ['重启', '聊天']);
  });

  test('label 覆盖生效；visible=false 的项不出现在菜单里', () => {
    const items: MenuItemConfig[] = [
      { id: 'site', label: '我的设置', visible: true },
      { id: 'whisper', label: '说点什么', visible: false },
      { id: 'home', label: '回家', visible: true },
    ];
    assert.deepEqual(labels(items), ['我的设置', '回家']);
  });

  test('site 项按形态分发：浏览器= settings（桌宠设置页），桌面= open-site（打开网站）', () => {
    const items: MenuItemConfig[] = [{ id: 'site', label: '入口', visible: true }];
    const web = buildToolItems(items, opts({ windowed: false }));
    assert.equal((web[0] as { action?: string }).action, 'settings');
    const desktop = buildToolItems(items, opts({ windowed: true }));
    assert.equal((desktop[0] as { action?: string }).action, 'open-site');
  });

  test('balance 项还要该宠物开了余额；关了就不给入口', () => {
    const items: MenuItemConfig[] = [
      { id: 'balance', label: '余额', visible: true },
      { id: 'home', label: '回家', visible: true },
    ];
    assert.deepEqual(labels(items, opts({ balanceEnabled: true })), ['余额', '回家']);
    assert.deepEqual(labels(items, opts({ balanceEnabled: false })), ['回家']);
  });

  test('animations 项 = 整棵动画树，label 覆盖其根标题（「动作」→自定义）', () => {
    const items: MenuItemConfig[] = [{ id: 'animations', label: '小剧场', visible: true }];
    const out = buildToolItems(items, opts());
    assert.equal(out.length, 1);
    assert.equal(out[0].label, '小剧场');
    const children = (out[0] as { children?: unknown[] }).children;
    assert.ok(Array.isArray(children) && children.length, '动画树分支必须带子分类');
  });

  test('动画池全空 → 动画树项不出现（空分支不占位）；未知 id 忽略', () => {
    const emptyAnim = { ...ANIM, idle: [] } as Animations;
    const items: MenuItemConfig[] = [
      { id: 'animations', label: '动作', visible: true },
      { id: 'future-feature', label: '未来的项', visible: true },
    ];
    const out = buildToolItems(items, { ...opts(), animations: emptyAnim });
    assert.deepEqual(out, [], '池空 + 未知 id 都不产出节点');
  });

  test('全隐藏 → 空数组（调用方 onContextMenu 直接 return，不弹空菜单）', () => {
    const items = DEFAULT_MENU_ITEMS.map((m) => ({ ...m, visible: false }));
    assert.deepEqual(buildToolItems(items, opts()), []);
  });
});

describe('buildToolItems —— mode 模式子菜单（自由散步/跟随鼠标/原地待机）', () => {
  const MODE_ITEM: MenuItemConfig[] = [{ id: 'mode', label: '模式', visible: true }];
  type Leafish = { label: string; action?: string; mode?: string };

  test('mode 项 = 三档叶子，顺序固定，action=set-mode 且带各自 mode 值', () => {
    const out = buildToolItems(MODE_ITEM, opts());
    assert.equal(out.length, 1);
    assert.equal(out[0].label, '模式');
    const kids = (out[0] as { children?: Leafish[] }).children;
    assert.ok(Array.isArray(kids) && kids.length === 3, '必须是三个子项的分支');
    assert.deepEqual(
      kids.map((k) => k.label),
      ['自由散步', '跟随鼠标', '原地待机'],
    );
    assert.deepEqual(
      kids.map((k) => k.action),
      ['set-mode', 'set-mode', 'set-mode'],
    );
    assert.deepEqual(
      kids.map((k) => k.mode),
      ['wander', 'follow', 'idle'],
    );
  });

  test('currentMode 给当前档打 ✓ 前缀；不传 currentMode 则一个勾都没有', () => {
    const marked = buildToolItems(MODE_ITEM, { ...opts(), currentMode: 'follow' });
    const kids = (marked[0] as { children?: Leafish[] }).children ?? [];
    assert.deepEqual(
      kids.map((k) => k.label),
      ['自由散步', '✓ 跟随鼠标', '原地待机'],
      '✓ 只出现在当前档，且 mode 值不受前缀影响',
    );
    assert.equal(kids[1].mode, 'follow');
    const plain = buildToolItems(MODE_ITEM, opts());
    const plainKids = (plain[0] as { children?: Leafish[] }).children ?? [];
    assert.ok(
      plainKids.every((k) => !k.label.startsWith('✓')),
      '没传 currentMode 就不该有勾',
    );
  });

  test('visible=false → 整个模式分支不出现（与其它工具项同语义）', () => {
    const items: MenuItemConfig[] = [{ id: 'mode', label: '模式', visible: false }];
    assert.deepEqual(buildToolItems(items, opts()), []);
  });
});

describe('buildToolItems —— 睡觉并入动作，保留旧配置', () => {
  const items: MenuItemConfig[] = [
    { id: 'sleep', label: '睡一觉', visible: true },
    { id: 'home', label: '回家', visible: true },
    { id: 'animations', label: '小剧场', visible: true },
    { id: 'chat', label: '聊天', visible: true },
  ];

  test('顶层不再独立睡觉，动作内首项为睡觉，其他动作一项不丢', () => {
    const out = buildToolItems(items, opts());
    assert.deepEqual(
      out.map((n) => n.label),
      ['回家', '小剧场', '聊天'],
    );
    const branch = out[1] as MenuBranch;
    assert.deepEqual(branch.children[0], { label: '睡一觉', action: 'sleep' });
    assert.deepEqual(branch.children.slice(1), (buildMenuTree(ANIM)[0] as MenuBranch).children);
  });

  test('睡着后同一入口显示叫醒，不改动作或状态协议', () => {
    const out = buildToolItems(items, { ...opts(), sleeping: true });
    const leaf = (out[1] as MenuBranch).children[0] as MenuLeaf;
    assert.deepEqual(leaf, { label: '叫醒', action: 'sleep' });
  });

  test('隐藏 sleep 只移除睡醒子项，不影响完整动作树', () => {
    const hidden = items.map((item) => ({ ...item, visible: item.id === 'sleep' ? false : item.visible }));
    const out = buildToolItems(hidden, opts());
    assert.deepEqual((out[1] as MenuBranch).children, (buildMenuTree(ANIM)[0] as MenuBranch).children);
  });

  test('旧配置仅有 sleep 时，自动包入动作分支且与余额无关', () => {
    const out = buildToolItems([{ id: 'sleep', label: '睡一觉', visible: true }], opts({ balanceEnabled: false }));
    assert.deepEqual(out, [{ label: '动作', children: [{ label: '睡一觉', action: 'sleep' }] }]);
  });

  test('动作隐藏但 sleep 可见时，仅保留动作内的睡醒入口，不重新打开素材分类', () => {
    const hidden = items.map((item) => ({ ...item, visible: item.id === 'animations' ? false : item.visible }));
    const out = buildToolItems(hidden, opts());
    assert.deepEqual(out[0], { label: '小剧场', children: [{ label: '睡一觉', action: 'sleep' }] });
    assert.deepEqual(
      out.map((n) => n.label),
      ['小剧场', '回家', '聊天'],
    );
  });

  test('没有动作素材时也可睡觉/叫醒；两个配置项都隐藏则不留分支', () => {
    const empty = { ...ANIM, idle: [] } as Animations;
    const out = buildToolItems(items, { ...opts(), animations: empty });
    assert.deepEqual((out[1] as MenuBranch).children, [{ label: '睡一觉', action: 'sleep' }]);
    const hidden = items.map((item) => ({
      ...item,
      visible: ['sleep', 'animations'].includes(item.id) ? false : item.visible,
    }));
    assert.deepEqual(
      buildToolItems(hidden, opts()).map((n) => n.label),
      ['回家', '聊天'],
    );
  });
});
