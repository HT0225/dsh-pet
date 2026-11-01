/**
 * 余额展示契约测试：**成功路径必须出可读气泡，不可用路径必须静默**。
 *
 * 背景（精简后）：余额只保留 DeepSeek 官方一家。用户在需求里明确说了「不要出现无法获取
 * 额度的情况」——所以 `{ ok:false }` 一律**不呈现**：不弹说明气泡、不播动画，只由 host
 * 把原因写进 S 供排障。这与精简前的行为（弹「当前服务商暂不支持余额查询」）相反，本文件
 * 把新口径钉住，防止有人把说明气泡加回来。
 *
 * 本文件钉住三件事：
 *   ① 不可用 → 空数组（= 没有气泡可画）；
 *   ② money / windows 两种成功形态的文案与档位装饰；
 *   ③ 源码级守卫——客户端与桌面端都不得再出现通知判定路径。
 *
 * 用 Node 内置 test runner（node:test），不引入任何 npm 依赖。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  balanceBubbleView,
  balancePercent,
  toBalanceState,
  urgentWindow,
  type BalanceState,
  type BalanceView,
} from './balance.ts';

/** 包内文件源码（守卫用；相对 src/shared/ 解析） */
const readSource = (rel: string): string => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');

const unsupported: BalanceState = { provider: 'unregistered-provider', ok: false, reason: 'unsupported' };

describe('balanceBubbleView —— 不可用状态必须静默（不出任何气泡）', () => {
  test('unsupported → 空数组（不弹「不支持余额查询」）', () => {
    assert.deepEqual(balanceBubbleView(unsupported), []);
  });

  test('credential-missing → 空数组（不弹「缺少凭证」）', () => {
    assert.deepEqual(
      balanceBubbleView({
        provider: 'deepseek-official',
        ok: false,
        reason: 'credential-missing',
        message: '缺少凭证 DEEPSEEK_API_KEY',
      }),
      [],
    );
  });

  test('fetch-error → 空数组（不弹「余额查询失败」）', () => {
    assert.deepEqual(
      balanceBubbleView({ provider: 'deepseek-official', ok: false, reason: 'fetch-error', message: 'HTTP 401' }),
      [],
    );
    assert.deepEqual(balanceBubbleView({ provider: 'deepseek-official', ok: false, reason: 'fetch-error' }), []);
  });

  test('三种失败原因一律空数组（不留任何可见痕迹）', () => {
    for (const reason of ['unsupported', 'credential-missing', 'fetch-error'] as const) {
      assert.deepEqual(
        balanceBubbleView({ provider: 'deepseek-official', ok: false, reason }),
        [],
        `${reason} 必须静默`,
      );
    }
  });
});

describe('balanceBubbleView —— 成功路径（money 为主，windows 保留为契约）', () => {
  test('deepseek money：单行含峰谷档位', () => {
    const ds = balanceBubbleView({
      provider: 'deepseek-official',
      ok: true,
      shape: 'money',
      total: '8.79',
      tier: 'idle',
    });
    assert.equal(ds[0]?.text, '余额（');
    assert.equal(ds[1]?.role, 'tier'); // 峰/谷由数据带出，这里只钉结构与金额
    assert.equal(ds[2]?.text, '）¥8.79');
  });

  test('money：服务商没给档位装饰时不编峰谷，退化成「余额 ¥x.xx」', () => {
    const rows = balanceBubbleView({
      provider: 'some-wallet',
      ok: true,
      shape: 'money',
      currency: 'CNY',
      total: '8.79',
    });
    assert.deepEqual(rows, [{ role: 'label', text: '余额 ¥8.79' }]);
  });

  test('windows：滚动窗展示名由数据带出，缺省回落 5h', () => {
    const base = {
      provider: 'some-windows',
      shape: 'windows' as const,
      ok: true as const,
      rolling: 10,
      monthly: 1,
      monthlyResetsAt: '2999-01-01T00:00:00.000Z',
    };
    assert.equal(urgentWindow(base)?.label, '5h', '缺 rollingLabel → 回落 5h');
    assert.equal(urgentWindow({ ...base, rollingLabel: '24h' })?.label, '24h', '数据自报的窗口名优先');
  });

  test('windows：取三窗口里最紧迫的那个', () => {
    const rows = balanceBubbleView({
      provider: 'some-windows',
      ok: true,
      shape: 'windows',
      rolling: 10,
      rollingCapUsd: 12,
      weekly: 75,
      weeklyCapUsd: 30,
      monthly: 20,
      monthlyCapUsd: 60,
      rollingLabel: '5h',
    });
    assert.equal(rows[0]?.text, '周额度已用 75%');
    assert.equal(rows[1]?.role, 'sub');
  });

  test('币种符号随 currency 变（CNY → ¥ / USD → $），其余逐字不变', () => {
    const cny = balanceBubbleView({
      provider: 'deepseek-official',
      ok: true,
      shape: 'money',
      currency: 'CNY',
      total: '9.99',
      tier: 'idle',
    });
    assert.equal(cny[2]?.text, '）¥9.99');
    const usd = balanceBubbleView({
      provider: 'deepseek-official',
      ok: true,
      shape: 'money',
      currency: 'USD',
      total: '12.50',
      tier: 'idle',
    });
    assert.equal(usd[2]?.text, '）$12.50');
  });
});

