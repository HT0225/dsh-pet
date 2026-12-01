import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);

test('candidate file callbacks reject hostless UNC and encoded separators while retaining local drive resources', () => {
  const { CANDIDATE_IDENTITY, createCandidatePolicy } = require('../../shell/candidate-runtime.cjs') as {
    CANDIDATE_IDENTITY: Readonly<Record<string, unknown>>;
    createCandidatePolicy(options: { packageMetadata: Record<string, unknown>; execPath: string }): {
      protectSession(session: unknown): void;
    };
  };
  type Listener = (details: { url: string }, done: (result: { cancel: boolean }) => void) => void;
  let listener!: Listener;
  const policy = createCandidatePolicy({ packageMetadata: { ...CANDIDATE_IDENTITY }, execPath: 'candidate.exe' });
  policy.protectSession({
    webRequest: {
      onBeforeRequest(_filter: unknown, callback: Listener) {
        listener = callback;
      },
    },
  });
  const blocked = [
    'file:////192.0.2.1/share/a',
    'file:///%5c%5c192.0.2.1/share/a',
    'file:///%2F%2f192.0.2.1/share/a',
    'file://localhost//192.0.2.1/share/a',
    'file:////?/UNC/192.0.2.1/share/a',
    'file:///E:/dir%5Cescape/a',
    'file:///E:/dir%2Fescape/a',
  ];
  const evidence = blocked.map((url) => {
    const responses: { cancel: boolean }[] = [];
    listener({ url }, (response) => responses.push(response));
    assert.equal(responses.length, 1);
    const parsed = new URL(url);
    return { url, hostname: parsed.hostname, pathname: parsed.pathname, cancel: responses[0].cancel };
  });
  assert.deepEqual(
    evidence.map(({ cancel }) => cancel),
    [true, true, true, true, true, true, true],
    JSON.stringify(evidence, null, 2),
  );
  for (const url of [
    'file:///E:/candidate/resources/app.asar/diagnostics.html',
    'file:///E:/candidate%20folder/%E8%AF%8A%E6%96%AD.html',
    'file:///e:/候选 空格/diagnostics.html',
    'blob:http://127.0.0.1/object-id',
    'data:text/plain,local',
  ]) {
    const responses: { cancel: boolean }[] = [];
    listener({ url }, (response) => responses.push(response));
    assert.deepEqual(responses, [{ cancel: false }], url);
  }
});

test('candidate session guards every resource request without weakening normal endpoint parsing', () => {
  const { CANDIDATE_IDENTITY, createCandidatePolicy } = require('../../shell/candidate-runtime.cjs') as {
    CANDIDATE_IDENTITY: Readonly<Record<string, unknown>>;
    createCandidatePolicy(options: { packageMetadata: Record<string, unknown>; execPath: string }): {
      protectSession(session: unknown): void;
      allowsEndpoint(url: URL): boolean;
    };
  };
  const policy = createCandidatePolicy({ packageMetadata: { ...CANDIDATE_IDENTITY }, execPath: 'candidate.exe' });
  type Details = { url: string; resourceType?: string; referrer?: string };
  type Listener = (details: Details, callback: (result: { cancel: boolean }) => void) => void;
  const listeners: Listener[] = [];
  const filters: unknown[] = [];
  const session = {
    webRequest: {
      onBeforeRequest(filter: unknown, listener: Listener) {
        filters.push(filter);
        listeners.push(listener);
      },
    },
  };
  policy.protectSession(session);
  policy.protectSession(session);
  assert.equal(listeners.length, 1, 'the same session gets exactly one guard');
  assert.deepEqual(filters, [{ urls: ['<all_urls>'] }]);
  for (const [url, resourceType, cancel] of [
    ['http://127.0.0.1:43123/config', 'xhr', false],
    ['https://localhost/font.woff2', 'font', false],
    ['ws://127.42.1.2/socket', 'webSocket', false],
    ['wss://[::1]/socket', 'webSocket', false],
    ['file:///E:/candidate/resources/app.asar/setup.html', 'mainFrame', false],
    ['blob:http://127.0.0.1:43123/object-id', 'media', false],
    ['data:image/png;base64,YQ==', 'image', false],
    ['https://production.example.invalid/image.png', 'image', true],
    ['http://production.example.invalid/frame', 'subFrame', true],
    ['https://production.example.invalid/redirect-target.js', 'script', true],
    ['ws://production.example.invalid/socket', 'webSocket', true],
    ['wss://production.example.invalid/socket', 'webSocket', true],
    ['http://name:secret@127.0.0.1/file', 'xhr', true],
    ['file://remote-fileserver/share/resource', 'image', true],
    ['ftp://127.0.0.1/resource', 'other', true],
    ['javascript:alert(1)', 'other', true],
    ['custom-scheme:resource', 'other', true],
    ['not a URL', 'other', true],
  ] as const) {
    const results: { cancel: boolean }[] = [];
    listeners[0]({ url, resourceType, referrer: 'http://127.0.0.1:43123/pet/' }, (result) => results.push(result));
    assert.deepEqual(results, [{ cancel }], 'one terminal decision for ' + resourceType + ': ' + url);
  }
  assert.equal(
    policy.allowsEndpoint(new URL('ws://127.0.0.1/socket')),
    false,
    'request allowance must not expand top-level page protocols',
  );
  assert.throws(() => policy.protectSession({}), /网络请求保护/);
});

