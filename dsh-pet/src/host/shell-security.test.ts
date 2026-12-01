import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { runInNewContext } from 'node:vm';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

type Listener = (...args: unknown[]) => unknown;

async function fixture(url = 'https://example.invalid/pet/?token=fake-token', envUrl = '') {
  const logs: string[] = [];
  const consoleLines: string[] = [];
  const writes: string[] = [];
  const opened: string[] = [];
  const notices: string[] = [];
  const handlers = new Map<string, Listener>();
  const events = new Map<string, Listener>();
  const windows: BrowserWindow[] = [];
  const timers: (() => void)[] = [];
  let menu: { label?: string; click?: () => void }[] = [];
  class Contents {
    url = '';
    mainFrame = { url: '' };
    events = new Map<string, Listener>();
    openHandler: ((details: { url: string }) => { action: string }) | null = null;
    permissionRequest: Listener | null = null;
    permissionCheck: Listener | null = null;
    session = {
      setPermissionRequestHandler: (fn: Listener) => {
        this.permissionRequest = fn;
      },
      setPermissionCheckHandler: (fn: Listener) => {
        this.permissionCheck = fn;
      },
    };
    setWindowOpenHandler(fn: (details: { url: string }) => { action: string }) {
      this.openHandler = fn;
    }
    on(name: string, fn: Listener) {
      this.events.set(name, fn);
    }
    getURL() {
      return this.url;
    }
    isLoadingMainFrame() {
      return false;
    }
    send() {}
    reloadIgnoringCache() {}
  }
  class BrowserWindow {
    webContents = new Contents();
    events = new Map<string, Listener>();
    destroyed = false;
    ignored: boolean[] = [];
    loads: string[] = [];
    readonly options: Record<string, unknown>;
    constructor(options: Record<string, unknown>) {
      this.options = options;
      windows.push(this);
    }
    setAlwaysOnTop() {}
    setIgnoreMouseEvents(value: boolean) {
      this.ignored.push(value);
    }
    on(name: string, fn: Listener) {
      this.events.set(name, fn);
    }
    loadURL(value: string) {
      this.loads.push(value);
      this.webContents.url = value;
      this.webContents.mainFrame.url = value;
      return Promise.resolve();
    }
    loadFile(value: string) {
      return this.loadURL(pathToFileURL(value).href);
    }
    isDestroyed() {
      return this.destroyed;
    }
    isVisible() {
      return true;
    }
    showInactive() {}
    close() {
      this.destroyed = true;
      this.events.get('closed')?.();
    }
  }
  class Tray {
    on() {}
    setToolTip() {}
    setContextMenu() {}
    destroy() {}
  }
  const electron = {
    app: {
      isPackaged: false,
      getPath: () => 'isolated-shell',
      getVersion: () => 'test',
      requestSingleInstanceLock: () => true,
      whenReady: () => Promise.resolve(),
      setLoginItemSettings() {},
      on: (name: string, fn: Listener) => events.set(name, fn),
      quit() {},
    },
    BrowserWindow,
    Tray,
    dialog: { showErrorBox: (title: string, text: string) => notices.push(title + text) },
    ipcMain: {
      on: (name: string, fn: Listener) => handlers.set(name, fn),
      handle: (name: string, fn: Listener) => handlers.set(name, fn),
    },
    Menu: {
      buildFromTemplate: (items: unknown) => {
        menu = items as typeof menu;
        return items;
      },
    },
    screen: { getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 700 } }) },
    shell: {
      openExternal: (value: string) => {
        opened.push(value);
        return Promise.resolve();
      },
    },
    globalShortcut: { register: () => true, unregisterAll() {} },
  };
  const fs = {
    readFileSync: () => JSON.stringify({ url }),
    appendFileSync: (_file: string, text: string) => logs.push(text),
    writeFileSync: (_file: string, text: string) => writes.push(text),
  };
  const modules: Record<string, unknown> = {
    electron,
    fs,
    path,
    'node:url': { pathToFileURL },
    './package.json': {},
    './diagnostics-runtime.cjs': createRequire(import.meta.url)('../../shell/diagnostics-runtime.cjs'),
  };
  runInNewContext(readFileSync(new URL('../../shell/main.js', import.meta.url), 'utf8'), {
    require: (name: string) => modules[name],
    process: { env: { DSH_PET_URL: envUrl }, execPath: 'isolated-shell.exe' },
    __dirname: path.resolve('isolated-shell'),
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: (fn: () => void) => {
      timers.push(fn);
      return timers.length;
    },
    URL,
    console: { error: (...args: unknown[]) => consoleLines.push(args.join(' ')) },
  });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  return {
    windows,
    logs,
    consoleLines,
    writes,
    opened,
    notices,
    handlers,
    timers,
    menu: () => menu,
    owner(window = windows[0]) {
      return { sender: window.webContents, senderFrame: window.webContents.mainFrame };
    },
    invoke(name: string, event: unknown, value: unknown) {
      return handlers.get(name)?.(event, value);
    },
    navigate(name: string, target: string, window = windows[0]) {
      const event = {
        prevented: false,
        preventDefault() {
          this.prevented = true;
        },
      };
      window.webContents.events.get(name)?.(event, target);
      return event.prevented;
    },
    loaded() {
      windows[0].webContents.events.get('did-finish-load')?.();
    },
    fail(description: string, isMainFrame = true) {
      // Electron's did-fail-load signature: (event, errorCode, errorDescription, validatedURL, isMainFrame, ...)
      for (let i = 0; i < 4; i++)
        windows[0].webContents.events.get('did-fail-load')?.({}, -105, description, '', isMainFrame);
    },
    subframeFailures(count: number) {
      for (let i = 0; i < count; i++)
        windows[0].webContents.events.get('did-fail-load')?.({}, -105, 'blocked-subframe', '', false);
    },
  };
}

