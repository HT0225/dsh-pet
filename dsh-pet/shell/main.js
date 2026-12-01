'use strict';
/**
 * dsh-pet 桌宠桌面壳（Windows）—— 全屏透明置顶窗加载服务器桌宠页。
 *
 * 设计要点：
 *  - **全屏 + 透明 + 置顶**：主屏铺满（逻辑像素，DPI 自动换算）；桌宠页 body 本就是
 *    background:transparent，宠物直接浮在桌面上，活动范围 = 整块屏幕（页面视口 = 屏幕）。
 *  - **鼠标默认穿透**：setIgnoreMouseEvents(true, { forward: true }) —— 平时点桌面/其它
 *    窗口完全不受影响；forward 让 mousemove 仍转发给页面，页面侧的命中判定
 *    （sprite.setInteractive：光标在宠物身上 / 菜单或对话框打开 = true）照常工作，
 *    经 preload 的 petShell.setInteractive 上报 → 这里翻转穿透，光标离开再翻回。
 *  - **不注入 petBridge**：渲染继续走浏览器分支（IS_WINDOWED=false，DOM 定位），
 *    窗口本身永不移动 —— 与浏览器页形态共用同一套代码、同一份配置（服务器侧唯一来源）。
 *  - **托盘常驻**：显隐 / 刷新 / 打开设置页 / 退出；快捷键 Ctrl+Alt+H 显隐、Ctrl+Alt+Q 退出。
 *  - **window.open 交给系统浏览器**：页面右键「桌宠设置」在系统浏览器里打开设置页，
 *    壳内不开第二个窗。
 */