test('candidate policy publishes an exact frozen package and builder identity', () => {
  const { CANDIDATE_IDENTITY, createCandidatePolicy } = require('../../shell/candidate-runtime.cjs') as {
    CANDIDATE_IDENTITY: Readonly<Record<string, unknown>>;
    createCandidatePolicy(options: { packageMetadata: Record<string, unknown>; execPath: string }): unknown;
  };
  assert.deepEqual(CANDIDATE_IDENTITY, {
    petShellCandidate: true,
    name: 'dsh-pet-shell-candidate',
    appId: 'icu.linhaoting.dsh-pet.shell.candidate',
    productName: 'dsh-pet-shell-candidate',
    executableName: 'dsh-pet-shell-candidate',
  });
  assert.equal(Object.isFrozen(CANDIDATE_IDENTITY), true);
  assert.throws(
    () => createCandidatePolicy({ packageMetadata: { ...CANDIDATE_IDENTITY, appId: 'formal.app' }, execPath: 'x.exe' }),
    /metadata mismatch: appId/,
  );
});

test('candidate policy fixes every writable shell path beneath candidate-data beside the executable', () => {
  const { CANDIDATE_IDENTITY, createCandidatePolicy } = require('../../shell/candidate-runtime.cjs') as {
    CANDIDATE_IDENTITY: Readonly<Record<string, unknown>>;
    createCandidatePolicy(options: { packageMetadata: Record<string, unknown>; execPath: string }): {
      dataRoot: string;
      configPath: string;
      logPath: string;
      applyToApp(app: { setPath(name: string, value: string): void }): void;
    };
  };
  const executable = path.resolve('.tools/candidate-bin/dsh-pet-shell-candidate.exe');
  const policy = createCandidatePolicy({ packageMetadata: { ...CANDIDATE_IDENTITY }, execPath: executable });
  const expectedRoot = path.join(path.dirname(executable), 'candidate-data');
  assert.equal(policy.dataRoot, expectedRoot);
  assert.equal(policy.configPath, path.join(expectedRoot, 'config.json'));
  assert.equal(policy.logPath, path.join(expectedRoot, 'shell.log'));
  const calls: unknown[][] = [];
  policy.applyToApp({ setPath: (...args: unknown[]) => calls.push(args) });
  assert.deepEqual(calls, [['userData', expectedRoot]]);
  assert.equal(Object.isFrozen(policy), true);
});

test('candidate policy accepts only credential-free loopback HTTP(S) endpoints', () => {
  const { CANDIDATE_IDENTITY, createCandidatePolicy } = require('../../shell/candidate-runtime.cjs') as {
    CANDIDATE_IDENTITY: Readonly<Record<string, unknown>>;
    createCandidatePolicy(options: { packageMetadata: Record<string, unknown>; execPath: string }): {
      allowsEndpoint(value: URL): boolean;
    };
  };
  const policy = createCandidatePolicy({ packageMetadata: { ...CANDIDATE_IDENTITY }, execPath: 'candidate.exe' });
  for (const allowed of [
    'http://localhost:3080/pet/',
    'https://localhost/pet/',
    'http://127.0.0.1:3080/pet/',
    'http://127.42.7.9/pet/',
    'https://[::1]/pet/',
  ]) {
    assert.equal(policy.allowsEndpoint(new URL(allowed)), true, allowed);
  }
  for (const blocked of [
    'https://example.invalid/pet/',
    'http://192.168.1.2/pet/',
    'file:///candidate/pet/',
    'http://user:secret@localhost/pet/',
    'http://localhost.example.invalid/pet/',
  ]) {
    assert.equal(policy.allowsEndpoint(new URL(blocked)), false, blocked);
  }
});

