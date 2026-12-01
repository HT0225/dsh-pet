import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { Writable } from 'node:stream';
import { apply } from './index.ts';
import { readUserConfig } from './config.ts';

type Result = { status: number; data: Record<string, unknown> };

function fixture(t: TestContext) {
  const dir = fs.mkdtempSync(join(tmpdir(), 'dsh-pet-role-routes-'));
  const home = join(dir, 'home');
  const root = join(home, 'dsh-pet');
  fs.mkdirSync(join(root, 'pet'), { recursive: true });
  const packaged = fileURLToPath(new URL('../../assets/config.jsonc', import.meta.url));
  const base = readUserConfig({ defaultFile: '', userFile: packaged, petDir: '' })!;
  base.animationWeights = { idle: 10, turn: 5, move: 45 };
  base.pets = [{ ...(base.pets as Record<string, unknown>[])[0], id: 'main', display: 'none', whisperEnabled: false }];
  const defaultFile = fileURLToPath(new URL('../assets/config.jsonc', import.meta.url));
  const originalRead = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', ((file: fs.PathOrFileDescriptor, ...args: unknown[]) =>
    String(file) === defaultFile
      ? JSON.stringify(base)
      : Reflect.apply(originalRead, fs, [file, ...args])) as typeof fs.readFileSync);
  syncBuiltinESMExports();
  const previousHome = process.env.DSH_HOME;
  const previousElectron = process.env.DSH_PET_ELECTRON_PATH;
  process.env.DSH_HOME = home;
  process.env.DSH_PET_ELECTRON_PATH = process.execPath;
  const disposers: (() => void)[] = [];
  let handler: ((req: unknown, res: unknown) => Promise<void>) | undefined;
  const noop = () => {};
  apply({
    effect: (fn: () => unknown) => {
      const dispose = fn();
      if (typeof dispose === 'function') disposers.push(dispose as () => void);
      return dispose;
    },
    on: () => noop,
    webServer: {
      register: (spec: { handler: typeof handler }) => {
        handler = spec.handler;
        return noop;
      },
    },
    logger: { warn: noop, info: noop, debug: noop, error: noop },
    agentDefaultModel: { currentSelection: () => ({ provider: 'no-such-provider', model: 'x' }) },
    credentials: { resolve: async () => undefined },
    llm: {},
  });
  assert.ok(handler);
  t.after(() => {
    for (const dispose of disposers) dispose();
    if (previousHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previousHome;
    if (previousElectron === undefined) delete process.env.DSH_PET_ELECTRON_PATH;
    else process.env.DSH_PET_ELECTRON_PATH = previousElectron;
    t.mock.restoreAll();
    syncBuiltinESMExports();
    const actual = fs.realpathSync(dir);
    assert.equal(dirname(actual).toLowerCase(), fs.realpathSync(tmpdir()).toLowerCase());
    assert.ok(basename(actual).startsWith('dsh-pet-role-routes-'));
    fs.rmSync(actual, { recursive: true, force: true });
  });
  const call = (route: string, method = 'GET', data?: unknown) =>
    new Promise<Result>((resolve, reject) => {
      class Response extends Writable {
        status = 0;
        chunks: Buffer[] = [];
        writeHead(status: number) {
          this.status = status;
          return this;
        }
        _write(chunk: Buffer, _encoding: BufferEncoding, done: () => void) {
          this.chunks.push(Buffer.from(chunk));
          done();
        }
      }
      const response = new Response();
      response.on('finish', () => {
        const text = Buffer.concat(response.chunks).toString();
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(text) as Record<string, unknown>;
        } catch {
          parsed = { text };
        }
        resolve({ status: response.status, data: parsed });
      });
      void handler!(
        {
          method,
          url: '/dsh-pet-7340/' + route,
          on: (event: string, fn: (value?: Buffer) => void) => {
            if (event === 'data' && data !== undefined) queueMicrotask(() => fn(Buffer.from(JSON.stringify(data))));
            if (event === 'end') queueMicrotask(() => fn());
          },
        },
        response,
      ).catch(reject);
    });
  const role = (entry: string, extra: Record<string, unknown> = {}) => {
    const file = join(root, 'characters', entry, 'config.json');
    fs.mkdirSync(dirname(file), { recursive: true });
    const value = {
      pets: [
        { id: entry + '-a', display: 'none', whisperEnabled: false },
        { id: entry + '-b', display: 'none', whisperEnabled: false },
      ],
      ...extra,
    };
    fs.writeFileSync(file, JSON.stringify(value));
    return { file, value };
  };
  return { dir, root, base, call, role, userFile: join(root, 'main-config.jsonc') };
}