const { app, BrowserWindow, dialog, ipcMain, Menu, Tray, globalShortcut, screen, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('node:url');
const packageMetadata = require('./package.json');
const { createDiagnosticsController } = require('./diagnostics-runtime.cjs');

// 绿色模式：数据根必须在**任何配置/日志访问之前**选定，且要在 app ready 之前设置
// （Electron 在 ready 时会锁定 userData 等路径）。详见 app-data-root.cjs 的注释。
const { applyDataRoot } = require('./app-data-root.cjs');
const DATA_PATHS = applyDataRoot(app);
const { LocalPetService } = require('./local-service.cjs');

// 候选身份只能来自构建时写入 app.asar 的固定 package 元数据。候选资料目录必须在任何
// 配置/日志访问及单实例锁之前选定，确保 Electron 锁与正式客户端不共用 userData。
let candidatePolicy = null;
if (packageMetadata.petShellCandidate === true) {
  const { createCandidatePolicy } = require('./candidate-runtime.cjs');
  candidatePolicy = createCandidatePolicy({ packageMetadata, execPath: process.execPath });
  fs.mkdirSync(candidatePolicy.dataRoot, { recursive: true });
  candidatePolicy.applyToApp(app);
}

// 正式壳的配置（桌宠页地址，含 ?token=…）存 exe 同级目录；候选壳只存 candidate-data。
// 删掉配置后再启动即重新进入首次设置。开发模式（npx electron .）存脚本目录。
const BASE_DIR = candidatePolicy
  ? candidatePolicy.dataRoot
  : app.isPackaged
    ? path.dirname(process.execPath)
    : __dirname;
const CONFIG_PATH = candidatePolicy ? candidatePolicy.configPath : path.join(BASE_DIR, 'config.json');
const ICON_PATH = path.join(__dirname, 'icon.png');
const SETUP_URL = pathToFileURL(path.join(__dirname, 'setup.html')).href;

/** 本地服务对象：壳启动时拉起，负责给桌宠页提供数据与素材 */
let localService = null;


/** 读 config.json：{ url: 桌宠页地址, interactEnabled: 互动是否开启(记住上次) } */
function readConfig() {
  try {
    const cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
    return {
      url: typeof cfg.url === 'string' ? cfg.url.trim() : '',
      interactEnabled: cfg.interactEnabled !== false, // 缺省 = 开（原行为）
      autoStart: cfg.autoStart === true, // 缺省 = 关
    };
  } catch {
    return { url: '', interactEnabled: true, autoStart: false };
  }
}

function readUrl() {
  const url = (process.env.DSH_PET_URL || '').trim() || readConfig().url;
  if (url) rememberUrlSecrets(url);
  return url;
}

/**
 * 桌宠页地址：**本地模式优先**。
 *
 * 本地模式下壳自己拉起服务，地址是 `http://127.0.0.1:<随机端口>/pet/`，
 * 不再需要用户填任何服务器地址；`config.json.url` 只作为显式覆盖（排障时连外部服务用）。
 */
function resolvePetUrl() {
  if (localService && localService.port > 0) return localService.petUrl();
  return readUrl();
}


function writeConfig(patch) {
  const next = { ...readConfig(), ...patch };
  fs.writeFileSync(CONFIG_PATH, JSON.stringify(next, null, 2) + '\n', 'utf8');
  return next;
}

// 仅在内存中保留脱敏词；配置中的令牌仍用于真正请求，不能原样进入日志或错误框。
const logSecrets = new Set();
function rememberUrlSecrets(raw) {
  try {
    const url = new URL(raw);
    const secrets = [url.username, url.password, url.hash.slice(1)];
    for (const [key, value] of url.searchParams) {
      if (/token|key|secret|password|auth/i.test(key)) secrets.push(value);
    }
    for (const value of secrets) {
      if (!value) continue;
      logSecrets.add(value);
      logSecrets.add(encodeURIComponent(value));
      try {
        logSecrets.add(decodeURIComponent(value));
      } catch {
        /* 畸形转义只按原值脱敏 */
      }
    }
  } catch {
    /* 无效地址由入口校验；日志不能回显其原文 */
  }
}
function redactLog(value) {
  let text = String(value).replace(/https?:\/\/[^\s<>"']+/gi, (raw) => {
    try {
      const url = new URL(raw);
      return url.origin + url.pathname + (url.search ? '?[redacted]' : '') + (url.hash ? '#[redacted]' : '');
    } catch {
      return '[invalid-url]';
    }
  });
  for (const secret of [...logSecrets].sort((a, b) => b.length - a.length)) {
    if (secret) text = text.split(secret).join('[redacted]');
  }
  return text.replace(/[\r\n]+/g, ' ');
}

/**
 * 正式壳日志：exe 同目录的 shell.log（无写权限时回退 userData）；候选只写 candidate-data。
 * 排障刚需：启动/页面加载失败/退出都会留痕，用户双击没反应时直接看这个文件。
 */
const LOG_PATH =
  candidatePolicy?.logPath ||
  (() => {
    const primary = path.join(BASE_DIR, 'shell.log');
    try {
      fs.appendFileSync(primary, ''); // 探测可写
      return primary;
    } catch {
      return path.join(app.getPath('userData'), 'shell.log');
    }
  })();
function log(msg) {
  try {
    fs.appendFileSync(LOG_PATH, `[${new Date().toLocaleString()}] ${redactLog(msg)}\n`, 'utf8');
  } catch {
    /* 日志失败不影响主流程 */
  }
}

function parseWebUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 8192 || /[\x00-\x1f\x7f]/.test(raw)) return null;
  try {
    const url = new URL(raw.trim());
    const validWebUrl = ['http:', 'https:'].includes(url.protocol) && url.hostname && !url.username && !url.password;
    if (!validWebUrl || (candidatePolicy && !candidatePolicy.allowsEndpoint(url))) return null;
    return url;
  } catch {
    return null;
  }
}
function isPetDocument(raw) {
  const url = parseWebUrl(raw);
  const base = parseWebUrl(petEndpoint);
  if (!url || !base || url.origin !== base.origin) return false;
  // 只有服务明确支持的 /pet 三种形式互为别名；自定义文件/路径不扩张权限。
  if (base.pathname.includes('//')) return url.pathname === base.pathname;
  const match = /^(.*\/pet)(?:\/|\/index\.html)?$/.exec(base.pathname);
  if (!match) return url.pathname === base.pathname;
  const stem = match[1];
  return new Set([stem, stem + '/', stem + '/index.html']).has(url.pathname);
}
function ownsMainFrame(event, win, allowed) {
  try {
    return (
      !!win &&
      !win.isDestroyed() &&
      event.sender === win.webContents &&
      event.senderFrame === win.webContents.mainFrame &&
      allowed(event.senderFrame.url)
    );
  } catch {
    return false;
  }
}
function openExternalWeb(raw) {
  const target = parseWebUrl(raw);
  const base = parseWebUrl(petEndpoint);
  if (!target || !base || target.origin !== base.origin) {
    log('已拦截不受信任的外部链接');
    return false;
  }
  try {
    Promise.resolve(shell.openExternal(target.href)).catch(() => log('系统浏览器打开失败'));
    return true;
  } catch {
    log('系统浏览器打开失败');
    return false;
  }
}
function protectWindow(win, allowed, external = false) {
  const contents = win.webContents;
  // Candidate requests (including subframes and redirected resources) stay local before the first load.
  if (candidatePolicy) candidatePolicy.protectSession(contents.session);
  const guard = (event, target) => {
    if (allowed(target)) return;
    event.preventDefault();
    log('已拦截离开受信文档的导航');
  };
  contents.on('will-navigate', guard);
  contents.on('will-redirect', guard);
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setWindowOpenHandler(({ url }) => {
    if (external && allowed(contents.getURL())) openExternalWeb(url);
    return { action: 'deny' };
  });
  contents.session?.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  contents.session?.setPermissionCheckHandler(() => false);
}