describe('源码守卫 —— 余额不可用不得再出现任何说明气泡', () => {
  test('浏览器 overlay：不得残留通知判定与 noticeTick', () => {
    const clientPet = readSource('../client/pet.ts');
    assert.ok(
      !/decideBalanceNotice|balanceNoticeTick/.test(clientPet),
      '不可用已改为静默：不得再残留 decideBalanceNotice / balanceNoticeTick',
    );
  });

  test('桌面外壳：不得残留 showBalanceNotice / decideBalanceNotice', () => {
    const events = readSource('../../runtime/electron-helper/events.js');
    const sprite = readSource('../../runtime/electron-helper/sprite.js');
    assert.ok(!/decideBalanceNotice/.test(events), '桌面轮询不得再调用 decideBalanceNotice');
    assert.ok(
      !/showBalanceNotice/.test(events) && !/showBalanceNotice/.test(sprite),
      '桌面不得再有不可用的气泡渲染路径',
    );
  });

  test('shared 侧：decideBalanceNotice 已删除', () => {
    const shared = readSource('./balance.ts');
    assert.ok(!/decideBalanceNotice/.test(shared), 'shared/balance.ts 不得再导出决定「弹不弹」的函数');
  });
});

describe('windows 形态 —— 三窗口用量的解析与展示（保留为契约）', () => {
  test('toBalanceState：真实叶子 → 视图（cap 与重置时间一并带过来）', () => {
    const s = toBalanceState({
      ok: true,
      provider: 'commandcode',
      shape: 'windows',
      data: {
        monthly: 30,
        monthlyCapUsd: 70,
        monthlyResetsAt: '2026-10-13T01:01:27.000Z',
        rolling: 10,
        rollingCapUsd: 14,
        weekly: 75,
        weeklyCapUsd: 35,
      },
    });
    assert.ok(s && s.ok, 'commandcode 叶子必须解析出可用视图');
    if (!s || !s.ok) throw new Error('unreachable');
    assert.equal(s.shape, 'windows');
    assert.equal(s.monthly, 30);
    assert.equal(s.monthlyCapUsd, 70);
    assert.equal(s.monthlyResetsAt, '2026-10-13T01:01:27.000Z');
    assert.equal(s.rolling, 10);
    assert.equal(s.rollingCapUsd, 14);
    assert.equal(s.weekly, 75);
    assert.equal(s.weeklyCapUsd, 35);
    assert.equal(s.rollingResetsAt, undefined);
  });

  test('无窗口限制时只带月度窗（不补 0）：百分比与气泡都只说月度', () => {
    const view: BalanceView = {
      provider: 'commandcode',
      shape: 'windows',
      ok: true,
      monthly: 40,
      monthlyCapUsd: 70,
      monthlyResetsAt: '2999-01-01T00:00:00.000Z',
    };
    assert.equal(balancePercent(view), 40);
    const rows = balanceBubbleView(view);
    assert.equal(rows[0]?.text, '月额度已用 40%');
    assert.equal(rows[1]?.role, 'sub');
  });

  test('月度窗缺失 / 出现的字段非法 → null（不把 NaN 送进展示层）', () => {
    const leaf = (data: Record<string, unknown>) => ({
      ok: true,
      provider: 'commandcode',
      shape: 'windows',
      data,
    });
    assert.equal(toBalanceState(leaf({ rolling: 10 })), null, '缺月度窗 = 认不出响应');
    assert.equal(toBalanceState(leaf({ monthly: 'x' })), null);
    assert.equal(toBalanceState(leaf({ monthly: 10, rolling: 'x' })), null, '5h 窗出现但非法 → 整拍跳过');
    assert.equal(toBalanceState(leaf({ monthly: 10, monthlyCapUsd: 'x' })), null);
  });

  test('告急窗口：满额度齐全 → 绝对口径（剩余额度最少者），与 opencode 同一规则', () => {
    // 5h 剩 12.6 / 周 剩 8.75 / 月 剩 56（USD）→ 周最告急
    const rows = balanceBubbleView({
      provider: 'commandcode',
      shape: 'windows',
      ok: true,
      rolling: 10,
      rollingCapUsd: 14,
      weekly: 75,
      weeklyCapUsd: 35,
      monthly: 20,
      monthlyCapUsd: 70,
    });
    assert.equal(rows[0]?.text, '周额度已用 75%');
  });

  test('告急窗口：有窗口给不出满额度 → 退化为百分比口径（不硬比绝对剩余）', () => {
    // 月度池为 0（无额度、无消耗）时算不出 cap：此时 5h 10% 只剩 12.6 USD，比周 50% 的 17.5 USD 更"少"，
    // 但硬按绝对口径会报「5h 已用 10%」——规则是缺额度就走百分比：周 50% 更告急
    const rows = balanceBubbleView({
      provider: 'commandcode',
      shape: 'windows',
      ok: true,
      rolling: 10,
      rollingCapUsd: 14,
      weekly: 50,
      weeklyCapUsd: 35,
      monthly: 0,
    });
    assert.equal(rows[0]?.text, '周额度已用 50%');
  });

  test('balancePercent：三窗口取最大（档位动画与 opencode 同一条数学）', () => {
    assert.equal(
      balancePercent({ provider: 'commandcode', shape: 'windows', ok: true, rolling: 10, weekly: 75, monthly: 20 }),
      75,
    );
  });
});

