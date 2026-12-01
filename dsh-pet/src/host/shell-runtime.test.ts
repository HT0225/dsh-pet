import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';

const read = (file: string) => readFileSync(new URL('../../' + file, import.meta.url), 'utf8');

async function shellFixture(conflict = '', loading = false) {
  const messages = new Map<string, (...args: unknown[]) => void>();
  const callbacks = new Map<string, () => void>();
  const attempted: string[] = [];
  const webEvents = new Map<string, () => void>();
  const appEvents = new Map<string, () => void>();
  const logs: string[] = [];
  let trayItems: { label?: string; enabled?: boolean }[] = [];
  let unregistered = false;
  let sleeps = 0;
  let wakes = 0;
  const pet = {
    sleeping: false,
    sleep() {
      this.sleeping = true;
      sleeps++;
    },
    wake() {
      this.sleeping = false;
      wakes++;
    },
  };
  const handlers = new Map<string, (event: object) => void>();
  const window: Record<string, unknown> = {
    addEventListener: (name: string, fn: (event: object) => void) => handlers.set(name, fn),
    dispatchEvent: (event: { type: string }) => handlers.get(event.type)?.(event),
  };
  class KeyboardEvent {
    type: string;
    key: string;
    constructor(type: string, options: { key: string }) {
      this.type = type;
      this.key = options.key;
    }
    preventDefault() {}
  }
  runInNewContext(read('shell/preload.js'), {
    window,
    KeyboardEvent,
    require: () => ({
      contextBridge: {
        exposeInMainWorld: (name: string, api: unknown) => {
          window[name] = api;
        },
      },
      ipcRenderer: { on: (channel: string, fn: (...args: unknown[]) => void) => messages.set(channel, fn) },
    }),
  });
  runInNewContext(read('runtime/electron-helper/renderer.js').replace(/\ninjectAssets\(\);\nvoid boot\(\);\s*$/, ''), {
    window,
    sprites: [pet],
  });
  const wc = {
    mainFrame: { url: 'https://example.invalid/pet/' },
    getURL: () => 'https://example.invalid/pet/',
    setWindowOpenHandler() {},
    on: (event: string, fn: () => void) => webEvents.set(event, fn),
    isLoadingMainFrame: () => loading,
    send: (channel: string, ...args: unknown[]) => messages.get(channel)?.({}, ...args),
    sendInputEvent() {
      throw new Error('unfocused window must not depend on synthetic keyboard events');
    },
    reload() {},
    reloadIgnoringCache() {},
  };
  class BrowserWindow {
    webContents = wc;
    setAlwaysOnTop() {}
    setIgnoreMouseEvents() {}
    on() {}
    loadURL() {
      return Promise.resolve();
    }
    isDestroyed() {
      return false;
    }
    isVisible() {
      return true;
    }
  }
  class Tray {
    on() {}
    setToolTip() {}
    destroy() {}
    setContextMenu(menu: typeof trayItems) {
      trayItems = menu;
    }
  }
  const electron = {
    app: {
      isPackaged: false,
      getPath: () => 'isolated-test',
      getVersion: () => 'test',
      requestSingleInstanceLock: () => true,
      whenReady: () => Promise.resolve(),
      setLoginItemSettings() {},
      on: (name: string, fn: () => void) => appEvents.set(name, fn),
      quit() {},
    },
    BrowserWindow,
    Tray,
    dialog: {
      showErrorBox: (title: string, text: string) => {
        throw new Error(title + text);
      },
    },
    ipcMain: { on() {}, handle() {} },
    Menu: { buildFromTemplate: (items: typeof trayItems) => items },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }) },
    shell: {},
    globalShortcut: {
      register: (key: string, cb: () => void) => {
        attempted.push(key);
        if (key === conflict) return false;
        callbacks.set(key, cb);
        return true;
      },
      unregisterAll: () => {
        unregistered = true;
      },
    },
  };
  const fs = {
    readFileSync: () => JSON.stringify({ url: 'https://example.invalid/pet/' }),
    appendFileSync: (_path: string, content: string) => logs.push(content),
  };
  const { default: path } = await import('node:path');
  const url = await import('node:url');
  runInNewContext(read('shell/main.js'), {
    require: (name: string) =>
      ({
        electron,
        fs,
        path,
        'node:url': url,
        './package.json': {},
        './diagnostics-runtime.cjs': createRequire(import.meta.url)('../../shell/diagnostics-runtime.cjs'),
      })[name as 'electron' | 'fs' | 'path' | 'node:url' | './package.json' | './diagnostics-runtime.cjs'],
    process: { env: {}, execPath: 'isolated-test.exe' },
    __dirname: 'isolated-test',
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    URL,
    console,
  });
  await Promise.resolve();
  return {
    callbacks,
    attempted,
    logs,
    items: () => trayItems,
    state: () => ({ sleeps, wakes, unregistered }),
    appEvents,
    loaded() {
      loading = false;
      webEvents.get('did-finish-load')?.();
    },
  };
}

test('快捷键注册冲突有日志和托盘提示，不阻断其他注册', async () => {
  const f = await shellFixture('CommandOrControl+Alt+S');
  assert.equal(f.attempted.length, 4);
  assert.equal(f.callbacks.size, 3);
  assert.equal(f.callbacks.has('CommandOrControl+Alt+S'), false);
  for (const key of ['H', 'R', 'Q']) assert.ok(f.callbacks.has('CommandOrControl+Alt+' + key));
  assert.ok(f.logs.some((line) => line.includes('快捷键注册失败') && line.includes('Alt+S')));
  assert.ok(f.items().some((item) => item.enabled === false && item.label?.includes('Alt+S')));
});

test('页面加载期间禁用托盘睡醒并记录未执行原因，加载完成后可用', async () => {
  const f = await shellFixture('', true);
  assert.ok(f.items().some((item) => item.label?.includes('全部睡觉') && item.enabled === false));
  f.callbacks.get('CommandOrControl+Alt+S')?.();
  assert.equal(f.state().sleeps, 0);
  assert.ok(f.logs.some((line) => line.includes('页面加载中')));
  f.loaded();
  assert.ok(f.items().some((item) => item.label?.includes('全部睡觉') && item.enabled === true));
  f.callbacks.get('CommandOrControl+Alt+S')?.();
  assert.equal(f.state().sleeps, 1);
});

test('全局 S 经实际 preload 到页面切换睡醒，不要求窗口焦点', async () => {
  const f = await shellFixture();
  f.callbacks.get('CommandOrControl+Alt+S')?.();
  assert.equal(f.state().sleeps, 1);
  f.callbacks.get('CommandOrControl+Alt+S')?.();
  assert.equal(f.state().wakes, 1);
  assert.equal(f.callbacks.size, 4);
  f.appEvents.get('will-quit')?.();
  assert.equal(f.state().unregistered, true);
});
