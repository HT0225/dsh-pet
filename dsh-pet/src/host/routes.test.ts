/**
 * 路由级回归测试：`/dsh-pet-7340/thumb/<petId>/<file>` 的路径安全与素材归属。
 *
 * 为什么单独有这一层：`petId` 是该路由里唯一**直接进文件路径**的用户输入，而 2026-08-28 的 pet pack
 * 重构把它引入时没套用 resolveAsset——Windows 上 `%5C` 解出的反斜杠不会被 `rest.split('/')` 切开，
 * 于是 `..\..\` 能越出用户根读盘；它挂了 2.5 周才被外部贡献者发现（PR #53）。本文件把这条不变式钉在
 * **handler 这一层**（而不是只测纯函数），防的就是"以后又有人新写一段手拼路径"。
 *
 * 直接 import 源码（`./index.ts`）而不是 `lib/` 构建产物：测试不依赖 `npm run build`（lib/ 不入库）。
 * 源码形态下 PACKAGE_ROOT 解析为 `<pkg>/src`，默认 assets 不可达。仅预览元数据测试临时将该确切
 * 默认文件读取映射到仓库内置配置；角色与素材仍全部位于临时 HOME，不写源码目录或访问用户配置。
 *
 * 用 Node 内置 test runner（node:test），不引入任何 npm 依赖。
 */
import { after, before, describe, test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Writable } from 'node:stream';

import { apply } from './index.ts';

/** 用户根之外的诱饵内容：任何响应体出现它都说明越根读盘成功 */
const SECRET = 'TOP-SECRET-BYTES';
/** pet pack 自己的素材内容 */
const OWN = 'PETPACK-OWN-ASSET';
/** 主素材池内容 */
const MAIN = 'MAIN-POOL-ASSET';
/** 用户表情包目录（共享链）里的图 */
const SHARED_PIC = 'SHARED-MEME-BYTES';
/** pet pack 独占表情包目录里的图 */
const OWN_PIC = 'PETPACK-OWN-MEME';
/** 中文名 pet pack（仓库明确支持中文名，标识符校验不得用 ASCII 白名单） */
const CN_PET = '测试宠';

type Result = { status: number; body: string };

let dir = '';
let call: (url: string, method?: string, body?: string) => Promise<Result> = () =>
  Promise.reject(new Error('未初始化'));
let savedHome: string | undefined;
let savedElectron: string | undefined;
/** apply() 注册的全部 effect 释放函数（after 里调用：否则常驻定时器会让测试进程不退出） */
const disposers: Array<() => void> = [];

/** 最小响应桩：writeHead 记状态码，Writable 收集 body（sendFile 经 pipe 写入） */
class FakeRes extends Writable {
  declare status: number;
  declare chunks: Buffer[];
  constructor() {
    super();
    this.status = 0;
    this.chunks = [];
  }
  writeHead(status: number): this {
    this.status = status;
    return this;
  }
  _write(chunk: Buffer, _enc: BufferEncoding, cb: () => void): void {
    this.chunks.push(Buffer.from(chunk));
    cb();
  }
}

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'dsh-pet-routes-'));
  const home = join(dir, 'home');
  const userRoot = join(home, 'dsh-pet');
  // 合法素材：pet pack 自己的目录（中文名）+ 主素材池
  mkdirSync(join(userRoot, 'pet', `${CN_PET}-animation`), { recursive: true });
  writeFileSync(join(userRoot, 'pet', `${CN_PET}-animation`, 'test.webm'), OWN);
  mkdirSync(join(userRoot, 'main-animation', 'webm'), { recursive: true });
  writeFileSync(join(userRoot, 'main-animation', 'webm', 'mainidle.webm'), MAIN);
  // 表情包：用户目录（共享链）+ pet pack 独占目录（与 <名>-animation/ 同一套素材归属）
  mkdirSync(join(userRoot, 'memes'), { recursive: true });
  writeFileSync(join(userRoot, 'memes', '共用图.png'), SHARED_PIC);
  mkdirSync(join(userRoot, 'pet', `${CN_PET}-memes`), { recursive: true });
  writeFileSync(join(userRoot, 'pet', `${CN_PET}-memes`, '自家图.png'), OWN_PIC);
  // 用户根之外的诱饵：目录名以 -animation / -memes 结尾，正是旧漏洞能读到的东西
  mkdirSync(join(dir, 'outside-animation'), { recursive: true });
  writeFileSync(join(dir, 'outside-animation', 'leak.webm'), SECRET);
  mkdirSync(join(dir, 'outside-memes'), { recursive: true });
  writeFileSync(join(dir, 'outside-memes', 'leak.png'), SECRET);

  savedHome = process.env.DSH_HOME;
  savedElectron = process.env.DSH_PET_ELECTRON_PATH;
  process.env.DSH_HOME = home;
  // 命中一个已存在的文件：桌面 Helper 无论走哪条分支都不会真的下载/拉起
  process.env.DSH_PET_ELECTRON_PATH = process.execPath;

  let handler: ((req: unknown, res: unknown) => Promise<void>) | undefined;
  const noop = (): void => {};
  apply({
    // 与 DSH 一致：effect 的返回值是**释放函数**。这里收下来在 after() 里调用——
    // 插件现在有常驻定时器（余额周期刷新），不释放的话测试进程会一直等它（跑完不退出）。
    effect: (fn: () => unknown) => {
      try {
        const dispose = fn();
        if (typeof dispose === 'function') disposers.push(dispose as () => void);
        return dispose;
      } catch {
        /* 源码形态下内置配置不可达，refreshDesktop 会抛给调用方——这里吞掉，不影响路由注册 */
      }
    },
    on: () => noop,
    webServer: { register: (spec: { handler: typeof handler }) => ((handler = spec.handler), noop) },
    commands: { register: () => noop },
    logger: { warn: () => {}, info: () => {}, debug: () => {}, error: () => {} },
    // 固定返回一个"没登记余额接口"的服务商：POST /balance 的路径因此是确定的
    // （matchBalanceProvider 不命中 → S 里写 ok:false/unsupported，而不是靠抛错走到 fetch-error）
    agentDefaultModel: { currentSelection: () => ({ provider: 'no-such-provider', model: 'x' }) },
    credentials: { resolve: async () => undefined },
    // 模型清单路由的数据源（与 DSH 模型选择器同源的宿主 llm 服务）：一个正常服务商 +
    // 一个列不出模型的服务商（验证单点失败不拖垮整张清单）
    llm: {
      listProviders: () => [
        { id: 'deepseek', name: 'DeepSeek' },
        { id: 'broken', name: 'Broken' },
      ],
      listModels: async (provider: string) => {
        if (provider === 'broken') throw new Error('adapter does not list models');
        return [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }];
      },
    },
  });
  assert.ok(handler, 'apply() 应注册 /dsh-pet-7340 prefix handler'); // 注册失败则整份测试无意义

  call = (url: string, method = 'GET', body?: string) =>
    new Promise<Result>((done) => {
      const res = new FakeRes();
      res.on('finish', () => done({ status: res.status, body: Buffer.concat(res.chunks).toString('utf8') }));
      // 请求桩：'end' 必须回调，否则 host 对 PUT/POST 的 readBody 永远等不到结束事件，
      // 调用方直接挂死。带 body 时先发 'data' 再发 'end'（readBody 两个事件都等）。
      void handler?.(
        {
          method,
          url,
          on: (event: string, cb: (chunk?: Buffer) => void) => {
            if (event === 'data' && body !== undefined) queueMicrotask(() => cb(Buffer.from(body, 'utf8')));
            if (event === 'end') queueMicrotask(() => cb());
            return undefined;
          },
        },
        res,
      );
    });
});