let petWin = null;
let setupWin = null;
let petEndpoint = '';
let tray = null;
let petVisible = true;
let shortcutFailures = [];
// 互动开关：false = 宠物对鼠标完全隐身（点击/右键全部穿透到下层，光标划过也不接管、不弹悬浮提示），
// 动画与漫游照常自动播放。状态记住（config.json），托盘切换。
let interactEnabled = readConfig().interactEnabled;
let autoStart = readConfig().autoStart;
const diagnostics = createDiagnosticsController({
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  baseDir: __dirname,
  iconPath: ICON_PATH,
  getPetWindow: () => petWin,
  isPetDocument,
  protectWindow,
});

/** 建全屏透明置顶主窗并加载桌宠页 */
function createPetWindow(raw) {
  const parsed = parseWebUrl(raw);
  if (!parsed) throw new Error('桌宠地址无效：仅支持不含用户名或密码的 HTTP(S) 地址');
  const url = parsed.href;
  petEndpoint = url;
  rememberUrlSecrets(url);
  log('加载桌宠页: ' + url);
  // 只铺**工作区**（display.workArea = 屏幕去掉任务栏的那块，多屏第一版只做主屏）。
  // 不用完整 bounds 的原因：Windows 任务栏自身是置顶窗口，与本壳的置顶互相抢 z 序（经常是任务栏赢），
  // 用完整屏幕矩形时底部会被任务栏压住；铺工作区后窗口与任务栏**不重叠**，遮挡从根上消失，
  // 页面视口 = 工作区 → 宠物活动范围也自动避开任务栏（不会走到那一条底下去）。
  // **字段名坑（0.2.2 修复的线上事故）**：Electron 的 Display 没有 workAreaBounds（那是 Win32
  // MONITORINFO 的名字），只有 workArea（Rectangle）——写错则整行为 undefined，解构直接抛
  // TypeError，窗口从未创建而进程活着（whenReady 链异常无处可去）→ 表现为"双击没反应、
  // 进程在跑"。启动链因此另加了 .catch（见下方 whenReady）。
  const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
  log(`主窗几何 ${width}x${height} @(${x},${y})（workArea，不含任务栏）`);
  petWin = new BrowserWindow({
    x,
    y,
    width,
    height,
    transparent: true, // 背景透明 → 宠物浮在真实桌面上
    frame: false,
    resizable: false,
    movable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false, // 不用 fullscreen API：Windows 上 transparent+fullscreen 有黑底坑，
    // 用「精确铺满屏幕矩形的无框窗」等效达成
    alwaysOnTop: true,
    skipTaskbar: true, // 不占任务栏（显隐靠托盘）
    hasShadow: false,
    show: false, // 页面就绪前先藏着，避免首帧闪烁
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false, // 后台节流关掉：全屏透明窗被遮挡时动画照跑
    },
  });
  petWin.setAlwaysOnTop(true, 'screen-saver'); // 盖过普通窗口与普通置顶窗
  log('主窗创建完成（transparent/topmost/ignore-mouse 已设置）');
  petWin.setIgnoreMouseEvents(true, { forward: true }); // 默认穿透；forward 保留 mousemove 给页面

  // 远程文档不继承任意本机权限；同源设置页仍可交给系统浏览器。
  protectWindow(petWin, isPetDocument, true);
  petWin.webContents.on('did-finish-load', () => {
    log('页面加载完成: ' + url);
    petVisible = true;
    if (petWin && !petWin.isVisible()) petWin.showInactive(); // showInactive：不抢当前应用焦点
    // 页面每次加载/刷新后推一次互动开关的当前值（页面据此决定是否响应鼠标）
    petWin.webContents.send('pet-shell:interact-changed', interactEnabled);
    createTray();
  });
  petWin.webContents.on('did-start-loading', () => {
    if (tray) createTray();
  });
  // 加载失败（服务器未开/断网）：退避重试 3 次，仍失败只记日志（托盘里可手动刷新）
  let retries = 0;
  petWin.webContents.on('did-fail-load', (_e, errorCode, errorDescription, _validatedURL, isMainFrame) => {
    // A blocked iframe/resource also emits did-fail-load. Only a failure of the current main
    // pet document may be retried; otherwise a candidate network guard would reload the page.
    if (errorCode === -3 || isMainFrame === false) return;
    // Ignore stale failures after the trusted pet document has navigated away.
    if (petWin && !petWin.isDestroyed() && !isPetDocument(petWin.webContents.getURL())) return;
    if (retries < 3) {
      retries += 1;
      setTimeout(() => {
        if (petWin && !petWin.isDestroyed()) void petWin.loadURL(url).catch(() => {});
      }, 2000 * retries);
    } else {
      console.error('[dsh-pet-shell] 页面加载失败:', errorCode, redactLog(errorDescription), redactLog(url));
      log('页面加载失败(重试耗尽): ' + errorCode + ' ' + errorDescription + ' url=' + url);
    }
  });
  void petWin.loadURL(url).catch(() => {});

  // 光标轮询（跟随鼠标模式的兜底源，60ms ≈ 16Hz）：setIgnoreMouseEvents(true) 期间页面靠
  // forward 转发的 mousemove 拿光标，但光标落到任务栏条 / 更高层置顶窗上时钩子收不到——
  // 这里按**真实光标**（screen.getCursorScreenPoint）独立推送给页面，断流也不断跟。
  // 单位：getBounds 与 getCursorScreenPoint 同为 DIP（壳不强制 device scale，未线性化），
  // 相减即窗口局部 DIP = 本页 CSS px（壳无 zoomFactor，页面原点 = 窗口原点）。
  const cursorTimer = setInterval(() => {
    if (!petWin || petWin.isDestroyed()) return;
    const b = petWin.getBounds();
    if (b.width < 8 || b.height < 8) return; // 窗口尺寸还没落定
    const p = screen.getCursorScreenPoint();
    petWin.webContents.send('pet-shell:cursor', { x: p.x - b.x, y: p.y - b.y });
  }, 60);
  petWin.on('closed', () => clearInterval(cursorTimer));
}

