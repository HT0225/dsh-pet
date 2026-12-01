#!/usr/bin/env node
/**
 * 桌面小窗冒烟验证：不经过 standalone 的 helper 管道，直接拉起 electron-helper。
 *
 * 用途：在受限沙箱里，`helper-process.ts` 用 `stdio:['pipe','pipe','pipe']` spawn Electron
 * 会被拒绝（spawn EPERM）。本脚本改用 `stdio: 'inherit'` 直接拉起同一份 helper，
 * 从而验证「Electron + 桌宠渲染端能真的开出透明小窗」这件事本身。
 *
 * 它同时先起一个最小的本地服务（复用 dsh-pet 的 standalone），保证 helper 能从
 * configUrl 取到配置与素材。
 *
 * 用法：node scripts/smoke-desktop.mjs [--seconds 20]
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const ENGINE_ROOT = join(REPO_ROOT, 'dsh-pet');
const DATA_HOME = join(REPO_ROOT, 'data');
const DATA_LOGS = join(DATA_HOME, 'logs');

const secondsArg = process.argv.indexOf('--seconds');
const RUN_SECONDS = secondsArg > 0 ? Number(process.argv[secondsArg + 1]) || 20 : 20;

function findFreePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const p = srv.address().port;
      srv.close(() => res(p));
    });
  });
}

const out = [];
function log(m) {
  const line = `[${new Date().toLocaleString('zh-CN', { hour12: false })}] ${m}`;
  out.push(line);
  process.stdout.write(line + '\n');
}

async function healthOk(port) {
  const http = await import('node:http');
  return new Promise((res) => {
    const req = http.request({ host: '127.0.0.1', port, path: '/health', timeout: 1000 }, (r) => {
      r.resume();
      res(r.statusCode === 200);
    });
    req.on('timeout', () => {
      req.destroy();
      res(false);
    });
    req.on('error', () => res(false));
    req.end();
  });
}

async function main() {
  mkdirSync(DATA_LOGS, { recursive: true });
  for (const d of [join(DATA_HOME, 'dsh-pet'), join(DATA_HOME, 'cache')]) mkdirSync(d, { recursive: true });

  const port = await findFreePort();
  log(`最小服务端口 ${port}`);

  // 1) 起 standalone 服务（stdio 继承，避免管道限制）
  const serverLog = join(DATA_LOGS, 'smoke-server.log');
  const server = spawn(process.execPath, [join(ENGINE_ROOT, 'lib', 'standalone.js'), '--port', String(port)], {
    cwd: ENGINE_ROOT,
    env: {
      ...process.env,
      DSH_HOME: DATA_HOME,
      // 关键：只让服务提供 HTTP，不要它自己再拉 helper（我们要手动拉，便于观察）
      DSH_PET_DESKTOP_FORCE: process.env.DSH_PET_DESKTOP_FORCE ?? '',
    },
    stdio: 'inherit',
  });
  server.on('error', (e) => log('服务 spawn 失败: ' + e.message));

  // 2) 等服务就绪
  let ready = false;
  for (let i = 0; i < 60; i += 1) {
    if (await healthOk(port)) {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  if (!ready) {
    log('✗ 服务未就绪');
    server.kill();
    return 1;
  }
  log('✓ 服务就绪');

  // 3) 直接拉起 electron-helper（stdio 继承）
  const electronExe = join(DATA_HOME, 'electron', 'electron.exe');
  const helperMain = join(ENGINE_ROOT, 'runtime', 'electron-helper', 'main.js');
  if (!existsSync(electronExe)) {
    log('✗ 找不到本地 Electron: ' + electronExe);
    server.kill();
    return 1;
  }
  if (!existsSync(helperMain)) {
    log('✗ 找不到 helper: ' + helperMain);
    server.kill();
    return 1;
  }

  const helperEnv = {
    ...process.env,
    DSH_HOME: DATA_HOME,
    DSH_PET_CONFIG_URL: `http://127.0.0.1:${port}/dsh-pet-7340/config`,
    DSH_PET_SITE_URL: `http://127.0.0.1:${port}`,
    DSH_PET_SCALE: '1',
    DSH_PET_PETS: JSON.stringify([{ id: 'main', size: 462 }]),
    DSH_PET_HOST_PID: String(process.pid),
  };
  delete helperEnv.ELECTRON_RUN_AS_NODE;

  log(`拉起 helper: ${electronExe} ${helperMain}`);
  const helper = spawn(electronExe, [helperMain], {
    cwd: join(ENGINE_ROOT, 'runtime', 'electron-helper'),
    env: helperEnv,
    stdio: 'inherit', // 继承而非管道：沙箱禁止 pipe 子进程输出
    windowsHide: false,
  });
  helper.on('error', (e) => log('✗ helper spawn 失败: ' + e.code + ' ' + e.message));
  helper.on('exit', (code, sig) => log(`helper 退出 code=${code} signal=${sig}`));

  log(`观察 ${RUN_SECONDS}s …`);
  await new Promise((r) => setTimeout(r, RUN_SECONDS * 1000));

  log('收尾…');
  try {
    helper.kill();
  } catch {
    /* 已退出 */
  }
  try {
    server.kill();
  } catch {
    /* 已退出 */
  }
  await new Promise((r) => setTimeout(r, 1500));
  log('完成');
  writeFileSync(join(DATA_LOGS, 'smoke-result.log'), out.join('\n'), 'utf8');
  return 0;
}

main()
  .then((c) => process.exit(typeof c === 'number' ? c : 0))
  .catch((e) => {
    log('异常: ' + (e instanceof Error ? e.stack : String(e)));
    process.exit(1);
  });
