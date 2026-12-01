#!/usr/bin/env node
/**
 * 一次性初始化 data/ 目录（scripts/prepare-data.mjs）
 *
 * 目的：让「双击快捷方式」在**不依赖系统 Node**的前提下就能跑起来。
 *
 * 为什么需要这一步：
 *   - Electron 运行时（data/electron/）需要 ~140MB 二进制，不能进 Git；
 *   - 角色素材在 dsh-pet/pet/characters/ 下，但程序运行时只认 $DSH_HOME/dsh-pet/characters/，
 *     需要复制/链接到 data/ 里；
 *   - 用户配置需要一份初始副本。
 *
 * 本脚本本身可以用系统 Node 跑**一次**；之后启动脚本直接调用 data/electron/electron.exe，
 * 全程不再需要 Node。
 *
 * 用法：
 *     node scripts/prepare-data.mjs          # 补齐缺失项（已存在的不覆盖）
 *     node scripts/prepare-data.mjs --force  # 强制重做 Electron 与配置
 */
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const DATA = join(REPO_ROOT, 'data');
const DATA_DSH = join(DATA, 'dsh-pet');
const ELECTRON_DIR = join(DATA, 'electron');
const EXE_NAME = process.platform === 'win32' ? 'electron.exe' : 'electron';

const force = process.argv.includes('--force');
const steps = [];
function ok(name, detail = '') {
  steps.push(`✓ ${name}${detail ? '  — ' + detail : ''}`);
}
function skip(name, detail = '') {
  steps.push(`· ${name} 已存在${detail ? '  — ' + detail : ''}`);
}
function fail(name, detail = '') {
  steps.push(`✗ ${name}${detail ? '  — ' + detail : ''}`);
  process.exitCode = 1;
}

function main() {
  for (const d of [DATA, DATA_DSH, join(DATA, 'logs'), join(DATA, 'cache')]) mkdirSync(d, { recursive: true });

  // ---- 1. Electron 运行时 ----
  const electronExe = join(ELECTRON_DIR, EXE_NAME);
  if (existsSync(electronExe) && !force) {
    skip('Electron 运行时', electronExe);
  } else {
    const candidates = [];
    candidates.push(join(REPO_ROOT, 'dsh-pet', 'node_modules', 'electron', 'dist'));
    candidates.push(join(REPO_ROOT, 'dsh-pet', 'shell', 'node_modules', 'electron', 'dist'));
    const sub = process.platform === 'darwin' ? join('Electron.app', 'Contents', 'MacOS', 'Electron') : EXE_NAME;
    const found = candidates.find((c) => existsSync(join(c, sub)));
    if (!found) {
      fail('Electron 运行时', '本机没找到可复制的 Electron；先运行 node scripts/prepare-electron.mjs --download');
    } else {
      cpSync(found, ELECTRON_DIR, { recursive: true });
      ok('Electron 运行时已就位', ELECTRON_DIR);
    }
  }

  // ---- 2. 用户配置 ----
  const userCfg = join(DATA_DSH, 'main-config.jsonc');
  const defaultCfg = join(REPO_ROOT, 'dsh-pet', 'assets', 'config.jsonc');
  if (existsSync(userCfg) && !force) {
    skip('用户配置', userCfg);
  } else if (existsSync(defaultCfg)) {
    writeFileSync(userCfg, readFileSync(defaultCfg, 'utf8'), 'utf8');
    ok('用户配置已生成', userCfg);
  } else {
    fail('用户配置', '找不到 dsh-pet/assets/config.jsonc');
  }

  // ---- 3. 角色素材 ----
  const srcRoles = join(REPO_ROOT, 'dsh-pet', 'pet', 'characters');
  const dstRoles = join(DATA_DSH, 'characters');
  if (!existsSync(srcRoles)) {
    fail('角色素材', '仓库里没有 dsh-pet/pet/characters（应为 8 个额外角色）');
  } else {
    mkdirSync(dstRoles, { recursive: true });
    let copied = 0;
    let existed = 0;
    for (const entry of readdirSync(srcRoles, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const from = join(srcRoles, entry.name);
      const to = join(dstRoles, entry.name);
      if (existsSync(to) && !force) {
        existed += 1;
        continue;
      }
      cpSync(from, to, { recursive: true });
      copied += 1;
    }
    ok(`角色素材就绪（${copied} 个新增，${existed} 个已存在）`, dstRoles);
  }

  // ---- 4. 主角色素材说明 ----
  const mainWebm = join(REPO_ROOT, 'dsh-pet', 'assets', 'webm');
  if (existsSync(mainWebm)) {
    const n = readdirSync(mainWebm).filter((f) => f.endsWith('.webm')).length;
    ok('主角色素材（随程序走，无需复制）', `${n} 段`);
  }

  process.stdout.write(steps.join('\n') + '\n');
  if (!process.exitCode) {
    process.stdout.write('\n完成。现在可以双击「启动桌宠」快捷方式，不需要安装 Node.js。\n');
  }
  return process.exitCode ? 1 : 0;
}

process.exit(main());