test('远程宠物页无权调用首次设置IPC改写服务器地址', async () => {
  const f = await fixture();
  const result = f.invoke('pet-shell:save-url', f.owner(), 'https://attacker.invalid/pet/');
  assert.equal((result as { ok: boolean }).ok, false);
  assert.equal(f.writes.length, 0);
});

test('穿透IPC只接受当前宠物主文档，拒绝伪造sender与同源子frame', async () => {
  const f = await fixture();
  const win = f.windows[0];
  const original = win.ignored.length;
  f.invoke('pet-shell:interactive', { sender: {}, senderFrame: win.webContents.mainFrame }, true);
  f.invoke('pet-shell:interactive', { sender: win.webContents, senderFrame: { url: win.webContents.url } }, true);
  assert.equal(win.ignored.length, original);
  f.invoke('pet-shell:interactive', f.owner(), true);
  assert.equal(win.ignored[win.ignored.length - 1], false);
  const accepted = win.ignored.length;
  win.webContents.mainFrame.url = 'https://attacker.invalid/pet/';
  f.invoke('pet-shell:interactive', f.owner(), true);
  assert.equal(win.ignored.length, accepted);
});

test('只有真实setup主文档可保存有效地址，成功后授权失效', async () => {
  const f = await fixture('');
  const setup = f.windows[0];
  const result = f.invoke('pet-shell:save-url', f.owner(setup), 'http://127.0.0.1:3080/pet/?token=new-token');
  assert.equal((result as { ok: boolean }).ok, true);
  assert.equal(f.writes.length, 1);
  assert.equal(f.windows.length, 2);
  assert.equal(setup.destroyed, true);
  const again = f.invoke('pet-shell:save-url', f.owner(setup), 'https://attacker.invalid/pet/');
  assert.equal((again as { ok: boolean }).ok, false);
  assert.equal(f.writes.length, 1);
});

