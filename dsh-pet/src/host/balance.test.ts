/**
 * 余额查询（host 半侧）契约测试 —— 只保留 DeepSeek 官方一家。
 *
 * 精简阶段已移除 OpenCode Zen Go / Command Code / DSH 账号路由三个 provider：
 * 它们各自有不同的额度窗口口径与凭证要求，与「一个纯观赏桌宠」的目标不匹配。
 * 本文件钉住现在的口径：
 *   ① 注册表里只有 deepseek-official（别的服务商一律 unsupported，上层静默跳过）；
 *   ② 凭证缺失 → credential-missing（不带 key 就请求）；
 *   ③ HTTP 非 2xx / 报文缺字段 / 字段非法 → fetch-error（**绝不伪造 0 余额**）；
 *   ④ 成功报文（CNY / USD）逐字段解析正确；
 *   ⑤ 网络链路：Bearer 注入、20s 超时、3 次重试。
 *
 * 用 Node 内置 test runner（node:test），fetch 用 stub 替换，不联网。
 */
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

import { BALANCE_PROVIDERS, matchBalanceProvider, queryBalance } from './balance/index.ts';

const ENDPOINT = 'https://api.deepseek.com/user/balance';

/** 成功报文（DeepSeek 官方 `/user/balance` 的真实形状） */
const OK_BODY = {
  is_available: true,
  balance_infos: [
    {
      currency: 'CNY',
      total_balance: '8.79',
      granted_balance: '0.00',
      topped_up_balance: '8.79',
    },
  ],
};

interface StubCall {
  url: string;
  auth: string;
}

/** 把 globalThis.fetch 换成桩：按顺序吐给定响应；记录调用 */
function stubFetch(handler: (url: string, init: RequestInit | undefined) => Response | Promise<Response>): {
  calls: StubCall[];
  restore: () => void;
} {
  const original = globalThis.fetch;
  const calls: StubCall[] = [];
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const headers = (init?.headers ?? {}) as Record<string, string>;
    calls.push({ url, auth: headers.Authorization ?? headers.authorization ?? '' });
    return handler(url, init);
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
  };
}

/** 构造一个 200 + JSON 的响应 */
const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('BALANCE_PROVIDERS —— 只登记 DeepSeek 官方', () => {
  test('注册表里只有一家（opencode / commandcode / 账号路由均已移除）', () => {
    assert.equal(BALANCE_PROVIDERS.length, 1, '精简后只允许一个 provider');
    assert.deepEqual(BALANCE_PROVIDERS[0]?.ids, ['deepseek-official']);
  });

  test('凭证来源固定是 DEEPSEEK_API_KEY', () => {
    assert.deepEqual(BALANCE_PROVIDERS[0]?.credential, { mode: 'ref', ref: 'DEEPSEEK_API_KEY' });
  });

  test('已移除的服务商一律匹配不到（→ unsupported，上层静默）', () => {
    for (const gone of ['opencode-go', 'commandcode', 'deepseek-account', 'openrouter']) {
      assert.equal(matchBalanceProvider(gone), undefined, `${gone} 不应再被登记`);
    }
  });

  test('matchBalanceProvider 命中 deepseek-official', () => {
    assert.equal(matchBalanceProvider('deepseek-official')?.ids[0], 'deepseek-official');
  });
});

describe('queryBalance —— 成功路径', () => {
  test('CNY 钱包：逐字段解析，形状是 money，带档位基准', async () => {
    const stub = stubFetch(() => jsonResponse(OK_BODY));
    try {
      const r = await queryBalance('deepseek-official', async () => 'sk-test');
      assert.equal(r.ok, true);
      if (!r.ok) throw new Error('unreachable');
      assert.equal(r.shape, 'money');
      assert.equal(r.provider, 'deepseek-official');
      assert.equal(r.data.currency, 'CNY');
      assert.equal(r.data.total, '8.79');
      assert.equal(r.data.granted, '0.00');
      assert.equal(r.data.toppedUp, '8.79');
      assert.equal(typeof r.data.fullBalance, 'string', '档位基准由 provider 带出');
      assert.ok(r.data.tier === 'peak' || r.data.tier === 'idle', '峰谷档位必给');
    } finally {
      stub.restore();
    }
  });

  test('USD 钱包：currency 原样带出（展示层据此选 $ 符号）', async () => {
    const stub = stubFetch(() =>
      jsonResponse({
        balance_infos: [
          { currency: 'USD', total_balance: '12.50', granted_balance: '2.50', topped_up_balance: '10.00' },
        ],
      }),
    );
    try {
      const r = await queryBalance('deepseek-official', async () => 'sk-test');
      assert.equal(r.ok, true);
      if (!r.ok || r.shape !== 'money') throw new Error('unreachable');
      assert.equal(r.data.currency, 'USD');
      assert.equal(r.data.total, '12.50');
    } finally {
      stub.restore();
    }
  });

  test('Bearer 注入 + 只打一个端点', async () => {
    const stub = stubFetch(() => jsonResponse(OK_BODY));
    const refs: string[] = [];
    try {
      await queryBalance('deepseek-official', async (ref) => {
        refs.push(ref);
        return 'k-123';
      });
      assert.deepEqual(
        stub.calls.map((c) => c.url),
        [ENDPOINT],
      );
      assert.deepEqual(
        stub.calls.map((c) => c.auth),
        ['Bearer k-123'],
      );
      assert.deepEqual(refs, ['DEEPSEEK_API_KEY'], '凭证 ref 名必须是 DEEPSEEK_API_KEY');
    } finally {
      stub.restore();
    }
  });

  test('多币种报文取第一条（DeepSeek 官方实测只回一条）', async () => {
    const stub = stubFetch(() =>
      jsonResponse({
        balance_infos: [
          { currency: 'CNY', total_balance: '8.79', granted_balance: '0', topped_up_balance: '8.79' },
          { currency: 'USD', total_balance: '1.23', granted_balance: '0', topped_up_balance: '1.23' },
        ],
      }),
    );
    try {
      const r = await queryBalance('deepseek-official', async () => 'sk-test');
      assert.equal(r.ok, true);
      if (!r.ok || r.shape !== 'money') throw new Error('unreachable');
      assert.equal(r.data.currency, 'CNY');
    } finally {
      stub.restore();
    }
  });
});