test('candidate main selects isolated userData before config, log, and the single-instance lock', () => {
  const { CANDIDATE_IDENTITY } = require('../../shell/candidate-runtime.cjs') as {
    CANDIDATE_IDENTITY: Readonly<Record<string, unknown>>;
  };
  const events: string[] = [];
  const paths: string[] = [];
  const executable = path.resolve('.tools/candidate-bin/dsh-pet-shell-candidate.exe');
  const root = path.join(path.dirname(executable), 'candidate-data');
  const app = {
    isPackaged: true,
    setPath(name: string, value: string) {
      events.push(`setPath:${name}`);
      paths.push(value);
    },
    getPath() {
      throw new Error('candidate paths must not fall back to the normal Electron profile');
    },
    requestSingleInstanceLock() {
      events.push('lock');
      return true;
    },
    whenReady: () => new Promise(() => {}),
    on() {},
    quit() {},
  };
  const electron = {
    app,
    BrowserWindow: class {},
    Tray: class {},
    dialog: { showErrorBox() {} },
    ipcMain: { on() {}, handle() {} },
    Menu: {},
    screen: {},
    shell: {},
    globalShortcut: { register() {}, unregisterAll() {} },
  };
  const fs = {
    mkdirSync(value: string) {
      events.push('mkdir');
      paths.push(value);
    },
    readFileSync(value: string) {
      events.push('read');
      paths.push(value);
      throw new Error('missing candidate config');
    },
    appendFileSync(value: string) {
      events.push('append');
      paths.push(value);
    },
  };
  runInNewContext(readFileSync(new URL('../../shell/main.js', import.meta.url), 'utf8'), {
    require: (name: string) => {
      if (name === 'electron') return electron;
      if (name === 'fs') return fs;
      if (name === 'path') return path;
      if (name === 'node:url') return { pathToFileURL: () => ({ href: 'file:///setup.html' }) };
      if (name === './package.json') return { ...CANDIDATE_IDENTITY };
      if (name === './candidate-runtime.cjs') return require('../../shell/candidate-runtime.cjs');
      if (name === './diagnostics-runtime.cjs') return require('../../shell/diagnostics-runtime.cjs');
      throw new Error('unexpected module: ' + name);
    },
    process: { env: {}, execPath: executable },
    __dirname: path.resolve('shell-source'),
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    URL,
    console,
  });
  assert.deepEqual(events.slice(0, 2), ['mkdir', 'setPath:userData']);
  assert.equal(events.includes('append'), false, 'candidate must not probe an exe-adjacent fallback log');
  assert.ok(events.indexOf('setPath:userData') < events.indexOf('read'));
  assert.ok(events.indexOf('setPath:userData') < events.indexOf('lock'));
  assert.ok(paths.length > 0);
  assert.ok(
    paths.every((value) => value === root || value.startsWith(root + path.sep)),
    paths.join('\n'),
  );
});