for (const invalid of [
  'javascript:alert(1)',
  'file:///private/config.json',
  'https://user:password@example.invalid/pet/',
  'https://',
  'https://example.invalid/\n/pet/',
]) {
  test(`setup不保存无效协议或凭据URL ${JSON.stringify(invalid)}`, async () => {
    const f = await fixture('');
    const result = f.invoke('pet-shell:save-url', f.owner(), invalid);
    assert.equal((result as { ok: boolean }).ok, false);
    assert.equal(f.writes.length, 0);
    assert.equal(f.windows.length, 1);
  });
}

test('setup不能由同源子frame或其它本地文件冒充', async () => {
  const f = await fixture('');
  const win = f.windows[0];
  const child = { sender: win.webContents, senderFrame: { url: win.webContents.url } };
  assert.equal((f.invoke('pet-shell:save-url', child, 'https://example.invalid/pet/') as { ok: boolean }).ok, false);
  win.webContents.mainFrame.url = pathToFileURL(path.resolve('other.html')).href;
  assert.equal(
    (f.invoke('pet-shell:save-url', f.owner(), 'https://example.invalid/pet/') as { ok: boolean }).ok,
    false,
  );
  assert.equal(f.writes.length, 0);
});

test('导航及重定向只允许同源桌宠文档，不允许借同源其它页面继承桥权限', async () => {
  const f = await fixture();
  for (const name of ['will-navigate', 'will-redirect']) {
    for (const target of [
      'https://attacker.invalid/pet/',
      'https://example.invalid/settings.html',
      'javascript:alert(1)',
      'https://user:password@example.invalid/pet/',
    ]) {
      assert.equal(f.navigate(name, target), true, name + ' must block ' + target);
    }
    for (const target of [
      'https://example.invalid/pet/',
      'https://example.invalid/pet',
      'https://example.invalid/pet/index.html?token=fake-token',
    ]) {
      assert.equal(f.navigate(name, target), false, name + ' must allow pet document');
    }
  }
});

for (const pathname of ['/pet.html', '/custom/desktop.html']) {
  test(`自定义文件文档不扩张为目录别名 ${pathname}`, async () => {
    const f = await fixture('https://example.invalid' + pathname + '?token=fake-token');
    const win = f.windows[0];
    assert.equal(f.navigate('will-navigate', 'https://example.invalid' + pathname), false);
    for (const suffix of ['/', '/index.html']) {
      const target = 'https://example.invalid' + pathname + suffix;
      assert.equal(f.navigate('will-navigate', target), true);
      assert.equal(f.navigate('will-redirect', target), true);
      const before = win.ignored.length;
      win.webContents.mainFrame.url = target;
      f.invoke('pet-shell:interactive', f.owner(), true);
      assert.equal(win.ignored.length, before);
    }
  });
}

test('自定义文件URL的设置页仍在同目录，不被拼成文件名子目录', async () => {
  const f = await fixture('https://example.invalid/custom/desktop.html?token=fake-token');
  f.menu()
    .find((item) => item.label === '打开设置页（浏览器）')
    ?.click?.();
  assert.deepEqual(f.opened, ['https://example.invalid/custom/settings.html?token=fake-token']);
});

test('重复斜杠不是受信文档别名，导航、重定向与IPC均拒绝', async () => {
  const f = await fixture();
  const win = f.windows[0];
  for (const pathname of ['/pet//', '/pet////', '/pet//index.html']) {
    const target = 'https://example.invalid' + pathname;
    assert.equal(f.navigate('will-navigate', target), true);
    assert.equal(f.navigate('will-redirect', target), true);
    const before = win.ignored.length;
    win.webContents.mainFrame.url = target;
    f.invoke('pet-shell:interactive', f.owner(), true);
    assert.equal(win.ignored.length, before);
  }
});

