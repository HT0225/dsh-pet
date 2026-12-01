/**
 * dsh-pet 宿主半侧（host half）—— 宠物插件的"后端"部分
 *
 * 职责：提供 `/dsh-pet-7340/` 前缀的**业务能力**（handlePetRoute 纯函数，路由与桌面管道共用）。
 * 全部配置（内置默认 + 用户主配置 + 文件宠物）由 ./config 的 readAllConfig 统一读取合并，
 * 本文件只消费它的返回值（绝对正确、零校验），不再接触任何配置文件。
 *
 * 两个入口消费同一份 handlePetRoute：
 *   - HTTP 路由：注册在 DSH WebServer 上（浏览器 overlay / 设置页 / 斜杠命令用）
 *   - 桌面 Helper 管道：helper-process.ts 的 bridgeHandler（DSH_PET_BRIDGE=1 时经
 *     dsh-pet-bridge:// scheme + stdout JSON 行 + 本地回调，**不走 HTTP**——
 *     DSH Desktop 2.0.3+ 的浏览器访问闸门会拦插件子进程的裸 HTTP 请求）
 * 两端行为严格一致（硬契约：浏览器/桌面功能/文案/配置完全对齐）。
 *
 * 路由：
 *   /dsh-pet-7340/config             → 合并后的**成品配置**（{ main:{...}, test1:{...}, ... }，
 *                                每条目字段已填满；浏览器/桌面/设置页的唯一配置入口）
 *                                GET 读取成品；PUT 保存用户层（白名单重建 main-config.jsonc）、
 *                                POST 同步用户层（把内置默认 config.jsonc **原文**整份写入，
 *                                含注释与全部高级字段；合并结果与「没有用户层」等价）——
 *                                两个写接口的**响应体都是保存后的成品聚合**，设置页即时生效
 *                                直接拍平这份响应，客户端不再有第二份"补吹条目级字段"的实现
 *   /dsh-pet-7340/reload              → 桌面端「重载配置」（右键菜单，POST）：重启桌面 Helper，全部桌面
 *                                宠物窗口按最新配置重建（改配置文件后不必回设置页点保存）；与保存走
 *                                **同一条**重启路径（syncDesktop），宠物数量/display/size 变化同样生效
 *   /dsh-pet-7340/config/meta         → 配置文件与素材目录路径 + 全部存储位置清单
 *                                       （设置页「高级配置」「卸载与存储」展示用）
 *   /dsh-pet-7340/models              → 可选「服务商 + 模型」清单（设置页「AI 模型」下拉框数据源；
 *                                       与 DSH 模型选择器同源，取宿主 llm 服务的 listProviders/listModels）
 *   /dsh-pet-7340/thumb/<素材根>/<动画名>.webm|.mov  → 素材按宠物归属（.mov 为 macOS 定制，扩展名取决于
 *       客户端播放常量 ANIMATION_EXT；本路由固定双扩展名兜底）：
 *       文件宠物 = $DSH_HOME/dsh-pet/pet/<素材根>-animation/（只查自己的，绝不回落）；
 *       主宠物   = $DSH_HOME/dsh-pet/main-animation/<webm|mov>（用户目录，优先）→ 包内 assets/<webm|mov>
 *       <素材根> 是**标识符**（pet/ 下文件名前缀），含分隔符/保留字符即 400（见 ID_FORBIDDEN）
 *   /dsh-pet-7340/state               → **轮询统一状态 S**（GET，前端 1s 轮询的唯一数据源）：
 *                                       { sections: { balance, notify }, pets: { <id>: { say } } }，
 *                                       每个叶子 = { counter, data }；counter 变了前端才渲染。
 *                                       只读、纯内存、零副作用（绝不在这里触发外部调用/模型生成）。
 *   /dsh-pet-7340/balance              → 余额刷新（POST 动作端点，写 S；数据从 /state 读）
 *   /dsh-pet-7340/whisper              → 让某只宠物立即说一句（POST 动作端点，写 S 的 pets.<id>.say）
 *   /dsh-pet-7340/broadcast            → 第三方投喂：把外部给定的文本写进气泡（POST 动作端点，写 S 的
 *                                       pets.<id>.say；不生成、只搬运，供宿主侧其他插件集成）
 *   /dsh-pet-7340/anim                 → 点播动画：让桌宠播一段指定动画（POST 动作端点，写 S 的
 *                                       pets.<id>.anim；效果与右键「动作」菜单一致，供其他插件调用）
 *   /dsh-pet-7340/chat                 → 对话与记忆（GET 最近窗口 / POST 对话并写 memory.json；
 *                                       POST 只回 {ok}，回复同样写 S 的 pets.<id>.say）
 *   /dsh-pet-7340/font|pic             → 字体 / 通知图标素材
 *
 * 桌面模式（Electron 透明窗）没有独立配置文件：宠物显示在哪全部由宠物条目的 display 决定
 * （web=仅浏览器 / desktop=仅桌面 / both=两者 / none=都不显示；缺失时合并器填内置默认值）。
 *
 * 安全性：resolveAsset 做"防穿越"校验，保证路径仍在对应根目录内；
 *         PUT 保存经 saveUserConfig 白名单重建，id 过滤文件名非法字符。
 *
 * TODO(类型)：peer 依赖类型包本地暂不可解析，ctx/req/res 暂用 any；
 *             依赖可解析后替换为 DSH 官方类型。
 */
import { existsSync, realpathSync, statSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { Transform } from 'node:stream';
import { readFile, mkdir, writeFile, open, rename, unlink, stat as pathStat } from 'node:fs/promises';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import {
  MAX_MEDIA_ENTRIES,
  MEDIA_SCAN_BYTES,
  MediaRevisions,
  mediaFingerprint,
  type MediaRevision,
} from './media-revision';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveDshHome } from '@deepseek-ai/dsh-home-paths';
import { credentialRef } from '@deepseek-ai/dsh-credentials';
import { queryBalance } from './balance/index';
import { generateWhisper } from './whisper';
import { generateChat, type ChatMemoryMessage } from './chat';
import { configuredModel } from './model-selection';
import { limitPool, pickMeme, readMemePool } from './memes';
import { decideBroadcast, normalizeBroadcastText } from './broadcast';
import { decideAnim } from './anim';
import {
  findPetInstance,
  flattenPetList,
  ID_FORBIDDEN,
  migrateUserConfig,
  parseEditedAnimationWeights,
  readAllConfig,
  readPetConfigEntry,
  readUserConfig,
  saveUserConfig,
  sliceMemoryRounds,
  syncUserConfigFromDefault,
  userConfigUnparsable,
  type ConfigPaths,
} from './config';
import { profileNameFrom, storageEntries } from './storage-paths';
import { PollStateStore } from './state';
import { timeContextOf } from './time-context';
import {
  HelperProcess,
  defaultElectronExe,
  electronLandingDir,
  ensureElectronDownload,
  hasGraphicalDisplay,
  resolveElectronPath,
} from './helper-process';

/** 插件行 id（独立模式下作为伪 ctx 的模块名；不再有 cordis.patch.yml 与之对应） */
export const name = 'pet';
/**
 * 需要注入的服务：webServer（路由）+ agentDefaultModel（当前服务商）+ credentials（凭证）+
 * llm（碎碎念/对话的模型调用）。
 *
 * 精简后不再依赖 DSH 的 **commands**（斜杠命令已删）与 **connection**（「打开网站」直接用
 * 本机 origin）。独立模式（src/standalone）提供同名 shim，两边契约一致。
 */
export const inject = ['webServer', 'agentDefaultModel', 'credentials', 'llm'];

/** 本包目录：宿主构建产物位于 lib/，其上一级即包根。 */
const PACKAGE_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));

/** 包内 assets 根 */
const PACKAGE_ROOT_ASSETS = join(PACKAGE_ROOT, 'assets');

/** 包内表情包目录（表情包池的最后一环：assets/memes/<名称>.png） */
const PACKAGE_MEMES_DIR = join(PACKAGE_ROOT_ASSETS, 'memes');

/** 路由前缀 */
const ROUTE_PREFIX = '/dsh-pet-7340';