async function candidateMainFixture(
  configUrl = 'http://127.0.0.1:3080/pet/?token=candidate-token',
  envUrl = '',
  options: { candidate?: boolean; networkAPI?: boolean } = {},
) {
  const { CANDIDATE_IDENTITY } = require('../../shell/candidate-runtime.cjs') as {
    CANDIDATE_IDENTITY: Readonly<Record<string, unknown>>;
  };
  const loginCalls: unknown[] = [];
  const shortcutAttempts: string[] = [];
  const writes: { file: string; text: string }[] = [];
  const notices: string[] = [];
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  let trayItems: { label?: string }[] = [];
  const windows: BrowserWindow[] = [];
  const events: string[] = [];
  type NetworkListener = (details: { url: string }, callback: (result: { cancel: boolean }) => void) => void;
  const networkRegistrations: { filter: unknown; listener: NetworkListener }[] = [];
  const sharedSession = {
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    ...(options.networkAPI === false
      ? {}
      : {
          webRequest: {
            onBeforeRequest(filter: unknown, listener: NetworkListener) {
              networkRegistrations.push({ filter, listener });
              events.push('network-guard');
            },
          },
        }),
  };
  class Contents {
    url = '';
    mainFrame = { url: '' };
    session = sharedSession;
    setWindowOpenHandler() {}
    on() {}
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
    destroyed = false;
    constructor() {
      windows.push(this);
    }
    setAlwaysOnTop() {}
    setIgnoreMouseEvents() {}
    on() {}
    loadURL(value: string) {
      events.push('load:' + value);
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
    }
    getBounds() {
      return { x: 0, y: 0, width: 1000, height: 700 };
    }
  }
  class Tray {
    on() {}
    setToolTip() {}
    setContextMenu(items: typeof trayItems) {
      trayItems = items;
    }
    destroy() {}
  }
  const executable = path.resolve('.tools/candidate-bin/dsh-pet-shell-candidate.exe');
  const electron = {
    app: {
      isPackaged: true,
      setPath() {},
      getPath: () => path.resolve('.tools/forbidden-normal-profile'),
      getVersion: () => 'candidate-test',
      requestSingleInstanceLock: () => true,
      whenReady: () => Promise.resolve(),
      setLoginItemSettings: (...args: unknown[]) => loginCalls.push(args),
      on() {},
      quit() {},
    },
    BrowserWindow,
    Tray,
    dialog: { showErrorBox: (title: string, text: string) => notices.push(title + text) },
    ipcMain: {
      on: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn),
      handle: (name: string, fn: (...args: unknown[]) => unknown) => handlers.set(name, fn),
    },
    Menu: {
      buildFromTemplate: (items: typeof trayItems) => items,
    },
    screen: {
      getPrimaryDisplay: () => ({ workArea: { x: 0, y: 0, width: 1000, height: 700 } }),
      getCursorScreenPoint: () => ({ x: 0, y: 0 }),
    },
    shell: { openExternal: () => Promise.resolve() },
    globalShortcut: {
      register: (key: string) => {
        shortcutAttempts.push(key);
        return true;
      },
      unregisterAll() {},
    },
  };
  const root = path.join(path.dirname(executable), 'candidate-data');
  const fs = {
    mkdirSync() {},
    readFileSync: () => JSON.stringify({ url: configUrl, autoStart: true }),
    appendFileSync() {},
    writeFileSync: (file: string, text: string) => writes.push({ file, text }),
  };
  runInNewContext(readFileSync(new URL('../../shell/main.js', import.meta.url), 'utf8'), {
    require: (name: string) => {
      if (name === 'electron') return electron;
      if (name === 'fs') return fs;
      if (name === 'path') return path;
      if (name === 'node:url') return { pathToFileURL };
      if (name === './package.json') return options.candidate === false ? {} : { ...CANDIDATE_IDENTITY };
      if (name === './candidate-runtime.cjs') return require('../../shell/candidate-runtime.cjs');
      if (name === './diagnostics-runtime.cjs') return require('../../shell/diagnostics-runtime.cjs');
      throw new Error('unexpected module: ' + name);
    },
    process: { env: { DSH_PET_URL: envUrl }, execPath: executable },
    __dirname: path.resolve('shell-source'),
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: () => 1,
    URL,
    console: { error() {} },
  });
  for (let i = 0; i < 8; i++) await Promise.resolve();
  return {
    root,
    loginCalls,
    shortcutAttempts,
    writes,
    notices,
    windows,
    handlers,
    events,
    networkRegistrations,
    trayItems: () => trayItems,
    owner(window = windows[0]) {
      return { sender: window.webContents, senderFrame: window.webContents.mainFrame };
    },
  };
}

test('candidate installs the shared session guard before pet and setup documents load', async () => {
  const pet = await candidateMainFixture();
  assert.equal(pet.networkRegistrations.length, 1);
  assert.ok(pet.events.indexOf('network-guard') < pet.events.findIndex((event) => event.startsWith('load:')));
  const setup = await candidateMainFixture('');
  assert.equal(setup.networkRegistrations.length, 1);
  assert.ok(setup.events.indexOf('network-guard') < setup.events.findIndex((event) => event.startsWith('load:file:')));
  const save = setup.handlers.get('pet-shell:save-url')!;
  assert.equal((save(setup.owner(), 'http://127.0.0.1:43123/pet/') as { ok: boolean }).ok, true);
  assert.equal(setup.networkRegistrations.length, 1, 'setup and pet share one already-protected session');
});

test('normal release never installs the candidate guard and candidate fails closed without the session API', async () => {
  const normal = await candidateMainFixture(undefined, '', { candidate: false, networkAPI: false });
  assert.equal(normal.windows.length, 1);
  assert.equal(normal.networkRegistrations.length, 0);
  assert.ok(normal.events.some((event) => event.startsWith('load:http:')));
  const candidate = await candidateMainFixture(undefined, '', { networkAPI: false });
  assert.equal(
    candidate.events.some((event) => event.startsWith('load:')),
    false,
  );
  assert.equal(candidate.notices.length, 1);
  assert.ok(candidate.notices[0].includes('网络请求保护'));
});