// 页面上报：true = 光标在宠物/菜单/弹窗上 → 壳接管鼠标；false = 恢复穿透。
// 互动暂停（interactEnabled=false）时**忽略一切接管请求**：点击/右键永远穿透到下层。
ipcMain.on('pet-shell:interactive', (event, on) => {
  if (!ownsMainFrame(event, petWin, isPetDocument) || !interactEnabled) return;
  if (petWin && !petWin.isDestroyed()) petWin.setIgnoreMouseEvents(!on, { forward: true });
});

/** 切换互动开关：关 → 立刻交还鼠标；两种状态都同步托盘菜单与页面（页面据此关 tip、永不上报接管） */
function toggleInteract() {
  interactEnabled = !interactEnabled;
  writeConfig({ interactEnabled });
  if (petWin && !petWin.isDestroyed()) {
    if (!interactEnabled) petWin.setIgnoreMouseEvents(true, { forward: true }); // 正接管中也立即穿透
    petWin.webContents.send('pet-shell:interact-changed', interactEnabled);
  }
  createTray(); // 重建菜单（勾选态/文案跟着变）
}

/** 切换开机自启：写注册表 Run 键（app.setLoginItemSettings）+ 持久化到 config.json */
function toggleAutoStart() {
  if (candidatePolicy) return;
  autoStart = !autoStart;
  writeConfig({ autoStart });
  app.setLoginItemSettings({ openAtLogin: autoStart, path: process.execPath });
  log('开机自启: ' + (autoStart ? '开' : '关'));
  createTray(); // 重建菜单（勾选态跟着变）
}

