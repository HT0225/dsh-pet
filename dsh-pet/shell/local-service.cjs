'use strict';
/**
 * 内嵌本地桌宠服务：由桌面壳拉起，绑 127.0.0.1 随机端口，不再依赖任何远程服务器。
 *
 * 为什么服务独立成子进程（而不是塞进 Electron 主进程）：
 *   服务侧是纯 Node 逻辑（`dsh-pet/lib/standalone.js`），它自己还要再 spawn 一个 Electron
 *   去跑透明小窗。把服务放在主进程里会让「桌面壳」和「宿主服务」耦合在一起，任一方崩溃
 *   都会带崩另一方。独立进程也让 `POST /shutdown` 的语义保持简单。
 *
 * 端口策略（随机）：不写死端口，避免与本机其它项目抢 3080/3096。做法是给服务传
 * `--port 0`，由系统分配空闲端口，再读 `/health` 回显的实际端口。
 * 但 `standalone.js` 的 `--port` 校验要求 1..65535，所以这里先在 Node 侧探测一个空闲端口
 * 再传下去（探测与绑定之间仍有极小竞争窗口，服务自身有「端口占用则顺延 25 个」的兜底）。
 *
 * 单实例认领（借鉴小小桌宠）：启动前先探 `/health`，若 `health.plugin.root` 等于当前
 * 实例的服务根，说明**是本程序的服务**，直接复用；不等则 `POST /shutdown` 让它退出再拉起。
 * 这样不需要锁文件，也能识别「旧版本占了端口」。
 */

const { spawn } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');

/** 服务就绪轮询：40 次 × 250ms = 10s 上限 */
const READY_POLL_TIMES = 40;
const READY_POLL_INTERVAL_MS = 250;

/**
 * 向本机回环发一个 HTTP 请求，返回 { status, body }。
 * @param {number} port
 * @param {string} pathname
 * @param {{ method?: string, timeoutMs?: number, body?: string }} [options]
 * @returns {Promise<{ status: number, body: string } | null>} 连接失败返回 null（不抛）
 */
function requestLocal(port, pathname, options = {}) {
  const { method = 'GET', timeoutMs = 1500, body } = options;
  return new Promise((resolve) => {
    const headers = {};
    if (body !== undefined) {
      headers['content-type'] = 'application/json; charset=utf-8';
      headers['content-length'] = Buffer.byteLength(body);
    }
    const req = http.request(
      { host: '127.0.0.1', port, path: pathname, method, headers, timeout: timeoutMs },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }),
        );
        res.on('error', () => resolve(null));
      },
    );
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.on('error', () => resolve(null));
    if (body !== undefined) req.write(body);
    req.end();
  });
}

/** 探测一个空闲端口（绑定 0 由系统分配后立刻释放） */
function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr !== null ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

class LocalPetService {
  /**
   * @param {object} options
   * @param {string} options.engineRoot dsh-pet 包根（含 lib/standalone.js）
   * @param {() => string} options.log 日志函数
   * @param {string} [options.nodePath] 用哪个 node 跑服务（默认 process.execPath + ELECTRON_RUN_AS_NODE）
   */
  constructor(options) {
    this.engineRoot = options.engineRoot;
    this.log = options.log || (() => {});
    this.nodePath = options.nodePath;
    this.child = null;
    this.port = 0;
    this.token = null;
    this.stopping = false;
  }

  /** 服务入口路径 */
  get standaloneEntry() {
    return path.join(this.engineRoot, 'lib', 'standalone.js');
  }

  /**
   * 判断某个端口上跑的**是不是我们自己的服务**。
   * @param {number} port
   * @returns {Promise<'ours' | 'foreign' | 'empty'>}
   */
  async probe(port) {
    const res = await requestLocal(port, '/health', { timeoutMs: 1200 });
    if (res === null || res.status === 0) return 'empty';
    try {
      const health = JSON.parse(res.body);
      const root = health && health.plugin && health.plugin.root;
      if (typeof root === 'string' && path.resolve(root) === path.resolve(this.engineRoot)) return 'ours';
      return 'foreign';
    } catch {
      return 'foreign';
    }
  }

