import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
const PET_URL = 'http://127.0.0.1:43123/pet/?token=fixture-only';
const CHANNEL = {
  snapshot: 'pet-shell:diagnostics-snapshot',
  clear: 'pet-shell:diagnostics-clear',
  open: 'pet-shell:open-diagnostics',
};
type Reply = {
  ok: boolean;
  reason?: string;
  snapshot?: { schema: string; scope: string; cache: Record<string, unknown>; runtime: Record<string, unknown> };
};

function fixture() {
  const { createDiagnosticsController } = require('../../shell/diagnostics-runtime.cjs') as {
    createDiagnosticsController(options: Record<string, unknown>): { open(): Promise<Reply> };
  };
  const handlers = new Map<string, (event: unknown) => Promise<Reply>>();
  const timers = new Map<number, () => void>();
  const delays: number[] = [];
  let timerId = 0;
  const clock = {
    setTimeout(callback: () => void, delay: number) {
      delays.push(delay);
      const id = ++timerId;
      timers.set(id, callback);
      return id;
    },
    clearTimeout(id: number) {
      timers.delete(id);
    },
  };
  const stats = {
    diagnosticsVersion: 1,
    available: true,
    entries: 2,
    bytes: 100,
    hits: 3,
    misses: 4,
    promoted: 2,
    skipped: 0,
    errors: 0,
    sessionStartedAt: 1000,
    sampledAt: 2000,
    limits: { maxBytes: 268435456, maxItemBytes: 33554432, maxEntries: 256 },
    reasons: { 'db-unavailable': 1, 'private-token': 99 },
    url: 'https://private.invalid/?token=private-token',
    profilePath: 'C:\\private-token',
    config: { persona: 'private-token' },
    rawError: 'private-token',
  };
  const calls: string[] = [];
  let evaluate = (script: string): Promise<unknown> => Promise.resolve(script.includes('clear') ? true : stats);
  class Contents extends EventEmitter {
    url: string;
    mainFrame: { url: string };
    destroyed = false;
    session = {};
    constructor(url = '') {
      super();
      this.url = url;
      this.mainFrame = { url };
    }
    getURL() {
      return this.url;
    }
    isDestroyed() {
      return this.destroyed;
    }
    isLoadingMainFrame() {
      return false;
    }
    executeJavaScript(script: string) {
      calls.push(script);
      return evaluate(script);
    }
  }
  class Window extends EventEmitter {
    webContents = new Contents();
    destroyed = false;
    visible = false;
    options: Record<string, unknown>;
    constructor(options: Record<string, unknown>) {
      super();
      this.options = options;
      windows.push(this);
    }
    isDestroyed() {
      return this.destroyed;
    }
    loadFile(file: string) {
      events.push('load');
      this.webContents.url = pathToFileURL(file).href;
      this.webContents.mainFrame.url = this.webContents.url;
      return Promise.resolve();
    }
    show() {
      this.visible = true;
    }
    focus() {}
    close() {
      this.emit('close');
      this.destroyed = true;
      this.webContents.destroyed = true;
      this.emit('closed');
    }
  }
  const windows: Window[] = [];
  const events: string[] = [];
  const protections: { window: Window; allowed: (url: string) => boolean }[] = [];
  const pet = { webContents: new Contents(PET_URL), isDestroyed: () => false };
  let currentPet: typeof pet | null = pet;
  let metricCalls = 0;
  let metrics: unknown = [
    { pid: 'private-token', cpu: { percentCPUUsage: 2 }, memory: { workingSetSize: 4 }, commandLine: 'private-token' },
    { cpu: { percentCPUUsage: 3 }, memory: { workingSetSize: 6 } },
  ];
  let confirm = () => Promise.resolve({ response: 1 });
  const confirmations: unknown[] = [];
  const baseDir = path.resolve('shell');
  const controller = createDiagnosticsController({
    baseDir,
    iconPath: path.join(baseDir, 'icon.png'),
    timers: clock,
    app: {
      getAppMetrics: () => {
        metricCalls++;
        return metrics;
      },
    },
    BrowserWindow: Window,
    dialog: {
      showMessageBox: (window: Window, options: unknown) => {
        confirmations.push({ window, options });
        return confirm();
      },
    },
    ipcMain: {
      handle: (channel: string, handler: (event: unknown) => Promise<Reply>) => handlers.set(channel, handler),
    },
    getPetWindow: () => currentPet,
    isPetDocument: (url: string) => url === PET_URL,
    protectWindow: (window: Window, allowed: (url: string) => boolean) => {
      events.push('protect');
      protections.push({ window, allowed });
    },
  });
  const owner = (window: { webContents: Contents }) => ({
    sender: window.webContents,
    senderFrame: window.webContents.mainFrame,
  });
  const call = (key: keyof typeof CHANNEL, event: unknown) => {
    const handler = handlers.get(CHANNEL[key]);
    assert.ok(handler);
    return handler(event);
  };
  return {
    controller,
    handlers,
    windows,
    pet,
    owner,
    call,
    stats,
    calls,
    events,
    protections,
    confirmations,
    delays,
    flushTimers: () => {
      for (const [id, callback] of [...timers]) {
        timers.delete(id);
        callback();
      }
    },
    setEvaluate: (fn: typeof evaluate) => {
      evaluate = fn;
    },
    setConfirm: (fn: typeof confirm) => {
      confirm = fn;
    },
    dropPet: () => {
      currentPet = null;
    },
    metricCalls: () => metricCalls,
    setMetrics: (value: unknown) => {
      metrics = value;
    },
  };
}

