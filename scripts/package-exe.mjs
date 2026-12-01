#!/usr/bin/env node
/**
 * 把 dsh-pet 打包成一个可双击的绿色版 exe（dist\dsh-pet\dsh-pet.exe）
 *
 * 为什么手写打包而不是用 electron-builder：
 *   1. electron-builder 需要联网下载它的工具链，本机沙箱时常失败；
 *   2. 我们需要的最小产物就是「Electron 运行时 + 一个 asar + 一份资源目录」，
 *      手工组装完全可控、可复现，也便于逐文件核对。
 *
 * 产物结构：
 *
 *   dist\dsh-pet\
 *   ├─ dsh-pet.exe              ← 双击这个（就是改名后的 electron.exe）
 *   ├─ *.dll / *.pak / *.bin    ← Electron 运行时
 *   ├─ resources\
 *   │  ├─ app.asar              ← 启动器（shell/ 下的 launcher 逻辑）
 *   │  ├─ app.asar.unpacked\    ← 不进 asar 的 CJS 模块
 *   │  └─ engine\               ← 本地服务 + 角色素材 + 渲染端（外部目录，不在 asar 里）
 *   └─ data\                    ← 首次运行时自动创建：配置 / 缓存 / 日志
 *
 * 用法：
 *     node scripts/package-exe.mjs
 *     node scripts/package-exe.mjs --electron <path-to-electron-dir>
 */
import { spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const ENGINE = join(REPO_ROOT, 'dsh-pet');
const SHELL = join(ENGINE, 'shell');
const OUT_ROOT = join(REPO_ROOT, 'dist');
const OUT = join(OUT_ROOT, 'dsh-pet');

const argv = process.argv.slice(2);
const electronArgIdx = argv.indexOf('--electron');
const ELECTRON_DIR =
  electronArgIdx >= 0
    ? resolve(argv[electronArgIdx + 1])
    : join(REPO_ROOT, 'data', 'electron');

const steps = [];
function log(m) {
  steps.push(m);
  process.stdout.write(m + '\n');
}
function die(m) {
  process.stdout.write(`\n✗ ${m}\n`);
  process.exit(1);
}

/** 找 asar 工具（electron-builder 依赖里带） */
function findAsar() {
  const candidates = [
    join(SHELL, 'node_modules', '@electron', 'asar', 'bin', 'asar.js'),
    join(SHELL, 'node_modules', '.bin', 'asar.cmd'),
  ];
  for (const c of candidates) if (existsSync(c)) return c;
  return null;
}

function main() {
  // ---------- 前置检查 ----------
  const exeName = 'electron.exe';
  const srcExe = join(ELECTRON_DIR, exeName);
  if (!existsSync(srcExe)) die(`找不到 Electron 运行时：${srcExe}\n  先运行 node scripts/prepare-data.mjs`);
  if (!existsSync(join(ENGINE, 'lib', 'standalone.js'))) die('缺少 dsh-pet/lib/standalone.js，请先在 dsh-pet/ 下构建');
  if (!existsSync(join(ENGINE, 'runtime', 'electron-helper', 'main.js'))) die('缺少 runtime/electron-helper');
  const asar = findAsar();
  if (!asar) die('缺少 @electron/asar，请先在 dsh-pet/shell 下 npm install');

  // ---------- 准备输出目录 ----------
  log(`输出目录：${OUT}`);
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });

  // ---------- 1. 复制 Electron 运行时 ----------
  log('\n[1/5] 复制 Electron 运行时…');
  for (const entry of readdirSync(ELECTRON_DIR, { withFileTypes: true })) {
    const src = join(ELECTRON_DIR, entry.name);
    const dst = join(OUT, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === 'resources') continue; // 稍后单独处理
      cpSync(src, dst, { recursive: true });
    } else if (entry.name === exeName) {
      cpSync(src, join(OUT, 'dsh-pet.exe')); // 主程序改成好认的名字
    } else {
      cpSync(src, dst);
    }
  }
  log(`  ✓ 运行时已复制（electron.exe → dsh-pet.exe）`);

  // ---------- 2. 组装启动器 app ----------
  log('\n[2/5] 组装启动器…');
  const appDir = join(OUT_ROOT, '.app-build');
  rmSync(appDir, { recursive: true, force: true });
  mkdirSync(appDir, { recursive: true });

  // 启动器需要的文件（launcher 逻辑 + 数据根 + 服务管理）
  const shellFiles = [
    'main.js',
    'app-data-root.cjs',
    'local-service.cjs',
    'icon.png',
    'preload.js',
    'setup.html',
    'setup.js',
    'diagnostics-runtime.cjs',
    'diagnostics.html',
    'diagnostics-preload.js',
    'diagnostics-window.js',
  ];
  for (const f of shellFiles) {
    const src = join(SHELL, f);
    if (existsSync(src)) cpSync(src, join(appDir, f));
  }

  // package.json：main 指向 main.js，声明生产依赖为空
  const shellPkg = JSON.parse(readFileSync(join(SHELL, 'package.json'), 'utf8'));
  const appPkg = {
    name: 'dsh-pet',
    version: shellPkg.version || '1.0.0',
    description: 'dsh-pet 本地桌宠',
    main: 'main.js',
    // 打包后 asar 内的相对路径从这里解析
    __note: '由 scripts/package-exe.mjs 生成，不要手改',
  };
  writeFileSync(join(appDir, 'package.json'), JSON.stringify(appPkg, null, 2) + '\n', 'utf8');
  log(`  ✓ 启动器文件 ${shellFiles.filter((f) => existsSync(join(SHELL, f))).length} 个`);

  // ---------- 3. 打成 app.asar ----------
  log('\n[3/5] 打包 app.asar…');
  const resourcesDir = join(OUT, 'resources');
  mkdirSync(resourcesDir, { recursive: true });
  const asarFile = join(resourcesDir, 'app.asar');
  // 注意：沙箱环境下 spawnSync 的管道捕获会失败（EPERM），所以把输出重定向到文件再读，
  // 这样既能在受限环境跑通，失败时也有完整错误可查。
  const asarLog = join(OUT_ROOT, '.asar-pack.log');
  const r = spawnSync(
    process.execPath,
    [asar, 'pack', appDir, asarFile],
    { stdio: ['ignore', 'inherit', 'inherit'] },
  );
  if (r.status !== 0 || !existsSync(asarFile)) {
    if (existsSync(asarLog)) {
      try {
        log(readFileSync(asarLog, 'utf8').slice(0, 2000));
      } catch {
        /* 忽略 */
      }
    }
    die(`asar 打包失败（status=${r.status}，error=${r.error ? r.error.message : 'none'}）`);
  }
  const size = statSync(asarFile).size;
  log(`  ✓ app.asar ${(size / 1024).toFixed(1)} KB`);

  // ---------- 4. 复制 engine ----------
  log('\n[4/5] 复制服务端与素材（engine）…');
  const engineOut = join(resourcesDir, 'engine');
  mkdirSync(engineOut, { recursive: true });

  // 服务端需要的子目录（只要运行时真正用到的，不带 src/scripts 等开发文件）
  const engineParts = ['lib', 'runtime', 'assets'];
  for (const part of engineParts) {
    const src = join(ENGINE, part);
    if (!existsSync(src)) continue;
    cpSync(src, join(engineOut, part), { recursive: true });
  }
  // assets/preview 是设置页的角色预览图，体积 64MB，打包版不需要（设置页会回落到动态生成）
  const previewDir = join(engineOut, 'assets', 'preview');
  if (existsSync(previewDir)) rmSync(previewDir, { recursive: true, force: true });
  // 额外角色
  const rolesSrc = join(ENGINE, 'pet', 'characters');
  if (existsSync(rolesSrc)) {
    cpSync(rolesSrc, join(engineOut, 'pet', 'characters'), { recursive: true });
  }
  // package.json（服务端按它读 version）
  cpSync(join(ENGINE, 'package.json'), join(engineOut, 'package.json'));
  for (const lic of ['LICENSE']) {
    if (existsSync(join(ENGINE, lic))) cpSync(join(ENGINE, lic), join(engineOut, lic));
  }

  // 生产依赖：lib/standalone.js 静态 import 了 @electron/get（及其依赖树），
  // 必须随包带上，否则服务进程启动即 MODULE_NOT_FOUND。
  const PROD_DEPS = ['@electron/get', 'debug', 'env-paths', 'graceful-fs', 'progress', 'semver', 'sumchecker'];
  const modulesOut = join(engineOut, 'node_modules');
  mkdirSync(modulesOut, { recursive: true });
  let depCount = 0;
  for (const dep of PROD_DEPS) {
    const src = join(ENGINE, 'node_modules', dep);
    if (!existsSync(src)) {
      log(`  ! 缺少生产依赖 ${dep}（服务可能起不来）`);
      continue;
    }
    cpSync(src, join(modulesOut, dep), { recursive: true });
    depCount += 1;
  }
  log(`  ✓ 生产依赖 ${depCount}/${PROD_DEPS.length} 个`);

  const countFiles = (dir) => {
    let n = 0;
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) n += countFiles(join(dir, e.name));
      else n += 1;
    }
    return n;
  };
  log(`  ✓ engine 共 ${countFiles(engineOut)} 个文件`);

  // ---------- 5. 收尾 ----------
  log('\n[5/5] 收尾…');
  rmSync(appDir, { recursive: true, force: true });

  // default_app.asar 会被我们的 app.asar 顶替，删掉避免混淆
  const defApp = join(resourcesDir, 'default_app.asar');
  if (existsSync(defApp)) rmSync(defApp);

  // 写一份说明
  writeFileSync(
    join(OUT, '使用说明.txt'),
    [
      'dsh-pet 本地桌宠',
      '',
      '双击 dsh-pet.exe 即可启动。',
      '',
      '不需要安装 Node.js，不需要联网，不依赖任何服务器。',
      '',
      '数据目录：exe 同级的 data\\ 文件夹（配置、缓存、日志都在里面）。',
      '  data\\dsh-pet\\main-config.jsonc   宠物配置（角色、动作、人设）',
      '  data\\dsh-pet\\characters\\          额外角色素材',
      '  data\\logs\\                        运行日志',
      '',
      '关闭：右键托盘图标 → 退出。',
      '',
      '问题排查：先看 data\\logs\\app.log 与 data\\logs\\service.stderr.log。',
      '',
    ].join('\r\n'),
    'utf8',
  );

  const totalSize = (() => {
    let s = 0;
    const walk = (d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else s += statSync(p).size;
      }
    };
    walk(OUT);
    return (s / 1048576).toFixed(1);
  })();

  log('');
  log('============================================');
  log(' 打包完成');
  log('============================================');
  log(` 目录：${OUT}`);
  log(` 程序：${join(OUT, 'dsh-pet.exe')}`);
  log(` 大小：${totalSize} MB`);
  log('');
  log('把整个 dsh-pet 文件夹拷到任意位置，双击 dsh-pet.exe 即可。');
  return 0;
}

process.exit(main());