test('entry edits and legacy pet updates share the same read-modify-write queue', { timeout: 10000 }, async (t) => {
  const f = fixture(t);
  const role = f.role('race', { animationWeights: { idle: 10, turn: 5, move: 45 } });
  const original = fsp.writeFile;
  let release!: () => void;
  let arrived!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const arrival = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  let held = false;
  t.mock.method(fsp, 'writeFile', (async (path: unknown, ...args: unknown[]) => {
    if (!held && typeof path === 'object') {
      held = true;
      arrived();
      await gate;
    }
    return Reflect.apply(original, fsp, [path, ...args]);
  }) as typeof fsp.writeFile);
  syncBuiltinESMExports();
  const entryWrite = f.call('config/entry', 'PUT', {
    entry: 'race',
    animationWeights: { idle: 30, turn: 0, move: 20 },
  });
  await arrival;
  try {
    const petWrite = f.call('pet-update', 'POST', { id: 'race-a', size: 321 });
    await Promise.resolve();
    await Promise.resolve();
    release();
    const results = await Promise.all([entryWrite, petWrite]);
    assert.deepEqual(
      results.map((result) => result.status),
      [200, 200],
    );
    const saved = JSON.parse(fs.readFileSync(role.file, 'utf8'));
    assert.deepEqual(saved.animationWeights, { idle: 30, turn: 0, move: 20 });
    assert.equal(saved.pets[0].size, 321);
  } finally {
    release();
  }
});

test('the inventory probe limit leaves unvisited files unknown, never missing', async (t) => {
  const f = fixture(t);
  const animations = {
    idle: Array.from({ length: 256 }, (_, i) => 'clip-' + i),
    turn: [],
    drag: [],
    clicks: [],
    moves: { default: {}, actions: [] },
    categories: [],
    events: { balance: ['clip-0'] },
  };
  f.role('huge-a', { animations });
  f.role('huge-b', { animations });
  const response = await f.call('config/capabilities');
  assert.equal(response.status, 200);
  assert.equal(response.data.complete, false);
  assert.equal((response.data.budget as { probes: number }).probes, 512);
  const entries = response.data.entries as Record<
    string,
    { assets: Record<string, Record<string, { state: string }>> }
  >;
  assert.ok(Object.values(entries['huge-b'].assets['huge-b']).some((record) => record.state === 'unknown'));
});

test('a failed role write cannot truncate the existing advanced configuration', async (t) => {
  const f = fixture(t);
  const role = f.role('write-fail', { whisperPrompt: 'keep', unknown: { retained: true } });
  const previous = fs.readFileSync(role.file, 'utf8');
  const original = fsp.writeFile;
  t.mock.method(fsp, 'writeFile', (async (path: unknown) => {
    await original(path as string, '{partial', 'utf8');
    throw new Error('injected disk failure');
  }) as typeof fsp.writeFile);
  syncBuiltinESMExports();
  const response = await f.call('config/entry', 'PUT', {
    entry: 'write-fail',
    animationWeights: { idle: 1, turn: 2, move: 3 },
  });
  assert.equal(response.status, 500);
  assert.equal(fs.readFileSync(role.file, 'utf8'), previous);
});

