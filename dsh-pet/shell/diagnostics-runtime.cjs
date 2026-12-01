'use strict';

const path = require('node:path');
const { pathToFileURL } = require('node:url');

const STATS_SCRIPT = 'globalThis.PetMediaCache?.stats?.() ?? null';
const CLEAR_SCRIPT = 'globalThis.PetMediaCache?.clear?.() ?? false';
const REASONS = Object.freeze([
  'metadata-missing-or-invalid',
  'unsupported-origin',
  'item-too-large',
  'queue-full',
  'db-unavailable',
  'generation-changed',
  'copy-timeout-or-abort',
  'cache-only-unavailable',
  'response-status',
  'content-type',
  'content-length',
  'blob-validation',
  'quota-or-write',
  'object-url',
  'blob-decode-fallback',
  'versioned-http-fallback',
]);
const numeric = (value) =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e15 ? value : null;
const failure = (reason = 'unavailable') => ({ ok: false, reason });

function runtimeMetrics(app) {
  try {
    const metrics = app.getAppMetrics?.();
    if (!Array.isArray(metrics) || !metrics.length || metrics.length > 512) throw new Error('unavailable');
    let cpu = 0;
    let memory = 0;
    let cpuKnown = true;
    let memoryKnown = true;
    for (const item of metrics) {
      const used = numeric(item?.cpu?.percentCPUUsage);
      const working = numeric(item?.memory?.workingSetSize);
      if (used === null) cpuKnown = false;
      else cpu += used;
      if (working === null) memoryKnown = false;
      else memory += working * 1024;
    }
    return { cpuPercent: cpuKnown ? numeric(cpu) : null, workingSetBytes: memoryKnown ? numeric(memory) : null };
  } catch {
    return { cpuPercent: null, workingSetBytes: null };
  }
}

function safeSnapshot(raw, app) {
  const supported = raw?.diagnosticsVersion === 1;
  const available = raw?.available === true;
  const reasons = {};
  if (supported)
    for (const code of REASONS) {
      const count = numeric(raw.reasons?.[code]);
      if (count !== null) reasons[code] = count;
    }
  const cache = {
    diagnosticsVersion: supported ? 1 : null,
    available,
    storageScope: 'current-profile-origin',
    countersScope: 'current-page-session',
    entries: available ? numeric(raw?.entries) : null,
    bytes: available ? numeric(raw?.bytes) : null,
    sessionStartedAt: numeric(raw?.sessionStartedAt),
    sampledAt: numeric(raw?.sampledAt),
    limits: {
      maxBytes: numeric(raw?.limits?.maxBytes),
      maxItemBytes: numeric(raw?.limits?.maxItemBytes),
      maxEntries: numeric(raw?.limits?.maxEntries),
    },
    reasons,
  };
  for (const key of ['hits', 'misses', 'promoted', 'skipped', 'errors']) cache[key] = numeric(raw?.[key]);
  return {
    schema: 'dsh-pet-diagnostics/v1',
    capturedAt: new Date().toISOString(),
    scope: 'desktop',
    cache,
    runtime: runtimeMetrics(app),
  };
}

