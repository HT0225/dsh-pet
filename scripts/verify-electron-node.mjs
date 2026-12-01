#!/usr/bin/env node
/**
 * 验证「Electron 自带 Node 跑服务」这条路径（不启动 GUI）。
 *
 * 双击启动后实际发生的是：
 *    electron.exe dsh-pet/shell
 *      └─ local-service.cjs  spawn(process.execPath, [standalone.js], ELECTRON_RUN_AS_NODE=1)
 *
 * 本脚本用 **data/electron/electron.exe + ELECTRON_RUN_AS_NODE=1** 直接跑 standalone.js，
 * 这正是 local-service 在 Electron 里会执行的命令，从而验证：
 *   1. 那个 exe 本身可以当 Node 用（不需要系统装 Node）
 *   2. standalone 能在 Electron-Node 模式下起服务
 *   3. /health 与 /config 正常，9 个角色都在
 *
 * GUI 窗口不在本脚本范围（沙箱禁止创建图形进程）。
 *
 * 用法：node scripts/verify-electron-node.mjs
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const DATA = join(REPO_ROOT, 'data');
const ELECTRON = join(DATA, 'electron', process.platform === 'win32' ? 'electron.exe' : 'electron');
const STANDALONE = join(REPO_ROOT, 'dsh-pet', 'lib', 'standalone.js');
const LOGS = join(DATA, 'logs');

const out = [];
function log(m) {
  const line = String(m);
  out.push(line);
  process.stdout.write(line + '\n');
}
function check(name, ok, detail = '') {
  log(`${ok ? '✓' : '✗'} ${name}${detail ? '  — ' + detail : ''}`);
  if (!ok) process.exitCode = 1;
}

async function httpGet(port, path, timeoutMs = 2000) {
  const { request } = await import('node:http');
  return new Promise((res) => {
    const req = request({ host: '127.0.0.1', port, path, timeout: timeoutMs }, (r) => {
      const chunks = [];
      r.on('data', (c) => chunks.push(c));
      r.on('end', () => res({ status: r.statusCode, body: Buffer.concat(chunks).toString('utf8') }));
    });
    req.on('timeout', () => {
      req.destroy();
      res(null);
    });
    req.on('error', () => res(null));
    req.end();
  });
}

async function main() {
  check('本地 Electron 运行时存在', existsSync(ELECTRON), ELECTRON);
  check('服务入口存在', existsSync(STANDALONE), STANDALONE);
  if (process.exitCode) return 1;

  mkdirSync(LOGS, { recursive: true });

  // 用户配置与角色：确保 data/dsh-pet 下有可读配置
  const userCfg = join(DATA, 'dsh-pet', 'main-config.jsonc');
  if (!existsSync(userCfg)) {
    mkdirSync(join(DATA, 'dsh-pet'), { recursive: true });
    writeFileSync(userCfg, readFileSync(join(REPO_ROOT, 'dsh-pet', 'assets', 'config.jsonc'), 'utf8'), 'utf8');
  }

  const port = 20000 + Math.floor(Math.random() * 20000);
  log(`用 ${ELECTRON} 以 Node 模式跑服务，端口 ${port}`);

  const child = spawn(ELECTRON, [STANDALONE, '--port', String(port), '--host', '127.0.0.1'], {
    cwd: REPO_ROOT,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      DSH_HOME: DATA,
      DSH_PET_ELECTRON_PATH: ELECTRON,
    },
    stdio: 'ignore',
    windowsHide: true,
  });

  let exited = null;
  child.on('exit', (code, sig) => {
    exited = { code, sig };
  });
  child.on('error', (e) => {
    exited = { code: 'spawn-error', sig: e.code };
  });

  // 等就绪（最多 20s）
  let ready = false;
  for (let i = 0; i < 100; i += 1) {
    if (exited) break;
    const r = await httpGet(port, '/health', 800);
    if (r && r.status === 200) {
      ready = true;
      break;
    }
    await new Promise((r2) => setTimeout(r2, 200));
  }

  check('Electron 能当 Node 用并起服务', ready, exited ? `进程退出 ${JSON.stringify(exited)}` : '');

  if (ready) {
    const cfg = await httpGet(port, '/dsh-pet-7340/config');
    let ids = [];
    try {
      const obj = JSON.parse(cfg.body);
      ids = Array.isArray(obj.pets) ? obj.pets.map((p) => p.id) : Object.keys(obj);
    } catch {
      /* 失败在下面断言 */
    }
    check('配置接口可用', cfg && cfg.status === 200);
    check('9 个角色全部可见', ids.length === 9, `${ids.length} 个: ${ids.join(',')}`);
  }

  // 收尾
  try {
    await httpGet(port, '/shutdown', 2000);
  } catch {
    /* 忽略 */
  }
  await new Promise((r) => setTimeout(r, 1200));
  try {
    child.kill();
  } catch {
    /* 已退 */
  }

  log('');
  log(process.exitCode === 1 ? '结果：有失败项' : '结果：全部通过');
  writeFileSync(join(LOGS, 'verify-electron-node.log'), out.join('\n'), 'utf8');
  return process.exitCode === 1 ? 1 : 0;
}

main()
  .then((c) => process.exit(c))
  .catch((e) => {
    log('异常：' + (e instanceof Error ? e.stack : String(e)));
    process.exit(1);
  });