async function mainFixture(candidate: boolean) {
  const handlers = new Map<string, (event: unknown) => Promise<Reply>>();
  const windows: Window[] = [];
  let networkGuards = 0;
  const permissions: ((...args: unknown[]) => unknown)[] = [];
  const session = {
    webRequest: {
      onBeforeRequest() {
        networkGuards++;
      },
    },
    setPermissionRequestHandler(handler: (...args: unknown[]) => unknown) {
      permissions.push(handler);
    },
    setPermissionCheckHandler() {},
  };
  class Contents extends EventEmitter {
    url = '';
    mainFrame = { url: '' };
    session = session;
    windowOpen: ((details: { url: string }) => { action: string }) | null = null;
    getURL() {
      return this.url;
    }
    isDestroyed() {
      return false;
    }
    isLoadingMainFrame() {
      return false;
    }
    setWindowOpenHandler(handler: (details: { url: string }) => { action: string }) {
      this.windowOpen = handler;
    }
    send() {}
    reloadIgnoringCache() {}
    executeJavaScript() {
      return Promise.resolve({ diagnosticsVersion: 1, available: true, entries: 1, bytes: 10 });
    }
  }
  class Window extends EventEmitter {
    webContents = new Contents();
    destroyed = false;
    options: Record<string, unknown>;
    constructor(options: Record<string, unknown>) {
      super();
      this.options = options;
      windows.push(this);
    }
    loadURL(url: string) {
      this.webContents.url = url;
      this.webContents.mainFrame.url = url;
      return Promise.resolve();
    }
    loadFile(file: string) {
      return this.loadURL(pathToFileURL(file).href);
    }
    isDestroyed() {
      return this.destroyed;
    }
    isVisible() {
      return true;
    }
    setAlwaysOnTop() {}
    setIgnoreMouseEvents() {}
    showInactive() {}
    show() {}
    focus() {}
    getBounds() {
      return { x: 0, y: 0, width: 1000, height: 700 };
    }
    close() {
      this.emit('close');
      this.destroyed = true;
      this.emit('closed');
    }
  }
  let tray: { label?: string; click?: () => unknown }[] = [];
  class Tray {
    on() {}
    setToolTip() {}
    setContextMenu(items: typeof tray) {
      tray = items;
    }
    destroy() {}
  }
  const electron = {
    app: {
      isPackaged: true,
      setPath() {},
      getPath: () => path.resolve('.tools/test-profile'),
      getVersion: () => 'test',
      requestSingleInstanceLock: () => true,
      whenReady: () => Promise.resolve(),
      setLoginItemSettings() {},
      on() {},
      quit() {},
      getAppMetrics: () => [{ cpu: { percentCPUUsage: 1 }, memory: { workingSetSize: 5 } }],
    },
    BrowserWindow: Window,
    Tray,
    Menu: { buildFromTemplate: (items: typeof tray) => items },
    ipcMain: {
      on() {},
      handle: (name: string, handler: (event: unknown) => Promise<Reply>) => handlers.set(name, handler),
    },
    dialog: { showErrorBox() {}, showMessageBox: () => Promise.resolve({ response: 0 }) },
    globalShortcut: { register: () => true, unregisterAll() {} },
    screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 700 } }),
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    },
    shell: { openExternal: () => Promise.resolve() },
  };
  runInNewContext(readFileSync(new URL('../../shell/main.js', import.meta.url), 'utf8'), {
    require: (name: string) => {
      if (name === 'electron') return electron;
      if (name === 'fs')
        return {
          mkdirSync() {},
          readFileSync: () => JSON.stringify({ url: PET_URL }),
          appendFileSync() {},
          writeFileSync() {},
        };
      if (name === 'path') return path;
      if (name === 'node:url') return { pathToFileURL };
      if (name === './package.json')
        return candidate ? { ...require('../../shell/candidate-runtime.cjs').CANDIDATE_IDENTITY } : {};
      if (name === './candidate-runtime.cjs') return require('../../shell/candidate-runtime.cjs');
      if (name === './diagnostics-runtime.cjs') return require('../../shell/diagnostics-runtime.cjs');
      throw new Error('unexpected module: ' + name);
    },
    process: { env: {}, execPath: path.resolve('.tools/test-exe/candidate.exe') },
    __dirname: path.resolve('shell'),
    URL,
    console,
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
  });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  return {
    handlers,
    windows,
    permissions,
    networkGuards: () => networkGuards,
    tray: () => tray,
    owner: (win: Window) => ({ sender: win.webContents, senderFrame: win.webContents.mainFrame }),
  };
}

