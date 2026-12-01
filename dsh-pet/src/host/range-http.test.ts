/** Public HTTP contract; every config and media file belongs to an isolated temporary HOME. */
import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs, { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { createServer, get, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { open, type FileHandle } from 'node:fs/promises';
import { setImmediate as yieldTurn } from 'node:timers/promises';
import { apply } from './index.ts';

describe('media metadata and streaming HTTP', () => {
  const URL_ROOT = '/dsh-pet-7340';
  const VIDEO = URL_ROOT + '/thumb/role/idle.webm';
  // SHA256('abc'), independent published SHA-256 test vector.
  const ABC = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
  let dir: string;
  let file: string;
  let origin: string;
  let server: Server;
  let savedHome: string | undefined;
  let originalRead: typeof fs.readFileSync;
  const dispose: Array<() => void> = [];

  before(async () => {
    dir = mkdtempSync(join(tmpdir(), 'pet-media-http-'));
    savedHome = process.env.DSH_HOME;
    process.env.DSH_HOME = join(dir, 'home');
    const root = join(process.env.DSH_HOME, 'dsh-pet');
    const own = join(root, 'characters', 'role', 'animations');
    mkdirSync(own, { recursive: true });
    writeFileSync(
      join(root, 'main-config.jsonc'),
      JSON.stringify({
        pets: [{ id: 'main', name: 'fixture', display: 'none', balanceEnabled: false, whisperEnabled: false }],
      }),
    );
    file = join(own, 'idle.webm');
    writeFileSync(file, 'abc');
    // Whole seconds can be restored exactly on every supported filesystem; test ctime, not rounding.
    const timestamp = new Date(Math.floor(Date.now() / 1000) * 1000 - 120_000);
    fs.utimesSync(file, timestamp, timestamp);
    for (const name of ['turn', 'drag', 'click', 'move', 'category', 'event'])
      writeFileSync(join(own, name + '.webm'), name);
    writeFileSync(join(own, 'idle.mov'), 'abc');
    writeFileSync(join(own, 'unlisted.webm'), 'not configured');
    mkdirSync(join(root, 'pet', 'shared-role-animation'), { recursive: true });
    writeFileSync(join(root, 'pet', 'shared-role-animation', 'idle.webm'), 'abc');
    mkdirSync(join(root, 'main-animation', 'webm'), { recursive: true });
    writeFileSync(join(root, 'main-animation', 'webm', 'missing.webm'), 'must not borrow');
    writeFileSync(
      join(root, 'characters', 'role', 'config.json'),
      JSON.stringify({
        pets: [
          { id: 'role', display: 'none' },
          { id: 'copy', display: 'none' },
          { id: 'other', assetRoot: 'missing', display: 'none' },
          { id: 'shared', name: 'shared fixture', assetRoot: 'shared-role', display: 'none' },
        ],
        animations: {
          idle: ['idle', 'missing', '../escape'],
          turn: ['turn'],
          drag: ['drag'],
          clicks: ['click'],
          moves: { default: {}, actions: [{ name: 'move' }] },
          categories: [{ id: 'group', actions: ['category', 'idle'] }],
          events: { balance: [['event', 'idle']] },
        },
      }),
    );
    originalRead = fs.readFileSync;
    const base = originalRead(new URL('../../assets/config.jsonc', import.meta.url), 'utf8');
    const defaultFile = new URL('../assets/config.jsonc', import.meta.url);
    // Source imports resolve PACKAGE_ROOT to src; adapt only the repository default, never a user's config.
    fs.readFileSync = ((path: fs.PathOrFileDescriptor, ...args: unknown[]) =>
      String(path) === fileURLToPath(defaultFile)
        ? base
        : Reflect.apply(originalRead, fs, [path, ...args])) as typeof fs.readFileSync;
    syncBuiltinESMExports();
    let handler: (req: unknown, res: unknown) => Promise<void>;
    const noop = () => {};
    apply({
      effect: (fn: () => unknown) => {
        const cleanup = fn();
        if (typeof cleanup === 'function') dispose.push(cleanup as () => void);
        return cleanup;
      },
      on: () => noop,
      webServer: {
        register: (spec: { handler: typeof handler }) => {
          handler = spec.handler;
          return noop;
        },
      },
      logger: { warn: noop, info: noop, error: noop },
      agentDefaultModel: { currentSelection: () => ({ provider: 'no-provider' }) },
    });
    server = createServer((req, res) => void handler(req, res));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert.ok(address && typeof address !== 'string');
    origin = 'http://127.0.0.1:' + address.port;
  });

  after(async () => {
    for (const cleanup of dispose) cleanup();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.readFileSync = originalRead;
    syncBuiltinESMExports();
    if (savedHome === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = savedHome;
    // Verify the exact fixture target before recursive cleanup.
    assert.ok(dir && dir.startsWith(join(tmpdir(), 'pet-media-http-')));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test('GET metadata hashes every configured animation for each instance root, without borrowing or writing', async () => {
    const response = await fetch(origin + URL_ROOT + '/config/meta');
    assert.equal(response.status, 200);
    const meta = await response.json();
    assert.deepEqual(meta.media?.[VIDEO], { version: ABC, size: 3, contentType: 'video/webm' });
    for (const name of ['turn', 'drag', 'click', 'move', 'category', 'event'])
      assert.ok(meta.media[URL_ROOT + '/thumb/role/' + name + '.webm'], name);
    assert.deepEqual(meta.media[URL_ROOT + '/thumb/role/idle.mov'], {
      version: ABC,
      size: 3,
      contentType: 'video/quicktime',
    });
    assert.equal(
      Object.keys(meta.media).length,
      9,
      'duplicate instances/names are one entry; only configured existing own files',
    );
    assert.deepEqual(meta.media[URL_ROOT + '/thumb/shared-role/idle.webm'], {
      version: ABC,
      size: 3,
      contentType: 'video/webm',
    });
    assert.match(response.headers.get('cache-control') || '', /no-store/);
    assert.equal((await fetch(origin + URL_ROOT + '/config/meta', { method: 'POST' })).status, 405);
  });

  test('video validators and versioned keys preserve streaming, partial ranges and stale-key safety', async () => {
    const initial = await fetch(origin + VIDEO);
    assert.equal(await initial.text(), 'abc');
    const etag = initial.headers.get('etag');
    const modified = initial.headers.get('last-modified');
    assert.equal(etag, '"' + ABC + '"');
    assert.ok(modified);
    assert.match(initial.headers.get('cache-control') || '', /private/);
    assert.match(initial.headers.get('cache-control') || '', /no-cache/);
    assert.match(initial.headers.get('vary') || '', /Cookie/i);
    assert.equal(initial.headers.get('accept-ranges'), 'bytes');
    for (const condition of [etag!, 'W/' + etag, '"other", W/' + etag, '*']) {
      const unchanged = await fetch(origin + VIDEO, { headers: { 'If-None-Match': condition, Range: 'bytes=1-' } });
      assert.equal(unchanged.status, 304);
      assert.equal(await unchanged.text(), '');
      assert.equal(unchanged.headers.get('etag'), etag);
    }
    const immutable = await fetch(origin + VIDEO + '?v=' + ABC, { headers: { Range: 'bytes=0-' } });
    assert.equal(
      immutable.status,
      200,
      'Chrome caches first complete stream; only full 0-EOF Range is equivalent to 200',
    );
    assert.equal(immutable.headers.get('content-range'), null);
    assert.match(immutable.headers.get('cache-control') || '', /private.*immutable/);
    assert.equal(await immutable.text(), 'abc');
    for (const condition of [etag!]) {
      const partial = await fetch(origin + VIDEO, { headers: { Range: 'bytes=1-2', 'If-Range': condition } });
      assert.equal(partial.status, 206);
      assert.equal(partial.headers.get('content-range'), 'bytes 1-2/3');
      assert.equal(await partial.text(), 'bc');
    }
    for (const condition of ['"other"', 'W/' + etag, modified!, 'Thu, 01 Jan 1970 00:00:00 GMT', 'invalid']) {
      const complete = await fetch(origin + VIDEO, { headers: { Range: 'bytes=1-', 'If-Range': condition } });
      assert.equal(complete.status, 200);
      assert.equal(await complete.text(), 'abc');
    }
    const impossible = await fetch(origin + VIDEO, { headers: { Range: 'bytes=3-' } });
    assert.equal(impossible.status, 416);
    assert.equal(impossible.headers.get('content-range'), 'bytes */3');
    assert.equal(await impossible.text(), '');
    const mismatch = await fetch(origin + VIDEO + '?v=' + '0'.repeat(64), { headers: { 'If-None-Match': '*' } });
    assert.equal(mismatch.status, 409, 'version mismatch must win over conditional not-modified');
    assert.match(mismatch.headers.get('cache-control') || '', /no-store/);
    assert.notEqual(await mismatch.text(), 'abc');

    const oldStat = fs.statSync(file);
    const oldFingerprint = fs.statSync(file, { bigint: true });
    writeFileSync(file, 'xyz');
    fs.utimesSync(file, oldStat.atime, oldStat.mtime); // identical name/size/restored mtime: ctime must invalidate.
    const overwritten = fs.statSync(file, { bigint: true });
    assert.equal(overwritten.size, oldFingerprint.size);
    assert.equal(overwritten.mtimeNs, oldFingerprint.mtimeNs);
    assert.notEqual(overwritten.ctimeNs, oldFingerprint.ctimeNs);
    const meta = await (await fetch(origin + URL_ROOT + '/config/meta')).json();
    assert.notEqual(meta.media[VIDEO].version, ABC);
    assert.equal(meta.media[VIDEO].size, 3);
    const stale = await fetch(origin + VIDEO + '?v=' + ABC);
    assert.equal(stale.status, 409);
    assert.match(stale.headers.get('cache-control') || '', /no-store/);
    assert.notEqual(await stale.text(), 'xyz');
    const fresh = await fetch(origin + VIDEO + '?v=' + meta.media[VIDEO].version);
    assert.equal(await fresh.text(), 'xyz');
    assert.equal(fresh.headers.get('etag'), '"' + meta.media[VIDEO].version + '"');
  });

  test('oversize media safely keeps native partial playback but cannot become a versioned cache key', async () => {
    const own = join(file, '..');
    const huge = join(own, 'huge.webm');
    writeFileSync(huge, 'abc');
    fs.truncateSync(huge, 32 * 1024 * 1024 + 1);
    const configFile = join(own, '..', 'config.json');
    const conf = JSON.parse(originalRead(configFile, 'utf8'));
    conf.animations.idle.push('huge');
    writeFileSync(configFile, JSON.stringify(conf));
    const meta = await (await fetch(origin + URL_ROOT + '/config/meta')).json();
    const url = URL_ROOT + '/thumb/role/huge.webm';
    assert.equal(meta.media[url], undefined);
    const partial = await fetch(origin + url, { headers: { Range: 'bytes=0-2' } });
    assert.equal(partial.status, 206);
    assert.equal(await partial.text(), 'abc');
    assert.equal(partial.headers.get('etag'), null);
    assert.match(partial.headers.get('cache-control') || '', /no-store/);
    const versioned = await fetch(origin + url + '?v=' + ABC);
    assert.equal(versioned.status, 409);
    assert.match(versioned.headers.get('cache-control') || '', /no-store/);
  });

  test('replacement after response headers cannot change the versioned Range body descriptor', async () => {
    const own = join(file, '..');
    const path = join(own, 'atomic.webm');
    const next = join(own, 'next.webm');
    writeFileSync(path, Buffer.alloc(1024 * 1024, 0x61));
    writeFileSync(next, Buffer.alloc(1024 * 1024, 0x62));
    const configFile = join(own, '..', 'config.json');
    const conf = JSON.parse(originalRead(configFile, 'utf8'));
    conf.animations.idle.push('atomic');
    writeFileSync(configFile, JSON.stringify(conf));
    const url = URL_ROOT + '/thumb/role/atomic.webm';
    const meta = await (await fetch(origin + URL_ROOT + '/config/meta')).json();
    const version = meta.media[url].version;
    await new Promise<void>((resolve, reject) => {
      const request = get(origin + url + '?v=' + version, { headers: { Range: 'bytes=1-' } }, (response) => {
        try {
          assert.equal(response.statusCode, 206);
          assert.equal(response.headers.etag, '"' + version + '"');
          fs.renameSync(path, path + '.old');
          fs.renameSync(next, path);
        } catch (error) {
          response.destroy();
          reject(error);
          return;
        }
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          try {
            assert.deepEqual(Buffer.concat(chunks), Buffer.alloc(1024 * 1024 - 1, 0x61));
            resolve();
          } catch (error) {
            reject(error);
          }
        });
      });
      request.on('error', reject);
    });
    assert.equal((await fetch(origin + url + '?v=' + version)).status, 409);
  });

  test('in-place mutation during a versioned full stream fails incomplete instead of caching under the old hash', async () => {
    const own = join(file, '..');
    const path = join(own, 'atomic.webm');
    writeFileSync(path, Buffer.alloc(8 * 1024 * 1024, 0x61));
    const url = URL_ROOT + '/thumb/role/atomic.webm';
    const meta = await (await fetch(origin + URL_ROOT + '/config/meta')).json();
    await new Promise<void>((resolve, reject) => {
      const request = get(origin + url + '?v=' + meta.media[url].version, (response) => {
        let changed = false;
        response.on('data', () => {
          if (!changed) {
            changed = true;
            writeFileSync(path, Buffer.alloc(8 * 1024 * 1024, 0x62));
          }
        });
        response.on('aborted', resolve);
        response.on('error', resolve);
        response.on('end', () => reject(new Error('changed versioned stream must not complete its cache entry')));
      });
      request.on('error', reject);
    });
  });

  test('client cancellation does not block a subsequent native seek', async () => {
    const url = URL_ROOT + '/thumb/role/huge.webm';
    await new Promise<void>((resolve, reject) => {
      const request = get(origin + url, (response) => {
        response.once('data', () => {
          response.destroy();
          resolve();
        });
        response.once('error', reject);
      });
      request.on('error', reject);
    });
    const seek = await fetch(origin + url, { headers: { Range: 'bytes=0-2' } });
    assert.equal(seek.status, 206);
    assert.equal(await seek.text(), 'abc');
  });

  test('cold metadata hashing is byte-bounded; later scans reuse fingerprints and fill omitted entries', async () => {
    const root = join(file, '..', '..', '..', 'zz-budget');
    const own = join(root, 'animations');
    mkdirSync(own, { recursive: true });
    const names = Array.from({ length: 9 }, (_, i) => 'part' + i);
    for (const name of names) {
      const path = join(own, name + '.webm');
      writeFileSync(path, '');
      fs.truncateSync(path, 32 * 1024 * 1024);
    }
    writeFileSync(
      join(root, 'config.json'),
      JSON.stringify({
        pets: [{ id: 'zz-budget', name: 'fixture', display: 'none', balanceEnabled: false, whisperEnabled: false }],
        animations: {
          idle: names,
          turn: [],
          drag: [],
          clicks: [],
          moves: { default: {}, actions: [] },
          categories: [],
          events: { balance: ['part0'] },
        },
      }),
    );
    const count = (media: Record<string, unknown>) =>
      Object.keys(media).filter((key) => key.includes('/zz-budget/')).length;
    const first = await (await fetch(origin + URL_ROOT + '/config/meta')).json();
    assert.ok(count(first.media) > 0 && count(first.media) <= 8, 'one request cannot hash nine 32MiB files');
    const warm = await (await fetch(origin + URL_ROOT + '/config/meta')).json();
    assert.equal(
      count(warm.media),
      9,
      'cached hashes leave the next scan budget available for previously omitted files',
    );
  });

  test('metadata failure is optional and never breaks config paths or native playback', async () => {
    const configFile = join(file, '..', '..', 'config.json');
    const raw = originalRead(configFile, 'utf8');
    const conf = JSON.parse(raw);
    conf.animations.moves.actions = [null];
    writeFileSync(configFile, JSON.stringify(conf));
    try {
      const response = await fetch(origin + URL_ROOT + '/config/meta');
      assert.equal(response.status, 200);
      const meta = await response.json();
      assert.ok(meta.user && meta.default && meta.previews);
      assert.deepEqual(meta.media, {});
      const native = await fetch(origin + VIDEO);
      assert.equal(await native.text(), 'xyz');
    } finally {
      writeFileSync(configFile, raw);
    }
  });

  function coldRole(name: string): string {
    const root = join(file, '..', '..', '..', name);
    const own = join(root, 'animations');
    mkdirSync(own, { recursive: true });
    for (const action of ['first', 'second'])
      writeFileSync(join(own, action + '.webm'), Buffer.alloc(1024 * 1024, 0x61));
    writeFileSync(
      join(root, 'config.json'),
      JSON.stringify({
        pets: [{ id: name, name: 'gate fixture', display: 'none', balanceEnabled: false, whisperEnabled: false }],
        animations: {
          idle: ['first', 'second'],
          turn: [],
          drag: [],
          clicks: [],
          moves: { default: {}, actions: [] },
          categories: [],
          events: { balance: ['first'] },
        },
      }),
    );
    return root;
  }

  async function within<T>(promise: Promise<T>, message: string, ms = 1500): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        promise,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error(message)), ms);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  test('cold metadata read gate does not hold the serialized config snapshot queue', async (t) => {
    coldRole('aa-queue-gate');
    const userFile = join(file, '..', '..', '..', '..', 'main-config.jsonc');
    const originalConfig = originalRead(userFile, 'utf8');
    const probe = await open(file, 'r');
    const prototype = Object.getPrototypeOf(probe) as FileHandle;
    await probe.close();
    const original = prototype.read;
    let entered!: () => void;
    const reading = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let gated = false;
    t.mock.method(prototype, 'read', async function (this: FileHandle, ...args: unknown[]) {
      if (!gated) {
        gated = true;
        entered();
        await gate;
      }
      return Reflect.apply(original, this, args);
    });
    const metadata = fetch(origin + URL_ROOT + '/config/meta');
    let config: Promise<Response> | undefined;
    try {
      await within(reading, 'cold metadata must reach FileHandle.read');
      config = fetch(origin + URL_ROOT + '/config');
      const response = await within(config, 'GET config was blocked behind cold media hash');
      assert.equal(response.status, 200);
      const current = await response.json();
      assert.ok(current.main);
      writeFileSync(join(userFile, '..', 'main-animation', 'webm', 'new-main.webm'), 'abc');
      const updated = await within(
        fetch(origin + URL_ROOT + '/config/file', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            pets: current.main.pets,
            animations: { ...current.main.animations, idle: ['new-main'] },
          }),
        }),
        'config write was blocked behind cold media hash',
      );
      assert.equal(updated.status, 200);
      await updated.arrayBuffer();
      const afterWrite = await within(fetch(origin + URL_ROOT + '/config'), 'config read after write was blocked');
      assert.deepEqual((await afterWrite.json()).main.animations.idle, ['new-main']);
      release();
      const snapshot = await (await metadata).json();
      assert.equal(
        snapshot.media[URL_ROOT + '/thumb/main/new-main.webm'],
        undefined,
        'scan must use the pre-write queued snapshot',
      );
    } finally {
      release();
      const response = await metadata;
      if (!response.bodyUsed) await response.arrayBuffer();
      if (config) {
        const response = await config;
        if (!response.bodyUsed) await response.arrayBuffer();
      }
      writeFileSync(userFile, originalConfig);
    }
  });

  test('disconnecting metadata stops additional hash reads and releases the opened descriptor', async (t) => {
    coldRole('aa-abort-gate');
    const probe = await open(file, 'r');
    const prototype = Object.getPrototypeOf(probe) as FileHandle;
    await probe.close();
    const originalReadHandle = prototype.read;
    let entered!: () => void;
    const reading = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let closed!: () => void;
    const released = new Promise<void>((resolve) => {
      closed = resolve;
    });
    let heldFd: number | undefined;
    let reads = 0;
    t.mock.method(prototype, 'read', async function (this: FileHandle, ...args: unknown[]) {
      if (heldFd === undefined || this.fd === heldFd) reads += 1;
      if (heldFd === undefined) {
        heldFd = this.fd;
        const originalClose = this.close;
        t.mock.method(this, 'close', async function (this: FileHandle) {
          await Reflect.apply(originalClose, this, []);
          closed();
        });
        entered();
        await gate;
      }
      return Reflect.apply(originalReadHandle, this, args);
    });
    let disconnected!: () => void;
    const connectionClosed = new Promise<void>((resolve) => {
      disconnected = resolve;
    });
    server.once('request', (_req, res) => res.once('close', disconnected));
    const request = get(origin + URL_ROOT + '/config/meta');
    request.on('error', () => {}); // expected ECONNRESET when intentionally aborting before response headers
    try {
      await within(reading, 'metadata must start its cold read');
      request.destroy();
      await within(connectionClosed, 'server response must observe client disconnect');
      const foreground = await within(
        fetch(origin + URL_ROOT + '/thumb/aa-abort-gate/second.webm'),
        'cancelled metadata must not cancel or occupy both foreground hash slots',
      );
      assert.equal(foreground.status, 200);
      assert.match(foreground.headers.get('etag') || '', /^"[a-f0-9]{64}"$/);
      assert.deepEqual(Buffer.from(await foreground.arrayBuffer()), Buffer.alloc(1024 * 1024, 0x61));
      release();
      await within(released, 'cancelled metadata must close its own descriptor');
      await yieldTurn();
      assert.equal(reads, 1, 'do not continue hash chunks or open/hash later assets after response close');
      const config = await fetch(origin + URL_ROOT + '/config');
      assert.equal(config.status, 200);
      await config.arrayBuffer();
    } finally {
      release();
      request.destroy();
    }
  });

  test('metadata deadline returns old paths and partial media even while a cold read is still gated', async (t) => {
    coldRole('aa-00-deadline');
    const probe = await open(file, 'r');
    const prototype = Object.getPrototypeOf(probe) as FileHandle;
    await probe.close();
    const original = prototype.read;
    let entered!: () => void;
    const reading = new Promise<void>((resolve) => {
      entered = resolve;
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let closed!: () => void;
    const released = new Promise<void>((resolve) => {
      closed = resolve;
    });
    let heldFd: number | undefined;
    let reads = 0;
    t.mock.method(prototype, 'read', async function (this: FileHandle, ...args: unknown[]) {
      reads += 1;
      if (heldFd === undefined) {
        heldFd = this.fd;
        const close = this.close;
        t.mock.method(this, 'close', async function (this: FileHandle) {
          await Reflect.apply(close, this, []);
          closed();
        });
        entered();
        await gate;
      }
      return Reflect.apply(original, this, args);
    });
    const metadata = fetch(origin + URL_ROOT + '/config/meta');
    try {
      await within(reading, 'deadline fixture must reach a cold read');
      const response = await within(metadata, 'metadata deadline must not wait for a gated OS read', 6500);
      assert.equal(response.status, 200);
      const snapshot = await response.json();
      assert.ok(snapshot.user && snapshot.default && snapshot.previews);
      assert.deepEqual(snapshot.media, {});
      const next = await within(
        fetch(origin + URL_ROOT + '/config/meta'),
        'a detached scan must not spawn another cold scan',
      );
      assert.equal(next.status, 200);
      assert.deepEqual((await next.json()).media, {});
    } finally {
      release();
      await within(released, 'timed out scan must close fd after its in-flight read settles');
      await yieldTurn();
    }
    assert.equal(reads, 1, 'timed out scan must not issue a second read or warm the aborted hash');
  });

  test('metadata manifest never exceeds 512 entries', async () => {
    const root = join(file, '..', '..', '..', 'zz-many');
    const own = join(root, 'animations');
    mkdirSync(own, { recursive: true });
    const names = Array.from({ length: 520 }, (_, i) => 'item' + i);
    for (const name of names) writeFileSync(join(own, name + '.webm'), 'abc');
    writeFileSync(
      join(root, 'config.json'),
      JSON.stringify({
        pets: [{ id: 'zz-many', name: 'fixture', display: 'none', balanceEnabled: false, whisperEnabled: false }],
        animations: {
          idle: names,
          turn: [],
          drag: [],
          clicks: [],
          moves: { default: {}, actions: [] },
          categories: [],
          events: { balance: ['item0'] },
        },
      }),
    );
    const meta = await (await fetch(origin + URL_ROOT + '/config/meta')).json();
    assert.equal(Object.keys(meta.media).length, 512);
  });
});