test('a timed-out probe stays single-flight while config writes remain unblocked', { timeout: 10000 }, async (t) => {
  const f = fixture(t);
  const animations = {
    idle: ['wait'],
    turn: [],
    drag: [],
    clicks: [],
    moves: { default: {}, actions: [] },
    categories: [],
    events: { balance: ['wait'] },
  };
  f.role('blocked', { animations });
  const folder = join(f.root, 'characters', 'blocked', 'animations');
  fs.mkdirSync(folder, { recursive: true });
  const file = join(folder, 'wait.webm');
  fs.writeFileSync(file, 'wait');
  const info = fs.statSync(file);
  let arrived!: () => void;
  const arrival = new Promise<void>((resolve) => {
    arrived = resolve;
  });
  const releases: (() => void)[] = [];
  const original = fsp.stat;
  let pendingCalls = 0;
  t.mock.method(fsp, 'stat', ((path: unknown, ...args: unknown[]) => {
    if (String(path) !== file) return Reflect.apply(original, fsp, [path, ...args]);
    pendingCalls++;
    arrived();
    return new Promise<fs.Stats>((resolve) => {
      releases.push(() => resolve(info));
    });
  }) as typeof fsp.stat);
  syncBuiltinESMExports();
  t.after(() => {
    for (const release of releases) release();
  });
  const first = f.call('config/capabilities');
  await arrival;
  assert.equal(
    (await f.call('config/entry', 'PUT', { entry: 'main', animationWeights: { idle: 10, turn: 0, move: 0 } })).status,
    200,
  );
  assert.equal((await first).data.complete, false);
  const next = await f.call('config/capabilities');
  assert.equal(next.data.complete, false);
  assert.equal(pendingCalls, 1, 'a timed-out OS stat must keep its global slot until the real IO finishes');
});

test('capability inventory verifies own files, including large media without a revision, and never borrows main', async (t) => {
  const f = fixture(t);
  const animations = {
    idle: ['own', 'main-only', 'large'],
    turn: [],
    drag: [],
    clicks: [],
    moves: { default: {}, actions: [] },
    categories: [],
    events: { balance: ['own'] },
  };
  f.role('inventory', { animations });
  f.role('missing', { animations });
  const folder = join(f.root, 'characters', 'inventory', 'animations');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(join(folder, 'own.webm'), 'own');
  const fd = fs.openSync(join(folder, 'large.webm'), 'w');
  fs.ftruncateSync(fd, 33554433);
  fs.closeSync(fd);
  fs.mkdirSync(join(f.root, 'main-animation', 'webm'), { recursive: true });
  fs.writeFileSync(join(f.root, 'main-animation', 'webm', 'main-only.webm'), 'BAIT');
  const response = await f.call('config/capabilities');
  assert.equal(response.status, 200);
  assert.equal(response.data.version, 1);
  const entries = response.data.entries as Record<
    string,
    {
      names: string[];
      counts: Record<string, number>;
      configured: Record<string, unknown>;
      assets: Record<string, Record<string, unknown>>;
    }
  >;
  assert.deepEqual(entries.inventory.names, ['own', 'main-only', 'large']);
  assert.equal(entries.inventory.counts.idle, 3);
  assert.equal(entries.inventory.configured.sayBubble, true);
  assert.equal(entries.inventory.configured.sayAnimation, false);
  assert.deepEqual(entries.inventory.assets.inventory, {
    own: { state: 'present', bytes: 3 },
    'main-only': { state: 'missing' },
    large: { state: 'present', bytes: 33554433 },
  });
  assert.deepEqual(entries.missing.assets.missing.own, { state: 'missing' });
  assert.equal(JSON.stringify(response.data).includes(f.root), false);
  assert.equal((await f.call('config/capabilities', 'PUT', {})).status, 405);
});

test('meta identifies entry-only support and accurate built-in versus per-entry weight sources', async (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.userFile, JSON.stringify({ animationWeights: { idle: 90, turn: 0, move: 0 } }));
  f.role('inherited');
  f.role('overridden', { animationWeights: { idle: 80, turn: 50, move: 0 } });
  f.role('invalid', { animationWeights: { idle: -1, turn: 1, move: 1 } });
  const meta = (await f.call('config/meta')).data;
  assert.deepEqual(meta.features, { entryWeights: true, roleCapabilities: true });
  assert.deepEqual(meta.roleWeights, {
    main: { source: 'main-override', editable: true },
    inherited: { source: 'builtin', editable: true },
    invalid: { source: 'builtin', editable: true },
    overridden: { source: 'role-override', editable: true },
  });
  const inherited = (await f.call('config')).data.inherited as Record<string, unknown>;
  assert.deepEqual(
    inherited.animationWeights,
    { idle: 10, turn: 5, move: 45 },
    'extra roles must not inherit user main weights',
  );
});

