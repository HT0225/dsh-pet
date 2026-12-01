'use strict';
/**
 * 本地数据根（Green / Portable 模式）—— 必须在任何配置读写之前加载。
 *
 * 目标：桌宠的**全部运行时数据**（配置、角色素材、对话记忆、图片/视频缓存、日志、密钥）
 * 都落在本程序所在文件夹的 `data\` 里，不污染 `%APPDATA%`、`%LOCALAPPDATA%`、`~/.dsh`。
 *
 * 做法只用两个「官方口子」，不 hack 环境：
 *   1. `process.env.DSH_HOME` —— 本仓库所有路径推导（`dshHomeDir()` → `configPathsFor()`）
 *      都从它出发，设一个值就能把配置/角色/记忆整体搬过来，**业务代码一行不用改**。
 *   2. `app.setPath()` —— Electron 自己的 userData / sessionData / logs / crashDumps。
 *      不改 `LOCALAPPDATA`：那会影响 Electron 的 GPU 缓存、临时文件等全部行为，副作用不可控。
 *
 * 注意顺序：`app.setPath` 必须在 `app.whenReady()` 之前调用（Electron 在 ready 时会锁定
 * 这些路径）；`DSH_HOME` 必须在任何 require 业务模块之前设置。
 *
 * 目录布局：
 *   <程序目录>\
 *   ├─ data\
 *   │  ├─ config\     dsh-pet 配置与角色（DSH_HOME 指向这里）
 *   │  ├─ cache\      Electron userData / session 数据
 *   │  ├─ logs\       本程序与 Electron 日志
 *   │  └─ electron\   如需下载 Electron 运行时的落地点
 *   └─ ...
 */

const fs = require('node:fs');
const path = require('node:path');

/**
 * 计算数据根。
 *
 * 优先级：
 *   1. 显式覆盖 `DSH_PET_DATA_DIR`（排障 / 多开隔离测试用）
 *   2. `<可执行文件目录>/data`（打包后的绿色版）
 *   3. `<仓库根>/data`（开发态：从 shell/ 往上两级）
 *
 * @param {{ isPackaged: boolean, execPath: string }} info
 * @returns {{ root: string, config: string, cache: string, logs: string, electron: string }}
 */
function resolveDataRoot(info) {
  const override = (process.env.DSH_PET_DATA_DIR || '').trim();
  let root;
  if (override) {
    root = path.resolve(override);
  } else if (info.isPackaged) {
    root = path.join(path.dirname(info.execPath), 'data');
  } else {
    // 开发态：本文件在 <repo>/dsh-pet/shell/ 下 → 数据根放仓库根的 data/
    root = path.join(__dirname, '..', '..', 'data');
  }
  return {
    root,
    /**
     * DSH_HOME 直接就是 data/ 本身。
     * 程序内部所有用户路径都是 `join(DSH_HOME, 'dsh-pet', ...)`，所以实际落地为
     * data/dsh-pet/{main-config.jsonc, pet/, characters/, memory.json, electron/}。
     * 这里不能再垫一层 'config'，否则真实配置会跑到 data/config/dsh-pet 下。
     */
    home: root,
    cache: path.join(root, 'cache'),
    logs: path.join(root, 'logs'),
    electron: path.join(root, 'electron'),
  };
}

/**
 * 应用数据根：建目录 + 设 DSH_HOME + 设 Electron 各路径。
 *
 * @param {import('electron').App} app Electron app 对象
 * @param {{ execPath?: string, isPackaged?: boolean }} [info] 测试可注入
 * @returns {{ root: string, config: string, cache: string, logs: string, electron: string }}
 */
function applyDataRoot(app, info = {}) {
  const paths = resolveDataRoot({
    isPackaged: info.isPackaged ?? app.isPackaged,
    execPath: info.execPath ?? process.execPath,
  });

  for (const dir of [paths.root, paths.home, paths.cache, paths.logs]) {
    fs.mkdirSync(dir, { recursive: true });
  }

  // 1) 业务侧：所有配置/角色/记忆路径都从这个变量推导
  process.env.DSH_HOME = paths.home;

  // 2) Electron 侧：缓存与日志也留在本地文件夹
  app.setPath('userData', paths.cache);
  app.setPath('sessionData', paths.cache);
  app.setPath('logs', paths.logs);
  try {
    fs.mkdirSync(path.join(paths.logs, 'crash'), { recursive: true });
    app.setPath('crashDumps', path.join(paths.logs, 'crash'));
  } catch {
    /* crashDumps 设不上不影响主流程 */
  }

  // 3) 让「下载 Electron 运行时」也落到本地目录（默认会写 ~/.dsh/electron）
  if (!process.env.DSH_PET_ELECTRON_DIR) {
    process.env.DSH_PET_ELECTRON_DIR = paths.electron;
  }

  return paths;
}

module.exports = { resolveDataRoot, applyDataRoot };