/** Host stays self-contained (no shared runtime import/chunk); declaration semantics match public shared API. */
function roleDeclarations(value: unknown) {
  const object = (input: unknown): Record<string, unknown> => (isPlainObject(input) ? input : {});
  const animations = object(value);
  const events = object(animations.events);
  const names = new Set<string>();
  const groups: Record<string, Set<string>> = Object.create(null);
  let values = 0;
  let truncated = false;
  let invalidNames = 0;
  const add = (group: string, input: unknown, depth = 0): void => {
    if (++values > 2048) {
      truncated = true;
      return;
    }
    if (Array.isArray(input)) {
      if (input.length > 256) truncated = true;
      if (depth >= 2) {
        truncated = true;
        return;
      }
      for (const item of input.slice(0, 256)) add(group, item, depth + 1);
    } else if (typeof input === 'string') {
      // eslint-disable-next-line no-control-regex -- animation names must reject NUL/control bytes.
      if (!input || input.length > 255 || input.includes('..') || /[\\/:\x00-\x1f*?"<>|]/.test(input)) {
        invalidNames++;
        return;
      }
      if (!names.has(input) && names.size >= 256) {
        truncated = true;
        return;
      }
      names.add(input);
      (groups[group] ??= new Set()).add(input);
    }
  };
  for (const key of ['idle', 'turn', 'drag', 'clicks']) add(key === 'clicks' ? 'click' : key, animations[key]);
  const actions = object(animations.moves).actions;
  if (Array.isArray(actions)) {
    if (actions.length > 256) truncated = true;
    for (const action of actions.slice(0, 256)) add('move', object(action).name);
  }
  if (Array.isArray(animations.categories)) {
    if (animations.categories.length > 256) truncated = true;
    for (const category of animations.categories.slice(0, 256)) add('randomAction', object(category).actions);
  }
  let eventCount = 0;
  for (const key in events) {
    if (++eventCount > 256) {
      truncated = true;
      break;
    }
    add(
      key === 'balance'
        ? 'balanceAnimation'
        : key === 'whisper'
          ? 'sayAnimation'
          : key === 'sleep'
            ? 'sleepLoop'
            : 'otherEvents',
      events[key],
    );
  }
  let sequence = false;
  if (Array.isArray(animations.sleep)) {
    if (animations.sleep.length > 32) truncated = true;
    for (const item of animations.sleep.slice(0, 32)) {
      const suite = object(item);
      add('sleepStart', suite.start);
      add('sleepLoop', suite.loop);
      add('sleepEnd', suite.end);
      const validSlot = (slot: unknown): boolean =>
        typeof slot === 'string'
          ? names.has(slot)
          : Array.isArray(slot) && slot.some((name) => typeof name === 'string' && names.has(name));
      if (validSlot(suite.start) && validSlot(suite.loop) && validSlot(suite.end)) sequence = true;
    }
  }
  const counts: Record<string, number> = {};
  for (const key of [
    'idle',
    'turn',
    'drag',
    'click',
    'move',
    'randomAction',
    'balanceAnimation',
    'sayAnimation',
    'otherEvents',
    'sleepStart',
    'sleepLoop',
    'sleepEnd',
  ])
    counts[key] = groups[key]?.size ?? 0;
  const configured: Record<string, boolean | string> = { sayBubble: true };
  for (const key of ['idle', 'turn', 'drag', 'click', 'move', 'randomAction', 'balanceAnimation', 'sayAnimation'])
    configured[key] = counts[key] > 0;
  configured.sleep = sequence ? 'sequence' : counts.sleepLoop > 0 ? 'loop' : 'fallback';
  return { names: [...names], counts, configured, truncated, invalidNames };
}

/** 普通对象判定（数组与 null 都不算）：记忆文件的桶/条目形状校验用 */
function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * 取配置里第一只**真实存在**的宠物 id（main 优先，其次按条目名排序）。
 *
 * 用途：调用方漏传 pet 时的兜底目标。必须是真实 id —— 早期实现直接回落 'main' 或空串，
 * 前者在所有宠物都改名/删掉时不存在，后者会往 state 里写一个 id 为空串的幽灵宠物。
 */
export function firstPetId(merged: Record<string, Record<string, unknown>>): string | undefined {
  // main 条目优先（它是内置默认宠物，绝大多数部署都有）
  const entries = Object.keys(merged).sort((a, b) => (a === 'main' ? -1 : b === 'main' ? 1 : a.localeCompare(b)));
  for (const entry of entries) {
    const pets = merged[entry]?.pets;
    if (Array.isArray(pets)) {
      for (const pet of pets) {
        if (isPlainObject(pet) && typeof pet.id === 'string' && pet.id !== '') return pet.id;
      }
    }
  }
  return undefined;
}

/** 记忆文件结构：{ <种类桶 assetRoot ?? petId>: { <实例 id>: { messages } } } */
export type MemoryStore = Record<string, Record<string, { messages: ChatMemoryMessage[] }>>;

/**
 * 把解析后的记忆 JSON **清成合法结构**（上游 f913c23）。
 *
 * 记忆文件可能"合法 JSON 但形状不对"：根是数组、桶不是对象、条目不是对象、messages 不是数组。
 * 旧实现照单全收，随后 `messages.slice()` 直接抛 `slice is not a function`，一条坏数据就把
 * 整条对话接口打挂。这里逐层摘掉坏形状：坏桶/坏条目直接丢弃，messages 非数组换成空数组。
 *
 * @returns clean = 清理后的结构；repaired = 是否发生过清理（调用方据此打日志）
 */
export function sanitizeMemoryStore(parsed: unknown): { clean: MemoryStore; repaired: boolean } {
  if (!isPlainObject(parsed)) return { clean: {}, repaired: true };
  let repaired = false;
  const clean: MemoryStore = {};
  for (const [bucketKey, bucket] of Object.entries(parsed)) {
    if (!isPlainObject(bucket)) {
      repaired = true;
      continue;
    }
    const cleanBucket: Record<string, { messages: ChatMemoryMessage[] }> = {};
    for (const [petKey, entry] of Object.entries(bucket)) {
      if (!isPlainObject(entry)) {
        repaired = true;
        continue;
      }
      const messages = Array.isArray(entry.messages) ? entry.messages : [];
      if (!Array.isArray(entry.messages)) repaired = true;
      cleanBucket[petKey] = { messages: messages as ChatMemoryMessage[] };
    }
    clean[bucketKey] = cleanBucket;
  }
  return { clean, repaired };
}

/** 不同扩展名对应的 Content-Type 映射 */
const MIME: Record<string, string> = {
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp4': 'video/mp4',
  '.png': 'image/png',
  '.json': 'application/json; charset=utf-8',
  '.jsonc': 'application/json; charset=utf-8',
  '.ttf': 'font/ttf',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

/**
 * 规范化并校验请求路径，确保它在 assets 根目录内（防路径穿越）。
 * @returns 规范化后的绝对文件路径；非法（穿越）时返回 undefined
 */
function resolveAsset(root: string, rel: string): string | undefined {
  if (rel.length === 0) return undefined;
  const candidate = normalize(join(root, rel));
  const rootWithSep = root.endsWith(sep) ? root : root + sep;
  if (candidate !== root && !candidate.startsWith(rootWithSep)) return undefined;
  return candidate;
}

/** 在 root 下解析并确认实体存在；非法（穿越）或不存在时返回 undefined */
function resolveExisting(root: string, rel: string): string | undefined {
  const candidate = resolveAsset(root, rel);
  return candidate && existsSync(candidate) ? candidate : undefined;
}

/**
 * 解析单段 Range 头（与上游 dsh-pet runtime/electron-helper/range.js 同语义）。
 *
 * 只接受 `bytes=<start>-<end>`、`bytes=<start>-`、`bytes=-<suffix>` 三种单段形式；
 * 多段、单位不符、语法非法返回 null（回整份 200），起点越界或 start > end 返回
 * 'unsatisfiable'（回 416）。totalBytes 非正数时一律忽略 Range。
 */
export function parseRange(
  header: string | undefined,
  totalBytes: number,
): { start: number; end: number } | 'unsatisfiable' | null {
  if (!header || totalBytes <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!match) return null;
  const startText = match[1];
  const endText = match[2];
  if (startText === '' && endText === '') return null;

  if (startText === '') {
    // 后缀形式：bytes=-N，取末尾 N 字节
    const suffixLength = Number(endText);
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) return null;
    return { start: Math.max(0, totalBytes - suffixLength), end: totalBytes - 1 };
  }

  const start = Number(startText);
  const end = endText === '' ? totalBytes - 1 : Number(endText);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  if (start > end || start >= totalBytes) return 'unsatisfiable';
  return { start, end: Math.min(end, totalBytes - 1) };
}

/**
 * fstat, strong content revision and body all use ONE open descriptor, including seek/Range.
 * Atomic file replacement cannot put a new body under an old version key. In-place writers must
 * still publish atomically: an fd is not a filesystem snapshot (see media-revision.ts).
 * Only a complete video 0-EOF Range becomes 200: persistent Chrome can reuse that first stream;
 * partial/seek remains 206, unsatisfiable remains 416. Non-video Range behavior is unchanged.
 */
async function sendFile(
  req: IncomingMessage,
  res: ServerResponse,
  file: string,
  contentType: string,
  revisions: MediaRevisions,
): Promise<void> {
  let stream: ReturnType<Awaited<ReturnType<typeof open>>['createReadStream']> | undefined;
  let guard: Transform | undefined;
  let release = (): void => {};
  let cancelled = res.destroyed || res.writableEnded;
  const onClose = (): void => {
    cancelled = true;
    stream?.destroy();
    guard?.destroy();
    if (stream) release();
  };
  res.on('close', onClose);
  const handle = await open(file, 'r').catch(() => undefined);
  if (!handle) {
    res.off('close', onClose);
    res.destroy();
    return;
  }
  release = () => {
    void handle.close().catch(() => {});
  };
  try {
    if (cancelled) return;
    const video = contentType.startsWith('video/');
    let stat = await handle.stat({ bigint: true });
    let version = video ? await revisions.version(file, handle, stat, undefined, () => cancelled) : undefined;
    const current = await handle.stat({ bigint: true });
    if (mediaFingerprint(stat) !== mediaFingerprint(current)) version = undefined;
    stat = current;
    if (cancelled) return;
    const total = Number(stat.size);
    const etag = version ? `"${version}"` : undefined;
    const modified = new Date(Number(stat.mtimeMs)).toUTCString();
    const versions = new URL(req.url ?? '/', 'http://localhost').searchParams.getAll('v');
    const requestedVersion = video && versions.length > 0;
    const headers: Record<string, string | number> = {
      'content-type': contentType,
      'accept-ranges': 'bytes',
      'cache-control': video ? (version ? 'private, no-cache' : 'private, no-store') : 'public, max-age=3600',
      ...(video ? { vary: 'Cookie', 'last-modified': modified } : {}),
      ...(etag ? { etag } : {}),
    };
    // A stale/invalid version must never receive the current body, even with conditional headers.
    if (requestedVersion && (versions.length !== 1 || !version || versions[0] !== version)) {
      res.writeHead(409, { ...headers, 'cache-control': 'private, no-store', 'content-length': 0 });
      res.end();
      return;
    }
    if (requestedVersion) headers['cache-control'] = 'private, max-age=31536000, immutable';
    const noneMatch = req.headers?.['if-none-match'];
    const unchanged =
      typeof noneMatch === 'string' &&
      noneMatch.split(',').some((item) => item.trim() === '*' || (etag && item.trim().replace(/^W\//, '') === etag));
    const since = req.headers?.['if-modified-since'];
    if (
      video &&
      (unchanged || (!noneMatch && version && typeof since === 'string' && Date.parse(modified) <= Date.parse(since)))
    ) {
      res.writeHead(304, headers);
      res.end();
      return;
    }
    let rangeHeader = req.headers?.range;
    const ifRange = req.headers?.['if-range'];
    // HTTP dates have one-second precision. A recently modified file is not a strong date
    // validator; conservatively require the RFC's 60-second safety window (also for ctime).
    const strongDate = Math.max(Number(stat.mtimeMs), Number(stat.ctimeMs)) <= Date.now() - 60_000;
    if (
      video &&
      ifRange &&
      (typeof ifRange !== 'string' ||
        (ifRange !== etag && (!strongDate || Date.parse(ifRange) !== Date.parse(modified))))
    )
      rangeHeader = undefined;
    let range = parseRange(rangeHeader, total);
    if (range === 'unsatisfiable') {
      res.writeHead(416, {
        ...headers,
        'cache-control': 'private, no-store',
        'content-range': `bytes */${total}`,
        'content-length': 0,
      });
      res.end();
      return;
    }
    if (video && range?.start === 0 && range.end === total - 1) range = null;
    res.writeHead(range ? 206 : 200, {
      ...headers,
      'content-length': range ? range.end - range.start + 1 : total,
      ...(range ? { 'content-range': `bytes ${range.start}-${range.end}/${total}` } : {}),
    });
    stream = handle.createReadStream({
      autoClose: false,
      start: range?.start ?? 0,
      ...(total > 0 ? { end: range?.end ?? total - 1 } : {}),
    });
    const fingerprint = mediaFingerprint(stat);
    const bodyHash = version && !range ? createHash('sha256') : undefined;
    const expected = range ? range.end - range.start + 1 : total;
    let received = 0;
    let pending: Buffer | undefined;
    // Hold only the final chunk until same-fd fstat (and full-body SHA) confirms no in-place
    // mutation. A failed/truncated stream never finishes its declared Content-Length/cache entry.
    guard = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        received += chunk.length;
        bodyHash?.update(chunk);
        if (pending) this.push(pending);
        pending = chunk;
        callback();
      },
      flush(callback) {
        void handle
          .stat({ bigint: true })
          .then(async (endStat) => {
            let stable = mediaFingerprint(endStat) === fingerprint;
            // rename/unlink can change ctime on the still-open OLD inode without changing bytes.
            // Permit that metadata-only change only when this path no longer names our descriptor.
            if (
              !stable &&
              endStat.dev === stat.dev &&
              endStat.ino === stat.ino &&
              endStat.size === stat.size &&
              endStat.mtimeNs === stat.mtimeNs &&
              endStat.birthtimeNs === stat.birthtimeNs
            ) {
              const named = await pathStat(file, { bigint: true }).catch(() => undefined);
              stable = !named || named.dev !== stat.dev || named.ino !== stat.ino;
            }
            if (received !== expected || !stable || (bodyHash && bodyHash.digest('hex') !== version)) {
              callback(new Error('media changed during streaming'));
              return;
            }
            if (pending) this.push(pending);
            callback();
          })
          .catch(callback);
      },
    });
    stream.on('error', () => {
      guard?.destroy();
      res.destroy();
    });
    guard.on('error', () => res.destroy());
    res.once('finish', release);
    stream.pipe(guard).pipe(res);
  } catch {
    res.destroy();
  } finally {
    if (!stream) {
      await handle.close();
      res.off('close', onClose);
    }
    // Streaming responses release this same FileHandle on finish/close (including cancellation).
  }
}

// 配置的读取/校验/合并/保存全部收敛在 ./config（readAllConfig / saveUserConfig，host 自包含实现，
// 不 import src/shared —— DSH 单文件加载约束）。本文件不再保留任何配置逻辑，只消费成品返回值。

/** 该宠物是否参与桌面模式（Electron 透明窗） */
const isDesktopVisible = (display: unknown): boolean => display === 'desktop' || display === 'both';

/** 发送 JSON 响应（headers 可选：如 no-cache 触发计数） */
function sendJson(res: ServerResponse, status: number, obj: unknown, headers: Record<string, string> = {}): void {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(body),
    ...headers,
  });
  res.end(body);
}

/** 发送纯文本响应（素材 404/400 等显式错误文案） */
function sendText(res: ServerResponse, status: number, body: string): void {
  res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' });
  res.end(body);
}

/** 单次业务路由的应答（WebServer 注册与桌面 Helper 管道共用的同一契约；消费方各自落盘） */
type RouteResult =
  | {
      kind: 'json';
      status: number;
      obj: unknown;
      headers?: Record<string, string>;
      loadMedia?: () => Promise<Record<string, MediaRevision>>;
      loadCapabilities?: () => Promise<unknown>;
    }
  | { kind: 'text'; status: number; body: string }
  | { kind: 'file'; file: string; contentType: string };

