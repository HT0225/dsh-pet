#!/usr/bin/env node
/**
 * 一次性准备本地 Electron 运行时（scripts/prepare-electron.mjs）
 *
 * 目标：让「双击快捷方式」**不再需要 Node.js**。
 *
 * 做法：把一份 Electron 运行时放进 `data/electron/`。之后启动脚本直接
 * `data\electron\electron.exe <shell目录>` 跑起来——Electron 自带 Node，
 * 本地服务用 `ELECTRON_RUN_AS_NODE=1` 由同一个 exe 承担，全程不碰系统 Node。
 *
 * 本脚本本身**只在准备阶段用一次**（可以用系统 Node 跑，或直接复制现成的运行时）。
 *
 * 用法：
 *     node scripts/prepare-electron.mjs            # 自动：优先复制本机已有的 Electron
 *     node scripts/prepare-electron.mjs --download # 强制联网下载（约 138 MB）
 */
import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const TARGET_DIR = join(REPO_ROOT, 'data', 'electron');
const TARGET_EXE = join(TARGET_DIR, process.platform === 'win32' ? 'electron.exe' : 'electron');

/** 本机可能已有的 Electron 运行时位置（只读探测，不下载） */
function findExistingElectron() {
  const candidates = [];
  // npm 全局或项目内安装的 electron 包
  candidates.push(join(REPO_ROOT, 'dsh-pet', 'node_modules', 'electron', 'dist'));
  candidates.push(join(REPO_ROOT, 'dsh-pet', 'shell', 'node_modules', 'electron', 'dist'));
  const exe = process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? join('Electron.app', 'Contents', 'MacOS', 'Electron') : 'electron';
  for (const dir of candidates) {
    const full = join(dir, exe);
    if (existsSync(full)) return dir;
  }
  return null;
}

/** 联网下载：复用本仓库已有的 ensureElectronDownload（会落到 $DSH_HOME/electron） */
async function downloadElectron() {
  const home = join(REPO_ROOT, 'data');
  // dsh-pet 的 lib 不导出 ensureElectronDownload，这里直接调用内置脚本
  const { spawnSync } = await import('node:child_process');
  const script = join(REPO_ROOT, 'dsh-pet', 'scripts', 'ensure-electron.mjs');
  if (!existsSync(script)) return null;
  const r = spawnSync(process.execPath, [script], {
    cwd: join(REPO_ROOT, 'dsh-pet'),
    env: { ...process.env, DSH_HOME: home },
    stdio: 'inherit',
  });
  return r.status === 0 ? join(home, 'electron') : null;
}

async function main() {
  const forceDownload = process.argv.includes('--download');

  if (existsSync(TARGET_EXE) && !forceDownload) {
    process.stdout.write(`✓ 本地 Electron 已就绪：${TARGET_EXE}\n`);
    return 0;
  }

  mkdirSync(join(REPO_ROOT, 'data'), { recursive: true });

  let sourceDir = forceDownload ? null : findExistingElectron();
  if (sourceDir) {
    process.stdout.write(`发现本机已有的 Electron：${sourceDir}\n正在复制到 ${TARGET_DIR} …\n`);
    cpSync(sourceDir, TARGET_DIR, { recursive: true });
  } else {
    process.stdout.write('本机没有可直接使用的 Electron，尝试下载（约 138 MB）…\n');
    const downloaded = await downloadElectron();
    if (!downloaded) {
      process.stdout.write(
        '\n✗ 没能准备好 Electron。\n' +
          '  可以手动把一份 electron 运行时（含 electron.exe 与本目录依赖）放到：\n' +
          `    ${TARGET_DIR}\n`,
      );
      return 1;
    }
    if (downloaded !== TARGET_DIR) {
      cpSync(downloaded, TARGET_DIR, { recursive: true });
    }
  }

  if (!existsSync(TARGET_EXE)) {
    process.stdout.write(`✗ 复制后仍找不到 ${TARGET_EXE}\n`);
    return 1;
  }

  // 记一份来源说明，便于日后核对版本
  try {
    const ver = existsSync(join(TARGET_DIR, 'version'))
      ? (await import('node:fs')).readFileSync(join(TARGET_DIR, 'version'), 'utf8').trim()
      : 'unknown';
    writeFileSync(
      join(TARGET_DIR, 'PREPARED.json'),
      JSON.stringify({ preparedAt: new Date().toISOString(), electronVersion: ver }, null, 2) + '\n',
      'utf8',
    );
    process.stdout.write(`✓ 完成（Electron ${ver}）\n`);
  } catch {
    process.stdout.write('✓ 完成\n');
  }
  process.stdout.write(`  启动脚本会直接使用：${TARGET_EXE}\n`);
  return 0;
}

main().then((c) => process.exit(c ?? 0));