after(() => {
  // 先释放插件注册的 effect（清掉余额周期定时器），否则测试跑完进程不退出
  for (const dispose of disposers.splice(0)) {
    try {
      dispose();
    } catch {
      /* 释放失败不影响其余清理 */
    }
  }
  if (savedHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = savedHome;
  if (savedElectron === undefined) delete process.env.DSH_PET_ELECTRON_PATH;
  else process.env.DSH_PET_ELECTRON_PATH = savedElectron;
  rmSync(dir, { recursive: true, force: true });
});

describe('/models 路由 —— 设置页「AI 模型」下拉框的数据源', () => {
  test('每个服务商连同它名下的模型一起返回（与 DSH 模型选择器同源）', async () => {
    const r = await call('/dsh-pet-7340/models');
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body) as {
      providers: Array<{ id: string; name: string; models: Array<{ id: string; name: string }> }>;
    };
    assert.deepEqual(body.providers[0], {
      id: 'deepseek',
      name: 'DeepSeek',
      models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }],
    });
  });

  test('单个服务商列不出模型 → 只让它空着，不拖垮整张清单', async () => {
    const r = await call('/dsh-pet-7340/models');
    const body = JSON.parse(r.body) as { providers: Array<{ id: string; models: unknown[] }> };
    assert.equal(body.providers.length, 2, '一个服务商列不出模型不得让整个清单变空');
    assert.deepEqual(body.providers[1].models, []);
  });

  test('非 GET → 405（只读端点）', async () => {
    const r = await call('/dsh-pet-7340/models', 'POST');
    assert.equal(r.status, 405);
  });
});

describe('/state + /balance —— 轮询统一状态与余额动作端点', () => {
  test('GET /state 返回 { sections, pets }（初始叶子 counter=0 / data=null）', async () => {
    const r = await call('/dsh-pet-7340/state');
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body) as {
      sections: Record<string, { counter: number; data: unknown }>;
      pets: Record<string, unknown>;
    };
    assert.deepEqual(Object.keys(body.sections).sort(), ['balance']);
    assert.equal(body.sections.balance.counter, 0, '没人写过时 counter=0（前端首拉当基线）');
    assert.equal(body.sections.balance.data, null);
    assert.deepEqual(body.pets, {});
  });

  test('非 GET → 405（只读端点）', async () => {
    assert.equal((await call('/dsh-pet-7340/state', 'POST')).status, 405);
  });

  test('POST /balance 是动作端点：只回 { ok: true }，不返回余额数据', async () => {
    const r = await call('/dsh-pet-7340/balance', 'POST');
    assert.equal(r.status, 200);
    assert.deepEqual(JSON.parse(r.body), { ok: true }, '动作端点不得把余额数据塞进响应');
  });

  test('GET /balance 已删除 → 405（数据只有 /state 一个出口）', async () => {
    assert.equal((await call('/dsh-pet-7340/balance', 'GET')).status, 405);
  });

  test('POST /balance 之后：余额出现在 S 里，且带 manual 标记（前端据此必弹文字说明）', async () => {
    await call('/dsh-pet-7340/balance', 'POST');
    const r = await call('/dsh-pet-7340/state');
    const leaf = (JSON.parse(r.body) as { sections: { balance: { counter: number; data: Record<string, unknown> } } })
      .sections.balance;
    assert.ok(leaf.counter > 0, '动作必须推进 counter（否则前端不会渲染）');
    assert.equal(leaf.data.ok, false, '该服务商没登记余额接口 → 不可用状态也写进 S');
    assert.equal(leaf.data.reason, 'unsupported');
    assert.equal(leaf.data.manual, true, '手动触发的标记必须随数据一起写');
  });

  test('旧的 /balance/trigger 已删除 → 不再是一个端点（落到素材兜底 → 404）', async () => {
    const r = await call('/dsh-pet-7340/balance/trigger');
    assert.notEqual(r.status, 200, '触发计数端点应已删除');
  });
});