// 只有本机首次设置主文档可保存地址；远程页面即使调用同名 preload API 也无权写盘。
ipcMain.handle('pet-shell:save-url', (event, raw) => {
  const owner = setupWin;
  if (!ownsMainFrame(event, owner, (url) => url === SETUP_URL)) {
    return { ok: false, error: '仅首次设置窗口可保存地址' };
  }
  const parsed = parseWebUrl(raw);
  if (!parsed) return { ok: false, error: '请输入有效且不含用户名或密码的 HTTP(S) 地址' };
  rememberUrlSecrets(parsed.href);
  try {
    writeConfig({ url: parsed.href });
    if (!petWin || petWin.isDestroyed()) {
      createPetWindow(parsed.href);
      createTray();
      registerShortcuts();
    }
    setupWin = null; // 先撤销授权，再关闭窗口，重复/迟到 IPC 均不能再写盘。
    if (!owner.isDestroyed()) owner.close();
    return { ok: true };
  } catch (error) {
    log('保存或启动失败: ' + String(error));
    return { ok: false, error: '保存或启动失败，请查看脱敏日志后重试' };
  }
});

function toggleVisible() {
  if (!petWin || petWin.isDestroyed()) return;
  if (petWin.isVisible()) {
    petWin.hide();
    petVisible = false;
  } else {
    petWin.showInactive();
    petVisible = true;
  }
  syncTray();
}

/** 刷新桌宠配置：让本地服务重读配置（服务会据此重建 helper 窗口） */
function refreshPet() {
  if (!localService || localService.port <= 0) {
    log('刷新失败：服务未就绪');
    return;
  }
  const { requestLocal } = require('./local-service.cjs');
  void requestLocal(localService.port, '/dsh-pet-7340/reload', { method: 'POST', timeoutMs: 4000 }).then(
    (res) => log('刷新配置：' + (res ? `${res.status} ${res.body.slice(0, 120)}` : '无响应')),
  );
}

/** 设置页：用内置窗口打开本机服务的设置页（本地模式下同源，无需浏览器） */
function openSettingsPage() {
  const url = parseWebUrl(resolvePetUrl());
  if (!url) return;
  if (url.pathname.endsWith('/pet')) url.pathname += '/';
  url.pathname = url.pathname.replace(/\/[^/]*$/, '/settings.html');
  if (localService && localService.port > 0) {
    const base = parseWebUrl(resolvePetUrl());
    const settingsWin = new BrowserWindow({
      width: 1100,
      height: 820,
      title: 'dsh-pet 桌宠 · 设置',
      icon: ICON_PATH,
      autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false },
    });
    protectWindow(settingsWin, (target) => {
      const t = parseWebUrl(target);
      return !!(base && t && t.origin === base.origin);
    });
    void settingsWin.loadURL(url.href).catch(() => log('设置页加载失败'));
    return;
  }
  openExternalWeb(url.href);
}

function syncTray() {
  if (tray) {
    const ready = localService && localService.port > 0;
    tray.setToolTip(ready ? `dsh-pet 桌宠（127.0.0.1:${localService.port}）` : 'dsh-pet 桌宠（启动中…）');
  }
}

/**
 * 建托盘。
 *
 * 本地模式下桌宠窗口由 electron-helper 管理（不在本进程），所以这里不再有
 * 「隐藏宠物 / 全部睡觉」这类需要直接操作窗口的入口——它们改由设置页或
 * 服务接口完成。托盘只保留：设置、排障用的浏览器页、刷新配置、退出。
 */
function createTray() {
  if (!tray) {
    tray = new Tray(ICON_PATH); // Windows 10+ 原生支持 png 图标
    tray.on('click', openSettingsPage); // 单击托盘 = 打开设置
  }
  const ready = !!(localService && localService.port > 0);
  tray.setToolTip('dsh-pet 桌宠');
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: ready ? `服务运行中 · 127.0.0.1:${localService.port}` : '服务启动中…', enabled: false },
      { type: 'separator' },
      { label: '打开设置（改角色 / 动作 / 人设）', click: openSettingsPage, enabled: ready },
      {
        label: '在浏览器打开桌宠页（排障）',
        click: () => openExternalWeb(resolvePetUrl()),
        enabled: ready,
      },
      { label: '刷新桌宠配置', click: refreshPet, enabled: ready },
      { type: 'separator' },
      ...(candidatePolicy
        ? []
        : [
            {
              label: '开机自启',
              type: 'checkbox',
              checked: autoStart,
              click: toggleAutoStart,
            },
          ]),
      ...shortcutFailures.map((key) => ({ label: '快捷键不可用：' + key, enabled: false })),
      { type: 'separator' },
      { label: '打开数据目录', click: () => void shell.openPath(DATA_PATHS.root) },
      { label: '退出', click: () => app.quit() },
    ]),
  );
  syncTray();
}