/** 收集请求体（文本） */
function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve2, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve2(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// ---------------------------------------------------------------------------
// 额外宠物（pet pack）说明：校验/扫描已收敛到 ./config（readAllConfig 内部逐字段合并），
// 这里不再有 host 侧拷贝——文件宠物与主宠物一样，统一从 readAllConfig 的成品读取。
// ---------------------------------------------------------------------------

/** 宿主插件主体：注册 `/dsh-pet-7340` 前缀路由 + 斜杠命令（/balance /pet /chat）。 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- DSH 注入的 ctx（webServer/locale 等 service 无静态类型）
export function apply(ctx: any): void {
  // 用户数据根：配置与用户素材统一收敛于此（扩展包按 <插件id> 各自建目录）
  const dshHome = resolveDshHome();
  const userRoot = join(dshHome, 'dsh-pet');
  // 用户主配置（可编辑层）与文件宠物目录；配置读取/合并统一走 readAllConfig（./config）。
  // 主配置是 **JSONC**（main-config.jsonc）——与包内默认 config.jsonc 同名同格式：
  // 「同步」写进去的就是带注释的原文，扩展名如实反映内容（旧版 main-config.json 只读回落 + 启动迁移）
  const userConfigPath = join(userRoot, 'main-config.jsonc');
  const legacyUserConfigPath = join(userRoot, 'main-config.json');
  const petConfigDir = join(userRoot, 'pet');
  // 配置路径集（readAllConfig 的唯一输入：内置默认 + 用户主配置 + 文件宠物目录）
  const configPaths: ConfigPaths = {
    defaultFile: join(PACKAGE_ROOT, 'assets', 'config.jsonc'),
    userFile: userConfigPath,
    legacyUserFile: legacyUserConfigPath,
    petDir: petConfigDir,
  };
  // 老用户一次性迁移：main-config.json → main-config.jsonc（重命名，内容一字不动；
  // 新文件已存在则不动旧文件）。失败不影响运行——读取侧对旧路径有回落。
  migrateUserConfig(configPaths, (msg) => console.log('[dsh-pet] ' + msg));
  // 用户动画目录（thumb 播放时优先于包内素材；webm 放 main-animation/webm/，mov（macOS 定制）放 main-animation/mov/）
  const thumbUserRoot = join(userRoot, 'main-animation');
  // 用户表情包目录（碎碎念/对话配图的图片：优先于包内 assets/memes，加图不必改包）
  const memesUserRoot = join(userRoot, 'memes');
  /**
   * 表情包目录链 —— 与动画素材（/thumb）**同一套素材归属语义**：
   *   - `pet/<素材根>-memes/` 存在（种类自带表情包）：**只查它**，池与路由都不回落——
   *     查不到即 404 / 该条目剔除（与 `pet/<素材根>-animation/` 的独占规则逐字一致）；
   *   - 否则：用户目录 `$DSH_HOME/dsh-pet/memes/` 优先，其次包内 `assets/memes/`（逐文件合并，
   *     与「main-animation/<ext> → 包内 assets/<ext>」的主素材链同构）。
   * 池（readMemePool）与路由（/pic/memes）必须走**同一个函数**：池里能选的名字，
   * 路由必须取得到，否则气泡配图会图裂。
   * 素材根一律先过 resolveAsset：它来自 URL 段，Windows 上 %5C 解出的反斜杠不会被
   * rest.split('/') 切开，直接 join 会让 `..\..\x` 逃出用户根读盘（与 /thumb 同一道防线）。
   */
  const memeDirsFor = (assetRoot: string): string[] => {
    const own = resolveAsset(petConfigDir, assetRoot + '-memes');
    if (own !== undefined && existsSync(own)) return [own];
    return [memesUserRoot, PACKAGE_MEMES_DIR];
  };
  // 轮询统一状态（S）：前端 1s 轮询的**唯一**数据源（余额 / 宠物说话）。
  // 所有写入走 state.writeSection / writePet（由它统一更新 counter），见 ./state 的说明。
  const state = new PollStateStore();
  // 碎碎念周期调度的「上次生成时刻」（按宠物）：调度拍据此判断到没到点。
  // 改造前这份节流靠 whisperCache（缓存 + ts 比较），现在"该不该生成"由调度侧决定、
  // "生成结果"直接写 S——多端共享同一句由 S 天然保证，不再需要第二份缓存。
  const lastWhisperAt = new Map<string, number>();
  /** 已告警过「该条目没有碎碎念动画」的条目（每条目只 warning 一次，避免每 5 分钟刷屏） */
  const whisperSkipWarned = new Set<string>();

  // 对话记忆文件（唯一读写方 = 本进程；浏览器/桌面两端都只是客户端 → 同一实例天然共享同一份记忆）。
  // 结构双层：{ <种类桶 assetRoot ?? petId>: { <实例 id>: { messages: ChatMemoryMessage[] } } }
  const memoryPath = join(userRoot, 'memory.json');
  // 对话写操作串行队列：read-modify-write 排队执行，防两端同时对话时交错写盘
  let chatQueue: Promise<void> = Promise.resolve();

  /**
   * 读记忆文件：不存在 → 空；损坏 → 显式报错 + 备份原始文件（绝不静默丢数据）+ 重建空记忆。
   *
   * 「损坏」不只是 JSON 语法错误，还包括**结构不合法**（上游 f913c23）：
   * 根是数组、桶不是对象、条目不是对象、messages 不是数组 —— 这些都是"合法 JSON 但形状不对"，
   * 旧实现照单全收，随后 GET /chat 的 `messages.slice()` 直接抛 `slice is not a function`，
   * 单次坏数据会把整条对话接口打挂。这里统一按损坏处理（备份 + 空记忆），
   * 并把**形状不合法的部分就地摘掉**，不让它污染后续读写。
   */
  const readMemory = async (): Promise<MemoryStore> => {
    let raw: string;
    try {
      raw = await readFile(memoryPath, 'utf8');
    } catch {
      return {}; // 文件不存在 = 尚无记忆
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch (e) {
      console.error(
        `dsh-pet: 记忆文件损坏已备份（对话将从头开始）：${memoryPath}（${e instanceof Error ? e.message : String(e)}）`,
      );
      await backupBrokenMemory(raw);
      return {};
    }
    // 根不是普通对象（数组/null/标量）→ 整份按损坏处理（备份原文，方便用户捞回）
    if (!isPlainObject(parsed)) {
      console.error(`dsh-pet: 记忆文件结构非法（根不是对象）已备份（对话将从头开始）：${memoryPath}`);
      await backupBrokenMemory(raw);
      return {};
    }
    // 局部坏形状（坏桶/坏条目/messages 非数组）→ 就地清理，数据本身还在就不整份备份
    const { clean, repaired } = sanitizeMemoryStore(parsed);
    if (repaired) {
      console.error(`dsh-pet: 记忆文件局部结构非法，已按新会话处理坏分桶/坏条目：${memoryPath}`);
    }
    return clean;
  };

  /** 备份一份读不动的记忆原文（失败仅告警，不阻断调用方） */
  const backupBrokenMemory = async (raw: string): Promise<void> => {
    try {
      await mkdir(userRoot, { recursive: true });
      await writeFile(`${memoryPath}.bak-${Date.now()}`, raw, 'utf8');
    } catch {
      /* 备份失败仅告警，不阻断 */
    }
  };

  const writeMemory = async (mem: Record<string, Record<string, { messages: ChatMemoryMessage[] }>>): Promise<void> => {
    await mkdir(userRoot, { recursive: true });
    await writeFile(memoryPath, JSON.stringify(mem, null, 2), 'utf8');
  };

  /** 把一次读写封进串行队列（同进程内防交错），返回 fn 的结果 */
  const withMemoryLock = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chatQueue.then(fn, fn);
    chatQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  };

  // ---- 配置消费：唯一入口 readAllConfig（./config）——返回值绝对正确，这里只读字段，零校验 ----

  /** 某宠物的最终人设 system：所属条目（非文件宠物 → main 条目）的 whisperPrompt（合并器已填默认）
   *  + 无条件追加一句名字声明（name，缺失已按 id）——碎碎念与对话共用同一拼装。
   *  + 末尾追加一行**时间背景**（time-context.ts：日期/星期/时刻/时段/工作日或周末）：
   *    碎碎念与对话各自每次生成都会重新走这里，所以拿到的永远是**当前**时刻，不需要额外的刷新机制；
   *    非法 Date 时它为空串，此时整行不加（宁可没有时间信息，也不把 NaN 拼进提示词）。 */
  const petSystemPrompt = (petId: string, cfg: Record<string, Record<string, unknown>>): string => {
    const found = findPetInstance(cfg, petId);
    const conf = found ? found.conf : (cfg.main ?? {});
    const prompt = typeof conf.whisperPrompt === 'string' ? conf.whisperPrompt : '';
    const name = found ? String(found.pet.name || found.pet.id || petId) : petId;
    const nameLine = '你的名字是“' + name + '”。';
    const base = prompt ? prompt + '\n' + nameLine : nameLine;
    const time = timeContextOf(new Date());
    return time ? base + '\n' + time : base;
  };

  /** 对话记忆轮数（1 轮 = 1 问 1 答）：所属条目/主条目的 chatMemoryRounds（合并器已填默认非负数字） */
  const memoryRounds = (petId: string, cfg: Record<string, Record<string, unknown>>): number => {
    const found = findPetInstance(cfg, petId);
    const v = Number(found?.conf.chatMemoryRounds ?? cfg.main?.chatMemoryRounds);
    return Number.isFinite(v) && v >= 0 ? Math.floor(v) : 5;
  };

  /** 生成/返回某宠物的一句碎碎念（周期 GET 与菜单手动触发共用的同一逻辑）：
   *  每只宠物独立生成（所属条目的人设）。生成成功就写进 S 的 pets.<id>.say——
   *  碎碎念 / 命令气泡 / 对话回复在前端本来就是**同一条展示链路**（同一个 triggerWhisper、
   *  同一个气泡槽、同一批 events.whisper 动画），所以合并成同一个叶子；"周期内不重复"由
   *  调度侧的 lastWhisperAt 保证，不再需要一份 whisperCache（多端共享也由 S 天然保证）。
   *  配图（whisperImageEnabled 开启时）：从表情包池**随机抽 1 张**，把描述注入指令并随文本一起写。 */
  const publishWhisper = async (petIdInput: string): Promise<boolean> => {
    const cfg = readAllConfig(configPaths);
    // petId 归一化：调用方漏传（空串/纯空白）或传了不存在的 id 时，一律落到**真实存在的**
    // 那只宠物上。原实现虽然也用 main 的配置去生成，却把 **空串** 当键写进 S 的 pets.<id>.say ——
    // state 里于是多出一个 id 为空串的幽灵宠物（前端按 id 建精灵，表现为一只无配置的野精灵）。
    const foundInput = petIdInput ? findPetInstance(cfg, petIdInput) : undefined;
    const inputId = foundInput ? String(foundInput.pet.id ?? '') : '';
    const petId = inputId || firstPetId(cfg) || 'main';
    const found = foundInput ?? findPetInstance(cfg, petId);
    const conf = found ? found.conf : (cfg.main ?? {});
    const entry = found ? found.entry : 'main';
    // 前置门：该条目必须**真的有碎碎念说话动画**（animations.events.whisper 非空）。
    //
    // 为什么必须挡：碎碎念的展示是「说话动画 + 气泡」两件套。角色素材包里除 main 与
    // ojousama，其余角色都没有 whisper 动画池 —— 一旦有人在设置页把它们的「碎碎念」打开，
    // 生成出来的话会写进 S、气泡弹出来，但动画无处可播（前端只能 console.error 后什么也不做），
    // 表现为「只有气泡没有动作」。碎碎念是 main 的专属能力，这里显式挡住不生成。
    const whisperPool = (conf.animations as { events?: { whisper?: unknown } } | undefined)?.events?.whisper;
    if (!Array.isArray(whisperPool) || whisperPool.length === 0) {
      if (!whisperSkipWarned.has(entry)) {
        whisperSkipWarned.add(entry);
        console.warn(
          '[dsh-pet] 条目「' + entry + '」没有碎碎念说话动画（animations.events.whisper 为空），已跳过碎碎念生成',
        );
      }
      return false;
    }
    const system = petSystemPrompt(petId, cfg);
    // 配图：全局开关关闭 / 池为空 / 池内图片全缺失 → 纯文本（不报错，退化为原行为）
    const meme = conf.whisperImageEnabled === true ? pickMeme(readMemePool(conf.memes, memeDirsFor(entry))) : undefined;
    // 模型：条目配置的 whisperModel 优先（留空 = 不指定）；生成侧失败会回落到当前对话的模型重试一次
    const result = await generateWhisper(ctx, system, meme, configuredModel(conf, 'whisperModel'));
    if (!result.ok) {
      // 失败**不写 S**（与改造前一致：静默跳过 + console.warn，不伪造文案、不弹错误气泡）
      console.warn(
        '[dsh-pet] 碎碎念生成失败 pet=' +
          petId +
          ' reason=' +
          result.reason +
          (result.message ? ' ' + result.message : ''),
      );
      return false;
    }
    state.writePet(petId, 'say', result.image ? { text: result.text, image: result.image } : { text: result.text });
    return true;
  };

  /** 与某只宠物对话：截取最近记忆 → 生成回复 → 写入记忆 → 把回复写进 S 的 pets.<id>.say。
   *  供 POST /chat（动作端点）与 /chat 命令共用同一条路径（锁内读写，防两端交错写盘）。
   *  配图（chatImageEnabled 开启时）：把表情包清单交给模型按语境选一张，命中池内才随回复写回。 */
  const chatWithPet = async (
    petId: string,
    text: string,
  ): Promise<{ ok: true } | { ok: false; reason: 'provider-missing' | 'generate-error'; message?: string }> =>
    withMemoryLock(async () => {
      const cfg = readAllConfig(configPaths);
      const rounds = memoryRounds(petId, cfg);
      const found = findPetInstance(cfg, petId);
      const conf = (found ?? { conf: cfg.main ?? {} }).conf;
      // 人设：所属条目的 whisperPrompt（合并器已填默认）+ 名字声明（与碎碎念同一拼装）
      const system = petSystemPrompt(petId, cfg);
      // 配图：开关关闭 → 空池（指令与解析都不介入，与旧行为逐字一致）；目录链按所属条目取。
      // 张数上限（chatImageLimit，0 = 不限制）：整张清单每条消息都要附，截断后费用上限可控。
      const pool =
        conf.chatImageEnabled === true
          ? limitPool(readMemePool(conf.memes, memeDirsFor(found?.entry ?? 'main')), Number(conf.chatImageLimit))
          : [];
      const mem = await readMemory();
      const bucketKey = found?.entry ?? petId;
      const bucket = (mem[bucketKey] ??= {});
      const entry = (bucket[petId] ??= { messages: [] });
      // rounds = 0（用户关掉历史）→ 空历史；否则截尾部 rounds 轮（1 轮 = 1 问 1 答）。
      // 不能写 slice(-rounds * 2)：-0 在 JS 里 === 0，slice(-0) 返回整个数组而不是空。
      const list = sliceMemoryRounds(entry.messages, rounds);
      // 模型：条目配置的 chatModel 优先（留空 = 不指定）；生成侧失败会回落到当前对话的模型重试一次
      const generated = await generateChat(ctx, system, list, text, pool, configuredModel(conf, 'chatModel'));
      if (!generated.ok) return generated;
      const now = Date.now();
      entry.messages.push({ role: 'user', content: text, ts: now });
      // 记忆只存正文（配图属展示层，不进上下文——否则下次请求会把标记当历史读回去）
      entry.messages.push({ role: 'assistant', content: generated.text, ts: now });
      await writeMemory(mem);
      // 回复写进 S（与碎碎念同一个叶子：前端本来就是同一条展示链路）
      state.writePet(
        petId,
        'say',
        generated.image ? { text: generated.text, image: generated.image } : { text: generated.text },
      );
      return { ok: true as const };
    });

  /**
   * 当前生效宠物列表 = readAllConfig 成品拍平（main + 文件宠物全部条目；合并器已保证 id 唯一、
   * 字段填满），命令与桌面模式都从这里取。
   */
  const effectivePetList = (): Record<string, unknown>[] => flattenPetList(readAllConfig(configPaths));

  /** 余额刷新周期（秒）：成品 main 条目的 eventsRefreshSec.balance（合并器已填默认；非法兜底 1800） */
  const balancePeriodSec = (cfg: Record<string, Record<string, unknown>>): number => {
    const ers = cfg.main?.eventsRefreshSec as Record<string, unknown> | undefined;
    const n = Number(ers?.balance);
    return Number.isFinite(n) && n > 0 ? n : 1800;
  };

  /** 碎碎念周期（秒）：该宠物**所属条目**的 eventsRefreshSec.whisper（合并器已填默认；非法兜底 300） */
  const whisperPeriodSec = (cfg: Record<string, Record<string, unknown>>, petId: string): number => {
    const conf = (findPetInstance(cfg, petId) ?? { conf: cfg.main ?? {} }).conf;
    const ers = conf.eventsRefreshSec as Record<string, unknown> | undefined;
    const n = Number(ers?.whisper);
    return Number.isFinite(n) && n > 0 ? n : 300;
  };

  /**
   * 刷新余额并写入 S —— host 侧**唯一**的余额查询点。
   *
   * 改造前是每个客户端各自按自己的定时器去查（浏览器一个 + 桌面每窗口一个）：同一份外部 API
   * 被重复请求、两端还可能看到新旧不一致的数据。现在只有这里查，两端都从 /state 读同一份结果。
   *
   * 失败也写进 S（reason 区分 unsupported / credential-missing / fetch-error），但前端**不呈现** ——
   * 精简后失败一律静默（用户明确不要「无法获取额度」这类打扰），原因只留在 S 里供排障。
   *
   * @param manual 这次刷新是不是"用户要的"（/balance 命令、桌面「查看余额」菜单）。
   *   标记随数据一起写进叶子，仅供排查区分；不影响展示。
   */
  const refreshBalance = async (manual = false): Promise<void> => {
    const mark = <T>(v: T): T | (T & { manual: true }) => (manual ? { ...v, manual: true } : v);
    try {
      const sel = ctx.agentDefaultModel.currentSelection();
      const result = await queryBalance(sel.provider, async (ref) => {
        const rc = await ctx.credentials.resolve(credentialRef(ref));
        return rc?.value;
      });
      state.writeSection('balance', mark(result));
    } catch (e) {
      state.writeSection(
        'balance',
        mark({
          ok: false,
          provider: 'unknown',
          reason: 'fetch-error',
          message: e instanceof Error ? e.message : String(e),
        }),
      );
    }
  };

  /**
   * 当前交互桌宠 id：有效宠物列表的第一只（配置顺序）。
   *
   * 精简前这里还会记住 `/pet` 命令选中的目标；斜杠命令已随 DSH 集成一起删除，
   * 「当前桌宠」不再有可选状态 —— `/broadcast`、`/anim` 不传 pet 时一律落到第一只，
   * 要指定具体宠物就显式传 `?pet=<id>`（接口本来就支持）。
   * 读不到配置（安装损坏）时返回空串，调用方按"没有可交互桌宠"处理。
   */
  const resolveActivePetId = (): string => {
    try {
      const eff = effectivePetList();
      return eff.length === 0 ? '' : String(eff[0].id);
    } catch {
      return '';
    }
  };

  let hasDesktopPet = false;
  const refreshDesktop = (): void => {
    hasDesktopPet = false;
    try {
      hasDesktopPet = effectivePetList().some((p) => isDesktopVisible(p.display));
    } catch (e) {
      ctx.logger?.warn?.(`[dsh-pet] 宠物配置非法，桌面模式已跳过：${e instanceof Error ? e.message : String(e)}`);
    }
  };
  refreshDesktop();

  /** 桌面可见宠物列表（[{id,size}]）：透传 Helper 决定创建几个局部窗口（每宠物一个）。 */
  const desktopPetList = (): Array<{ id: string; size: number }> => {
    try {
      return effectivePetList()
        .filter((p) => isDesktopVisible(p.display))
        .map((p) => ({ id: String(p.id), size: Number(p.size) }));
    } catch {
      return [];
    }
  };

  let helper: HelperProcess | undefined;
  let startRetryTimer: NodeJS.Timeout | undefined;
  let electronEnsure: Promise<void> | undefined;
  let disposed = false;
  /** 「无图形环境」提示只在进程生命周期内打一次，避免守护循环刷屏 */
  let displayWarned = false;

  /** 用已确认存在的 Electron 路径拉起桌面 Helper（每只桌面宠物一个局部小窗口）。 */
  const launchHelper = (electronPath: string | undefined): void => {
    if (helper || disposed) return;
    if (!hasDesktopPet) return; // 无宠物显示在桌面（display 含 desktop/both）：不启动
    const port = typeof ctx.webServer?.port === 'number' ? ctx.webServer.port : 0;
    if (!port || port <= 0) {
      // webServer 可能尚未完成监听（OS 分配端口时 port 短暂为 0）：延迟重试。
      if (!startRetryTimer) {
        startRetryTimer = setTimeout(() => {
          startRetryTimer = undefined;
          launchHelper(electronPath);
        }, 500);
        startRetryTimer.unref?.();
      }
      return;
    }
    const origin = `http://127.0.0.1:${port}`;
    // 右键「打开网站」交出去的就是宿主自己的 origin —— 本插件不再依赖 DSH 的 connection 服务
    // （那是给 DSH 的令牌/Cookie 换发用的；独立模式与精简后的形态都直接用明文 origin）。
    const siteUrl = origin;
    // 桌面渲染端也从同一份 handlePetRoute 拿成品配置（每只宠物一个局部小窗口；经管道，不走 HTTP——
    // DSH Desktop 2.0.3+ 会拦插件自拉进程的裸 HTTP 请求，浏览器访问闸门只放行带令牌的请求）
    const configUrl = `${origin}${ROUTE_PREFIX}/config`;
    helper = new HelperProcess(
      {
        electronPath,
        env: {
          DSH_PET_CONFIG_URL: configUrl,
          // 已鉴权站点 URL（含本进程启动令牌）：只供 helper 的「打开网站」使用，任何日志都不许出现它
          DSH_PET_SITE_URL: siteUrl,
          DSH_PET_SCALE: '1',
          // 打开 bridge 协议：main.js 注册 dsh-pet-bridge scheme，把渲染端请求经管道转给宿主
          DSH_PET_BRIDGE: '1',
          // 每只桌面宠物一个局部小窗口：透传宠物列表（[{id,size}]）
          DSH_PET_PETS: JSON.stringify(desktopPetList()),
        },
        // bridge 协议处理器 = HTTP 路由同一份 handlePetRoute（业务逻辑唯一，两端天然一致）；
        // 素材过文件路径（main.js 自行读盘），json/text 过 body
        bridgeHandler: async (req) => {
          const result = await handlePetRoute(req.url ?? '/', req.method ?? 'GET', req.body);
          if (result.kind === 'file') {
            // file 分支恒 200（404/400 已由 text 分支表达）
            return { id: req.id, status: 200, contentType: result.contentType, file: result.file };
          }
          if (result.kind === 'text') {
            return { id: req.id, status: result.status, contentType: 'text/plain; charset=utf-8', body: result.body };
          }
          return {
            id: req.id,
            status: result.status,
            contentType: 'application/json; charset=utf-8',
            body: JSON.stringify(result.obj),
          };
        },
      },
      ctx.logger ?? console,
    );
    try {
      helper.start();
      ctx.logger?.info?.(`dsh-pet desktop helper started (config: ${configUrl})`);
    } catch (e) {
      ctx.logger?.warn?.(`dsh-pet desktop helper start failed: ${e instanceof Error ? e.message : String(e)}`);
      helper = undefined;
    }
  };

  /** 拉起桌面 Helper：先探测本机 Electron；缺失时进程内异步下载
   *  （不 spawn 子进程，CLI node 与 DSH Desktop 均适用），下载完成后自动拉起。 */
  const startHelper = (): void => {
    if (helper || electronEnsure || disposed) return;
    if (!hasDesktopPet) return; // 无宠物显示在桌面（display 含 desktop/both）：不启动
    // 无图形显示环境（Linux 服务器 / 容器）：直接放弃，不探测、不下载、不拉起。
    // 否则 Electron 会「拉起即崩」，被守护循环反复重启并刷满 core dump。
    if (!hasGraphicalDisplay()) {
      if (!displayWarned) {
        displayWarned = true;
        ctx.logger?.warn?.(
          '[dsh-pet] 未检测到图形显示环境（DISPLAY/WAYLAND_DISPLAY 均为空），已跳过桌面宠物。' +
            '浏览器内宠物不受影响；如需在服务器上启用桌面模式，请配置 Xvfb 后设置 DSH_PET_DESKTOP_FORCE=1。',
        );
      }
      return;
    }
    const found = resolveElectronPath();
    if (found) {
      launchHelper(found);
      return;
    }
    console.warn(`[dsh-pet] Electron not found, downloading to ${defaultElectronExe()} ...`);
    electronEnsure = ensureElectronDownload()
      .then((path) => {
        if (path) {
          launchHelper(path);
        } else {
          console.warn(
            '[dsh-pet] Electron download failed; desktop pet unavailable. Set DSH_PET_ELECTRON_PATH and restart, or retry later.',
          );
        }
      })
      .finally(() => {
        electronEnsure = undefined;
      });
  };

  /** 停止桌面 Helper（保留配置，可再次拉起）。宿主退出/插件卸载路径：不等它退干净（见 stopAndWait）。 */
  const stopHelper = (reason = 'settings-change'): void => {
    if (startRetryTimer) {
      clearTimeout(startRetryTimer);
      startRetryTimer = undefined;
    }
    helper?.stop(reason);
    helper = undefined;
  };

  /** 停止并**等旧 helper 真正退出**：配置变更触发的"停旧起新"专用（issue #64）。 */
  const stopHelperAndWait = async (reason: string): Promise<void> => {
    if (startRetryTimer) {
      clearTimeout(startRetryTimer);
      startRetryTimer = undefined;
    }
    const old = helper;
    helper = undefined;
    await old?.stopAndWait(reason);
  };

  /**
   * 宠物配置（display / size 等）变更后：重解析桌面宠物，**等旧 helper 退出**再拉起新的。
   *
   * 为什么要等（issue #64）：Electron 收到 SIGTERM 后关窗是异步的（几百 ms 起），"发完 kill 就 spawn
   * 新进程"会让旧窗口（旧大小）与新窗口（新大小）短暂共存——用户看到的就是"改完大小冒出来第二只宠物"。
   * 为什么要串行：连续保存会触发多次重启，两次重启交错同样会同时拉起两个 helper，所以用队列串起来。
   * 队列自身绝不留下 rejected 状态，否则后续保存再也不会重启 helper。
   */
  let desktopSyncQueue: Promise<void> = Promise.resolve();
  const syncDesktop = (): Promise<void> => {
    desktopSyncQueue = desktopSyncQueue
      .then(async () => {
        refreshDesktop();
        await stopHelperAndWait('desktop-config-change');
        startHelper();
      })
      .catch((e: unknown) => {
        ctx.logger?.warn?.(`[dsh-pet] 重启桌面 Helper 失败：${e instanceof Error ? e.message : String(e)}`);
      });
    return desktopSyncQueue;
  };

  /** 扩展名 → 素材子目录名（webm → webm/，mov → mov/；其余落在动画目录平级放行） */
  const animSubdirFor = (ext: string): string => (ext === '.mov' ? 'mov' : 'webm');

  /** 包内动画素材根：按扩展名取子目录（webm/ 随包发布；mov/ 不存在时为 404 兜底，仅 macOS 自维护）。 */
  const assetRootFor = (ext: string): string => join(PACKAGE_ROOT, 'assets', animSubdirFor(ext));

  /** 用户动画根：按扩展名取子目录（main-animation/webm 或 main-animation/mov）。 */
  const userRootFor = (ext: string): string => join(thumbUserRoot, animSubdirFor(ext));

  /** 角色项目优先于legacy素材；有独占归属时缺文件绝不借用主素材。 */
  const animationFile = (root: string, name: string, ext: string, allowMainFallback: boolean): string | undefined => {
    if (!root || ID_FORBIDDEN.test(root)) return undefined;
    try {
      const project = resolveAsset(join(userRoot, 'characters'), root);
      const legacy = resolveAsset(petConfigDir, root + '-animation');
      const own =
        project && existsSync(project) && statSync(project).isDirectory()
          ? join(project, 'animations')
          : legacy && existsSync(legacy)
            ? legacy
            : undefined;
      // 真实路径必须仍属于声明的角色，不能只凭“仍在用户根内”接受另一角色的链接。
      const within = (parent: string, child: string): boolean => {
        const rel = relative(parent, child);
        return rel.length > 0 && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
      };
      let canonicalOwn: string | undefined;
      if (own) {
        canonicalOwn = realpathSync(own);
        const characters = join(userRoot, 'characters');
        const canonicalCharacters = existsSync(characters)
          ? realpathSync(characters)
          : join(realpathSync(userRoot), 'characters');
        const expectedProject = join(canonicalCharacters, root);
        if (project && existsSync(project) && statSync(project).isDirectory()) {
          if (relative(expectedProject, realpathSync(project)) !== '' || !within(expectedProject, canonicalOwn))
            return undefined;
        } else {
          const expectedLegacy = join(realpathSync(petConfigDir), root + '-animation');
          if (
            relative(expectedLegacy, canonicalOwn) !== '' &&
            relative(join(expectedProject, 'animations'), canonicalOwn) !== ''
          )
            return undefined;
        }
      }
      const candidates = own
        ? [resolveExisting(own, name)]
        : allowMainFallback
          ? [resolveExisting(userRootFor(ext), name), resolveExisting(assetRootFor(ext), name)]
          : [];
      for (const file of candidates) {
        if (!file) continue;
        try {
          const real = realpathSync(file);
          const roots = [userRoot, join(PACKAGE_ROOT, 'assets')].filter(existsSync).map((dir) => realpathSync(dir));
          if (
            statSync(file).isFile() &&
            roots.some((dir) => within(dir, real)) &&
            (!canonicalOwn || within(canonicalOwn, real))
          )
            return file;
        } catch {
          /* 消失或不可读的资源不是可用预览 */
        }
      }
      return undefined;
    } catch {
      return undefined;
    }
  };

  let capabilityScanActive = false;
  /** Own configured assets only. No hashing, no media-map inference, and no work inside configQueue. */
  const roleInventory = async (snapshot: Readonly<Record<string, Record<string, unknown>>>, signal?: AbortSignal) => {
    type Asset = { state: 'present' | 'missing' | 'unknown'; bytes?: number };
    const entries: Record<
      string,
      ReturnType<typeof roleDeclarations> & { assets: Record<string, Record<string, Asset>> }
    > = Object.create(null);
    const busy = capabilityScanActive;
    if (!busy) capabilityScanActive = true;
    const deadline = Date.now() + 1500;
    let probes = 0;
    let records = 0;
    let pendingStats = 0;
    let scanFinished = false;
    const releaseSlot = (): void => {
      if (!busy && scanFinished && pendingStats === 0) capabilityScanActive = false;
    };
    let complete = !busy;
    let entryCount = 0;
    const statWithinBudget = (file: string) =>
      new Promise<import('node:fs').Stats | null>((done) => {
        let finished = false;
        const finish = (value: import('node:fs').Stats | null): void => {
          if (finished) return;
          finished = true;
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          done(value);
        };
        const onAbort = () => finish(null);
        const timer = setTimeout(onAbort, Math.max(1, deadline - Date.now()));
        signal?.addEventListener('abort', onAbort, { once: true });
        if (signal?.aborted) {
          finish(null);
          return;
        }
        pendingStats++;
        void pathStat(file).then(
          (info) => {
            pendingStats--;
            finish(info);
            releaseSlot();
          },
          () => {
            pendingStats--;
            finish(null);
            releaseSlot();
          },
        );
      });
    try {
      for (const [entry, conf] of Object.entries(snapshot)) {
        if (++entryCount > 128) {
          complete = false;
          break;
        }
        const declared = roleDeclarations(conf.animations);
        const assets: Record<string, Record<string, Asset>> = Object.create(null);
        entries[entry] = { ...declared, assets };
        if (declared.truncated) complete = false;
        const pets = Array.isArray(conf.pets) ? conf.pets : [];
        if (pets.length > 128) complete = false;
        const roots = new Set<string>();
        for (const pet of pets.slice(0, 128)) {
          if (!isPlainObject(pet)) continue;
          const root = typeof pet.assetRoot === 'string' && pet.assetRoot ? pet.assetRoot : entry;
          if (roots.size < 16 || roots.has(root)) roots.add(root);
          else complete = false;
        }
        if (!roots.size) roots.add(entry);
        for (const root of roots) {
          const byName: Record<string, Asset> = Object.create(null);
          assets[root] = byName;
          for (const name of declared.names) {
            if (records++ >= 2048) {
              complete = false;
              break;
            }
            if (busy || signal?.aborted || Date.now() >= deadline || probes >= 512) {
              byName[name] = { state: 'unknown' };
              complete = false;
              continue;
            }
            if (++probes % 8 === 0) await yieldTurn();
            const file = animationFile(root, name + '.webm', '.webm', root === 'main');
            if (!file) {
              byName[name] = { state: 'missing' };
              continue;
            }
            const info = await statWithinBudget(file);
            if (!info) {
              byName[name] = { state: 'unknown' };
              complete = false;
            } else byName[name] = info.isFile() ? { state: 'present', bytes: info.size } : { state: 'missing' };
          }
        }
      }
      return {
        version: 1,
        scope: 'configured-assets',
        complete,
        budget: { maxProbes: 512, maxRecords: 2048, maxDurationMs: 1500, probes },
        entries,
      };
    } finally {
      scanFinished = true;
      releaseSlot();
    }
  };

  const mediaRevisions = new MediaRevisions();

  let mediaScanActive = false;
  /** Optional scan of an already captured snapshot, NEVER inside the config queue. */
  const petMedia = async (
    config: Readonly<Record<string, Record<string, unknown>>>,
    signal?: AbortSignal,
  ): Promise<Record<string, MediaRevision>> => {
    const media: Record<string, MediaRevision> = Object.create(null);
    // Keep one cold hash slot available for foreground video. A detached slow read still owns
    // this scan slot until its descriptor closes, rather than spawning more abandoned scans.
    if (mediaScanActive || signal?.aborted) return media;
    mediaScanActive = true;
    const controller = new AbortController();
    const cancelled = (): boolean => controller.signal.aborted;
    const stop = (): void => controller.abort();
    const stopped = new Promise<Record<string, MediaRevision>>((resolve) => {
      controller.signal.addEventListener('abort', () => resolve(media), { once: true });
    });
    signal?.addEventListener('abort', stop, { once: true });
    const timer = setTimeout(stop, 5000);
    timer.unref?.();
    const scan = async (): Promise<Record<string, MediaRevision>> => {
      const budget = { remaining: MEDIA_SCAN_BYTES };
      const seen = new Set<string>();
      // Bound even missing-file probes; configured but absent assets cannot make a scan unbounded.
      let probes = 0;
      for (const [entry, conf] of Object.entries(config)) {
        if (cancelled()) return media;
        const animations = conf.animations as Record<string, unknown> | undefined;
        const names = new Set<string>();
        let values = 0;
        const add = (value: unknown, depth = 0): void => {
          if (names.size >= MAX_MEDIA_ENTRIES || ++values > MAX_MEDIA_ENTRIES * 8) return;
          if (Array.isArray(value) && depth < 2) {
            for (const item of value.slice(0, MAX_MEDIA_ENTRIES)) add(item, depth + 1);
          } else if (
            typeof value === 'string' &&
            value.length > 0 &&
            value.length <= 255 &&
            !ID_FORBIDDEN.test(value) &&
            !/[*?"<>|]/.test(value) &&
            !value.includes('..')
          )
            names.add(value);
        };
        for (const key of ['idle', 'turn', 'drag', 'clicks']) add(animations?.[key]);
        const moves = animations?.moves as { actions?: Array<{ name?: unknown }> } | undefined;
        for (const action of (moves?.actions ?? []).slice(0, MAX_MEDIA_ENTRIES)) add(action.name);
        for (const category of ((animations?.categories ?? []) as Array<{ actions?: unknown }>).slice(
          0,
          MAX_MEDIA_ENTRIES,
        ))
          add(category.actions);
        for (const pool of Object.values((animations?.events ?? {}) as Record<string, unknown>).slice(
          0,
          MAX_MEDIA_ENTRIES,
        ))
          add(pool);
        for (const suite of (Array.isArray(animations?.sleep) ? animations.sleep : []).slice(0, 32)) {
          if (!suite || typeof suite !== 'object' || Array.isArray(suite)) continue;
          const stages = suite as Record<string, unknown>;
          add(stages.start);
          add(stages.loop);
          add(stages.end);
        }
        for (const pet of (Array.isArray(conf.pets) ? conf.pets : []) as Record<string, unknown>[]) {
          const root = typeof pet.assetRoot === 'string' && pet.assetRoot ? pet.assetRoot : entry;
          for (const name of names)
            for (const ext of ['.webm', '.mov']) {
              const url = `${ROUTE_PREFIX}/thumb/${encodeURIComponent(root)}/${encodeURIComponent(name)}${ext}`;
              if (seen.has(url)) continue;
              seen.add(url);
              if (cancelled() || ++probes > MAX_MEDIA_ENTRIES * 4 || Object.keys(media).length >= MAX_MEDIA_ENTRIES)
                return media;
              if (probes % 8 === 0) await yieldTurn();
              if (cancelled()) return media;
              const file = animationFile(root, name + ext, ext, root === 'main');
              if (!file) continue;
              try {
                const handle = await open(file, 'r');
                try {
                  if (cancelled()) return media;
                  const stat = await handle.stat({ bigint: true });
                  const version = await mediaRevisions.version(file, handle, stat, budget, cancelled);
                  if (!cancelled() && version)
                    media[url] = { version, size: Number(stat.size), contentType: MIME[ext] };
                } finally {
                  await handle.close();
                }
              } catch {
                /* optional metadata must never break config */
              }
            }
        }
      }
      return media;
    };
    const scanning = scan()
      .catch(() => media)
      .finally(() => {
        mediaScanActive = false;
      });
    try {
      // An uncancellable OS read may finish later, but must not hold the metadata response or
      // config queue hostage. Its finally still closes its own fd and releases its hash slot.
      return await Promise.race([scanning, stopped]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
      stop();
    }
  };

  const petPreviews = (
    config: Readonly<Record<string, Record<string, unknown>>>,
  ): Record<string, { url: string; assetRoot: string; name: string } | null> => {
    const out: Record<string, { url: string; assetRoot: string; name: string } | null> = Object.create(null);
    for (const [entry, conf] of Object.entries(config)) {
      const animations = conf.animations as { idle?: unknown[] } | undefined;
      const idle = Array.isArray(animations?.idle) ? animations.idle : [];
      const name = idle.find(
        (value): value is string =>
          typeof value === 'string' &&
          value.length > 0 &&
          !ID_FORBIDDEN.test(value) &&
          !/[*?"<>|]/.test(value) &&
          !value.includes('..'),
      );
      for (const pet of (Array.isArray(conf.pets) ? conf.pets : []) as Record<string, unknown>[]) {
        const key = JSON.stringify([entry, String(pet.id)]);
        out[key] = null;
        const assetRoot = typeof pet.assetRoot === 'string' && pet.assetRoot ? pet.assetRoot : entry;
        if (!name || !animationFile(assetRoot, name + '.webm', '.webm', assetRoot === 'main')) continue;
        out[key] = {
          assetRoot,
          name,
          url: `${ROUTE_PREFIX}/thumb/${encodeURIComponent(assetRoot)}/${encodeURIComponent(name)}.webm`,
        };
      }
    }
    return out;
  };

  // 配置请求覆盖完整「读 → 改 → 写」：下一次更新必须读到前一次写完之后的内容，否则两次并发
  // 保存会各自读到同一份旧配置、最后写入的那次把另一次整份覆盖掉（用户表现为"改了 A 丢了 B"）。
  // GET /config 与 /config/meta 的配置快照同样排队，避免写入尚未落盘时读到半份配置。
  // meta 可选素材扫描必须在快照返回、队列释放之后执行，冷哈希不能阻塞配置读写。
  let configQueue: Promise<void> = Promise.resolve();

  /** 单次业务路由(WebServer 注册 → HTTP 落盘 / 桌面 Helper 管道 → scheme 应答,共用同一份实现):
   *  输入只需 rawUrl(/dsh-pet-7340/... + 查询) + method + body 文本;返回 RouteResult(JSON/文本/文件),
   *  消费方各自落盘——业务逻辑只有一份,两端天然一致(硬契约:浏览器/桌面行为严格对齐)。 */
  const handlePetRoute = async (
    rawUrl: string,
    method: string,
    body?: string,
    signal?: AbortSignal,
  ): Promise<RouteResult> => {
    const url = new URL(rawUrl, 'http://localhost');
    const rest = decodeURIComponent(url.pathname.slice(ROUTE_PREFIX.length + 1));
    const run = (): Promise<RouteResult> => dispatchPetRoute(url, rest, method, body, signal);
    if (
      rest === 'config' ||
      rest === 'config/meta' ||
      rest === 'config/file' ||
      rest === 'config/entry' ||
      rest === 'config/capabilities' ||
      rest === 'pet-display' ||
      rest === 'pet-update' ||
      rest === 'pet-clone' ||
      rest === 'pet-clone-remove'
    ) {
      const pending = configQueue.then(run, run);
      // 队列自身永不 reject：一次失败不能让后续请求全部挂掉
      configQueue = pending.then(
        () => undefined,
        () => undefined,
      );
      const result = await pending;
      if (result.kind === 'json' && result.loadMedia && isPlainObject(result.obj)) {
        const loadMedia = result.loadMedia;
        delete result.loadMedia;
        result.obj.media = await loadMedia().catch(() => ({}));
      }
      if (result.kind === 'json' && result.loadCapabilities) {
        const load = result.loadCapabilities;
        delete result.loadCapabilities;
        result.obj = await load().catch(() => ({
          version: 1,
          scope: 'configured-assets',
          complete: false,
          budget: { maxProbes: 512, maxRecords: 2048, maxDurationMs: 1500, probes: 0 },
          entries: {},
          reason: 'unavailable',
        }));
      }
      return result;
    }
    return run();
  };

  const dispatchPetRoute = async (
    url: URL,
    rest: string,
    method: string,
    body?: string,
    signal?: AbortSignal,
  ): Promise<RouteResult> => {
    if (rest === 'config/capabilities') {
      if (method !== 'GET') return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
      try {
        const snapshot = readAllConfig(configPaths);
        return { kind: 'json', status: 200, obj: {}, loadCapabilities: () => roleInventory(snapshot, signal) };
      } catch {
        return { kind: 'json', status: 500, obj: { error: '角色配置暂不可读取' } };
      }
    }

    // Entry-only patch: clone instances share weights; never rebuild their pets or advanced fields.
    if (rest === 'config/entry') {
      if (method !== 'PUT') return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
      let input: unknown;
      try {
        input = JSON.parse(body ?? '');
      } catch {
        return { kind: 'json', status: 400, obj: { error: 'invalid JSON' } };
      }
      if (
        !isPlainObject(input) ||
        Object.keys(input).length !== 2 ||
        Object.keys(input).some((key) => key !== 'entry' && key !== 'animationWeights') ||
        typeof input.entry !== 'string' ||
        !input.entry ||
        input.entry.length > 128 ||
        ID_FORBIDDEN.test(input.entry)
      ) {
        return { kind: 'json', status: 400, obj: { error: 'expected only entry and animationWeights' } };
      }
      const weights = parseEditedAnimationWeights(input.animationWeights);
      if (!weights) return { kind: 'json', status: 400, obj: { error: '权重须为0..100数字且合计不超过100' } };
      const entry = input.entry;
      try {
        const config = readAllConfig(configPaths);
        if (!Object.prototype.hasOwnProperty.call(config, entry))
          return { kind: 'json', status: 404, obj: { error: 'unknown entry' } };
        if (entry === 'main' && userConfigUnparsable(configPaths)) {
          return { kind: 'json', status: 409, obj: { error: '配置损坏，未保存权重' } };
        }
        const file =
          entry === 'main'
            ? { path: userConfigPath, raw: readUserConfig(configPaths) }
            : readPetConfigEntry(configPaths, entry);
        if (!file || (entry !== 'main' && !file.raw))
          return { kind: 'json', status: 404, obj: { error: 'unknown entry' } };
        // The registered entry path is the only writable target. A linked config cannot redirect it.
        if (
          existsSync(file.path) &&
          relative(join(realpathSync(dirname(file.path)), basename(file.path)), realpathSync(file.path)) !== ''
        ) {
          return { kind: 'json', status: 409, obj: { error: '配置路径不是独立文件，未保存权重' } };
        }
        const previousWeights = isPlainObject(file.raw?.animationWeights) ? file.raw.animationWeights : {};
        const next = { ...(file.raw ?? {}), animationWeights: { ...previousWeights, ...weights } };
        await mkdir(dirname(file.path), { recursive: true });
        const parent = realpathSync(dirname(file.path));
        const target = join(parent, basename(file.path));
        const temporary = join(parent, '.' + basename(file.path) + '.entry-weights-' + randomUUID());
        const mode = existsSync(target) ? statSync(target).mode & 0o777 : 0o600;
        const handle = await open(temporary, 'wx', mode);
        try {
          await writeFile(handle, JSON.stringify(next, null, 2) + '\n', 'utf8');
          await handle.sync();
          await handle.close();
          // target is the checked canonical parent plus the registered entry basename, never caller input.
          await rename(temporary, target);
        } finally {
          await handle.close().catch(() => {});
          await unlink(temporary).catch(() => {});
        }
        void syncDesktop();
        return { kind: 'json', status: 200, obj: { ok: true, entry, animationWeights: weights } };
      } catch {
        return { kind: 'json', status: 500, obj: { error: '角色配置暂不可读写' } };
      }
    }

    // 成品配置：/dsh-pet-7340/config（GET 读取合并成品 / PUT 保存用户层 / POST 同步内置默认）
    if (rest === 'config') {
      if (method === 'GET') {
        // 唯一配置入口：readAllConfig 返回绝对正确的完成品聚合（{ main:{...}, test1:{...} }），
        // 浏览器/桌面/设置页直接消费，无需任何校验/兜底
        try {
          return { kind: 'json', status: 200, obj: readAllConfig(configPaths) };
        } catch (e) {
          return { kind: 'json', status: 500, obj: { error: e instanceof Error ? e.message : String(e) } };
        }
      }
      if (method === 'PUT') {
        try {
          const parsed = JSON.parse(body ?? '');
          // 透传保留：读当前磁盘上的用户文件原对象，把非白名单顶层字段（physics/whisperPrompt/
          // chatMemoryRounds/...）带回给 saveUserConfig——设置页保存不再抹掉用户手改的精调配置。
          // **必须走 JSONC 容忍解析器**（readUserConfig）：用户层可能是「同步」写入的带 // 注释
          // 的 config.jsonc 原文，用严格 JSON.parse 会在这里抛错并被吞掉 → existing 变 undefined
          // → 白名单重建 → 用户的高级字段全丢（老 bug 的复发路径，已由守卫测试钉住）。
          const existing = readUserConfig(configPaths);
          const clean = saveUserConfig(parsed, existing);
          if (!clean) {
            return {
              kind: 'json',
              status: 400,
              obj: {
                error:
                  'invalid pet config: expected { pets:[{name?,id,size,balanceEnabled,display,position:{corner,marginX,marginY}}] }（display 为 web/desktop/both/none 之一；可选顶层 whisperImageEnabled / chatImageEnabled 布尔；可选宠物布尔 whisperEnabled / fixedEnabled）',
              },
            };
          }
          // 损坏预检：用户层存在但连 JSONC 都解析不了（真损坏）→ **先不写盘**。
          // 保存是白名单重建，existing 读不出来就等于把文件里剩下的内容整份丢掉，而且静默——
          // 所以回 409 让设置页弹窗（取消 = 不动文件；确认 = 带 ?force=1 强行重建）。
          if (url.searchParams.get('force') !== '1' && userConfigUnparsable(configPaths)) {
            return {
              kind: 'json',
              status: 409,
              obj: { error: 'user config is unparsable', needConfirm: true, userFile: userConfigPath },
            };
          }
          await mkdir(userRoot, { recursive: true });
          await writeFile(userConfigPath, JSON.stringify(clean, null, 2), 'utf8');
          void syncDesktop(); // display/size 等可能变化：重解析桌面宠物并重启 Helper（异步，不阻塞保存响应）
          // 响应体 = 保存后的**成品聚合**（与 GET /config 同一份，字段已填满）：
          // 设置页把它直接交给容器的 flattenConfigPets 拍平渲染——客户端的条目级字段
          // （动画池/权重/物理参数/工作状态文案）只有这一处填充，不再有第二份补吹实现。
          return { kind: 'json', status: 200, obj: readAllConfig(configPaths) };
        } catch {
          return { kind: 'json', status: 400, obj: { error: 'invalid JSON body' } };
        }
      }
      if (method === 'POST') {
        // 同步：把内置默认配置（assets/config.jsonc 原文，含注释）整份写入用户配置——
        // 既是「恢复默认」（合并结果 = 内置默认），又给用户留下一份可直接编辑的完整配置，
        // 不必再自己从包内复制一份（见 config.ts 的 syncUserConfigFromDefault）。
        try {
          syncUserConfigFromDefault(configPaths);
        } catch (e) {
          // 默认文件缺失 / 用户目录不可写：显式 500，绝不静默留下半个配置文件
          return { kind: 'json', status: 500, obj: { error: e instanceof Error ? e.message : String(e) } };
        }
        void syncDesktop(); // 配置变了：重解析桌面宠物并重启 Helper（异步，不阻塞响应）
        return { kind: 'json', status: 200, obj: readAllConfig(configPaths) };
      }
      return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
    }

    // 原文写用户配置文件（设置页「高级：直接编辑 JSON」）：整文件替换，用于改白名单之外的
    // 高级字段（whisperPrompt / 模型 / 动画池 / memes / eventsRefreshSec …）——这些字段走
    // PUT /config 会按「请求体未传」被透传保留，表单永远写不进去，只有这里能落盘。
    // 校验：顶层必须是对象；pets 若存在必须是「非空 + 结构合法」——结构检查直接复用
    // saveUserConfig 的同一套规则（id/size/display/position），不另写一套。
    // 与 PUT /config 的差别：这里不做透传重建（用户看到的就是要写进去的），因此也不需要
    // force=1 —— 没有任何字段会被静默丢弃。
    if (rest === 'config/file') {
      if (method !== 'PUT') return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
      let raw: unknown;
      try {
        raw = JSON.parse(body ?? '');
      } catch {
        return { kind: 'json', status: 400, obj: { error: 'invalid JSON body' } };
      }
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return { kind: 'json', status: 400, obj: { error: '顶层必须是 JSON 对象（形如 { pets: [...] }）' } };
      }
      const obj = raw as Record<string, unknown>;
      if (obj.pets !== undefined) {
        const ok = Array.isArray(obj.pets) && obj.pets.length > 0 && saveUserConfig({ pets: obj.pets }) !== null;
        if (!ok) {
          return {
            kind: 'json',
            status: 400,
            obj: {
              error:
                'pets 结构非法：需要非空数组，且每只含 id / size / balanceEnabled / display / position:{corner,marginX,marginY}',
            },
          };
        }
      }
      try {
        await mkdir(userRoot, { recursive: true });
        await writeFile(userConfigPath, JSON.stringify(obj, null, 2), 'utf8');
      } catch (e) {
        return { kind: 'json', status: 500, obj: { error: e instanceof Error ? e.message : String(e) } };
      }
      void syncDesktop(); // 内容可能改了 display/size：与 PUT 同一条重载路径
      // 只回「写成功 + 落盘位置」，不回成品聚合：成品需要读 assets/config.jsonc（源码形态下不可达），
      // 而这个端点的成败只取决于写盘；设置页拿到 ok 后自己再 GET /config 刷新即可。
      return { kind: 'json', status: 200, obj: { ok: true, user: userConfigPath } };
    }

    // 桌面端「重载配置」（右键菜单 → POST /reload）：重启桌面 Helper，全部桌面宠物窗口按最新配置重建。
    // 与保存走**同一条**重启路径（syncDesktop：串行队列 + 等旧进程真正退出再起新的），
    // 所以宠物数量 / display / size 的变化同样生效——渲染端就地重拉配置做不到这几项
    // （每只宠物一个窗口，是宿主启动时按 DSH_PET_PETS 建的）。
    // 注意：发起者就是**即将被重启的那个 helper**，本响应不保证送达，因此不 await 重启、立刻回 200。
    if (rest === 'reload') {
      if (method !== 'POST') return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
      void syncDesktop();
      return { kind: 'json', status: 200, obj: { reloading: true } };
    }

    // 分身管理：POST /pet-clone {id} 添加分身；POST /pet-clone-remove {id} 移除分身。
    // 每个角色条目最多 8 个分身（本体不计入上限）。分身 id 格式：<entry>__clone_<n>（n=1..8）。
    // 分身复制本体的动画/素材配置，但关闭余额/碎碎念/工作状态（避免多个分身同时触发）。
    // 写盘走 readPetConfigEntry + saveUserConfig 透传保留：非白名单字段不被抹掉。
    if (rest === 'pet-clone' || rest === 'pet-clone-remove') {
      if (method !== 'POST') return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
      let payload: { id?: unknown };
      try {
        payload = JSON.parse(body ?? '');
      } catch {
        return { kind: 'json', status: 400, obj: { error: 'invalid JSON' } };
      }
      const cfg = readAllConfig(configPaths);
      const hit = findPetInstance(cfg, String(payload.id ?? ''));
      if (!hit) return { kind: 'json', status: 404, obj: { error: '找不到这个角色' } };
      const pets = [...(hit.conf.pets as Record<string, unknown>[])];
      const original = pets[0] as Record<string, unknown>;
      let nextPets: Record<string, unknown>[];
      if (rest === 'pet-clone') {
        if (pets.length >= 9) return { kind: 'json', status: 409, obj: { error: '每个角色最多只能添加8个分身' } };
        const allIds = new Set(flattenPetList(cfg).map((p) => String(p.id)));
        let cloneId: string | undefined;
        let cloneIndex = 0;
        for (let i = 1; i <= 8; i += 1) {
          const candidate = hit.entry.slice(0, 48) + '__clone_' + i;
          if (!allIds.has(candidate)) {
            cloneId = candidate;
            cloneIndex = i;
            break;
          }
        }
        if (!cloneId) return { kind: 'json', status: 409, obj: { error: '分身编号已用完' } };
        const origPos = (original.position ?? {}) as Record<string, unknown>;
        const clone: Record<string, unknown> = {
          ...original,
          id: cloneId,
          name: String(original.name ?? original.id) + ' · 分身' + cloneIndex,
          display: 'desktop',
          balanceEnabled: false,
          whisperEnabled: false,
          position: {
            ...origPos,
            marginX: (Number(origPos.marginX) || 0) + 36 * cloneIndex,
            marginY: (Number(origPos.marginY) || 0) + 18 * cloneIndex,
          },
        };
        nextPets = [...pets, clone];
      } else {
        // 只允许移除分身，不能移除本体
        if (hit.pet.id === original.id || !/__clone_[1-8]$/.test(String(hit.pet.id))) {
          return { kind: 'json', status: 400, obj: { error: '只能移除分身，不能移除本体' } };
        }
        nextPets = pets.filter((p) => p.id !== hit.pet.id);
      }
      // 写回配置文件：main 走用户主配置，文件宠物/角色项目走自己的配置文件
      const file =
        hit.entry === 'main'
          ? { path: userConfigPath, raw: readUserConfig(configPaths) }
          : readPetConfigEntry(configPaths, hit.entry);
      if (!file) return { kind: 'json', status: 404, obj: { error: '角色配置文件不存在' } };
      const clean = saveUserConfig({ pets: nextPets }, file.raw);
      if (!clean) return { kind: 'json', status: 400, obj: { error: '分身配置不合法' } };
      try {
        await mkdir(join(file.path, '..'), { recursive: true });
        await writeFile(file.path, JSON.stringify(clean, null, 2), 'utf8');
      } catch (e) {
        return { kind: 'json', status: 500, obj: { error: e instanceof Error ? e.message : String(e) } };
      }
      void syncDesktop(); // 分身数量变化需要重启桌面 Helper
      return { kind: 'json', status: 200, obj: { ok: true } };
    }

    // 宠物属性更新：POST /pet-update {id, size?, display?, position?}。
    // 允许对任意宠物/分身单独设置大小（120-2000）、显示模式、位置。
    // 文件宠物/角色项目的设置页编辑走这里；main 条目仍走 PUT /config。
    if (rest === 'pet-update') {
      if (method !== 'POST') return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
      let input: {
        id?: unknown;
        size?: unknown;
        display?: unknown;
        position?: unknown;
        assetRoot?: unknown;
        whisperPrompt?: unknown;
        whisperEnabled?: unknown;
        balanceEnabled?: unknown;
      };
      try {
        input = JSON.parse(body ?? '');
      } catch {
        return { kind: 'json', status: 400, obj: { error: 'invalid JSON' } };
      }
      const hit = findPetInstance(readAllConfig(configPaths), String(input.id ?? ''));
      if (!hit) return { kind: 'json', status: 404, obj: { error: '找不到这个角色或分身' } };
      const patch: Record<string, unknown> = {};
      if (input.size !== undefined) {
        if (typeof input.size !== 'number' || !Number.isInteger(input.size) || input.size < 120 || input.size > 2000) {
          return { kind: 'json', status: 400, obj: { error: '大小请输入120至2000之间的整数' } };
        }
        patch.size = input.size;
      }
      if (input.display !== undefined) {
        if (!['web', 'desktop', 'both', 'none'].includes(String(input.display))) {
          return { kind: 'json', status: 400, obj: { error: 'display 必须是 web/desktop/both/none' } };
        }
        patch.display = input.display;
      }
      // 两个 per-pet 功能开关：设置页对文件宠物/角色也画了勾选框，原先它们不在这条路由的
      // 白名单里 —— 改了勾选点保存会被静默丢弃（角色永远开不了碎碎念/余额）。这里补上。
      for (const key of ['whisperEnabled', 'balanceEnabled'] as const) {
        const v = input[key];
        if (v === undefined) continue;
        if (typeof v !== 'boolean') {
          return { kind: 'json', status: 400, obj: { error: key + ' 必须是布尔值' } };
        }
        patch[key] = v;
      }
      if (input.position !== undefined) {
        const pos = input.position as Record<string, unknown>;
        if (!pos || typeof pos !== 'object')
          return { kind: 'json', status: 400, obj: { error: 'position 必须是对象' } };
        const corner = String(pos.corner ?? '');
        if (!['top-left', 'top-right', 'bottom-left', 'bottom-right'].includes(corner)) {
          return { kind: 'json', status: 400, obj: { error: 'position.corner 必须是四角之一' } };
        }
        patch.position = {
          corner,
          marginX: Number.isFinite(Number(pos.marginX)) ? Number(pos.marginX) : 0,
          marginY: Number.isFinite(Number(pos.marginY)) ? Number(pos.marginY) : 0,
        };
      }
      if (input.assetRoot !== undefined) {
        const ar = String(input.assetRoot).trim();
        if (!ar || ar.length > 64 || !/^[a-zA-Z0-9_-]+$/.test(ar)) {
          return { kind: 'json', status: 400, obj: { error: 'assetRoot 必须是字母数字下划线，≤64字符' } };
        }
        patch.assetRoot = ar;
      }
      // 人设是**条目级**顶层字段（whisperPrompt），不是 pets[] 里的字段：单独接一个入参，
      // 写盘时作为顶层键交给 saveUserConfig（它已在白名单里）。空串合法 = 清空人设。
      let persona: string | undefined;
      if (input.whisperPrompt !== undefined) {
        if (typeof input.whisperPrompt !== 'string') {
          return { kind: 'json', status: 400, obj: { error: 'whisperPrompt 必须是字符串' } };
        }
        persona = input.whisperPrompt;
      }
      if (!Object.keys(patch).length && persona === undefined) {
        return { kind: 'json', status: 400, obj: { error: '没有要更新的字段' } };
      }
      const file =
        hit.entry === 'main'
          ? { path: userConfigPath, raw: readUserConfig(configPaths) }
          : readPetConfigEntry(configPaths, hit.entry);
      if (!file) return { kind: 'json', status: 404, obj: { error: '找不到角色配置' } };
      const pets = (hit.conf.pets as Record<string, unknown>[]).map((p) =>
        p.id === hit.pet.id ? { ...p, ...patch } : p,
      );
      const clean = saveUserConfig({ pets, ...(persona !== undefined ? { whisperPrompt: persona } : {}) }, file.raw);
      if (!clean) return { kind: 'json', status: 400, obj: { error: '配置不合法' } };
      try {
        await mkdir(join(file.path, '..'), { recursive: true });
        await writeFile(file.path, JSON.stringify(clean, null, 2), 'utf8');
      } catch (e) {
        return { kind: 'json', status: 500, obj: { error: e instanceof Error ? e.message : String(e) } };
      }
      void syncDesktop();
      return { kind: 'json', status: 200, obj: { ok: true, ...patch } };
    }

    // 配置文件路径 + 存储位置清单（设置页「高级配置」与「卸载与存储」展示用）
    if (rest === 'config/meta') {
      if (method !== 'GET') return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
      let snapshot: Record<string, Record<string, unknown>>;
      try {
        snapshot = readAllConfig(configPaths);
      } catch {
        snapshot = {};
      }
      const roleWeights: Record<string, { source: string; editable: boolean }> = Object.create(null);
      for (const entry of Object.keys(snapshot)) {
        const raw = entry === 'main' ? readUserConfig(configPaths) : readPetConfigEntry(configPaths, entry)?.raw;
        const own = raw?.animationWeights;
        const overridden =
          isPlainObject(own) &&
          ['idle', 'turn', 'move'].every((key) => {
            const value = Number(own[key]);
            return Number.isFinite(value) && value >= 0;
          });
        roleWeights[entry] = {
          source: overridden ? (entry === 'main' ? 'main-override' : 'role-override') : 'builtin',
          editable: true,
        };
      }
      return {
        kind: 'json',
        status: 200,
        loadMedia: () => petMedia(snapshot, signal),
        obj: {
          features: { entryWeights: true, roleCapabilities: true },
          roleWeights,
          user: userConfigPath,
          default: join(PACKAGE_ROOT, 'assets', 'config.jsonc'),
          animations: thumbUserRoot,
          previews: petPreviews(snapshot),
          memes: memesUserRoot,
          // 全部落盘位置（本包用户数据 / Electron 运行时 / 桌面端缓存 / 下载缓存 / 插件本体）：
          // 前两条直接传真实写入方的路径，不在这里重拼目录名
          storage: storageEntries({
            userDataRoot: userRoot,
            electronDir: electronLandingDir(),
            home: homedir(),
            packageRoot: PACKAGE_ROOT,
          }),
          // profile 名（拼卸载命令 dsh plugin --profile <名> remove dsh-pet；反推不出时为空串）
          profile: profileNameFrom(PACKAGE_ROOT) ?? '',
        },
      };
    }

    // 可选模型清单（设置页「AI 模型」两个下拉框的数据源）：与 DSH 自己的模型选择器**同源**——
    // 都来自宿主 llm 服务：listProviders = 已注册的实时服务商路由，listModels(provider) = 该路由下的模型。
    // 只读、无副作用；某个服务商列模型失败（适配器不支持 / 网络）只让它空着，不拖垮整张清单。
    // 服务商路由一个都没注册时回落到 listConfigurableProviders（适配器声明可配置的路由），
    // 免得下拉框空着——那种路由调用失败会由生成侧的回落兜住。
    if (rest === 'models') {
      if (method !== 'GET') return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
      try {
        const llm = ctx.llm as
          | {
              listProviders?: () => Array<{ id?: unknown; name?: unknown }>;
              listConfigurableProviders?: () => Array<{ provider?: unknown; displayName?: unknown }>;
              listModels?: (provider: string) => Promise<Array<{ id?: unknown; name?: unknown }>>;
            }
          | undefined;
        const named = (id: unknown, name: unknown): { id: string; name: string } => {
          const pid = String(id ?? '');
          return { id: pid, name: String(name ?? '') || pid };
        };
        let providers = (typeof llm?.listProviders === 'function' ? llm.listProviders() : []).map((p) =>
          named(p?.id, p?.name),
        );
        if (providers.length === 0 && typeof llm?.listConfigurableProviders === 'function') {
          providers = llm.listConfigurableProviders().map((p) => named(p?.provider, p?.displayName));
        }
        providers = providers.filter((p) => p.id);
        const catalog = await Promise.all(
          providers.map(async (p) => {
            let models: Array<{ id: string; name: string }> = [];
            try {
              const list = await llm?.listModels?.(p.id);
              models = (Array.isArray(list) ? list : []).map((m) => named(m?.id, m?.name)).filter((m) => m.id);
            } catch {
              /* 单个服务商列不出模型：留空即可（下拉框里该服务商只有「跟随当前对话」可选） */
            }
            return { ...p, models };
          }),
        );
        return { kind: 'json', status: 200, obj: { providers: catalog } };
      } catch (e) {
        return { kind: 'json', status: 500, obj: { error: e instanceof Error ? e.message : String(e) } };
      }
    }

    // 轮询统一状态（S）：/dsh-pet-7340/state（GET，no-cache）——前端 1s 轮询的**唯一**数据源
    // （余额 / 工作状态 / 通知 / 宠物说话，形状见 ./state）。
    // 只读、纯内存、**零副作用**：绝不在这里触发外部调用或模型生成——那会把所有人的 1s 轮询拖死。
    if (rest === 'state') {
      if (method !== 'GET') return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
      return {
        kind: 'json',
        status: 200,
        obj: state.read(),
        headers: { 'cache-control': 'no-cache, no-store' },
      };
    }

    // 余额：/dsh-pet-7340/balance（POST = 立即刷新一次并写入 S，返回 {ok}）
    // 动作端点，**不返回余额数据**——数据只有一个出口（/state），这里只负责"让它刷新"。
    // 改造前这里是 GET（直接查余额）+ /balance/trigger（1s 计数轮询）两个端点，都已删除：
    // 前端不再各自定时查余额（host 定时器统一查，两端共享一份），也不再需要计数轮询中转。
    if (rest === 'balance') {
      if (method !== 'POST') return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
      await refreshBalance(true); // manual：用户主动要的，余额不可用时前端必弹文字说明
      // ok 只表示"这次刷新动作完成了"；余额本身是否可用在 S 的 data 里（ok:false 会弹文字说明气泡）
      return { kind: 'json', status: 200, obj: { ok: true } };
    }

    // 碎碎念：/dsh-pet-7340/whisper?pet=<id>（POST = 立即让桌宠新说一句，返回 {ok}）
    // 动作端点，**不返回文本**——文本走 S 的 pets.<id>.say（碎碎念/命令气泡/对话回复同一个叶子）。
    // 手动语义不受 whisperEnabled 门控：那个字段只关自动周期（与改造前一致）。
    if (rest === 'whisper') {
      if (method !== 'POST') return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
      const petId = String(url.searchParams.get('pet') ?? '');
      try {
        const ok = await publishWhisper(petId);
        return { kind: 'json', status: 200, obj: ok ? { ok: true } : { ok: false, reason: 'generate-error' } };
      } catch (e) {
        return {
          kind: 'json',
          status: 200,
          obj: { ok: false, reason: 'generate-error', message: e instanceof Error ? e.message : String(e) },
        };
      }
    }

    // 第三方投喂：/dsh-pet-7340/broadcast?pet=<id>（POST = 把一段**外部给定的**文本写进桌宠气泡）
    // 与 /whisper 的区别：这个**不生成**，调用方自己给文本——宿主侧其他插件（女仆巡检等）
    // 想说自己的话时用它，桌宠就成了那套人格的"实体"（见 issue #76）。
    // 写入 S 的 pets.<id>.say —— 与碎碎念/对话回复**同一个叶子**，两端 1s 内自动显示，前端零改动。
    // 动作端点，只回 {ok}；文本本身从 /state 读。
    // 校验（不通过一律 HTTP 200 + ok:false，与 /chat 的失败口径一致）：
    //   text 必填、trim 后非空（**不设长度限制，也不限频**：内容与频率由调用方自己负责）；
    //   pet 缺省 = 当前桌宠（resolveActivePetId），须真实存在；
    //   image 只认**包内表情包名**（池内命中即用其规范名），杜绝第三方注入外部地址。
    if (rest === 'broadcast') {
      if (method !== 'POST') return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
      let parsed: unknown;
      try {
        parsed = JSON.parse(body ?? 'null');
      } catch {
        return { kind: 'json', status: 400, obj: { error: 'invalid JSON body' } };
      }
      const o = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      // 空文本不需要读配置就能判定：先短路，别为一个必然失败的请求去碰磁盘
      if (!normalizeBroadcastText(o.text)) {
        return { kind: 'json', status: 200, obj: { ok: false, reason: 'bad-request', message: 'text 为空' } };
      }
      try {
        const cfg = readAllConfig(configPaths);
        const d = decideBroadcast({
          cfg,
          requested: String(url.searchParams.get('pet') ?? ''),
          active: resolveActivePetId(),
          text: o.text,
          image: o.image,
          memeDirs: memeDirsFor,
        });
        if (!d.ok) return { kind: 'json', status: 200, obj: { ok: false, reason: d.reason, message: d.message } };
        state.writePet(d.petId, 'say', d.image ? { text: d.text, image: d.image } : { text: d.text });
        return { kind: 'json', status: 200, obj: { ok: true } };
      } catch (e) {
        // 配置读取失败等（安装损坏）→ 显式失败，不静默
        return {
          kind: 'json',
          status: 200,
          obj: { ok: false, reason: 'generate-error', message: e instanceof Error ? e.message : String(e) },
        };
      }
    }

    // 点播动画：/dsh-pet-7340/anim?pet=<id>（POST = 让桌宠播一段指定动画）
    // 效果与右键菜单点「动作」树**完全一致**——两端都复用同一个菜单动作处理函数
    // （浏览器 handleMenuAction / 桌面 sprite.onMenuAction），宿主只负责把名字送到。
    // 写入 S 的 pets.<id>.anim —— 前端 1s 内发现 counter 变化后换源播放（**名字即文件名**）。
    // 动作端点，只回 {ok}。
    // 校验（不通过一律 HTTP 200 + ok:false，与其他动作端点口径一致）：
    //   name 必填、trim 后非空，且必须在该宠物 animations 配置能点到的集合内
    //   （播放端对不存在的动画没有兜底：名字即文件名 → 404 → 加载失败 → 表现为"点了没反应"，
    //    所以必须在这里拦住，而不是写进 S 让前端白跑一趟）；
    //   pet 缺省 = 当前桌宠（resolveActivePetId），须真实存在。
    if (rest === 'anim') {
      if (method !== 'POST') return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
      let parsed: unknown;
      try {
        parsed = JSON.parse(body ?? 'null');
      } catch {
        return { kind: 'json', status: 400, obj: { error: 'invalid JSON body' } };
      }
      const o = parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
      try {
        const cfg = readAllConfig(configPaths);
        const d = decideAnim({
          cfg,
          requested: String(url.searchParams.get('pet') ?? ''),
          active: resolveActivePetId(),
          name: o.name,
        });
        if (!d.ok) return { kind: 'json', status: 200, obj: { ok: false, reason: d.reason, message: d.message } };
        state.writePet(d.petId, 'anim', { name: d.name });
        return { kind: 'json', status: 200, obj: { ok: true } };
      } catch (e) {
        // 配置读取失败等（安装损坏）→ 显式失败，不静默
        return {
          kind: 'json',
          status: 200,
          obj: { ok: false, reason: 'generate-error', message: e instanceof Error ? e.message : String(e) },
        };
      }
    }

    // 对话：/dsh-pet-7340/chat?pet=<id>
    //   GET  —— 最近记忆窗口（截尾 chatMemoryRounds 轮），弹窗打开时展示（一次性读，不是轮询）
    //   POST —— 携带历史生成回复并写入记忆；**只回 {ok}**，回复走 S 的 pets.<id>.say
    // 记忆唯一读写方 = host（memory.json；浏览器/桌面两端都只是客户端）→
    // 同一实例的浏览器与桌面天然共享同一份记忆；文件全存不删，
    // 请求只截尾部 chatMemoryRounds 轮（1 轮 = 1 问 1 答；合并器已按条目填默认）。
    if (rest === 'chat') {
      const petId = String(url.searchParams.get('pet') ?? '');
      try {
        if (method === 'GET') {
          const cfg = readAllConfig(configPaths);
          const mem = await readMemory();
          const bucket = mem[findPetInstance(cfg, petId)?.entry ?? petId] ?? {};
          // readMemory 已保证 messages 是数组，这里再守一道：接口绝不能因为一条坏数据 500
          const rawList = bucket[petId]?.messages;
          const list = (Array.isArray(rawList) ? rawList : []).slice();
          const rounds = memoryRounds(petId, cfg);
          // 与 chatWithPet 同一语义：rounds = 0 → 空历史（slice(-0) 会返回整个数组，见上）
          const messages = sliceMemoryRounds(list, rounds);
          return { kind: 'json', status: 200, obj: { ok: true, messages, rounds } };
        }
        if (method === 'POST') {
          const parsed = (JSON.parse(body ?? 'null') as Record<string, unknown> | null) ?? {};
          const text = typeof parsed.text === 'string' ? parsed.text.trim() : '';
          if (!text) {
            return { kind: 'json', status: 200, obj: { ok: false, reason: 'bad-request', message: '消息为空' } };
          }
          if (text.length > 2000) {
            return {
              kind: 'json',
              status: 200,
              obj: { ok: false, reason: 'bad-request', message: '消息过长（限 2000 字）' },
            };
          }
          const result = await chatWithPet(petId, text);
          return { kind: 'json', status: 200, obj: result };
        }
        return { kind: 'json', status: 405, obj: { error: 'method not allowed' } };
      } catch (e) {
        // 配置已由 readAllConfig 保证正确（不再有 config-error 分支）；其余（IO/LLM）→ generate-error
        return {
          kind: 'json',
          status: 200,
          obj: { ok: false, reason: 'generate-error', message: e instanceof Error ? e.message : String(e) },
        };
      }
    }

    // 动画文件：/dsh-pet-7340/thumb/<素材根>/<file>，扩展名 webm（默认）/ mov（macOS 定制）。
    // 素材归属按「是否存在该宠物的独立素材目录 `pet/<petId>-animation/`」判定：
    //   - 存在（pet pack 宠物）：只查自己的目录，查不到即 404 显式报错——绝不混用
    //   - 不存在（**所有主配置宠物**，main 与用户添加的任意多只）：主素材链
    //     main-animation/<webm|mov> 优先 → 包内 assets/<webm|mov>（与宠物数量无关，多只共用）
    // mov（HEVC-with-Alpha）为 macOS Safari/WKWebView 定制格式：默认不随包发布，
    // 用户从 GitHub Release（assets-mov）下载后放 main-animation/mov/，并把客户端播放
    // 扩展名常量（src/shared/constants.ts 的 ANIMATION_EXT / 产物 lib/client.js）改为 .mov。
    // 注意：font / pic 是扁平的 /<scope>/<file>，只有 thumb 是 /<scope>/<petId>/<file>——
    // 这里先拆 scope，再按 scope 各自拆剩余段，避免 font/pic 被误当作 petId 吞掉文件段。
    const [scope, ...restParts] = rest.split('/');
    if (scope === 'font') {
      const fontRoot = join(PACKAGE_ROOT, 'assets', 'fonts');
      const fontFile = resolveExisting(fontRoot, restParts.join('/'));
      if (fontFile === undefined) return { kind: 'text', status: 404, body: 'dsh-pet: font not found' };
      const ext = fontFile.slice(fontFile.lastIndexOf('.')).toLowerCase();
      return { kind: 'file', file: fontFile, contentType: MIME[ext] ?? 'application/octet-stream' };
    }

    // 通知图标：/dsh-pet-7340/pic/<file> → 包内 assets/pic（方形 png，系统通知 icon 用）
    // 表情包：/dsh-pet-7340/pic/memes/<素材根>/<名称>.png → 按素材根走 memeDirsFor 的目录链
    // （种类独占目录 → 用户目录 → 包内），与 /thumb 同一套素材归属语义；名称含中文，URL 段已在上方解码。
    // 旧的两段形式 /pic/memes/<名称>.png 保留：等价于素材根 main 的目录链（未升级的客户端照常取到包内图）。
    if (scope === 'pic') {
      if (restParts[0] === 'memes') {
        const segs = restParts.slice(1);
        // 段数 ≥ 2 = <素材根>/<名称…>；恰好 1 段 = 旧扁平形式。表情包名称即文件名（不含子目录），
        // 所以两种形式不歧义；素材根与 /thumb 的 petId 同规矩：含分隔符 / 保留字符即显式 400。
        const scoped = segs.length >= 2;
        const assetRoot = scoped ? segs[0] : 'main';
        if (scoped && (assetRoot.length > 64 || ID_FORBIDDEN.test(assetRoot))) {
          return { kind: 'text', status: 400, body: 'dsh-pet: invalid asset root' };
        }
        const rel = (scoped ? segs.slice(1) : segs).join('/');
        let picFile: string | undefined;
        for (const dir of memeDirsFor(assetRoot)) {
          picFile = resolveExisting(dir, rel);
          if (picFile !== undefined) break;
        }
        if (picFile === undefined) return { kind: 'text', status: 404, body: 'dsh-pet: pic not found' };
        const ext = picFile.slice(picFile.lastIndexOf('.')).toLowerCase();
        return { kind: 'file', file: picFile, contentType: MIME[ext] ?? 'application/octet-stream' };
      }
      const picRoot = join(PACKAGE_ROOT, 'assets', 'pic');
      const picFile = resolveExisting(picRoot, restParts.join('/'));
      if (picFile === undefined) return { kind: 'text', status: 404, body: 'dsh-pet: pic not found' };
      const ext = picFile.slice(picFile.lastIndexOf('.')).toLowerCase();
      return { kind: 'file', file: picFile, contentType: MIME[ext] ?? 'application/octet-stream' };
    }

    if (scope !== 'thumb') {
      return { kind: 'text', status: 400, body: 'dsh-pet: expected /dsh-pet-7340/thumb/<petId>/<file>' };
    }
    // thumb 是三段式：/<scope>/<petId>/<file>——从这里再拆宠物 id 与文件名
    const [petId, ...nameParts] = restParts;
    if (!petId || nameParts.length === 0) {
      return { kind: 'text', status: 400, body: 'dsh-pet: expected /dsh-pet-7340/thumb/<petId>/<file>' };
    }
    // petId 是**标识符**（= pet/<名>-animation/ 的 <名>，来源是 pet/ 下的文件名前缀），不是路径片段：
    // 含分隔符/保留字符即显式 400，早于任何路径拼接判定。合法名（含中文）照常——
    // 用非法字符类而不是 ASCII 白名单。非法输入不再静默回落到主素材池（攻击尝试与"没有独立素材"可区分），
    // 也给下面的 resolveAsset 之外再留一道结构性防线。
    if (ID_FORBIDDEN.test(petId)) {
      return { kind: 'text', status: 400, body: 'dsh-pet: invalid pet id' };
    }
    const fileName = nameParts.join('/');
    const ext = fileName.slice(fileName.lastIndexOf('.')).toLowerCase();
    if (ext !== '.webm' && ext !== '.mov') {
      return { kind: 'text', status: 400, body: 'dsh-pet: unsupported animation format (expected .webm or .mov)' };
    }
    // 素材归属（按是否存在该宠物的独立素材目录判定，绝不静默混用）：
    //   - 优先 characters/<petId>/animations，其次 pet/<petId>-animation/（URL 段 = 素材根）：
    //     只查自己的目录，查不到即 404 显式报错——绝不回落别的素材
    //   - 不存在（**所有主配置宠物**：main 及用户添加的任意多只，共用全局动画池）：
    //     主素材链——用户 main-animation/<ext 子目录> 优先，其次包内 assets/<ext 子目录>
    // extraAnimDir 必须先过 resolveAsset：petId 是解码后的 URL 段，Windows 上 %5C 解出的
    // 反斜杠不会被 rest.split('/') 切开，直接 join 会让 `..\..\x` 逃出用户根读盘。
    const file = animationFile(petId, fileName, ext, true);
    if (file === undefined) return { kind: 'text', status: 404, body: 'dsh-pet: asset not found' };
    return { kind: 'file', file, contentType: MIME[ext] ?? 'application/octet-stream' };
  };

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: ROUTE_PREFIX,
        handler: async (req: IncomingMessage, res: ServerResponse) => {
          const controller = new AbortController();
          // IncomingMessage 'close' also fires after an ordinary complete GET request body.
          // Only RESPONSE close means this client can no longer consume optional metadata.
          const onClose = (): void => controller.abort();
          res.once('close', onClose);
          if (res.destroyed || res.writableEnded) controller.abort();
          try {
            const body = req.method === 'PUT' || req.method === 'POST' ? await readBody(req) : undefined;
            const result = await handlePetRoute(req.url ?? '/', req.method ?? 'GET', body, controller.signal);
            if (res.destroyed || res.writableEnded) return;
            if (result.kind === 'json') sendJson(res, result.status, result.obj, result.headers);
            else if (result.kind === 'text') sendText(res, result.status, result.body);
            else
              // range 头原样透传：视频播放中途会按 Range 补数据，忽略它会让播放器拼错位、提前 ended。
              // 用可选链读取：宿主一定给 headers，但路由测试桩只提供 method/url/on，缺 headers 时
              // 不得抛错（否则整条素材路由 500）。
              await sendFile(req, res, result.file, result.contentType, mediaRevisions);
          } catch (e) {
            if (!res.destroyed && !res.writableEnded)
              sendJson(res, 500, { error: e instanceof Error ? e.message : String(e) });
          } finally {
            res.off('close', onClose);
          }
        },
      }),
    'dsh-pet: /dsh-pet-7340 asset route',
  );

  // 余额周期刷新：host 侧唯一定时器（前端不再有任何余额定时器）。
  // 周期**每次重新读配置** eventsRefreshSec.balance → 改了配置下一拍自然跟上。
  // 没有任何启用余额的宠物时跳过查询：尊重配置，不白花外部 API 调用。
  ctx.effect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    function arm(sec: number): void {
      if (disposed) return;
      timer = setTimeout(() => void tick(), Math.max(1000, sec * 1000));
    }
    async function tick(): Promise<void> {
      let sec: number;
      try {
        const cfg = readAllConfig(configPaths);
        sec = balancePeriodSec(cfg);
        // 没有任何启用余额的宠物 → 不查（省外部调用）；配置改了下一拍自然跟上
        if (flattenPetList(cfg).some((p) => p.balanceEnabled === true)) await refreshBalance();
      } catch {
        // 读配置抛错 = 安装损坏（readAllConfig 只在**内置默认**缺失/损坏时抛，用户层写坏只会告警回退）：
        // 不再重排——每 30 分钟重试一次没有意义，而且会白占一个常驻定时器。修好安装后重启 DSH 即可。
        return;
      }
      arm(sec);
    }
    void tick(); // 启动即拉一次（与改造前客户端"先拉一次再定时"一致）
    return () => {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, 'dsh-pet: balance poll');

  // 碎碎念周期：host 侧调度（前端不再有任何碎碎念定时器）。
  // 一拍 = 读一次配置 + 给"到点"的宠物各生成一句；下一拍按**最短周期**排（多数部署只有一个
  // 周期值，那它就是那个值）。用"读一次配置 + 逐宠物比对 lastWhisperAt"而不是每宠一个定时器：
  // 宠物随配置增删、周期随条目改，固定拍天然跟上，不用维护一堆定时器的生命周期。
  ctx.effect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    function arm(sec: number): void {
      if (disposed) return;
      timer = setTimeout(() => void tick(), Math.max(1000, sec * 1000));
    }
    function tick(): void {
      let next = 300;
      try {
        const cfg = readAllConfig(configPaths);
        const now = Date.now();
        let min = Infinity;
        for (const pet of flattenPetList(cfg)) {
          const petId = String(pet.id ?? '');
          if (!petId || pet.whisperEnabled !== true) continue;
          const sec = whisperPeriodSec(cfg, petId);
          min = Math.min(min, sec);
          if (now - (lastWhisperAt.get(petId) ?? 0) < sec * 1000) continue;
          lastWhisperAt.set(petId, now);
          // 不 await：生成要几秒，别把调度拍拖住（每只宠物独立生成，互不阻塞）
          void publishWhisper(petId).catch(() => {});
        }
        if (Number.isFinite(min)) next = min;
      } catch {
        // 读配置抛错 = 安装损坏（同余额定时器）：不再重排，别白占常驻句柄
        return;
      }
      arm(next);
    }
    void tick(); // 启动即生成一次（与改造前客户端首拉就生成一致）
    return () => {
      disposed = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, 'dsh-pet: whisper poll');

  // 随插件生命周期清理：桌面 Helper 回收（异步下载完成后不再拉起）
  ctx.effect(() => () => {
    disposed = true;
    stopHelper('dsh-host-stop');
  });

  // 路由就绪后拉起桌面 Helper（Electron 缺失时仅告警，不影响 DSH 与浏览器 overlay）
  startHelper();
}