test('an existing native diagnostic window focus failure returns a fixed failure instead of a raw IPC error', async () => {
  const f = fixture();
  await f.controller.open();
  f.windows[0].show = () => {
    throw new Error('private-token');
  };
  assert.deepEqual(await f.call('open', f.owner(f.pet)), { ok: false, reason: 'unavailable' });
});

test('unknown or malformed cache and native metrics stay numeric-null, never forward source strings or unsupported reasons', async () => {
  const f = fixture();
  await f.controller.open();
  f.setMetrics(undefined);
  f.setEvaluate(() =>
    Promise.resolve({
      ...f.stats,
      available: false,
      hits: 'private-token',
      bytes: Infinity,
      reasons: { 'db-unavailable': -1, 'quota-or-write': 2, 'private-token': 99 },
      limits: { maxBytes: 'private-token', maxItemBytes: NaN },
    }),
  );
  const reply = await f.call('snapshot', f.owner(f.windows[0]));
  assert.equal(reply.ok, true);
  assert.equal(reply.snapshot?.cache.bytes, null);
  assert.equal(reply.snapshot?.cache.entries, null);
  assert.equal(reply.snapshot?.cache.hits, null);
  assert.deepEqual(reply.snapshot?.runtime, { cpuPercent: null, workingSetBytes: null });
  assert.deepEqual(reply.snapshot?.cache.reasons, { 'quota-or-write': 2 });
  assert.equal(JSON.stringify(reply).includes('private-token'), false);
});

test('destroyed targets and navigation during confirmation never yield a successful snapshot or clear', async () => {
  const f = fixture();
  await f.controller.open();
  let release!: (value: unknown) => void;
  f.setEvaluate(
    () =>
      new Promise((done) => {
        release = done;
      }),
  );
  const pending = f.call('snapshot', f.owner(f.windows[0]));
  f.pet.webContents.destroyed = true;
  f.pet.webContents.emit('destroyed');
  release(f.stats);
  assert.deepEqual(await pending, { ok: false, reason: 'unavailable' });
  const other = fixture();
  await other.controller.open();
  let answer!: (value: { response: number }) => void;
  other.setConfirm(
    () =>
      new Promise((done) => {
        answer = done;
      }),
  );
  const clearing = other.call('clear', other.owner(other.windows[0]));
  other.pet.webContents.emit('did-start-navigation', {}, PET_URL, false, true);
  answer({ response: 1 });
  assert.deepEqual(await clearing, { ok: false, reason: 'unavailable' });
  assert.equal(other.calls.length, 0);
});