function registerShortcuts() {
  // 全局快捷键（任何应用在前台都生效）：
  //   Ctrl+Alt+O  打开设置
  //   Ctrl+Alt+R  刷新桌宠配置（改完配置不想等自动重载时用）
  //   Ctrl+Alt+Q  退出
  // 显隐/睡觉这类直接操作宠物窗口的快捷键依赖 helper 的 IPC，本进程拿不到，
  // 因此不在壳这一层注册（helper 侧由服务管理）。
  shortcutFailures = [];
  if (candidatePolicy) {
    createTray();
    return;
  }
  const shortcuts = [
    ['CommandOrControl+Alt+O', openSettingsPage],
    ['CommandOrControl+Alt+R', refreshPet],
    ['CommandOrControl+Alt+Q', () => app.quit()],
  ];
  for (const [key, action] of shortcuts) {
    try {
      if (!globalShortcut.register(key, action)) throw new Error('可能已被其他应用占用');
      log('快捷键已注册: ' + key);
    } catch (err) {
      shortcutFailures.push(key);
      log('快捷键注册失败: ' + key + ' ' + String(err));
    }
  }
  createTray();
}

function toggleSleep() {
  if (!petWin || petWin.isDestroyed()) return;
  if (petWin.webContents.isLoadingMainFrame()) {
    log('页面加载中：未执行睡觉 / 叫醒，请页面就绪后重试');
    return;
  }
  petWin.webContents.send('pet-shell:toggle-sleep');
}

/** 首次运行（没有 config.json）：小窗输入桌宠页地址（含 ?token=…） */
function createSetupWindow() {
  const win = new BrowserWindow({
    width: 560,
    height: 260,
    resizable: false,
    minimizable: false,
    maximizable: false,
    title: 'dsh-pet 桌宠壳 · 首次设置',
    icon: ICON_PATH,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
    },
  });
  setupWin = win;
  protectWindow(win, (url) => url === SETUP_URL);
  win.on('closed', () => {
    if (setupWin === win) setupWin = null;
  });
  void win.loadFile(path.join(__dirname, 'setup.html')).catch(() => log('首次设置页面加载失败'));
}

/**
 * 启动本地服务并把桌宠窗口接上去。
 *
 * 本地模式的完整链路：
 *   壳 → 拉起 `dsh-pet/lib/standalone.js`（127.0.0.1 随机端口）
 *     → 该服务自己 spawn Electron 跑透明小窗；同时托管 `/pet` 页供本壳加载
 *   壳 = 全屏透明置顶窗，加载 `http://127.0.0.1:<port>/pet/`
 *
 * 服务起不来时不再回退到远程地址（本项目已不再依赖服务器），而是明确报错，
 * 保证「双击没反应」这类情况一定留痕。
 */
/**
 * 本地模式：起服务，**不再自己开桌宠窗口**。
 *
 * 为什么不再 `createPetWindow(url)`：
 *   那个窗口是「全屏透明 + 加载 /pet/ 网页」的浏览器形态——宠物只能在网页坐标系里活动，
 *   本质是一张铺满屏幕的透明网页。真正的桌面桌宠由 `runtime/electron-helper` 渲染：
 *   每只宠物一个局部小窗、窗口随宠物逐帧 setContentBounds 移动，才能「贴着桌面浮着」。
 *
 *   而 helper 是 `standalone.js` 自己拉起的（apply → launchHelper）。所以这层壳现在只负责：
 *   - 拉起服务（服务再去拉 helper）
 *   - 托盘菜单、全局快捷键
 *   - 优雅退出（退出时先停服务，服务会连带停掉 helper）
 */
async function startLocalMode() {
  const engineRoot = resolveEngineRoot();
  log('服务端目录：' + engineRoot);
  localService = new LocalPetService({
    engineRoot,
    log: (msg) => log(msg),
  });
  const { port } = await localService.start();
  log(`本地服务已就绪：127.0.0.1:${port}（桌宠窗口由服务拉起的 electron-helper 负责渲染）`);
  writeConfig({ localPort: port });

  // 只建托盘与快捷键；桌宠窗口交给 helper
  createTray();
  registerShortcuts();
}