test('窗口打开只允许同源HTTP设置页外开，拒绝跨源、自定义协议和内嵌凭据', async () => {
  const f = await fixture();
  const handler = f.windows[0].webContents.openHandler;
  assert.ok(handler);
  const settings = 'https://example.invalid/pet/settings.html?token=fake-token';
  assert.equal(handler({ url: settings }).action, 'deny');
  assert.deepEqual(f.opened, [settings]);
  for (const target of [
    'file:///private.txt',
    'javascript:alert(1)',
    'ms-settings:privacy',
    'https://attacker.invalid/',
    'https://user:password@example.invalid/pet/settings.html',
  ]) {
    assert.equal(handler({ url: target }).action, 'deny');
  }
  assert.deepEqual(f.opened, [settings]);
});

test('setup拒绝离开本地设置文档与打开新窗口，权限默认拒绝', async () => {
  const f = await fixture('');
  const win = f.windows[0];
  assert.equal(f.navigate('will-navigate', 'https://attacker.invalid/', win), true);
  assert.equal(f.navigate('will-redirect', 'https://attacker.invalid/', win), true);
  assert.equal(win.webContents.openHandler?.({ url: 'https://example.invalid/' }).action, 'deny');
  assert.equal(f.opened.length, 0);
  assert.ok(win.webContents.permissionRequest);
  let granted: unknown = true;
  win.webContents.permissionRequest({}, 'media', (allowed: unknown) => {
    granted = allowed;
  });
  assert.equal(granted, false);
  assert.equal(win.webContents.permissionCheck?.({}, 'media', ''), false);
});

for (const pathname of ['/pet', '/pet/', '/pet/index.html']) {
  test(`托盘设置页正确保留同源令牌与目录 ${pathname}`, async () => {
    const f = await fixture('https://example.invalid' + pathname + '?token=fake-token');
    f.menu()
      .find((item) => item.label === '打开设置页（浏览器）')
      ?.click?.();
    assert.deepEqual(f.opened, ['https://example.invalid/pet/settings.html?token=fake-token']);
  });
}

test('无效环境地址启动时不创建远程窗或回显内嵌凭据', async () => {
  const f = await fixture('', 'https://private-user:private-password@example.invalid/pet/?token=private-token');
  assert.equal(f.windows.length, 0);
  assert.equal(f.notices.length, 1);
  const output = [...f.logs, ...f.consoleLines, ...f.notices].join('\n');
  for (const secret of ['private-user', 'private-password', 'private-token']) assert.ok(!output.includes(secret));
});

test('被网络闸门拦下的子框架不会触发主文档重载，主框架仍保留有限重试', async () => {
  const f = await fixture();
  const initial = f.windows[0].loads.length;
  f.subframeFailures(8);
  for (const timer of f.timers.splice(0)) timer();
  assert.equal(f.windows[0].loads.length, initial, 'subframe failure must not reload the pet document');
  assert.equal(f.timers.length, 0, 'subframe failure must not schedule a retry');
  f.fail('main frame unavailable', true);
  assert.ok(f.timers.length > 0, 'main-frame failure must keep its bounded retry');
  for (const timer of f.timers.splice(0)) timer();
  const after = f.windows[0].loads.length;
  assert.ok(after > initial, 'main-frame retry must reload the pet document');
  // Repeated failures must never exceed the fixed three-retry cap.
  f.fail('still unavailable', true);
  for (const timer of f.timers.splice(0)) timer();
  assert.equal(f.windows[0].loads.length - after, 0, 'retry budget is exhausted after three attempts');
});

test('启动、成功和失败日志不暴露桌宠URL的令牌与fragment', async () => {
  const token = 'never-log-this-token';
  const fragment = 'private-fragment';
  const f = await fixture(`https://example.invalid/pet/?token=${token}#${fragment}`);
  f.loaded();
  f.fail('failed request token=' + token);
  const output = [...f.logs, ...f.consoleLines, ...f.notices].join('\n');
  assert.ok(!output.includes(token), '日志不能保留访问令牌');
  assert.ok(!output.includes(fragment), '日志不能保留URL片段');
  assert.ok(output.includes('example.invalid/pet/'), '仍应保留不含凭据的排障地址');
});