test('normal and candidate packaging include every native diagnostic resource exactly once', () => {
  const expected = [
    'main.js',
    'preload.js',
    'setup.html',
    'setup.js',
    'icon.png',
    'candidate-runtime.cjs',
    'diagnostics-runtime.cjs',
    'diagnostics.html',
    'diagnostics-preload.js',
    'diagnostics-window.js',
  ].sort();
  const pkg = require('../../shell/package.json') as { build: { files: string[] } };
  assert.deepEqual([...pkg.build.files].sort(), expected);
  const { createCandidateBuildContract } = require('../../shell/build-candidate.cjs') as {
    createCandidateBuildContract(output: string): { files: string[] };
  };
  const contract = createCandidateBuildContract(path.resolve('.tools/diagnostic-build-contract'));
  assert.deepEqual([...contract.files].sort(), expected);
  assert.equal(new Set(contract.files).size, contract.files.length);
});

test(
  'local diagnostic view renders desktop scope, exports only the safe snapshot, and never calls a raw-log API',
  { timeout: 5000 },
  async () => {
    const f = fixture();
    await f.controller.open();
    const blobs: Blob[] = [];
    const downloads: { name: string; href: string }[] = [];
    class Element extends EventTarget {
      text = '';
      children: Element[] = [];
      disabled = false;
      href = '';
      download = '';
      hidden = false;
      set textContent(value: string) {
        this.text = value;
        this.children = [];
        this.dispatchEvent(new Event('changed'));
      }
      get textContent(): string {
        return this.text + this.children.map((element) => element.textContent).join('');
      }
      append(...items: Element[]) {
        this.children.push(...items);
      }
      replaceChildren(...items: Element[]) {
        this.children = [...items];
        this.text = '';
      }
      remove() {}
      click() {
        if (this.disabled) return;
        if (this.download) downloads.push({ name: this.download, href: this.href });
        this.dispatchEvent(new Event('click'));
      }
      until(predicate: (text: string) => boolean): Promise<void> {
        if (predicate(this.textContent)) return Promise.resolve();
        return new Promise((done) => {
          const listener = () => {
            if (predicate(this.textContent)) {
              this.removeEventListener('changed', listener);
              done();
            }
          };
          this.addEventListener('changed', listener);
        });
      }
    }
    const elements = new Map(
      ['summary', 'snapshot', 'status', 'scope-note', 'refresh', 'clear', 'export'].map((name) => [
        name,
        new Element(),
      ]),
    );
    const body = new Element();
    const window = {
      petDiagnostics: {
        getSnapshot: () => f.call('snapshot', f.owner(f.windows[0])),
        clearCache: () => f.call('clear', f.owner(f.windows[0])),
      },
      addEventListener() {},
    };
    runInNewContext(readFileSync(new URL('../../shell/diagnostics-window.js', import.meta.url), 'utf8'), {
      window,
      document: { getElementById: (name: string) => elements.get(name), createElement: () => new Element(), body },
      Blob,
      URL: {
        createObjectURL: (blob: Blob) => {
          blobs.push(blob);
          return 'blob:fixture';
        },
        revokeObjectURL() {},
      },
      setTimeout: (callback: () => void) => {
        callback();
        return 1;
      },
    });
    await elements.get('status')!.until((text) => text.includes('已刷新'));
    await Promise.resolve(); // A real user click runs after the current action's microtask checkpoint.
    assert.equal(elements.get('export')!.disabled, false);
    assert.ok(elements.get('scope-note')!.textContent.includes('不是浏览器设置页'));
    assert.equal(JSON.parse(elements.get('snapshot')!.textContent).scope, 'desktop');
    elements.get('export')!.click();
    await elements.get('status')!.until((text) => text.includes('已导出'));
    await Promise.resolve();
    assert.equal(downloads[0].name, 'dsh-pet-desktop-diagnostics.json');
    assert.equal(blobs.length, 1);
    assert.equal((await blobs[0].text()).includes('private-token'), false);
    assert.equal(JSON.parse(await blobs[0].text()).schema, 'dsh-pet-diagnostics/v1');
    f.setEvaluate(() => Promise.resolve(false));
    elements.get('clear')!.click();
    await elements.get('status')!.until((text) => text.includes('未确认成功'));
  },
);

