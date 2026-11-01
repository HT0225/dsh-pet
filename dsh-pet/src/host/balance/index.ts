/**
 * 余额查询（host 半侧）：抓取 DeepSeek 官方账户金额。
 *
 * 设计：
 * - 本项目只展示 **DeepSeek 官方** 余额（`GET https://api.deepseek.com/user/balance`）。
 *   精简阶段已移除 OpenCode Zen Go / Command Code / DSH 账号路由三个 provider —— 它们的
 *   额度窗口口径各异、且需要各自的凭证，与「一个纯观赏桌宠」的目标不匹配。
 * - 只有**成功**才写 S。任何失败（凭证缺失 / 抓取失败 / 服务商不是 deepseek-official）
 *   都由上层静默跳过，**不再弹「无法获取额度」之类的说明气泡**（用户明确不要这类打扰）。
 * - key 由调用方经 DSH 官方 credentialRef 解析后注入（不直接读 .credentials.yaml）。
 */
import { deepseekOfficial } from './providers/deepseek-official';
import type { BalanceProvider, BalanceResult } from './types';

/** 已登记的服务商：只剩 DeepSeek 官方 */
export const BALANCE_PROVIDERS: BalanceProvider[] = [deepseekOfficial];

/** provider id → 唯一匹配定义；未匹配返回 undefined（= 不支持查询，上层静默跳过） */
export function matchBalanceProvider(provider: string): BalanceProvider | undefined {
  return BALANCE_PROVIDERS.find((p) => p.ids.includes(provider));
}

/**
 * 失败结果（三种 reason 一个出口，避免各处手写字段）。
 * `message` 缺省时**不写这个键** —— 叶子的形状是对外契约，多一个 `undefined` 键会让
 * `deepStrictEqual` 一类的严格比对失败（消费端也按「有/无」判断）。
 */
function failed(
  provider: string,
  reason: 'unsupported' | 'credential-missing' | 'fetch-error',
  message?: string,
): BalanceResult {
  return message === undefined ? { ok: false, provider, reason } : { ok: false, provider, reason, message };
}

/**
 * 按当前服务商查询余额。
 * @param provider agentDefaultModel.currentSelection().provider
 * @param resolveKey 凭证解析：ref 名 → key（由调用方注入 ctx.credentials.resolve）
 * @returns 结构化结果：成功 / 不支持 / 缺凭证 / 抓取失败（失败带 message，绝不返回伪造数字）。
 *   调用方只消费 `ok: true`，失败一律静默。
 */
export async function queryBalance(
  provider: string,
  resolveKey: (ref: string) => Promise<string | undefined>,
): Promise<BalanceResult> {
  const def = matchBalanceProvider(provider);
  if (!def) return failed(provider, 'unsupported');

  const resolved = await resolveKey(def.credential.ref);
  if (!resolved) return failed(provider, 'credential-missing', '缺少凭证 ' + def.credential.ref);

  try {
    return await def.fetch({ provider, key: resolved });
  } catch (e) {
    return failed(provider, 'fetch-error', e instanceof Error ? e.message : String(e));
  }
}

// ---- 对外再导出：调用方（宿主与测试）只需要认这一个入口 ----
export type {
  BalanceFetchContext,
  BalanceProvider,
  BalanceResult,
  BalanceShape,
  BalanceSuccess,
  CredentialSpec,
  MoneyBalance,
  PricingTier,
  WindowsUsage,
} from './types';
