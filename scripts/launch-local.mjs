#!/usr/bin/env node
/**
 * dsh-pet 本地启动器 —— 「双击快捷方式」背后的那个程序。
 *
 * ## 它解决什么问题
 *
 * 改造前：桌宠 = 云服务器上的服务 + 一个只会连远程 URL 的桌面壳。
 * 改造后：桌宠完全在本机跑，**全部数据（配置/角色/记忆/缓存/日志）都在本程序所在文件夹内**，
 *        不碰 `%APPDATA%`、`%LOCALAPPDATA%`、`~/.dsh`，不再需要任何服务器。
 *
 * ## 它是怎么跑起来的
 *
 * ```
 * 启动器（本文件）
 *   ├─ 1. 选定数据根：<仓库根>/data/  →  设 DSH_HOME
 *   ├─ 2. 拉起本地服务：node dsh-pet/lib/standalone.js --port <随机>
 *   │       └─ 该服务自己再 spawn Electron 跑 runtime/electron-helper/main.js
 *   │             → 每只宠物一个透明置顶小窗（真正的桌面桌宠）
 *   └─ 3. 保留托盘/生命周：服务退出就提示，Ctrl+C 整体收尾
 * ```
 *
 * 为什么**不用** `dsh-pet/shell/`：那个壳是「全屏透明窗 + 加载 `/pet/` 网页」的浏览器形态，
 * 适合看设置页，但不是「桌宠浮在桌面上」的形态。真正的桌面桌宠由 `runtime/electron-helper`
 * 以「每只宠物一个局部小窗 + 逐帧跟随」实现，由 standalone 自己拉起即可，不需要外部壳。
 *
 * 为什么端口用随机：避免与本机其它项目抢 3080/3096。先探测空闲端口，服务侧还有
 * 「被占用则顺延」的兜底。
 *
 * ## 用法
 *
 *     node scripts/launch-local.mjs                # 正常启动
 *     node scripts/launch-local.mjs --browser      # 同时用浏览器打开设置页（排障）
 *     node scripts/launch-local.mjs --port 3080    # 指定端口（一般不需要）
 *     node scripts/launch-local.mjs --print-env    # 只打印将采用的数据根与命令，不启动
 */
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..');
const ENGINE_ROOT = join(REPO_ROOT, 'dsh-pet');

/** 数据根：本程序所在文件夹下的 data/，绝不写到用户目录 */
const DATA_ROOT = join(REPO_ROOT, 'data');
/**
 * DSH_HOME 指向 data/ 本身，**不能再垫一层**。
 *
 * 程序内部所有用户数据路径都是 `join(DSH_HOME, 'dsh-pet', ...)`（见 src/host/config.ts
 * 的 configPathsFor / electronLandingDir），所以 DSH_HOME=data 时实际落地为：
 *     data/dsh-pet/main-config.jsonc   用户配置
 *     data/dsh-pet/pet/                角色目录
 *     data/dsh-pet/memory.json         对话记忆
 *     data/dsh-pet/electron/           Electron 运行时
 * 之前把 DSH_HOME 设成 data/config 是错的，会让真实配置跑到 data/config/dsh-pet 下。
 */
const DATA_HOME = DATA_ROOT;
const DATA_LOGS = join(DATA_ROOT, 'logs');
const DATA_CACHE = join(DATA_ROOT, 'cache');

/** 解析命令行 */
function parseArgs(argv) {
  const out = { browser: false, port: 0, printEnv: false, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--browser') out.browser = true;
    else if (a === '--print-env') out.printEnv = true;
    else if (a === '-h' || a === '--help') out.help = true;
    else if (a === '--port') {
      out.port = Number(argv[++i] ?? 0);
      if (!Number.isInteger(out.port) || out.port < 0 || out.port > 65535) out.port = 0;
    } else if (a.startsWith('--port=')) {
      const v = Number(a.slice('--port='.length));
      out.port = Number.isInteger(v) && v >= 0 && v <= 65535 ? v : 0;
    }
  }
  return out;
}

/** 由系统分配一个空闲回环端口（绑定后立刻释放） */
function findFreePort() {
  return new Promise((res, rej) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => res(port));
    });
  });
}

/** 时间戳前缀日志 */
function log(msg) {
  const t = new Date().toLocaleString('zh-CN', { hour12: false });
  process.stdout.write(`[${t}] ${msg}\n`);
}

/**
 * 确保用户配置存在。
 *
 * 程序实际读取的是 `$DSH_HOME/dsh-pet/main-config.jsonc`。首次启动时把仓库自带的
 * 默认配置复制过去作为起点，**只补缺不覆盖**——之后用户改的就是这份，升级不抹设置。
 */
function seedUserConfig() {
  const userDir = join(DATA_HOME, 'dsh-pet');
  mkdirSync(userDir, { recursive: true });
  const userFile = join(userDir, 'main-config.jsonc');
  if (existsSync(userFile)) return false;
  const defaultFile = join(ENGINE_ROOT, 'assets', 'config.jsonc');
  if (!existsSync(defaultFile)) return false;
  copyFileSync(defaultFile, userFile);
  return true;
}