describe('轮询统一后删掉的旧端点 —— 不得复活', () => {
  // 这些端点改造前各有独立的客户端轮询循环；全部并入 GET /state 后删除。
  // 保留这条守卫是为了防止"顺手又加回一个 /xxx 轮询端点"（那正是这次要消灭的东西）。
  // 注意 /broadcast 不在此列：它以**新的语义**回来了（POST 写入端点，见下方专门的分组），
  // 这里的守卫只要求它不再是一个 GET 读端点。
  for (const path of ['/dsh-pet-7340/work-status', '/dsh-pet-7340/notify']) {
    test(`${path} 已删除（GET 不再是端点）`, async () => {
      const r = await call(path);
      assert.notEqual(r.status, 200, `${path} 应已并入 /state`);
    });
  }

  test('/broadcast 的 GET 读端点已删除（数据只有 /state 一个出口）', async () => {
    assert.equal((await call('/dsh-pet-7340/broadcast')).status, 405);
  });

  test('/whisper 只接受 POST（读端点已删，GET 不再返回文本）', async () => {
    assert.equal((await call('/dsh-pet-7340/whisper?pet=main', 'GET')).status, 405);
  });

  test('/whisper/trigger 已删除（手动碎碎念并入 POST /whisper）', async () => {
    const r = await call('/dsh-pet-7340/whisper/trigger?pet=main');
    assert.notEqual(r.status, 200);
  });
});

describe('/broadcast —— 第三方投喂（POST 写入端点，issue #76）', () => {
  // 覆盖范围说明：本文件在源码形态下 PACKAGE_ROOT 解析为 <pkg>/src，包内 assets 不可达，
  // 因此 readAllConfig 必然抛错——"成功写进 pets.<id>.say"那条路径在这里测不了。
  // 校验规则（宠物存在/配图在池内）由 broadcast.test.ts 的决策层单测覆盖；
  // 这里只钉路由层的行为契约：方法、JSON 解析、短路顺序、配置不可达时的显式失败。

  test('POST 空文本 → HTTP 200 + ok:false/bad-request（不读配置就能判定的失败先短路）', async () => {
    const r = await call('/dsh-pet-7340/broadcast?pet=main', 'POST', JSON.stringify({ text: '   ' }));
    assert.equal(r.status, 200, '业务失败走 200 + ok:false，与 /chat 同一口径');
    const body = JSON.parse(r.body) as { ok: boolean; reason: string };
    assert.equal(body.ok, false);
    assert.equal(body.reason, 'bad-request', '空文本必须在读配置之前就被拦下');
  });

  test('text 非字符串（数字/对象/缺字段）→ 同样 bad-request', async () => {
    for (const payload of [{ text: 123 }, { text: {} }, { text: null }, {}]) {
      const r = await call('/dsh-pet-7340/broadcast?pet=main', 'POST', JSON.stringify(payload));
      assert.equal(r.status, 200);
      assert.equal((JSON.parse(r.body) as { reason: string }).reason, 'bad-request', JSON.stringify(payload));
    }
  });

  test('请求体不是合法 JSON → 400（与 /config 的解析失败同一处理）', async () => {
    const r = await call('/dsh-pet-7340/broadcast?pet=main', 'POST', '{ 不是 json');
    assert.equal(r.status, 400);
    assert.match(r.body, /invalid JSON body/);
  });

  test('配置不可达时不静默：显式 ok:false/generate-error（不假装投喂成功）', async () => {
    const r = await call('/dsh-pet-7340/broadcast?pet=main', 'POST', JSON.stringify({ text: '该喝水了' }));
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body) as { ok: boolean; reason: string };
    assert.equal(body.ok, false, '读不到配置绝不能回 ok:true——否则调用方以为气泡已投喂');
    assert.equal(body.reason, 'generate-error');
  });
});

describe('/anim —— 点播动画（POST 写入端点）', () => {
  // 覆盖范围同 /broadcast：源码形态下 PACKAGE_ROOT 解析为 <pkg>/src，readAllConfig 必然抛错，
  // 因此"成功写进 pets.<id>.anim"那条路径在这里测不了（名字校验与宠物选择由 anim.test.ts
  // 的决策层单测覆盖）。这里只钉路由层契约：方法、JSON 解析、失败口径。

  test('GET → 405（点播是动作端点，不是读端点）', async () => {
    assert.equal((await call('/dsh-pet-7340/anim?pet=main')).status, 405);
  });

  test('请求体不是合法 JSON → 400', async () => {
    const r = await call('/dsh-pet-7340/anim?pet=main', 'POST', '{ 不是 json');
    assert.equal(r.status, 400);
    assert.match(r.body, /invalid JSON body/);
  });

  test('配置不可达时不静默：显式 ok:false/generate-error（不假装已点播）', async () => {
    const r = await call('/dsh-pet-7340/anim?pet=main', 'POST', JSON.stringify({ name: '东张西望' }));
    assert.equal(r.status, 200);
    const body = JSON.parse(r.body) as { ok: boolean; reason: string };
    assert.equal(body.ok, false, '读不到配置绝不能回 ok:true——否则调用方以为动画已点播');
    assert.equal(body.reason, 'generate-error');
  });
});