describe('queryBalance —— 失败一律显式（绝不伪造 0 余额）', () => {
  test('未登记的服务商 → unsupported（且不发请求）', async () => {
    const stub = stubFetch(() => jsonResponse(OK_BODY));
    try {
      const r = await queryBalance('opencode-go', async () => 'k');
      assert.deepEqual(r, { ok: false, provider: 'opencode-go', reason: 'unsupported' });
      assert.equal(stub.calls.length, 0, '不支持的服务商不得发任何请求');
    } finally {
      stub.restore();
    }
  });

  test('凭证解析不出来 → credential-missing（且不发请求）', async () => {
    const stub = stubFetch(() => jsonResponse(OK_BODY));
    try {
      const r = await queryBalance('deepseek-official', async () => undefined);
      assert.equal(r.ok, false);
      if (r.ok) throw new Error('unreachable');
      assert.equal(r.reason, 'credential-missing');
      assert.ok(r.message?.includes('DEEPSEEK_API_KEY'), '消息里要报出缺哪个凭证');
      assert.equal(stub.calls.length, 0, '没有凭证不得发请求');
    } finally {
      stub.restore();
    }
  });

  test('HTTP 非 2xx → fetch-error', async () => {
    const stub = stubFetch(() => jsonResponse({ error: 'unauthorized' }, 401));
    try {
      const r = await queryBalance('deepseek-official', async () => 'k');
      assert.equal(r.ok, false);
      if (r.ok) throw new Error('unreachable');
      assert.equal(r.reason, 'fetch-error');
      assert.ok(r.message?.includes('401'), '消息里要带状态码');
    } finally {
      stub.restore();
    }
  });

  test('报文缺 balance_infos / 为空数组 → fetch-error', async () => {
    for (const body of [{}, { balance_infos: [] }, { balance_infos: 'nope' }]) {
      const stub = stubFetch(() => jsonResponse(body));
      try {
        const r = await queryBalance('deepseek-official', async () => 'k');
        assert.equal(r.ok, false, `${JSON.stringify(body)} 必须失败`);
        if (r.ok) throw new Error('unreachable');
        assert.equal(r.reason, 'fetch-error');
      } finally {
        stub.restore();
      }
    }
  });

  test('金额字段缺失/空串 → fetch-error（不静默当 0）', async () => {
    const bad = [
      { currency: 'CNY', granted_balance: '0', topped_up_balance: '1' }, // 缺 total_balance
      { currency: 'CNY', total_balance: '', granted_balance: '0', topped_up_balance: '1' }, // 空串
      { total_balance: '1', granted_balance: '0', topped_up_balance: '1' }, // 缺 currency
    ];
    for (const info of bad) {
      const stub = stubFetch(() => jsonResponse({ balance_infos: [info] }));
      try {
        const r = await queryBalance('deepseek-official', async () => 'k');
        assert.equal(r.ok, false, `${JSON.stringify(info)} 必须失败`);
        if (r.ok) throw new Error('unreachable');
        assert.equal(r.reason, 'fetch-error');
      } finally {
        stub.restore();
      }
    }
  });

  test('网络层抛错 → 重试后仍失败 → fetch-error（不把异常漏出去）', async () => {
    let n = 0;
    const stub = stubFetch(() => {
      n++;
      throw new Error('ECONNRESET');
    });
    try {
      const r = await queryBalance('deepseek-official', async () => 'k');
      assert.equal(r.ok, false);
      if (r.ok) throw new Error('unreachable');
      assert.equal(r.reason, 'fetch-error');
      assert.ok(n > 1, '必须重试过（不是一次就放弃）');
    } finally {
      stub.restore();
    }
  });

  test('首次失败后重试成功 → ok:true（重试机制真的有用）', async () => {
    let n = 0;
    const stub = stubFetch(() => {
      n++;
      if (n === 1) throw new Error('transient');
      return jsonResponse(OK_BODY);
    });
    try {
      const r = await queryBalance('deepseek-official', async () => 'k');
      assert.equal(r.ok, true, '重试成功应返回 ok');
      assert.equal(n, 2);
    } finally {
      stub.restore();
    }
  });
});