test('candidate startup has no login-item or global-shortcut side effects and hides autostart', async () => {
  const fixture = await candidateMainFixture();
  assert.equal(fixture.windows.length, 1);
  assert.deepEqual(fixture.loginCalls, []);
  assert.deepEqual(fixture.shortcutAttempts, []);
  assert.equal(
    fixture.trayItems().some((item) => item.label === '开机自启'),
    false,
  );
});

test('candidate startup rejects non-loopback config and environment endpoints', async () => {
  const fromConfig = await candidateMainFixture('https://production.example.invalid/pet/?token=config-secret');
  assert.equal(fromConfig.windows.length, 0);
  assert.equal(fromConfig.notices.length, 1);

  const fromEnvironment = await candidateMainFixture(
    'http://127.0.0.1:3080/pet/',
    'https://production.example.invalid/pet/?token=environment-secret',
  );
  assert.equal(fromEnvironment.windows.length, 0);
  assert.equal(fromEnvironment.notices.length, 1);
  assert.equal(fromEnvironment.notices.join('\n').includes('environment-secret'), false);
});

test('candidate setup persists only loopback endpoints inside candidate-data', async () => {
  const fixture = await candidateMainFixture('');
  const save = fixture.handlers.get('pet-shell:save-url');
  assert.ok(save);
  const blocked = save(fixture.owner(), 'https://production.example.invalid/pet/?token=must-not-be-persisted') as {
    ok: boolean;
  };
  assert.equal(blocked.ok, false);
  assert.equal(fixture.writes.length, 0);
  assert.equal(fixture.windows.length, 1);

  const accepted = save(fixture.owner(), 'http://127.0.0.1:3080/pet/?token=fixture-token') as { ok: boolean };
  assert.equal(accepted.ok, true);
  assert.equal(fixture.writes.length, 1);
  assert.equal(fixture.writes[0].file, path.join(fixture.root, 'config.json'));
  assert.equal(fixture.windows.length, 2);
  assert.deepEqual(fixture.shortcutAttempts, []);
});

test('candidate builder contract injects isolated identity without marking the source package', () => {
  const sourcePackage = require('../../shell/package.json') as {
    petShellCandidate?: boolean;
    build: { files: string[] };
  };
  assert.equal(sourcePackage.petShellCandidate, undefined);
  const { CANDIDATE_IDENTITY } = require('../../shell/candidate-runtime.cjs') as {
    CANDIDATE_IDENTITY: Readonly<Record<string, unknown>>;
  };
  const { createCandidateBuildContract } = require('../../shell/build-candidate.cjs') as {
    createCandidateBuildContract(output: string): {
      files: string[];
      executableFile: string;
      config: {
        appId: string;
        productName: string;
        extraMetadata: Record<string, unknown>;
        files: string[];
        win: { executableName: string; signAndEditExecutable: boolean };
      };
    };
  };
  assert.equal(typeof createCandidateBuildContract, 'function');
  const contract = createCandidateBuildContract(path.resolve('.tools/candidate-output'));
  assert.deepEqual(contract.files, sourcePackage.build.files);
  assert.equal(new Set(contract.files).size, contract.files.length);
  assert.equal(contract.executableFile, 'dsh-pet-shell-candidate.exe');
  assert.equal(contract.config.appId, CANDIDATE_IDENTITY.appId);
  assert.equal(contract.config.productName, CANDIDATE_IDENTITY.productName);
  assert.deepEqual(contract.config.extraMetadata, CANDIDATE_IDENTITY);
  assert.deepEqual(contract.config.files, contract.files);
  assert.equal(contract.config.win.executableName, CANDIDATE_IDENTITY.executableName);
  assert.equal(contract.config.win.signAndEditExecutable, false);
});

test('candidate manifest contract cannot claim launch and explicitly records every isolation boundary', () => {
  const { createCandidateManifest } = require('../../shell/build-candidate.cjs') as {
    createCandidateManifest(details: Record<string, unknown>): Record<string, unknown>;
  };
  assert.equal(typeof createCandidateManifest, 'function');
  const manifest = createCandidateManifest({ version: 'test', launched: true, isolation: {} });
  assert.equal(manifest.launched, false);
  assert.deepEqual(manifest.isolation, {
    dataRoot: 'candidate-data',
    userData: true,
    config: true,
    logs: true,
    singleInstanceLock: true,
    loginItemsDisabled: true,
    globalShortcutsDisabled: true,
    loopbackEndpointsOnly: true,
    productionAccess: false,
  });
});