/** 主流程 */
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    process.stdout.write(
      [
        'dsh-pet 本地启动器',
        '',
        '用法： node scripts/launch-local.mjs [选项]',
        '',
        '  --browser       启动后用浏览器打开设置页（排障用）',
        '  --port <端口>   指定服务端口（默认自动选空闲端口）',
        '  --print-env     只打印将采用的数据根与环境，不实际启动',
        '  -h, --help      显示本帮助',
        '',
      ].join('\n'),
    );
    return 0;
  }

  for (const d of [DATA_ROOT, DATA_HOME, DATA_LOGS, DATA_CACHE]) mkdirSync(d, { recursive: true });

  const entry = join(ENGINE_ROOT, 'lib', 'standalone.js');
  if (!existsSync(entry)) {
    log(`✗ 找不到服务入口：${entry}`);
    log('  请先在 dsh-pet/ 目录执行：npm install && npm run build');
    return 1;
  }

  // 首次启动播种一份用户配置（只补缺不覆盖）
  const seeded = seedUserConfig();
  if (seeded) log('首次启动：已把默认配置复制到 ' + join(DATA_HOME, 'dsh-pet', 'main-config.jsonc'));

  const port = opts.port > 0 ? opts.port : await findFreePort();

  // DSH_HOME 指向 data/config：所有配置、角色、记忆都落在这里；
  // Electron 运行时也会落到 <DSH_HOME>/electron（即 data/config/electron），同样在本地文件夹内。
  const env = {
    ...process.env,
    DSH_HOME: DATA_HOME,
    // Electron 的用户数据/缓存也拉进本地目录，不写 %APPDATA%
    ELECTRON_USER_DATA_DIR: DATA_CACHE,
  };
  delete env.DSH_PET_HOST_PID;
  delete env.ELECTRON_RUN_AS_NODE;

  if (opts.printEnv) {
    log('数据根   ' + DATA_ROOT);
    log('配置     ' + join(DATA_HOME, 'dsh-pet'));
    log('日志     ' + DATA_LOGS);
    log('缓存     ' + DATA_CACHE);
    log('端口     ' + port);
    log('命令     node ' + entry + ' --port ' + port);
    return 0;
  }

  log('============================================');
  log(' dsh-pet 本地桌宠');
  log(' 数据目录 ' + DATA_ROOT);
  log(' 服务端口 127.0.0.1:' + port);
  log('============================================');

  writeState({ port, dataRoot: DATA_ROOT, startedAt: new Date().toISOString() });

  const child = spawn(process.execPath, [entry, '--port', String(port), '--host', '127.0.0.1'], {
    cwd: ENGINE_ROOT,
    env,
    stdio: 'inherit',
  });

  const settingsUrl = `http://127.0.0.1:${port}/pet/settings.html`;
  log('设置页（排障/改设置）： ' + settingsUrl);
  log('浏览器桌宠页（排障用）： http://127.0.0.1:' + port + '/pet/');
  log('退出： 在本窗口按 Ctrl+C');
  log('');

  // --browser：等服务就绪后用系统默认浏览器打开设置页
  if (opts.browser) {
    setTimeout(async () => {
      try {
        const ok = await new Promise((res) => {
          import('node:http')
            .then(({ request }) => {
              const req = request(
                { host: '127.0.0.1', port, path: '/health', timeout: 1500 },
                (r) => {
                  r.resume();
                  res(r.statusCode === 200);
                },
              );
              req.on('timeout', () => {
                req.destroy();
                res(false);
              });
              req.on('error', () => res(false));
              req.end();
            })
            .catch(() => res(false));
        });
        if (ok) openInBrowser(settingsUrl);
        else log('服务未就绪，跳过打开设置页');
      } catch (err) {
        log('打开设置页失败：' + String(err));
      }
    }, 2500).unref();
  }

  let stopping = false;
  const stop = (signal) => {
    if (stopping) return;
    stopping = true;
    log(`收到 ${signal}，正在停止…`);
    if (!child.killed) child.kill();
    // 给服务 5s 优雅退出，超时强杀
    setTimeout(() => {
      if (child.exitCode === null) {
        log('服务未在 5s 内退出，强制结束');
        child.kill('SIGKILL');
      }
    }, 5000).unref();
  };
  process.on('SIGINT', () => stop('SIGINT'));
  process.on('SIGTERM', () => stop('SIGTERM'));

  child.on('exit', (code, signal) => {
    writeState({ port: null, dataRoot: DATA_ROOT, stoppedAt: new Date().toISOString() });
    if (!stopping) {
      log(`服务退出（code=${code}, signal=${signal}）`);
      log('若桌宠未出现，请检查：' + join(DATA_LOGS, 'launch.log'));
    } else {
      log('已停止。');
    }
    process.exit(code ?? 0);
  });

  return new Promise(() => {}); // 保持进程存活，等子进程退出
}

/** 用系统默认浏览器打开一个 URL（仅 Windows/Linux 走 start/xdg-open；macOS 走 open） */
function openInBrowser(url) {
  const cmd =
    process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  try {
    const child = spawn(cmd[0], cmd[1], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
    log('已在浏览器打开：' + url);
  } catch (err) {
    log('打开浏览器失败（可手动复制上面的地址）：' + String(err));
  }
}

/** 记录当前状态（排障与下次启动复用） */
function writeState(value) {
  try {
    const file = join(DATA_ROOT, 'service-state.json');
    writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
  } catch {
    /* 状态文件写失败不影响运行 */
  }
}

main()
  .then((code) => {
    if (typeof code === 'number' && code !== 0) process.exit(code);
  })
  .catch((err) => {
    log('启动失败：' + (err instanceof Error ? err.stack || err.message : String(err)));
    process.exit(1);
  });