test('entry patch is strict, serialized, and allows a weights-only new main overlay', async (t) => {
  const f = fixture(t);
  const role = f.role('strict');
  const before = fs.readFileSync(role.file, 'utf8');
  for (const invalid of [
    null,
    [],
    { entry: 'strict' },
    { entry: '../strict', animationWeights: { idle: 1, turn: 2, move: 3 } },
    { entry: 'strict', animationWeights: { idle: '1', turn: 2, move: 3 } },
    { entry: 'strict', animationWeights: { idle: 80, turn: 30, move: 0 } },
    { entry: 'strict', animationWeights: { idle: 1, turn: 2, move: 3 }, file: 'elsewhere' },
  ]) {
    assert.equal((await f.call('config/entry', 'PUT', invalid)).status, 400);
  }
  assert.equal(fs.readFileSync(role.file, 'utf8'), before);
  assert.equal(
    (await f.call('config/entry', 'PUT', { entry: 'absent', animationWeights: { idle: 1, turn: 2, move: 3 } })).status,
    404,
  );
  assert.equal((await f.call('config/entry', 'POST', {})).status, 405);
  const writes = await Promise.all([
    f.call('config/entry', 'PUT', { entry: 'main', animationWeights: { idle: 1, turn: 2, move: 3 } }),
    f.call('config/entry', 'PUT', { entry: 'strict', animationWeights: { idle: 4, turn: 5, move: 6 } }),
  ]);
  assert.deepEqual(
    writes.map((r) => r.status),
    [200, 200],
  );
  assert.deepEqual(JSON.parse(fs.readFileSync(f.userFile, 'utf8')), {
    animationWeights: { idle: 1, turn: 2, move: 3 },
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(role.file, 'utf8')).animationWeights, { idle: 4, turn: 5, move: 6 });
  assert.equal((await f.call('config', 'PUT', { pets: f.base.pets })).status, 200);
  assert.deepEqual(
    JSON.parse(fs.readFileSync(f.userFile, 'utf8')).animationWeights,
    { idle: 1, turn: 2, move: 3 },
    'ordinary settings save must retain the entry patch',
  );
  fs.writeFileSync(f.userFile, '{broken');
  assert.equal(
    (await f.call('config/entry', 'PUT', { entry: 'main', animationWeights: { idle: 1, turn: 2, move: 3 } })).status,
    409,
  );
  assert.equal(fs.readFileSync(f.userFile, 'utf8'), '{broken');
});

test('entry patch also preserves existing unknown nested weight metadata', async (t) => {
  const f = fixture(t);
  const own = f.role('nested', { animationWeights: { idle: 10, turn: 5, move: 45, extension: { retained: true } } });
  assert.equal(
    (await f.call('config/entry', 'PUT', { entry: 'nested', animationWeights: { idle: 30, turn: 0, move: 20 } }))
      .status,
    200,
  );
  assert.deepEqual(JSON.parse(fs.readFileSync(own.file, 'utf8')).animationWeights, {
    idle: 30,
    turn: 0,
    move: 20,
    extension: { retained: true },
  });
});

test('entry patch changes only the selected role, preserving clones and advanced raw fields', async (t) => {
  const f = fixture(t);
  const own = f.role('own', {
    whisperPrompt: 'private persona',
    unknown: { nested: true },
    animationWeights: { idle: 80, turn: 40, move: 0 },
  });
  const other = f.role('other', { animationWeights: { idle: 7, turn: 8, move: 9 } });
  const originalOther = fs.readFileSync(other.file, 'utf8');
  const response = await f.call('config/entry', 'PUT', {
    entry: 'own',
    animationWeights: { idle: 20, turn: 10, move: 30 },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(response.data, { ok: true, entry: 'own', animationWeights: { idle: 20, turn: 10, move: 30 } });
  const saved = JSON.parse(fs.readFileSync(own.file, 'utf8'));
  assert.deepEqual(saved, { ...own.value, animationWeights: { idle: 20, turn: 10, move: 30 } });
  assert.equal(fs.readFileSync(other.file, 'utf8'), originalOther);
  const config = (await f.call('config')).data;
  assert.deepEqual((config.own as Record<string, unknown>).animationWeights, { idle: 20, turn: 10, move: 30 });
  assert.equal(((config.own as Record<string, unknown>).pets as unknown[]).length, 2);
});