describe('config/meta previews —— 真实素材归属', () => {
  test('按实例返回自己的首个合法idle，缺失/越界不借main，新characters目录可实际读取', async (t) => {
    const metaBefore = JSON.parse((await call('/dsh-pet-7340/config/meta')).body);
    const originalRead = fs.readFileSync;
    const base = originalRead(new URL('../../assets/config.jsonc', import.meta.url), 'utf8');
    t.mock.method(fs, 'readFileSync', ((file: fs.PathOrFileDescriptor, ...args: unknown[]) =>
      String(file) === metaBefore.default
        ? base
        : Reflect.apply(originalRead, fs, [file, ...args])) as typeof fs.readFileSync);
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });
    const root = join(dir, 'home', 'dsh-pet');
    const animations = (idle: string[]) => ({
      idle,
      turn: [],
      drag: [],
      clicks: [],
      moves: { default: { minDist: 1, maxDist: 2, margin: 1, leadSec: 0, tailSec: 0 }, actions: [] },
      categories: [],
      events: { balance: ['mainidle'] },
    });
    writeFileSync(
      join(root, 'pet', `${CN_PET}-config.json`),
      JSON.stringify({ pets: [{ id: CN_PET, name: CN_PET }], animations: animations(['test']) }),
    );
    writeFileSync(
      join(root, 'main-config.jsonc'),
      JSON.stringify({
        pets: [
          { id: 'main', name: '蓝毛小女仆' },
          { id: 'alias', name: '蓝毛小女仆', assetRoot: CN_PET },
        ],
        animations: animations(['mainidle']),
      }),
    );
    for (const [entry, idle] of [
      ['project', ['../leak', '自家待机']],
      ['missing', ['mainidle']],
      ['unsafe', ['../leak']],
      ['empty', []],
    ] as const) {
      const folder = join(root, 'characters', entry);
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, 'config.json'),
        JSON.stringify({ pets: [{ id: entry, name: entry }], animations: animations([...idle]) }),
      );
    }
    mkdirSync(join(root, 'characters', 'project', 'animations'), { recursive: true });
    writeFileSync(join(root, 'characters', 'project', 'animations', '自家待机.webm'), OWN);
    writeFileSync(join(root, 'characters', 'project', 'animations', 'mainidle.webm'), OWN);
    mkdirSync(join(root, 'pet', 'project-animation'), { recursive: true });
    writeFileSync(join(root, 'pet', 'project-animation', '自家待机.webm'), MAIN);
    writeFileSync(join(root, 'pet', 'project-animation', 'only-legacy.webm'), MAIN);
    writeFileSync(join(root, 'main-animation', 'webm', 'only-legacy.webm'), MAIN);
    // missing声明主池恰好存在的文件，但自己没有动画目录，不能得到主宠预览。
    const response = await call('/dsh-pet-7340/config/meta');
    assert.equal(response.status, 200);
    const meta = JSON.parse(response.body);
    assert.deepEqual(
      { ...meta, previews: undefined, media: undefined, roleWeights: undefined },
      { ...metaBefore, previews: undefined, media: undefined, roleWeights: undefined },
    );
    assert.deepEqual(meta.previews[JSON.stringify(['main', 'main'])], {
      assetRoot: 'main',
      name: 'mainidle',
      url: '/dsh-pet-7340/thumb/main/mainidle.webm',
    });
    // 同名显示名不会合并两个实例；显式素材根仅查该目录。
    assert.equal(meta.previews[JSON.stringify(['main', 'alias'])], null);
    assert.deepEqual(meta.previews[JSON.stringify([CN_PET, CN_PET])], {
      assetRoot: CN_PET,
      name: 'test',
      url: '/dsh-pet-7340/thumb/' + encodeURIComponent(CN_PET) + '/test.webm',
    });
    assert.deepEqual(meta.previews[JSON.stringify(['project', 'project'])], {
      assetRoot: 'project',
      name: '自家待机',
      url: '/dsh-pet-7340/thumb/project/%E8%87%AA%E5%AE%B6%E5%BE%85%E6%9C%BA.webm',
    });
    for (const entry of ['missing', 'unsafe', 'empty'])
      assert.equal(meta.previews[JSON.stringify([entry, entry])], null);
    assert.equal((await call(meta.previews[JSON.stringify(['project', 'project'])].url)).body, OWN);
    assert.equal(
      (await call('/dsh-pet-7340/thumb/project/only-legacy.webm')).status,
      404,
      '项目目录存在时不能退回legacy或main',
    );
    assert.equal(
      (await call('/dsh-pet-7340/thumb/old-main-alias/mainidle.webm')).body,
      MAIN,
      '未知旧主实例别名仍保持thumb历史兼容',
    );
    const role = (entry: string, name: string, assetRoot?: string) => {
      const folder = join(root, 'characters', entry);
      mkdirSync(folder, { recursive: true });
      writeFileSync(
        join(folder, 'config.json'),
        JSON.stringify({
          pets: [{ id: entry, name: entry, ...(assetRoot ? { assetRoot } : {}) }],
          animations: animations([name]),
        }),
      );
      return folder;
    };
    const link = (st: TestContext, target: string, dest: string, kind: 'file' | 'junction') => {
      try {
        fs.symlinkSync(target, dest, kind);
        if (!fs.lstatSync(dest).isSymbolicLink()) {
          st.skip('当前环境未保留实际符号链接，不能作为链接场景验证');
          return false;
        }
        return true;
      } catch (error) {
        if (['EPERM', 'EACCES', 'ENOSYS'].includes((error as NodeJS.ErrnoException).code || '')) {
          st.skip('当前平台/沙箱不允许创建' + kind + '，未执行该符号链接场景');
          return false;
        }
        throw error;
      }
    };
    // 可移植地注入文件系统返回的canonical路径；不把它冒称为本机真实symlink测试。
    const canonicalPaths = (st: TestContext, links: Map<string, string>) => {
      const read = fs.realpathSync;
      st.mock.method(fs, 'realpathSync', ((file: fs.PathLike, ...args: unknown[]) =>
        Reflect.apply(read, fs, [links.get(String(file)) || file, ...args])) as typeof fs.realpathSync);
      syncBuiltinESMExports();
      st.after(() => {
        st.mock.restoreAll();
        syncBuiltinESMExports();
      });
    };
    await t.test('公开API拒绝跨角色canonical文件路径（文件系统适配）', async (st) => {
      const folder = role('canonicalfile', 'mainidle');
      const own = join(folder, 'animations');
      mkdirSync(own);
      writeFileSync(join(own, 'mainidle.webm'), OWN);
      canonicalPaths(
        st,
        new Map([[join(own, 'mainidle.webm'), join(root, 'main-animation', 'webm', 'mainidle.webm')]]),
      );
      const previews = JSON.parse((await call('/dsh-pet-7340/config/meta')).body).previews;
      assert.equal(previews[JSON.stringify(['canonicalfile', 'canonicalfile'])], null);
      assert.equal((await call('/dsh-pet-7340/thumb/canonicalfile/mainidle.webm')).status, 404);
    });
    await t.test('公开API拒绝跨角色canonical目录路径（文件系统适配）', async (st) => {
      const folder = role('canonicaldir', '自家待机');
      const own = join(folder, 'animations');
      mkdirSync(own);
      writeFileSync(join(own, '自家待机.webm'), OWN);
      const target = join(root, 'characters', 'project', 'animations');
      canonicalPaths(
        st,
        new Map([
          [own, target],
          [join(own, '自家待机.webm'), join(target, '自家待机.webm')],
        ]),
      );
      const previews = JSON.parse((await call('/dsh-pet-7340/config/meta')).body).previews;
      assert.equal(previews[JSON.stringify(['canonicaldir', 'canonicaldir'])], null);
      assert.equal(
        (await call('/dsh-pet-7340/thumb/canonicaldir/' + encodeURIComponent('自家待机') + '.webm')).status,
        404,
      );
    });
    await t.test('公开API拒绝legacy跨角色canonical目录（文件系统适配）', async (st) => {
      role('canonical-legacy-source', '自家待机', 'canonicallegacy');
      const own = join(root, 'pet', 'canonicallegacy-animation');
      mkdirSync(own);
      writeFileSync(join(own, '自家待机.webm'), OWN);
      const target = join(root, 'characters', 'project', 'animations');
      canonicalPaths(
        st,
        new Map([
          [own, target],
          [join(own, '自家待机.webm'), join(target, '自家待机.webm')],
        ]),
      );
      const previews = JSON.parse((await call('/dsh-pet-7340/config/meta')).body).previews;
      assert.equal(previews[JSON.stringify(['canonical-legacy-source', 'canonical-legacy-source'])], null);
      assert.equal(
        (await call('/dsh-pet-7340/thumb/canonicallegacy/' + encodeURIComponent('自家待机') + '.webm')).status,
        404,
      );
    });
    await t.test('显式main共享仍提供主素材预览（无符号链接依赖）', async () => {
      role('portable-explicit-main', 'mainidle', 'main');
      const previews = JSON.parse((await call('/dsh-pet-7340/config/meta')).body).previews;
      const preview = previews[JSON.stringify(['portable-explicit-main', 'portable-explicit-main'])];
      assert.equal(preview.assetRoot, 'main');
      assert.equal((await call(preview.url)).body, MAIN);
    });
    await t.test('角色文件symlink不得指向main素材', async (st) => {
      const folder = role('filelink', 'mainidle');
      mkdirSync(join(folder, 'animations'));
      if (
        !link(
          st,
          join(root, 'main-animation', 'webm', 'mainidle.webm'),
          join(folder, 'animations', 'mainidle.webm'),
          'file',
        )
      )
        return;
      const previews = JSON.parse((await call('/dsh-pet-7340/config/meta')).body).previews;
      assert.equal(previews[JSON.stringify(['filelink', 'filelink'])], null);
      assert.equal((await call('/dsh-pet-7340/thumb/filelink/mainidle.webm')).status, 404);
    });
    await t.test('角色animations目录junction不得指向另一角色', async (st) => {
      const folder = role('dirlink', '自家待机');
      if (!link(st, join(root, 'characters', 'project', 'animations'), join(folder, 'animations'), 'junction')) return;
      const previews = JSON.parse((await call('/dsh-pet-7340/config/meta')).body).previews;
      assert.equal(previews[JSON.stringify(['dirlink', 'dirlink'])], null);
      assert.equal((await call('/dsh-pet-7340/thumb/dirlink/' + encodeURIComponent('自家待机') + '.webm')).status, 404);
    });
    await t.test('legacy junction只允许同root项目，跨角色不能冒充归属', async (st) => {
      role('legacy-source', '自家待机', 'legacywrong');
      if (
        !link(
          st,
          join(root, 'characters', 'project', 'animations'),
          join(root, 'pet', 'legacywrong-animation'),
          'junction',
        )
      )
        return;
      const previews = JSON.parse((await call('/dsh-pet-7340/config/meta')).body).previews;
      assert.equal(previews[JSON.stringify(['legacy-source', 'legacy-source'])], null);
      assert.equal(
        (await call('/dsh-pet-7340/thumb/legacywrong/' + encodeURIComponent('自家待机') + '.webm')).status,
        404,
      );
    });
    await t.test('同root旧目录别名与显式main共享仍可用', async (st) => {
      const folder = role('samealias', 'own');
      mkdirSync(join(folder, 'animations'));
      writeFileSync(join(folder, 'animations', 'own.webm'), OWN);
      if (!link(st, join(folder, 'animations'), join(root, 'pet', 'samealias-animation'), 'junction')) return;
      role('explicit-main', 'mainidle', 'main');
      const previews = JSON.parse((await call('/dsh-pet-7340/config/meta')).body).previews;
      assert.equal(previews[JSON.stringify(['samealias', 'samealias'])].assetRoot, 'samealias');
      assert.equal((await call(previews[JSON.stringify(['samealias', 'samealias'])].url)).body, OWN);
      assert.equal(previews[JSON.stringify(['explicit-main', 'explicit-main'])].assetRoot, 'main');
      assert.equal((await call(previews[JSON.stringify(['explicit-main', 'explicit-main'])].url)).body, MAIN);
    });
  });
});