/**
 * 解析「服务端目录」（含 lib/standalone.js、runtime/electron-helper、assets 与角色素材）。
 *
 * 三种运行形态：
 *   1. 打包后 exe：<exe目录>/resources/engine
 *      原因是服务端要常驻 spawn 子进程、还要供渲染端按路径读素材，
 *      放进 asar 会读不到（asar 只支持 Electron 自己的 API 读）。
 *   2. 开发态 electron . ：<仓库>/dsh-pet/shell → 上一级就是 dsh-pet/
 *   3. 保底：__dirname 的上一级
 */
function resolveEngineRoot() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'engine');
  }
  return path.resolve(__dirname, '..');
}

// 单实例：重复启动 = 唤起已有的壳，不叠第二个全屏窗
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  // 没拿到单实例锁：**别再静默退出**（用户双击没任何反应会完全懵）——弹原生框说明现状与处理办法。
  // 触发场景：另一个实例真在跑；或上次是异常关闭、锁未释放（Windows 上偶发），此时按框里指引处理即可。
  log('单实例锁被占用（已有实例在跑，或上次异常关闭未释放锁）');
  dialog.showErrorBox(
    'dsh-pet 桌宠已经在运行',
    '可能的情况与处理：\n\n' +
      '1) 宠物其实已经在你桌面上 —— 看看右下角托盘区（含隐藏图标 ^）的马头图标，' +
      '单击它即可显示/隐藏宠物。\n\n' +
      '2) 托盘没有图标 —— 说明上一次退出没退干净、锁还占着：' +
      '按 Ctrl+Shift+Esc 打开任务管理器，结束所有 dsh-pet 相关进程，再重新双击启动。\n\n' +
      `（排查记录见 ${path.join(DATA_PATHS.logs, 'app.log')}）`,
  );
  app.quit();
} else {
  app.on('second-instance', () => {
    // 第二次双击启动：给用户明确反馈——打开设置页（桌宠窗口由 helper 管理，本进程不再持有）
    openSettingsPage();
  });

  app
    .whenReady()
    .then(async () => {
      log('壳启动 v' + app.getVersion() + ' dataRoot=' + DATA_PATHS.root);
      // 开机自启：启动时同步注册表状态（用户可能在别处改过）
      if (!candidatePolicy) app.setLoginItemSettings({ openAtLogin: autoStart, path: process.execPath });
      await startLocalMode();
    })
    .catch((err) => {
      // 启动链任何异常：留日志 + 弹框 + 退出。**绝不允许"进程活着但没有窗口"**——
      // 0.2.x 踩过：createPetWindow 里字段名写错抛 TypeError，进程挂着占单实例锁，
      // 用户表现为双击无反应且之后再也起不来。
      const msg = redactLog(err instanceof Error ? err.stack || err.message : String(err));
      log('启动失败: ' + msg);
      dialog.showErrorBox(
        'dsh-pet 桌宠启动失败',
        msg + `\n\n（详情见 ${path.join(DATA_PATHS.logs, 'app.log')} 与 service.stderr.log）`,
      );
      app.quit();
    });
}

// 托盘常驻：关窗不退出（本壳只有托盘与退出路径）
app.on('window-all-closed', () => {});
app.on('will-quit', () => {
  log('退出');
  if (!candidatePolicy) globalShortcut.unregisterAll();
  if (tray) tray.destroy();
});
// 退出前停掉本地服务：先优雅 POST /shutdown，3s 内没退再强杀。
// 用 preventDefault 做异步收尾，避免「壳退了、服务还活着占着端口」。
// 同时挂一个 5s 强退兜底：quit 流程若被拖住（渲染进程卡住等），到点直接 exit，
// 防止"看着关了、进程还在"导致单实例锁不释放、下次双击静默失败（0.2.0 用户实际踩过）。
let serviceStopped = false;
let forceQuitTimer = null;
app.on('before-quit', (event) => {
  if (forceQuitTimer) return;
  forceQuitTimer = setTimeout(() => {
    log('quit 流程超时，强制退出');
    app.exit(0);
  }, 5000);
  if (serviceStopped || !localService) return;
  event.preventDefault();
  serviceStopped = true;
  localService
    .stop()
    .catch((err) => log('停止服务出错: ' + String(err)))
    .finally(() => {
      log('服务已停止');
      app.quit();
    });
});
