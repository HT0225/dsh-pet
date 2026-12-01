#!/usr/bin/env node
/**
 * 诊断：为什么 electron-helper 在沙箱里起不来。
 *
 * 已知事实：
 *   - 本会话环境带 ELECTRON_RUN_AS_NODE=1（DSH Harness 自身跑在 Electron 里）
 *   - src/host/helper-process.ts 的 helperSpawnEnv() 会 delete 掉它
 *   - 直接运行 electron.exe 且清除该变量后，仍以 0x80000003 退出且无输出
 *
 * 本脚本用三种方式各拉起一次，分别记录结果，定位是「变量没清干净」还是「图形栈不可用」。
 */
import { spawn } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const ELECTRON = join(REPO_ROOT, 'data', 'electron', 'electron.exe');
const HELPER = join(REPO_ROOT, 'dsh-pet', 'runtime', 'electron-helper', 'main.js');
const MINAPP = join(REPO_ROOT, '.refs', '_probe', 'electron-min');

const results = [];
function record(name, detail) {
  results.push({ name, ...detail });
  process.stdout.write(`\n### ${name}\n${JSON.stringify(detail, null, 2)}\n`);
}

/** 用 inherit 跑一次，等它退出或超时 */
function run(name, exe, args, envPatch, timeoutMs = 12000) {
  return new Promise((res) => {
    const env = { ...process.env, ...envPatch };
    for (const [k, v] of Object.entries(envPatch)) {
      if (v === null) delete env[k];
    }
    const started = Date.now();
    const child = spawn(exe, args, { env, stdio: 'ignore', windowsHide: false });
    let settled = false;
    const finish = (kind, extra = {}) => {
      if (settled) return;
      settled = true;
      record(name, { kind, ms: Date.now() - started, ...extra });
      try {
        child.kill();
      } catch {
        /* 已退出 */
      }
      res();
    };
    child.on('error', (e) => finish('spawn-error', { code: e.code, message: e.message }));
    child.on('exit', (code, signal) => finish('exit', { code, signal }));
    setTimeout(() => {
      if (!settled) finish('still-running（未退出，视为成功启动）');
    }, timeoutMs);
  });
}

async function main() {
  if (!existsSync(ELECTRON)) {
    process.stdout.write(`缺少 Electron: ${ELECTRON}\n`);
    return 1;
  }
  const baseEnv = { DSH_HOME: join(REPO_ROOT, 'data') };

  // 1) 最小 Electron 应用，清除 ELECTRON_RUN_AS_NODE —— 验证图形栈本身能否用
  await run('A. 最小 Electron 应用（清 ELECTRON_RUN_AS_NODE）', ELECTRON, [MINAPP], {
    ...baseEnv,
    ELECTRON_RUN_AS_NODE: null,
  });

  // 2) 最小应用，保留该变量 —— 验证它确实是拦路虎
  await run('B. 最小 Electron 应用（保留 ELECTRON_RUN_AS_NODE=1）', ELECTRON, [MINAPP], {
    ...baseEnv,
    ELECTRON_RUN_AS_NODE: '1',
  });

  // 3) 真实 helper，清除该变量，带完整 DSH_PET_* 环境
  await run('C. electron-helper（清 ELECTRON_RUN_AS_NODE）', ELECTRON, [HELPER], {
    ...baseEnv,
    ELECTRON_RUN_AS_NODE: null,
    DSH_PET_PETS: JSON.stringify([{ id: 'main', size: 462 }]),
    DSH_PET_SCALE: '1',
  });

  writeFileSync(
    join(REPO_ROOT, 'data', 'logs', 'diagnose-helper.json'),
    JSON.stringify(results, null, 2),
    'utf8',
  );
  process.stdout.write('\n结果已写入 data/logs/diagnose-helper.json\n');
  return 0;
}

main().then((c) => process.exit(c));