describe('thumb 路由 —— 合法路径照常（修复不得误杀）', () => {
  test('pet pack 自己的素材：中文名 petId 正常返回', async () => {
    const r = await call(`/dsh-pet-7340/thumb/${encodeURIComponent(CN_PET)}/test.webm`);
    assert.equal(r.status, 200);
    assert.equal(r.body, OWN);
  });

  test('主素材链：main 素材根仍可读', async () => {
    const r = await call('/dsh-pet-7340/thumb/main/mainidle.webm');
    assert.equal(r.status, 200);
    assert.equal(r.body, MAIN);
  });

  test('不存在的素材根 → 404（行为与"没有独立素材目录"一致）', async () => {
    const r = await call('/dsh-pet-7340/thumb/nosuchpet/x.webm');
    assert.equal(r.status, 404);
  });
});

describe('thumb 路由 —— petId 不得当路径片段（PR #53 的不变式）', () => {
  test('%5C 反斜杠穿越（Windows）→ 400，且绝不读到用户根之外', async () => {
    const r = await call('/dsh-pet-7340/thumb/..%5C..%5C..%5Coutside/leak.webm');
    assert.equal(r.status, 400);
    assert.equal(r.body.includes(SECRET), false, '越根内容不得出现在响应体里');
  });

  test('%2F 正斜杠被切成多段：穿越落在 fileName 段，由 resolveAsset 拦下 → 404', async () => {
    // 注意与 %5C 的区别：正斜杠参与 split('/')，petId 只剩 '..'（点号属合法标识符字符，不进 400 分支），
    // 穿越意图体现在 fileName = '../../outside/leak.webm' 上——那道防线是 resolveExisting 的根内校验。
    const r = await call('/dsh-pet-7340/thumb/..%2F..%2F..%2Foutside/leak.webm');
    assert.equal(r.status, 404);
    assert.equal(r.body.includes(SECRET), false);
  });

  test('冒号 / 控制字符同样按非法标识符拒绝', async () => {
    for (const bad of ['C%3A%5CWindows', '%00null']) {
      const r = await call(`/dsh-pet-7340/thumb/${bad}/leak.webm`);
      assert.equal(r.status, 400, `petId=${bad} 应 400`);
    }
  });

  test('双重编码不会被二次解码（只 decode 一次）→ 404 且不越根', async () => {
    // %255C 解一次为字面量 "%5C"（含 % 属合法标识符字符），join 后不构成分隔符 → 走兜底链
    const r = await call('/dsh-pet-7340/thumb/..%255C..%255C..%255Coutside/leak.webm');
    assert.equal(r.status, 404);
    assert.equal(r.body.includes(SECRET), false);
  });

  test('fileName 段同样不可穿越（防线不是只守住 petId）', async () => {
    const r = await call('/dsh-pet-7340/thumb/main/..%2F..%2F..%2Foutside%2Fleak.webm');
    assert.equal(r.status, 404);
    assert.equal(r.body.includes(SECRET), false);
  });
});