describe('money —— 档位基准由数据带出（展示层不再写死任何服务商的额度）', () => {
  const view = (fullBalance?: string, total = '10.00'): BalanceView => ({
    provider: 'some-wallet',
    shape: 'money',
    ok: true,
    total,
    fullBalance,
  });

  test('基准 20：余额 20 → 0%，10 → 50%，0 → 100%，负数按已用完', () => {
    assert.equal(balancePercent(view('20', '20.00')), 0);
    assert.equal(balancePercent(view('20', '10.00')), 50);
    assert.equal(balancePercent(view('20', '0.00')), 100);
    assert.equal(balancePercent(view('20', '-0.02')), 100, '透支与 0 等价');
  });

  test('基准换一个值：同一余额算出不同百分比（证明基准真的来自数据）', () => {
    assert.equal(balancePercent(view('10', '5.00')), 50);
    assert.equal(balancePercent(view('100', '5.00')), 95);
  });

  test('没有基准 / 基准非法 / 金额非法 → undefined（不播档位动画，不替服务商猜）', () => {
    assert.equal(balancePercent(view(undefined)), undefined);
    assert.equal(balancePercent(view('0')), undefined);
    assert.equal(balancePercent(view('-5')), undefined);
    assert.equal(balancePercent(view('abc')), undefined);
    assert.equal(balancePercent(view('20', 'abc')), undefined);
  });

  test('toBalanceState：money 叶子带出基准与档位装饰；非法档位值视为没给', () => {
    const s = toBalanceState({
      ok: true,
      provider: 'some-wallet',
      shape: 'money',
      data: { currency: 'CNY', total: '8.79', fullBalance: '20', tier: 'peak' },
    });
    assert.ok(s && s.ok && s.shape === 'money');
    assert.equal(s.fullBalance, '20');
    assert.equal(s.tier, 'peak');
    const bad = toBalanceState({
      ok: true,
      provider: 'some-wallet',
      shape: 'money',
      data: { currency: 'CNY', total: '8.79', tier: '???', fullBalance: 20 },
    });
    assert.ok(bad && bad.ok && bad.shape === 'money');
    assert.equal(bad.tier, undefined, '不认识的档位值 → 不渲染峰谷');
    assert.equal(bad.fullBalance, undefined, '非字符串基准 → 视为没给');
  });
});