function createDiagnosticsController({
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  baseDir,
  iconPath,
  getPetWindow,
  isPetDocument,
  protectWindow,
  timers = { setTimeout, clearTimeout },
}) {
  const file = path.join(baseDir, 'diagnostics.html');
  const documentURL = pathToFileURL(file).href;
  let diagnosticWindow = null;
  let opening = null;
  let confirmationWindow = null;
  const states = new WeakMap();
  function observe(contents) {
    let state = states.get(contents);
    if (!state) {
      state = { version: 0, dead: false, active: false };
      states.set(contents, state);
      contents.on('did-start-navigation', (_event, _url, _inPlace, mainFrame) => {
        if (mainFrame !== false) state.version++;
      });
      contents.on('did-navigate-in-page', (_event, _url, mainFrame) => {
        if (mainFrame !== false) state.version++;
      });
      contents.on('destroyed', () => {
        state.dead = true;
        state.version++;
      });
    }
    return state;
  }
  const owns = (event, win, allowed) => {
    try {
      const contents = win?.webContents;
      return (
        !!win &&
        !win.isDestroyed() &&
        !contents.isDestroyed?.() &&
        event?.sender === contents &&
        event.senderFrame === contents.mainFrame &&
        allowed(event.senderFrame.url) &&
        allowed(contents.getURL())
      );
    } catch {
      return false;
    }
  };
  const ownsDiagnostic = (event) => owns(event, diagnosticWindow, (url) => url === documentURL);
  function target() {
    try {
      const win = getPetWindow();
      const contents = win?.webContents;
      if (
        !win ||
        win.isDestroyed() ||
        !contents ||
        contents.isDestroyed?.() ||
        contents.isLoadingMainFrame?.() ||
        !isPetDocument(contents.getURL()) ||
        !isPetDocument(contents.mainFrame?.url) ||
        typeof contents.executeJavaScript !== 'function'
      )
        return null;
      const state = observe(contents);
      if (state.dead) return null;
      return { win, contents, frame: contents.mainFrame, url: contents.getURL(), state, version: state.version };
    } catch {
      return null;
    }
  }
  function current(item) {
    const now = target();
    return (
      now &&
      now.win === item.win &&
      now.contents === item.contents &&
      now.frame === item.frame &&
      now.url === item.url &&
      now.version === item.version
    );
  }
  async function execute(item, script) {
    if (!current(item) || item.state.active) return failure();
    item.state.active = true;
    let evaluation;
    try {
      evaluation = Promise.resolve(item.contents.executeJavaScript(script, false));
    } catch {
      item.state.active = false;
      return failure();
    }
    const settled = evaluation
      .then(
        (value) => ({ ok: true, value }),
        () => failure(),
      )
      .finally(() => {
        item.state.active = false;
      });
    let timer;
    const timeout = new Promise((done) => {
      timer = timers.setTimeout(() => done(failure('timeout')), 6000);
    });
    const result = await Promise.race([settled, timeout]);
    timers.clearTimeout(timer);
    return current(item) ? result : failure();
  }
  function open() {
    if (opening) return opening;
    try {
      if (diagnosticWindow && !diagnosticWindow.isDestroyed()) {
        diagnosticWindow.show();
        diagnosticWindow.focus();
        return Promise.resolve({ ok: true });
      }
    } catch {
      return Promise.resolve(failure());
    }
    opening = Promise.resolve()
      .then(async () => {
        const win = new BrowserWindow({
          width: 760,
          height: 700,
          minWidth: 480,
          minHeight: 400,
          title: '当前桌宠缓存与诊断',
          icon: iconPath,
          show: false,
          autoHideMenuBar: true,
          webPreferences: {
            preload: path.join(baseDir, 'diagnostics-preload.js'),
            contextIsolation: true,
            nodeIntegration: false,
            sandbox: true,
          },
        });
        diagnosticWindow = win;
        const revoke = () => {
          if (diagnosticWindow === win) diagnosticWindow = null;
          if (confirmationWindow === win) confirmationWindow = null;
        };
        win.on('close', revoke);
        win.on('closed', revoke);
        protectWindow(win, (url) => url === documentURL);
        await win.loadFile(file);
        if (diagnosticWindow !== win || win.isDestroyed() || win.webContents.getURL() !== documentURL) return failure();
        win.show();
        win.focus();
        return { ok: true };
      })
      .catch(() => {
        const failed = diagnosticWindow;
        diagnosticWindow = null;
        try {
          failed?.close();
        } catch {
          /* No raw error crosses the IPC boundary. */
        }
        return failure();
      })
      .finally(() => {
        opening = null;
      });
    return opening;
  }
  ipcMain.handle('pet-shell:open-diagnostics', (event) => {
    if (!owns(event, getPetWindow(), isPetDocument)) return failure('forbidden');
    return open();
  });
  ipcMain.handle('pet-shell:diagnostics-snapshot', async (event) => {
    if (!ownsDiagnostic(event)) return failure('forbidden');
    const item = target();
    if (!item) return failure();
    try {
      const outcome = await execute(item, STATS_SCRIPT);
      if (!ownsDiagnostic(event)) return failure('forbidden');
      if (!outcome.ok) return outcome;
      const raw = outcome.value;
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return failure();
      return { ok: true, snapshot: safeSnapshot(raw, app) };
    } catch {
      return failure();
    }
  });
  ipcMain.handle('pet-shell:diagnostics-clear', async (event) => {
    if (!ownsDiagnostic(event)) return failure('forbidden');
    const owner = diagnosticWindow;
    const item = target();
    if (!item || item.state.active || confirmationWindow === owner) return failure();
    confirmationWindow = owner;
    try {
      const answer = await dialog.showMessageBox(owner, {
        type: 'warning',
        buttons: ['取消', '仅清理当前桌宠媒体L2'],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        message: '清理当前桌宠壳资料目录及站点的媒体L2？',
        detail: '仅清当前桌宠页面使用的可选Blob L2；不删除素材源文件、配置、其它站点存储或系统HTTP/安装下载缓存。',
      });
      if (!ownsDiagnostic(event)) return failure('forbidden');
      if (!current(item)) return failure();
      if (answer?.response !== 1) return failure('cancelled');
      const outcome = await execute(item, CLEAR_SCRIPT);
      if (!ownsDiagnostic(event)) return failure('forbidden');
      if (!outcome.ok) return outcome;
      return outcome.value === true ? { ok: true } : failure('clear-failed');
    } catch {
      return failure();
    } finally {
      if (confirmationWindow === owner) confirmationWindow = null;
    }
  });
  return { open };
}

module.exports = { createDiagnosticsController };