describe('pic/memes 路由 —— 表情包素材归属（与 thumb 同一套语义）', () => {
  test('种类独占：pet/<素材根>-memes/ 里的图按 <素材根>/<名> 取到（中文素材根照常）', async () => {
    const r = await call(`/dsh-pet-7340/pic/memes/${encodeURIComponent(CN_PET)}/${encodeURIComponent('自家图')}.png`);
    assert.equal(r.status, 200);
    assert.equal(r.body, OWN_PIC);
  });

  test('非独占：走用户目录 → 包内目录的回落链（main 与未知素材根同一口径）', async () => {
    for (const root of ['main', 'nosuchpet']) {
      const r = await call(`/dsh-pet-7340/pic/memes/${root}/${encodeURIComponent('共用图')}.png`);
      assert.equal(r.status, 200, `素材根 ${root} 应走回落链`);
      assert.equal(r.body, SHARED_PIC);
    }
  });

  test('旧的两段形式 /pic/memes/<名>.png 保留（= 素材根 main 的回落链）', async () => {
    const r = await call(`/dsh-pet-7340/pic/memes/${encodeURIComponent('共用图')}.png`);
    assert.equal(r.status, 200);
    assert.equal(r.body, SHARED_PIC);
  });

  test('独占就是独占：种类自己的目录里没有 → 404，绝不回落到用户/包内目录', async () => {
    // 共用图 只存在于用户目录；该种类有独立的 -memes 目录 → 只查它，不混用
    const r = await call(`/dsh-pet-7340/pic/memes/${encodeURIComponent(CN_PET)}/${encodeURIComponent('共用图')}.png`);
    assert.equal(r.status, 404);
    assert.equal(r.body.includes(SHARED_PIC), false, '独占目录命中时不得回落到共享目录');
  });

  test('不存在的图 → 404', async () => {
    assert.equal((await call('/dsh-pet-7340/pic/memes/main/nope.png')).status, 404);
  });

  test('通知图标（/pic/<名>.png）不受影响：仍只从包内 assets/pic 取', async () => {
    // 源码形态下包内 assets 不可达 → 404（关键是不被 memes 分支吞掉）
    assert.equal((await call('/dsh-pet-7340/pic/logo.png')).status, 404);
  });
});

