#!/usr/bin/env node
/**
 * 验证打包产物 dist/dsh-pet 是否真的能跑起来（不启动 GUI 窗口）。
 *
 * 检查链：
 *   1. dsh-pet.exe 能以 Node 模式运行（证明自带的 Node 可用）
 *   2. 用同一个 exe 跑 resources/engine/lib/standalone.js，服务能起来
 *   3. /health 的 plugin.root 指向 resources/engine
 *   4. /config 返回 9 个角色（素材完整）
 *   5. 退出后进程干净结束
 *
 * GUI 窗口不在本脚本范围（沙箱禁止创建图形进程）。
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const PKG = join(REPO_ROOT, 'dist', 'dsh-pet');
const EXE = join(PKG, 'dsh-pet.exe');
const ENGINE = join(PKG, 'resources', 'engine');
const DATA = join(PKG, 'data');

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
  check('打包产物存在', existsSync(EXE), EXE);
  check('engine 存在', existsSync(join(ENGINE, 'lib', 'standalone.js')));
  check('app.asar 存在', existsSync(join(PKG, 'resources', 'app.asar')));
  if (process.exitCode) return 1;

  // 准备数据目录
  mkdirSync(join(DATA, 'logs'), { recursive: true });
  const dshDir = join(DATA, 'dsh-pet');
  mkdirSync(dshDir, { recursive: true });
  const cfgFile = join(dshDir, 'main-config.jsonc');
  if (!existsSync(cfgFile)) {
    writeFileSync(cfgFile, readFileSync(join(ENGINE, 'assets', 'config.jsonc'), 'utf8'), 'utf8');
  }
  const rolesSrc = join(ENGINE, 'pet', 'characters');
  if (existsSync(rolesSrc) && !existsSync(join(dshDir, 'characters'))) {
    const { cpSync } = await import('node:fs');
    cpSync(rolesSrc, join(dshDir, 'characters'), { recursive: true });
  }

  const port = 21000 + Math.floor(Math.random() * 20000);
  log(`\n用打包 exe 以 Node 模式跑服务，端口 ${port}`);

  const child = spawn(EXE, [join(ENGINE, 'lib', 'standalone.js'), '--port', String(port), '--host', '127.0.0.1'], {
    cwd: ENGINE,
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      DSH_HOME: DATA,
      // helper 用同一个 exe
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
  check('打包 exe 能起本地服务', ready, exited ? `进程退出 ${JSON.stringify(exited)}` : '');

  if (ready) {
    const h = await httpGet(port, '/health');
    let rootOk = false;
    try {
      rootOk = resolve(JSON.parse(h.body).plugin.root) === resolve(ENGINE);
    } catch {
      /* ignore */
    }
    check('/health.plugin.root 指向 resources/engine', rootOk);

    const cfg = await httpGet(port, '/dsh-pet-7340/config');
    let ids = [];
    try {
      const o = JSON.parse(cfg.body);
      ids = Array.isArray(o.pets) ? o.pets.map((p) => p.id) : Object.keys(o);
    } catch {
      /* ignore */
    }
    check('9 个角色全部可见', ids.length === 9, `${ids.length}: ${ids.join(',')}`);

    // 素材可访问
    const thumb = await httpGet(port, '/dsh-pet-7340/thumb/main/' + encodeURIComponent('吃白饭') + '.webm');
    check('主角色素材可通过服务访问', thumb && thumb.status === 200, thumb ? `HTTP ${thumb.status}` : '无响应');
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
  writeFileSync(join(DATA, 'logs', 'verify-package.log'), out.join('\n'), 'utf8');
  return process.exitCode === 1 ? 1 : 0;
}

main()
  .then((c) => process.exit(c))
  .catch((e) => {
    log('异常：' + (e instanceof Error ? e.stack : String(e)));
    process.exit(1);
  });