test('real normal and candidate main expose a trusted singleton diagnostic entry and protect its local window', async () => {
  for (const candidate of [false, true]) {
    const f = await mainFixture(candidate);
    assert.equal(f.windows.length, 1);
    const open = f.handlers.get(CHANNEL.open);
    assert.ok(open);
    const pet = f.windows[0];
    assert.deepEqual(await open({ sender: pet.webContents, senderFrame: { url: PET_URL } }), {
      ok: false,
      reason: 'forbidden',
    });
    assert.equal((await open(f.owner(pet))).ok, true);
    assert.equal((await open(f.owner(pet))).ok, true);
    assert.equal(f.windows.length, 2);
    assert.ok(f.tray().some((item) => item.label === '当前桌宠缓存与诊断'));
    const diag = f.windows[1];
    const preferences = diag.options.webPreferences as Record<string, unknown>;
    assert.equal(preferences.nodeIntegration, false);
    assert.equal(preferences.contextIsolation, true);
    assert.equal(preferences.sandbox, true);
    let prevented = false;
    diag.webContents.emit(
      'will-navigate',
      {
        preventDefault: () => {
          prevented = true;
        },
      },
      'https://remote.invalid/',
    );
    assert.equal(prevented, true);
    assert.equal(diag.webContents.windowOpen!({ url: 'https://remote.invalid/' }).action, 'deny');
    let permission: unknown = true;
    f.permissions[f.permissions.length - 1](diag.webContents, 'notifications', (allowed: unknown) => {
      permission = allowed;
    });
    assert.equal(permission, false);
    assert.equal(f.networkGuards(), candidate ? 1 : 0);
    const snapshot = f.handlers.get(CHANNEL.snapshot)!;
    assert.deepEqual(await snapshot(f.owner(pet)), { ok: false, reason: 'forbidden' });
    assert.equal((await snapshot(f.owner(diag))).snapshot?.scope, 'desktop');
  }
});

test('diagnostic preload exposes only two fixed IPC methods, while pet preload only adds a no-argument opener', () => {
  const invoke: unknown[][] = [];
  const api: Record<string, Record<string, (...args: unknown[]) => unknown>> = {};
  const electron = {
    contextBridge: {
      exposeInMainWorld: (name: string, value: Record<string, (...args: unknown[]) => unknown>) => {
        api[name] = value;
      },
    },
    ipcRenderer: {
      invoke: (...args: unknown[]) => {
        invoke.push(args);
        return Promise.resolve();
      },
      on() {},
      send() {},
    },
  };
  const context = {
    require: (name: string) => {
      assert.equal(name, 'electron');
      return electron;
    },
  };
  runInNewContext(readFileSync(new URL('../../shell/diagnostics-preload.js', import.meta.url), 'utf8'), context);
  assert.deepEqual(Object.keys(api.petDiagnostics).sort(), ['clearCache', 'getSnapshot']);
  api.petDiagnostics.getSnapshot('ignored-code');
  api.petDiagnostics.clearCache('ignored-path');
  runInNewContext(readFileSync(new URL('../../shell/preload.js', import.meta.url), 'utf8'), { ...context });
  assert.equal(typeof api.petShell.openDiagnostics, 'function');
  api.petShell.openDiagnostics('ignored-url', 'ignored-code');
  assert.deepEqual(invoke, [[CHANNEL.snapshot], [CHANNEL.clear], [CHANNEL.open]]);
});

test('clear requires the actual diagnostic owner and native confirmation, and executes only the L2 constant', async () => {
  const f = fixture();
  await f.controller.open();
  const diag = f.windows[0];
  assert.deepEqual(await f.call('clear', f.owner(f.pet)), { ok: false, reason: 'forbidden' });
  assert.equal(f.confirmations.length, 0);
  assert.deepEqual(await f.call('clear', f.owner(diag)), { ok: true });
  assert.deepEqual(f.calls, ['globalThis.PetMediaCache?.clear?.() ?? false']);
  const options = (f.confirmations[0] as { options: { defaultId: number; cancelId: number } }).options;
  assert.equal(options.defaultId, 0);
  assert.equal(options.cancelId, 0);
  f.setConfirm(() => Promise.resolve({ response: 0 }));
  assert.deepEqual(await f.call('clear', f.owner(diag)), { ok: false, reason: 'cancelled' });
  assert.equal(f.calls.length, 1);
});

test('clear never reports truthy nonboolean, rejection or an unavailable target as success', async () => {
  const f = fixture();
  await f.controller.open();
  const event = f.owner(f.windows[0]);
  for (const result of [false, 'true', undefined]) {
    f.setEvaluate(() => Promise.resolve(result));
    assert.deepEqual(await f.call('clear', event), { ok: false, reason: 'clear-failed' });
  }
  f.setEvaluate(() => Promise.reject(new Error('private-token')));
  assert.deepEqual(await f.call('clear', event), { ok: false, reason: 'unavailable' });
  f.dropPet();
  const count = f.calls.length;
  assert.deepEqual(await f.call('clear', event), { ok: false, reason: 'unavailable' });
  assert.equal(f.calls.length, count);
});