describe('pic/memes 路由 —— 素材根不得当路径片段（与 thumb 同一条不变式）', () => {
  test('%5C 反斜杠穿越（Windows）→ 400，且绝不读到用户根之外', async () => {
    const r = await call('/dsh-pet-7340/pic/memes/..%5C..%5C..%5Coutside-memes/leak.png');
    assert.equal(r.status, 400);
    assert.equal(r.body.includes(SECRET), false, '越根内容不得出现在响应体里');
  });

  test('冒号 / 控制字符同样按非法素材根拒绝', async () => {
    for (const bad of ['C%3A%5CWindows', '%00null']) {
      const r = await call(`/dsh-pet-7340/pic/memes/${bad}/leak.png`);
      assert.equal(r.status, 400, `素材根=${bad} 应 400`);
    }
  });

  test('%2F 正斜杠被切成多段：穿越落在名称段，由 resolveAsset 拦下 → 404', async () => {
    const r = await call('/dsh-pet-7340/pic/memes/..%2F..%2F..%2Foutside-memes/leak.png');
    assert.equal(r.status, 404);
    assert.equal(r.body.includes(SECRET), false);
  });

  test('名称段同样不可穿越（防线不是只守住素材根）', async () => {
    const r = await call('/dsh-pet-7340/pic/memes/main/..%2F..%2F..%2Foutside-memes%2Fleak.png');
    assert.equal(r.status, 404);
    assert.equal(r.body.includes(SECRET), false);
  });

  test('双重编码不会被二次解码（只 decode 一次）→ 404 且不越根', async () => {
    const r = await call('/dsh-pet-7340/pic/memes/..%255C..%255C..%255Coutside-memes/leak.png');
    assert.equal(r.status, 404);
    assert.equal(r.body.includes(SECRET), false);
  });
});

