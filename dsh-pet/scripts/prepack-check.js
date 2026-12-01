#!/usr/bin/env node
/**
 * ============================================================================
 * prepack-check.js —— 发布前健康检查（脱离 DSH 后的口径）
 * ============================================================================
 *
 * 【作用】
 *   在 `npm publish` / `npm pack` 之前自动运行（package.json 的 "prepack"），
 *   逐项检查包是否"可发布 / 可运行"。任何一项失败都会置 exit code 为 1。
 *
 * 【检查项】
 *   1. 必需文件是否存在（lib、类型声明、桌面运行时）
 *   2. **动画完整性**：config.jsonc 引用的每一个动画名都必须在 assets/webm 里有同名
 *      .webm（缺一个 = 随机链/点播到它时静默播不出来）；并列出未被引用的孤儿素材
 *      （不阻断，只提示 —— 素材不丢是硬要求，孤儿只说明"有素材没接进链里"）
 *   3. 待机动画必须存在（播放链的兜底）
 *   4. 原始母版不得进包
 *   5. 表情包图片随包发布，且 memes 键与图片对齐
 *   6. 包总大小 < 200MB
 *   7. 构建产物不得引入未声明的外部 helper（@oxc-project/runtime）
 *
 * 说明：本包已脱离 DSH 独立运行（独立模式 + Windows 桌面壳），因此**不再**检查
 * cordis.patch.yml / dsh.bundle / dsh.client / client bundle 形态这些 DSH 发布门禁。
 * ============================================================================
 */
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// 包根目录（scripts/ 的上一级）
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const fail = (msg) => {
  console.error(`[prepack-check] FAIL: ${msg}`);
  process.exitCode = 1;
};
const ok = (msg) => console.log(`[prepack-check] ok: ${msg}`);
/** JSONC → JSON：字符串感知地剥离行注释与块注释（config.jsonc 里有行尾注释） */
const stripJsonc = (s) => {
  let out = '';
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) {
      out += c;
      if (c === '\\') out += s[++i] ?? '';
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
      continue;
    }
    if (c === '/' && s[i + 1] === '/') {
      while (i < s.length && s[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (c === '/' && s[i + 1] === '*') {
      i += 2;
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++;
      i++;
      continue;
    }
    out += c;
  }
  return out;
};

// ---- 1. 必需文件存在性（桌面运行时逐个列出：main.js 会 require 它们，缺了启动即崩）----
const required = [
  'lib/index.js', // 宿主半侧
  'lib/standalone.js', // 独立模式 CLI（bin: dsh-pet-standalone）
  'lib/types/index.d.ts', // 宿主类型声明
  'runtime/electron-helper/main.js',
  'runtime/electron-helper/pointer-target.js',
  'runtime/electron-helper/host-liveness.js',
  'runtime/electron-helper/topmost-watchdog.js',
  'runtime/electron-helper/tray-platform.js',
  'runtime/electron-helper/dpi-linearization.js',
  'runtime/electron-helper/preload.js',
  'runtime/electron-helper/renderer.js',
  'runtime/electron-helper/sprite.js',
  'runtime/electron-helper/events.js',
  'runtime/electron-helper/constants.js',
  'runtime/electron-helper/shared-core.js', // src/shared 构建产物（window.PetShared）
  'runtime/electron-helper/index.html',
  'runtime/electron-helper/settings.html',
  'runtime/electron-helper/settings.js',
  'runtime/electron-helper/role-settings.js',
  'runtime/electron-helper/diagnostics.js',
];
for (const f of required) {
  existsSync(join(ROOT, f)) ? ok(`exists ${f}`) : fail(`missing ${f}`);
}

// ---- 2. 动画完整性：配置引用的动画名 ⊆ assets/webm 里的实际文件 ----
const webmDir = join(ROOT, 'assets', 'webm');
const webmFiles = existsSync(webmDir)
  ? readdirSync(webmDir)
      .filter((n) => n.endsWith('.webm'))
      .map((n) => n.slice(0, -'.webm'.length))
  : [];
const webmSet = new Set(webmFiles);
try {
  const conf = JSON.parse(stripJsonc(readFileSync(join(ROOT, 'assets', 'config.jsonc'), 'utf8')));
  const a = conf.animations ?? {};
  /** 收集配置里引用的全部动画名（含事件档位的数组候选） */
  const referenced = new Set();
  const addNames = (list) => {
    for (const item of Array.isArray(list) ? list : []) if (typeof item === 'string' && item) referenced.add(item);
  };
  addNames(a.idle);
  addNames(a.turn);
  addNames(a.drag);
  addNames(a.clicks);
  for (const mv of Array.isArray(a.moves?.actions) ? a.moves.actions : [])
    if (typeof mv?.name === 'string' && mv.name) referenced.add(mv.name);
  for (const cat of Array.isArray(a.categories) ? a.categories : []) addNames(cat?.actions);
  for (const pool of Object.values(a.events ?? {})) {
    for (const slot of Array.isArray(pool) ? pool : []) {
      if (typeof slot === 'string') referenced.add(slot);
      else if (Array.isArray(slot)) addNames(slot);
    }
  }
  for (const suite of Array.isArray(a.sleep) ? a.sleep : []) {
    if (!suite || typeof suite !== 'object' || Array.isArray(suite)) continue;
    for (const stage of ['start', 'loop', 'end']) {
      if (typeof suite[stage] === 'string') addNames([suite[stage]]);
      else addNames(suite[stage]);
    }
  }
  const missing = [...referenced].filter((n) => !webmSet.has(n));
  if (missing.length === 0) {
    ok(`animation integrity: ${referenced.size} referenced names all present in assets/webm`);
  } else {
    fail(
      `config references ${missing.length} animation(s) with no .webm in assets/webm: ` +
        `${missing.slice(0, 12).join('、')}${missing.length > 12 ? '…' : ''}`,
    );
  }
  // 孤儿素材：有文件但没被配置引用 —— 不阻断（素材保留是硬要求），只提示
  const orphans = webmFiles.filter((n) => !referenced.has(n));
  if (orphans.length === 0) ok('no orphan webm (every asset is wired into the config)');
  else
    console.log(
      `[prepack-check] note: ${orphans.length} 个 webm 未接入配置（不阻断；确认是否有意保留）：` +
        `${orphans.slice(0, 12).join('、')}${orphans.length > 12 ? '…' : ''}`,
    );
} catch (e) {
  fail(`cannot verify animation integrity (config.jsonc 解析失败：${e.message})`);
}

// ---- 3. 至少有待机动画（播放链兜底）----
existsSync(join(webmDir, '待机呼吸休闲.webm')) ? ok('idle webm present') : fail('missing 待机呼吸休闲.webm');

// ---- 4. 原始母版不得进 npm 包（播放素材在 assets/webm 子目录）----
const originals = readdirSync(join(ROOT, 'assets')).filter((n) => n.endsWith('.webm'));
if (originals.length > 0)
  fail(`original masters must not ship: ${originals.join(', ')} (move them to GitHub Releases)`);
else ok('no original masters in assets/');

// ---- 5. 表情包图片必须随包发布（配图功能的素材源）----
const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
for (const notice of ['assets/SLEEP-ASSETS-LICENSE.md', 'assets/sleep-assets-manifest.json']) {
  if (existsSync(join(ROOT, notice)) && Array.isArray(pkg.files) && pkg.files.includes(notice))
    ok('material notice ships: ' + notice);
  else fail('material notice must exist and ship alongside sleep WebMs: ' + notice);
}
const memesDir = join(ROOT, 'assets', 'memes');
if (Array.isArray(pkg.files) && pkg.files.includes('assets/memes')) ok('files includes assets/memes');
else fail('package.json files must include assets/memes (meme images would not ship)');
const memePngs = existsSync(memesDir) ? readdirSync(memesDir).filter((n) => n.endsWith('.png')) : [];
if (memePngs.length > 0) ok(`meme images present (${memePngs.length} png)`);
else fail('no png in assets/memes (碎碎念/对话配图会整体失效)');
try {
  const conf = JSON.parse(stripJsonc(readFileSync(join(ROOT, 'assets', 'config.jsonc'), 'utf8')));
  const keys = Object.keys(conf.memes ?? {});
  const onDisk = new Set(memePngs.map((n) => n.slice(0, -'.png'.length)));
  const missing = keys.filter((k) => !onDisk.has(k));
  const extra = [...onDisk].filter((k) => !keys.includes(k));
  if (!missing.length && !extra.length) ok(`memes mapping aligned (${keys.length} keys = ${memePngs.length} png)`);
  else
    console.log(
      `[prepack-check] note: memes 键与图片不齐 —— 缺图 ${missing.length} 条${
        missing.length ? `（${missing.join('、')}）` : ''
      }；没写进配置的图 ${extra.length} 张${extra.length ? `（${extra.join('、')}）` : ''}`,
    );
} catch (e) {
  console.log(`[prepack-check] note: 跳过 memes 键对齐核对（config.jsonc 解析失败：${e.message}）`);
}

// ---- 6. 包总大小估算（排除 node_modules/.git/脚本/素材源目录/README预览GIF）----
let total = 0;
const walk = (dir) => {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!['node_modules', '.git', 'scripts', 'step01', 'step02', 'step03', 'preview'].includes(entry.name)) walk(p);
    } else if (!entry.name.endsWith('.map')) {
      if (!entry.name.endsWith('.tgz')) total += statSync(p).size;
    }
  }
};
walk(ROOT);
const mb = (total / 1e6).toFixed(1);
if (total > 200e6) fail(`package too large: ${mb}MB (limit 200MB)`);
else ok(`package size ${mb}MB`);

// ---- 7. 构建产物不得引入未声明的外部 helper（@oxc-project/runtime）----
const OXC_RUNTIME = '@oxc-project/runtime';
const oxcBundles = ['lib/index.js', 'lib/standalone.js', 'runtime/electron-helper/shared-core.js'].filter((f) => {
  const p = join(ROOT, f);
  return existsSync(p) && readFileSync(p, 'utf8').includes(OXC_RUNTIME);
});
if (oxcBundles.length > 0)
  fail(
    `bundle imports undeclared helper ${OXC_RUNTIME} (${oxcBundles.join(', ')}) — ` +
      '类字段改用 declare + 构造器赋值（见 src/host/helper-process.ts 的约定）',
  );
else ok(`no undeclared ${OXC_RUNTIME} import in bundles`);

// ---- 汇总 ----
if (process.exitCode) console.error('\n[prepack-check] fix the failures above before publishing.');
else console.log('\n[prepack-check] all checks passed — ready to pack/publish.');
