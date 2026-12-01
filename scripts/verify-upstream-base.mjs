#!/usr/bin/env node
/**
 * 验证上游 base 包（dist/xiaoxiao-base）的服务端能否正常工作。
 *
 * GUI 窗口在本会话无法验证（沙箱无桌面），但服务端是纯 Node 逻辑，可以完整验证：
 *   1. engine/lib/standalone.js 能用包内 Electron 的 Node 模式启动
 *   2. /health 正常
 *   3. /dsh-pet-7340/config 返回全部角色
 *
 * 用法：node scripts/verify-upstream-base.mjs
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const BASE = join(REPO_ROOT, 'dist', 'xiaoxiao-base');
const EXE = join(BASE, '小小桌宠2.exe');
const ENGINE = join(BASE, 'resources', 'engine');

const out = [];
function log(m) {
  out.push(String(m));
  process.stdout.write(String(m) + '\n');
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
  check('上游 base 存在', existsSync(BASE), BASE);
  check('主程序 小小桌宠2.exe 存在', existsSync(EXE));
  check('engine 存在', existsSync(join(ENGINE, 'lib', 'standalone.js')));
  if (process.exitCode) return 1;

  // 用临时 DSH_HOME，不碰用户目录
  const dataHome = join(BASE, 'data');
  mkdirSync(join(dataHome, 'dsh-pet'), { recursive: true });
  // 播种角色：engine 自带 -> characters
  const seed = join(BASE, 'resources', 'characters');
  const { cpSync } = await import('node:fs');
  if (existsSync(seed) && !existsSync(join(dataHome, 'dsh-pet', 'characters'))) {
    cpSync(seed, join(dataHome, 'dsh-pet', 'characters'), { recursive: true });
  }

  const port = 22000 + Math.floor(Math.random() * 20000);
  log(`\n用上游 exe 以 Node 模式跑服务，端口 ${port}`);

  // 注意：上游 standalone 只认 --port / --check / --help，没有 --host（默认只听 127.0.0.1）
  const child = spawn(EXE, [join(ENGINE, 'lib', 'standalone.js'), '--port', String(port)], {
    cwd: ENGINE,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      DSH_HOME: dataHome,
      DSH_PET_ELECTRON_PATH: EXE,
    },
    stdio: 'ignore',
    windowsHide: true,
  });

  let exited = null;
  child.on('exit', (code, sig) => (exited = { code, sig }));
  child.on('error', (e) => (exited = { code: 'spawn-error', sig: e.code }));

  let ready = false;
  for (let i = 0; i < 120; i += 1) {
    if (exited) break;
    const r = await httpGet(port, '/health', 800);
    if (r && r.status === 200) {
      ready = true;
      break;
    }
    await new Promise((r2) => setTimeout(r2, 200));
  }
  check('上游服务能启动', ready, exited ? `退出 ${JSON.stringify(exited)}` : '');

  if (ready) {
    const h = await httpGet(port, '/health');
    let rootOk = false;
    try {
      rootOk = resolve(JSON.parse(h.body).plugin.root) === resolve(ENGINE);
    } catch {
      /* ignore */
    }
    check('/health.plugin.root 指向 engine', rootOk);

    const cfg = await httpGet(port, '/dsh-pet-7340/config');
    let ids = [];
    try {
      const o = JSON.parse(cfg.body);
      ids = Array.isArray(o.pets) ? o.pets.map((p) => p.id) : Object.keys(o);
    } catch {
      /* ignore */
    }
    check('角色全部可见（应为 9）', ids.length >= 9, `${ids.length}: ${ids.join(',')}`);
  }

  try {
    await httpGet(port, '/shutdown', 2000);
  } catch {
    /* ignore */
  }
  await new Promise((r) => setTimeout(r, 1500));
  try {
    child.kill();
  } catch {
    /* ignore */
  }

  log('');
  log(process.exitCode === 1 ? '结果：有失败项' : '结果：全部通过');
  writeFileSync(join(REPO_ROOT, 'data', 'logs', 'verify-upstream.log'), out.join('\n'), 'utf8');
  return process.exitCode === 1 ? 1 : 0;
}

main()
  .then((c) => process.exit(c))
  .catch((e) => {
    log('异常：' + (e instanceof Error ? e.stack : String(e)));
    process.exit(1);
  });