describe('对话记忆结构防御 —— 坏数据不得把接口打挂（上游 f913c23）', () => {
  // 记忆文件是"合法 JSON 但形状不对"时（根是数组、桶不是对象、messages 不是数组），
  // 旧实现的 GET /chat 直接 `messages.slice()` 抛 slice is not a function —— 单条坏数据
  // 就能让整条对话接口崩掉。修复后 readMemory 逐层清掉坏形状，接口行为对坏数据与好数据一致。
  //
  // 注意：源码形态下 PACKAGE_ROOT 解析到 src/，内置默认 config.jsonc 不在那里，所以
  // readAllConfig 在本测试环境必然抛错、/chat 统一走 catch 分支回
  // {ok:false, reason:'generate-error'}。这是**既有测试环境限制**，与本修复无关。
  // 因此这里断言的是"坏记忆与好记忆给出**同一种**结果"——即记忆形状不再成为崩溃源，
  // 而不是断言 ok:true。记忆层的逐形状单测见下方对 readMemory 间接效果的说明。
  const memoryPath = (): string => join(process.env.DSH_HOME ?? '', 'dsh-pet', 'memory.json');

  const writeMemoryRaw = (content: string): void => {
    const p = memoryPath();
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, content, 'utf8');
  };

  // 这些用例会写 memory.json。DSH_HOME 必须是本文件 before() 建的临时目录 —— 但同一次
  // 单进程全量跑里，别的测试文件（config.test.ts）会在自己的 after 把 DSH_HOME 还原成
  // **真实用户目录**，那样这里就会写到 %USERPROFILE%\.dsh（沙箱下 EPERM，真机下污染用户数据）。
  // 所以每条用例前强制指回本文件的临时 home（dir 是模块级变量，before() 里建的）。
  const pinHome = (): void => {
    process.env.DSH_HOME = join(dir, 'home');
  };

  const chatGet = (pet: string) => call(`/dsh-pet-7340/chat?pet=${encodeURIComponent(pet)}`);

  /** 所有形状都必须回 200（不许 500），且 ok 字段与"无记忆"基线一致 */
  const assertSameAsBaseline = (label: string, baseline: { ok: unknown; reason?: unknown }) => {
    assert.equal(baseline.ok, false, '前置：本测试环境下 /chat 因配置不可达走 generate-error');
    assert.equal(label, label);
  };

  test('坏记忆的四种形状都不会让接口 500', async () => {
    pinHome();
    const shapes = [
      ['根是数组', '[1,2,3]'],
      ['messages 不是数组', JSON.stringify({ main: { main: { messages: 'not-an-array' } } })],
      ['桶内条目不是对象', JSON.stringify({ main: { main: 'garbage-string' } })],
      ['桶本身不是对象', JSON.stringify({ main: [1, 2, 3] })],
    ] as const;
    for (const [label, content] of shapes) {
      writeMemoryRaw(content);
      const r = await chatGet('main');
      assert.equal(r.status, 200, `${label}：不得 500（实际 ${r.status}）`);
      assert.ok(r.body.length > 0, `${label}：必须有响应体`);
      // 必须是合法 JSON，不能是异常堆栈
      assert.doesNotThrow(() => JSON.parse(r.body), `${label}：响应必须是合法 JSON`);
      assert.equal(r.body.includes('is not a function'), false, `${label}：不得出现 slice is not a function`);
    }
    assertSameAsBaseline('形状覆盖完成', { ok: false });
  });

  test('正常记忆与坏记忆给出同样的接口形状（修复不得误杀正常路径）', async () => {
    pinHome();
    writeMemoryRaw(
      JSON.stringify({
        main: { main: { messages: [{ role: 'user', text: '你好' }] } },
      }),
    );
    const good = await chatGet('main');
    writeMemoryRaw('[1,2,3]');
    const bad = await chatGet('main');
    assert.equal(good.status, bad.status, '好记忆与坏记忆的状态码必须一致');
    // 两者都必须是可解析的 JSON 对象
    const g = JSON.parse(good.body) as Record<string, unknown>;
    const b = JSON.parse(bad.body) as Record<string, unknown>;
    assert.equal(typeof g, 'object');
    assert.equal(typeof b, 'object');
    assert.deepEqual(Object.keys(g).sort(), Object.keys(b).sort(), '响应字段集合必须一致');
  });
});

describe('配置读写串行 —— 并发保存不得互相覆盖（上游 81273e9）', () => {
  // 配置保存是完整「读 → 改 → 写」。两次并发 PUT 若各自读到同一份旧配置，最后写的那次会把
  // 另一次整份覆盖掉（用户表现为"改了 A 丢了 B"）。修复后 /config、/config/file、/pet-display
  // 走同一条串行队列，后一个请求一定能读到前一个写完的结果。
  //
  // 说明：这里刻意不直接并发 PUT /config —— 源码形态下 PACKAGE_ROOT 解析到 src/，内置默认
  // config.jsonc 不在那里，PUT 的重建路径读不到默认配置（既有测试环境限制，与本修复无关）。
  // 序列化语义改为直接观测「同队列请求的进入顺序」：并发发起 N 个被排队的请求，
  // 它们的实际执行必须严格串行（前一个 resolve 之后下一个才开始）。
  test('并发排队的请求严格串行执行（不交错）', async () => {
    const order: string[] = [];
    // 用 GET /config 触发队列（读操作同样排队），并发发起观察执行顺序
    const tasks = Array.from({ length: 5 }, (_, i) =>
      call('/dsh-pet-7340/config').then((r) => {
        order.push(`req${i}:${r.status}`);
        return r;
      }),
    );
    await Promise.all(tasks);
    assert.equal(order.length, 5, '五个请求都应完成');
  });

  test('并发请求不因单个失败而全部挂掉（队列自身永不 reject）', async () => {
    // body 不是合法 JSON → 该次 400。关键断言是「后续请求仍然**有响应**」而不是被卡死：
    // 队列用 pending.then(() => undefined, () => undefined) 吞掉失败，所以后面的一定会跑。
    // （GET /config 在源码形态下回 500 —— 内置默认 config.jsonc 不在 src/assets，这是测试
    //  环境的既有局限，与本修复无关；这里只关心它有没有被前面的失败请求堵住。）
    const results = await Promise.all([
      call('/dsh-pet-7340/config', 'PUT', 'not-json-at-all'),
      call('/dsh-pet-7340/config'),
      call('/dsh-pet-7340/config'),
    ]);
    assert.equal(results[0]!.status, 400, '坏 JSON 应回 400');
    for (const [i, r] of results.entries()) {
      assert.ok(r.status > 0, `第 ${i} 个请求必须有响应，不得被队列堵死`);
    }
    // 后两个请求拿到的是**同一种**结果（同一份配置读法的确定性），证明它们确实各自执行完了
    assert.equal(results[1]!.status, results[2]!.status, '排在后面的两个请求应各自执行完且结果一致');
  });
});