  /**
   * 拉起服务并等到就绪。
   * @returns {Promise<{ port: number, token: string | null }>}
   */
  async start() {
    if (!fs.existsSync(this.standaloneEntry)) {
      throw new Error(`找不到服务入口：${this.standaloneEntry}（请先在 dsh-pet/ 下执行 npm run build）`);
    }

    // 复用已在跑的旧实例：记录在 state 文件里的端口
    const remembered = this.readState();
    if (remembered && remembered.port) {
      const kind = await this.probe(remembered.port);
      if (kind === 'ours') {
        this.log(`复用已在运行的服务：127.0.0.1:${remembered.port}`);
        this.port = remembered.port;
        this.token = remembered.token || null;
        return { port: this.port, token: this.token };
      }
      if (kind === 'foreign') {
        // 端口被别的程序占用（重启后端口可能已被别人拿走），忽略这条记录
        this.log(`记录的端口 ${remembered.port} 已被其它程序占用，改开新端口`);
      }
    }

    const port = await findFreePort();
    const args = [this.standaloneEntry, '--port', String(port), '--host', '127.0.0.1'];
    this.log(`启动本地服务：127.0.0.1:${port}`);

    // ELECTRON_RUN_AS_NODE=1：用 Electron 自带的 Node 跑服务，免装 Node.js
    const env = {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      // DSH_HOME 已由 app-data-root 设好，这里确保子进程继承到
      DSH_HOME: process.env.DSH_HOME || '',
    };
    delete env.DSH_PET_HOST_PID; // 避免服务误以为自己是被宿主接管的 helper

    // 告诉服务「用哪个 Electron 拉桌面桌宠窗口」：
    //   - 进程本身就是 Electron（双击 exe / 用 electron 运行 shell）：直接用 process.execPath，
    //     不需要外部运行时，也不需要在用户目录留副本 —— 这正是「不装 Node 也能跑」的关键。
    //   - 纯 Node 跑（开发态 `node lib/standalone.js`）：用 DSH_PET_ELECTRON_DIR 下的运行时。
    // 不设该变量时，helper 会去 $DSH_HOME/electron 找（也是本地目录），兜底同样成立。
    if (!env.DSH_PET_ELECTRON_PATH) {
      const isElectronRuntime = Boolean(process.versions.electron) && !process.env.ELECTRON_RUN_AS_NODE;
      if (isElectronRuntime) {
        env.DSH_PET_ELECTRON_PATH = process.execPath;
      } else if (process.env.DSH_PET_ELECTRON_DIR) {
        const exe =
          process.platform === 'win32'
            ? 'electron.exe'
            : process.platform === 'darwin'
              ? path.join('Electron.app', 'Contents', 'MacOS', 'Electron')
              : 'electron';
        env.DSH_PET_ELECTRON_PATH = path.join(process.env.DSH_PET_ELECTRON_DIR, exe);
      }
    }

    // 日志与数据目录：DSH_HOME 指向 <exe同级>/data，日志放它的兄弟目录 logs/
    const logDir = path.join(process.env.DSH_HOME || this.engineRoot, '..', 'logs');
    fs.mkdirSync(logDir, { recursive: true });
    const outFd = fs.openSync(path.join(logDir, 'service.stdout.log'), 'a');
    const errFd = fs.openSync(path.join(logDir, 'service.stderr.log'), 'a');

    this.child = spawn(this.nodePath || process.execPath, args, {
      cwd: this.engineRoot,
      env,
      stdio: ['ignore', outFd, errFd],
      windowsHide: true,
      detached: false,
    });
    this.child.once('error', (err) => this.log(`服务进程启动失败：${err.message}`));
    this.child.once('exit', (code, signal) => {
      if (!this.stopping) this.log(`服务进程退出 code=${code} signal=${signal}`);
      this.child = null;
    });

    this.port = port;
    await this.waitReady(port);
    this.writeState({ port, token: this.token });
    return { port, token: this.token };
  }

  /** 轮询 /health 直到就绪 */
  async waitReady(port) {
    for (let i = 0; i < READY_POLL_TIMES; i += 1) {
      const res = await requestLocal(port, '/health', { timeoutMs: 800 });
      if (res && res.status === 200) {
        this.log(`服务已就绪（第 ${i + 1} 次探测）`);
        return;
      }
      if (this.child === null && i > 2) {
        throw new Error('服务进程已退出，未就绪；详情见 data/logs/service.stderr.log');
      }
      await new Promise((r) => setTimeout(r, READY_POLL_INTERVAL_MS));
    }
    throw new Error(`服务 ${READY_POLL_TIMES * READY_POLL_INTERVAL_MS}ms 内未就绪`);
  }

  /** 状态文件：记下当前端口，供下次启动复用与排障 */
  get stateFile() {
    const root = process.env.DSH_HOME || this.engineRoot;
    return path.join(root, '..', 'service-state.json');
  }

  readState() {
    try {
      return JSON.parse(fs.readFileSync(this.stateFile, 'utf8'));
    } catch {
      return null;
    }
  }

  writeState(value) {
    try {
      fs.writeFileSync(this.stateFile, JSON.stringify(value, null, 2) + '\n', 'utf8');
    } catch (err) {
      this.log(`写状态文件失败：${err.message}`);
    }
  }

  /** 本程序自身的桌宠页地址 */
  petUrl() {
    return `http://127.0.0.1:${this.port}/pet/`;
  }

  /** 设置页地址（浏览器排障用） */
  settingsUrl() {
    return `http://127.0.0.1:${this.port}/pet/settings.html`;
  }

  /** 优雅停机：先 POST /shutdown，等 3s，仍未退出则强杀 */
  async stop() {
    this.stopping = true;
    if (this.port > 0) {
      await requestLocal(this.port, '/shutdown', { method: 'POST', timeoutMs: 1500 });
    }
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    const exited = await Promise.race([
      new Promise((resolve) => child.once('exit', () => resolve(true))),
      new Promise((resolve) => setTimeout(() => resolve(false), 3000)),
    ]);
    if (!exited) {
      this.log('服务未在 3s 内退出，强制结束');
      try {
        child.kill('SIGKILL');
      } catch {
        /* 已退出 */
      }
    }
  }
}

module.exports = { LocalPetService, findFreePort, requestLocal };