test('closing the diagnostic during native confirmation revokes a pending clear before renderer execution', async () => {
  const f = fixture();
  await f.controller.open();
  let answer!: (value: { response: number }) => void;
  f.setConfirm(
    () =>
      new Promise((done) => {
        answer = done;
      }),
  );
  const pending = f.call('clear', f.owner(f.windows[0]));
  f.windows[0].close();
  answer({ response: 1 });
  assert.deepEqual(await pending, { ok: false, reason: 'forbidden' });
  assert.equal(f.calls.length, 0);
});

test('diagnostic IPC rejects remote, child, wrong-URL, stale and closed owners without renderer execution', async () => {
  const f = fixture();
  await f.controller.open();
  const diag = f.windows[0];
  const owner = f.owner(diag);
  for (const event of [
    f.owner(f.pet),
    { ...owner, sender: f.pet.webContents },
    { ...owner, senderFrame: { url: owner.senderFrame.url } },
  ]) {
    assert.deepEqual(await f.call('snapshot', event), { ok: false, reason: 'forbidden' });
  }
  const initialURL = diag.webContents.url;
  diag.webContents.mainFrame.url = initialURL + '?wrong=1';
  assert.deepEqual(await f.call('snapshot', owner), { ok: false, reason: 'forbidden' });
  diag.webContents.mainFrame.url = initialURL;
  diag.webContents.url = 'file:///unrelated.html';
  assert.deepEqual(await f.call('snapshot', owner), { ok: false, reason: 'forbidden' });
  diag.webContents.url = initialURL;
  diag.webContents.mainFrame = { url: initialURL };
  assert.deepEqual(await f.call('snapshot', owner), { ok: false, reason: 'forbidden' });
  const latest = f.owner(diag);
  diag.close();
  assert.deepEqual(await f.call('snapshot', latest), { ok: false, reason: 'forbidden' });
  await f.controller.open();
  assert.deepEqual(await f.call('snapshot', latest), { ok: false, reason: 'forbidden' });
  assert.equal(f.calls.length, 0);
  assert.equal(f.metricCalls(), 0);
  assert.deepEqual(await f.call('open', f.owner(f.windows[1])), { ok: false, reason: 'forbidden' });
});

test('renderer navigation invalidates a pending snapshot even when the frame and URL are reused', async () => {
  const f = fixture();
  await f.controller.open();
  let release!: (value: unknown) => void;
  f.setEvaluate(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const pending = f.call('snapshot', f.owner(f.windows[0]));
  f.pet.webContents.emit('did-start-navigation', {}, PET_URL, false, true);
  release(f.stats);
  assert.deepEqual(await pending, { ok: false, reason: 'unavailable' });
});

test('renderer calls have a six-second deadline and keep a single-flight slot until the abandoned call settles', async () => {
  const f = fixture();
  await f.controller.open();
  let release!: (value: unknown) => void;
  f.setEvaluate(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  const pending = f.call('snapshot', f.owner(f.windows[0]));
  try {
    assert.deepEqual(f.delays, [6000]);
    f.flushTimers();
    assert.deepEqual(await pending, { ok: false, reason: 'timeout' });
    assert.deepEqual(await f.call('snapshot', f.owner(f.windows[0])), { ok: false, reason: 'unavailable' });
    assert.equal(f.calls.length, 1);
  } finally {
    release(f.stats);
  }
});

test('current desktop diagnostic IPC returns only a sanitized renderer snapshot and own aggregate metrics', async () => {
  const f = fixture();
  assert.equal((await f.controller.open()).ok, true);
  const diag = f.windows[0];
  assert.deepEqual(f.events, ['protect', 'load']);
  const result = await f.call('snapshot', f.owner(diag));
  assert.equal(result.ok, true);
  assert.equal(result.snapshot?.schema, 'dsh-pet-diagnostics/v1');
  assert.equal(result.snapshot?.scope, 'desktop');
  assert.equal(result.snapshot?.cache.hits, 3);
  assert.deepEqual(result.snapshot?.runtime, { cpuPercent: 5, workingSetBytes: 10240 });
  assert.equal(JSON.stringify(result).includes('private-token'), false);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0], 'globalThis.PetMediaCache?.stats?.() ?? null');
});
