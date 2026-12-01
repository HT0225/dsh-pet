import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = new URL('../../runtime/electron-helper/media-cache.js', import.meta.url);
type MediaInfo = { version: string; size: number; contentType: string };
type Cache = {
  configure(media: Record<string, MediaInfo>): void;
  bind(video: Video, url: string, options?: { isCurrent?: () => boolean }): { cancelPending(): void };
  release(video: Video): void;
  stats(): Promise<{
    entries: number;
    bytes: number;
    available: boolean;
    skipped: number;
    diagnosticsVersion: number;
    storageScope: string;
    countersScope: string;
    limits: { maxBytes: number; maxItemBytes: number; maxEntries: number };
    reasons: Record<string, number>;
  }>;
  clear(): Promise<boolean>;
};
function load(extra: Record<string, unknown> = {}): Cache {
  const context = vm.createContext({
    URL,
    Blob,
    setTimeout,
    clearTimeout,
    location: { href: 'http://pet.test/pet/', origin: 'http://pet.test', protocol: 'http:' },
    ...extra,
  });
  vm.runInContext(fs.readFileSync(source, 'utf8'), context);
  return context.PetMediaCache as Cache;
}
class Video extends EventTarget {
  src = '';
  loads = 0;
  duration = 1;
  loop = false;
  buffered = { length: 1, start: () => 0, end: () => 1 };
  load() {
    this.loads++;
  }
  pause() {}
  removeAttribute(name: string) {
    if (name === 'src') this.src = '';
  }
}
const raw = '/dsh-pet-7340/thumb/main/idle.webm';
const version = 'a'.repeat(64);
const media = { [raw]: { version, size: 3, contentType: 'video/webm' } };
const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

test('诊断区分持久容量和本页计数，数据库不可用有固定原因且不导出认证信息', async () => {
  const cache = load();
  cache.configure(media);
  cache.bind(new Video(), raw + '?token=must-never-export');
  await tick();
  const stats = await cache.stats();
  assert.equal(stats.diagnosticsVersion, 1);
  assert.equal(stats.storageScope, 'current-profile-origin');
  assert.equal(stats.countersScope, 'current-page-session');
  assert.equal(stats.limits.maxItemBytes, 33554432);
  assert.equal(stats.reasons['db-unavailable'], 1);
  assert.equal(JSON.stringify(stats).includes('must-never-export'), false);
});

test('未注册素材按固定原因跳过，诊断刷新不制造额外事件或暴露URL', async () => {
  const cache = load();
  const video = new Video();
  cache.bind(video, raw + '?token=unregistered-secret');
  await tick();
  const first = await cache.stats();
  const second = await cache.stats();
  assert.equal(first.reasons['metadata-missing-or-invalid'], 1);
  assert.equal(second.reasons['metadata-missing-or-invalid'], 1);
  assert.equal(second.skipped, 0, '沿用skipped只统计提升跳过的旧语义');
  assert.equal(JSON.stringify(second).includes('unregistered-secret'), false);
  assert.equal(video.src, raw + '?token=unregistered-secret');
});

test('超32MiB仅报告超限，不阻止原生播放或提前下载', async () => {
  let downloads = 0;
  const cache = load({
    fetch: () => {
      downloads++;
      throw Error('no prefetch');
    },
  });
  cache.configure({ [raw]: { ...media[raw], size: 33554433 } });
  const video = new Video();
  cache.bind(video, raw);
  await tick();
  video.dispatchEvent(new Event('progress'));
  await tick();
  assert.equal((await cache.stats()).reasons['item-too-large'], 1);
  assert.equal(downloads, 0);
  assert.equal(video.src, `http://pet.test${raw}?v=${version}`);
});

test('cache unavailable preserves native streaming and versioned URLs', async () => {
  const cache = load();
  cache.configure(media);
  const video = new Video();
  const lease = cache.bind(video, raw);
  assert.equal(typeof lease.cancelPending, 'function');
  await tick();
  assert.equal(video.src, `http://pet.test${raw}?v=${version}`);
  assert.equal(video.loads, 1);
  lease.cancelPending();
  assert.equal(video.src, `http://pet.test${raw}?v=${version}`);
  cache.release(video);
  assert.equal(video.src, '');
});

test('unregistered and file-origin assets bypass persistent caching', async () => {
  let requests = 0;
  const cache = load({
    location: { href: 'file:///pet/index.html', origin: 'null', protocol: 'file:' },
    fetch: () => {
      requests++;
      throw Error('unexpected fetch');
    },
  });
  cache.configure(media);
  const video = new Video();
  cache.bind(video, 'http://pet.test' + raw);
  await tick();
  assert.equal(video.src, 'http://pet.test' + raw);
  video.dispatchEvent(new Event('progress'));
  assert.equal(requests, 0);
});

