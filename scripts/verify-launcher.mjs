#!/usr/bin/env node
/**
 * 启动器逻辑的无界面验证：只测「数据根 → 起服务 → 接口可用」这一段，
 * 不碰 Electron 的托盘/窗口（当前沙箱禁止启动 GUI 进程）。
 *
 * 它复用 launcher 依赖的两个模块（app-data-root.cjs / local-service.cjs），
 * 用假的 app 对象替代 Electron app，从而在没有图形环境时也能验证：
 *   1. 数据根目录建在哪、DSH_HOME 是否指向正确位置
 *   2. 服务能否用随机端口起来、/health 能否访问
 *   3. /dsh-pet-7340/config 是否返回 9 个角色
 *   4. 退出时服务是否被干净停掉
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const SHELL = join(REPO_ROOT, 'dsh-pet', 'shell');

const { resolveDataRoot } = require(join(SHELL, 'app-data-root.cjs'));
const { LocalPetService, requestLocal } = require(join(SHELL, 'local-service.cjs'));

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

async function main() {
  // ---- 1. 数据根推导（用注入的 isPackaged/execPath，不碰真实 Electron） ----
  const devRoots = resolveDataRoot({ isPackaged: false, execPath: 'C:/fake/electron.exe' });
  check('开发态数据根在仓库 data/', devRoots.root === join(REPO_ROOT, 'data'), devRoots.root);

  const packRoots = resolveDataRoot({ isPackaged: true, execPath: 'D:/Pets/dsh-pet.exe' });
  check('打包后数据根在 exe 同级 data/', packRoots.root === join('D:/Pets', 'data'), packRoots.root);

  // ---- 2. 起服务（用临时数据根，避免污染真实 data/） ----
  const tmpRoot = mkdtempSync(join(tmpdir(), 'dsh-pet-smoke-'));
  const configDir = join(tmpRoot, 'dsh-pet');
  require('node:fs').mkdirSync(configDir, { recursive: true });
  // 播种默认配置
  const defaultCfg = join(REPO_ROOT, 'dsh-pet', 'assets', 'config.jsonc');
  writeFileSync(join(configDir, 'main-config.jsonc'), readFileSync(defaultCfg, 'utf8'), 'utf8');
  // 角色项目目录：程序按 <petDir>/../characters 扫描，即 <DSH_HOME>/dsh-pet/characters
  const srcRoles = join(REPO_ROOT, 'dsh-pet', 'pet', 'characters');
  if (existsSync(srcRoles)) {
    require('node:fs').cpSync(srcRoles, join(configDir, 'characters'), { recursive: true });
  }

  process.env.DSH_HOME = tmpRoot;
  const svc = new LocalPetService({
    engineRoot: join(REPO_ROOT, 'dsh-pet'),
    log: (m) => log('   [service] ' + m),
  });

  let port = 0;
  try {
    const started = await svc.start();
    port = started.port;
    check('服务启动成功', port > 0, `127.0.0.1:${port}`);
    check('端口是系统随机分配的（非 3080/3096）', ![3080, 3096, 3081].includes(port), String(port));

    // ---- 3. 健康检查与配置接口 ----
    const health = await requestLocal(port, '/health');
    check('/health 返回 200', health && health.status === 200);
    let rootOk = false;
    try {
      rootOk = resolve(JSON.parse(health.body).plugin.root) === resolve(join(REPO_ROOT, 'dsh-pet'));
    } catch {
      /* 解析失败即为不匹配 */
    }
    check('/health 的 plugin.root 指向本仓库 engine', rootOk);

    const cfg = await requestLocal(port, '/dsh-pet-7340/config');
    check('/config 返回 200', cfg && cfg.status === 200);
    // 返回结构是「角色 id 为键」的对象（不是 {pets:[...]}），键即角色列表
    let roleIds = [];
    try {
      const obj = JSON.parse(cfg.body);
      if (Array.isArray(obj.pets)) roleIds = obj.pets.map((p) => p.id);
      else roleIds = Object.keys(obj);
    } catch {
      /* 下面会报失败 */
    }
    check('配置里识别到 9 个角色', roleIds.length === 9, `实际 ${roleIds.length}: ${roleIds.join(',')}`);
    check(
      '包含新导入的 8 个角色',
      ['character3', 'character4', 'character5', 'character6', 'character11', 'character12', 'character13', 'ojousama'].every(
        (id) => roleIds.includes(id),
      ),
    );

    // ---- 4. 回收 ----
    await svc.stop();
    await new Promise((r) => setTimeout(r, 800));
    const after = await requestLocal(port, '/health', { timeoutMs: 800 });
    check('退出后服务已停止', after === null);
  } finally {
    try {
      await svc.stop();
    } catch {
      /* 已停 */
    }
    rmSync(tmpRoot, { recursive: true, force: true });
  }

  log('');
  log(process.exitCode === 1 ? '结果：有失败项' : '结果：全部通过');
  return process.exitCode === 1 ? 1 : 0;
}

main()
  .then((c) => process.exit(c))
  .catch((e) => {
    log('异常：' + (e instanceof Error ? e.stack : String(e)));
    process.exit(1);
  });