test('versioned HTTP failure falls back once to original URL without fetching', async () => {
  let requests = 0;
  const cache = load({
    fetch: () => {
      requests++;
      throw Error('must not prefetch');
    },
  });
  cache.configure(media);
  const video = new Video();
  cache.bind(video, raw);
  await tick();
  video.dispatchEvent(new Event('error'));
  assert.equal(video.src, raw);
  const loads = video.loads;
  video.dispatchEvent(new Event('error'));
  assert.equal(video.loads, loads);
  video.dispatchEvent(new Event('progress'));
  assert.equal(requests, 0);
});

test('blocked IndexedDB is bounded and cancelled lookups cannot overwrite newer binding', async () => {
  const cache = load({ indexedDB: { open: () => ({}) } });
  cache.configure(media);
  const video = new Video();
  cache.bind(video, raw);
  await tick();
  assert.equal(video.src, '');
  const other = 'http://other.test/pet.webm';
  cache.bind(video, other);
  await tick();
  assert.equal(video.src, other);
  await new Promise((resolve) => setTimeout(resolve, 550));
  assert.equal(video.src, other);
  assert.equal(video.loads, 1);
  const stalled = new Video();
  cache.bind(stalled, raw);
  await tick();
  assert.equal(stalled.src, `http://pet.test${raw}?v=${version}`);
});

test('storage denial fails open and clear/stats settle without a database', async () => {
  const cache = load({
    indexedDB: {
      open: () => {
        throw Error('SecurityError');
      },
    },
  });
  cache.configure(media);
  const video = new Video();
  cache.bind(video, raw);
  await tick();
  assert.equal(video.src, `http://pet.test${raw}?v=${version}`);
  assert.equal(await cache.clear(), false);
  const stats = await cache.stats();
  assert.equal(stats.entries, 0);
  assert.equal(stats.bytes, 0);
  assert.equal(stats.available, false);
});

test('only registered same-origin thumb metadata may change a source URL', async () => {
  const cache = load();
  cache.configure({
    '/other.webm': media[raw],
    [raw]: { ...media[raw], version: 'invalid' },
    'http://other.test/dsh-pet-7340/thumb/main/idle.webm': media[raw],
  });
  const video = new Video();
  cache.bind(video, raw);
  await tick();
  assert.equal(video.src, raw);
  cache.configure(media);
  cache.bind(video, raw + '?token=private');
  await tick();
  assert.equal(video.src, `http://pet.test${raw}?token=private&v=${version}`);
});

test('recovered HTTP error is suppressed but final original-URL failure is visible', async () => {
  const cache = load();
  cache.configure(media);
  const video = new Video();
  cache.bind(video, raw);
  await tick();
  let failures = 0;
  video.addEventListener('error', () => {
    failures++;
  });
  video.dispatchEvent(new Event('error'));
  assert.equal(failures, 0);
  video.dispatchEvent(new Event('error'));
  assert.equal(failures, 1);
});

for (const readyEvent of ['loadeddata', 'canplaythrough']) {
  test(`looping video rechecks complete buffering on ${readyEvent} after early progress/suspend`, async () => {
    let downloads = 0;
    const cache = load({
      indexedDB: {
        open: () => {
          throw Error('SecurityError');
        },
      },
      fetch: () => {
        downloads++;
        throw Error('unexpected network-capable work');
      },
    });
    cache.configure(media);
    const video = new Video();
    video.loop = true;
    video.duration = Number.NaN;
    cache.bind(video, raw);
    await tick();
    video.dispatchEvent(new Event('progress'));
    video.duration = 1;
    video.buffered = { length: 1, start: () => 0, end: () => 0.4 };
    video.dispatchEvent(new Event('suspend'));
    await tick();
    assert.equal((await cache.stats()).skipped, 0, 'early events must not attempt an incomplete copy');
    video.buffered = { length: 1, start: () => 0, end: () => 1 };
    video.dispatchEvent(new Event(readyEvent));
    await tick();
    assert.equal((await cache.stats()).skipped, 1, 'complete readiness event must attempt optional storage');
    video.dispatchEvent(new Event(readyEvent));
    video.dispatchEvent(new Event('progress'));
    await tick();
    assert.equal((await cache.stats()).skipped, 1, 'repeated readiness events cannot enqueue duplicate copies');
    assert.equal(downloads, 0, 'storage denial must not trigger a media fetch');
    assert.equal(video.src, `http://pet.test${raw}?v=${version}`);
  });
}

test('cancelPending and isCurrent discard pending source resolution', async () => {
  const cache = load();
  cache.configure(media);
  const first = new Video();
  cache.bind(first, raw).cancelPending();
  const second = new Video();
  cache.bind(second, raw, { isCurrent: () => false });
  await tick();
  assert.equal(first.loads, 0);
  assert.equal(second.loads, 0);
});
