#!/usr/bin/env node
// Actual runtime HTTP/state -> DOM contract. Only ephemeral localhost fixtures; no user config or model calls.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const project = resolve(import.meta.dirname, '..');
const runtime = resolve(project, 'runtime/electron-helper');
const evidence = resolve(project, '../.tools');
const choice = process.argv.find((value) => value.startsWith('--case='))?.slice(7) || 'all';
const cases = ['missing', 'empty', 'with-pool', 'sleeping'];
assert.ok(choice === 'all' || cases.includes(choice), 'Unknown --case');
const selected = choice === 'all' ? cases : [choice];
const idle = '待机呼吸休闲';
const walking = 'fixture-walk';
const voice = 'fixture-own-voice';
const picture = 'fixture-picture';
const videoBytes = readFileSync(resolve(project, 'assets/webm', idle + '.webm'));
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jKJ0AAAAASUVORK5CYII=',
  'base64',
);
const allowedFiles = new Set([
  'index.html',
  'shared-core.js',
  'constants.js',
  'sprite.js',
  'events.js',
  'renderer.js',
  'media-cache.js',
]);
const securityPolicy = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "font-src 'self' data:",
].join('; ');

async function readBody(req) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    assert.ok(bytes <= 4096, 'Fixture body limit exceeded');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString() || '{}');
}

function createFixture(kind) {
  const reply = 'say-private-check-' + kind + ' 中文回复';
  const hasPool = kind === 'with-pool';
  const state = {
    sections: {},
    pets: { fixture: { say: { counter: 0, data: null }, anim: { counter: 0, data: null } } },
  };
  const counts = { state: 0, chat: 0, broadcast: 0, anim: 0, image: 0, whisper: 0 };
  const config = {
    main: {
      pets: [
        {
          id: 'fixture',
          name: '隔离气泡角色',
          size: 260,
          display: 'web',
          mode: 'idle',
          fixedEnabled: true,
          whisperEnabled: false,
          balanceEnabled: false,
          position: { corner: 'top-left', marginX: 500, marginY: 250 },
          menuItems: [],
          menuStyle: {},
        },
      ],
      animations: {
        idle: [idle],
        turn: [idle],
        drag: [idle],
        clicks: [idle],
        moves: {
          default: { minDist: 300, maxDist: 300, margin: 20, leadSec: 0, tailSec: 0 },
          actions: [{ name: walking }],
        },
        categories: [{ id: '小动作', weight: 100, actions: [idle] }],
        events: {
          balance: Array(6).fill(idle),
          ...(hasPool ? { whisper: [voice] } : kind === 'empty' ? { whisper: [] } : {}),
        },
      },
      animationWeights: { idle: 100, turn: 0, move: 0 },
      physics: {
        gravity: 1400,
        restitution: 0.78,
        groundFriction: 2.5,
        throwPower: 1,
        ceilingBounce: true,
        petCollision: false,
      },
      clickSoundEnabled: false,
    },
  };
  const say = (text = reply, image = picture) => {
    state.pets.fixture.say = { counter: state.pets.fixture.say.counter + 1, data: { text, image } };
  };
  const json = (res, value) => {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(value));
  };
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://127.0.0.1');
      if (url.pathname === '/dsh-pet-7340/config') return json(res, config);
      if (url.pathname === '/dsh-pet-7340/config/meta') return json(res, { media: {}, previews: {} });
      if (url.pathname === '/dsh-pet-7340/state') {
        counts.state++;
        return json(res, state);
      }
      if (url.pathname === '/dsh-pet-7340/chat' && req.method === 'POST') {
        await readBody(req);
        counts.chat++;
        say();
        return json(res, { ok: true });
      }
      if (url.pathname === '/dsh-pet-7340/broadcast' && req.method === 'POST') {
        const body = await readBody(req);
        counts.broadcast++;
        say(body.text, body.image);
        return json(res, { ok: true });
      }
      if (url.pathname === '/dsh-pet-7340/anim' && req.method === 'POST') {
        const body = await readBody(req);
        counts.anim++;
        state.pets.fixture.anim = { counter: state.pets.fixture.anim.counter + 1, data: { name: body.name } };
        return json(res, { ok: true });
      }
      if (url.pathname === '/dsh-pet-7340/whisper') {
        counts.whisper++;
        res.writeHead(500);
        return res.end();
      }
      if (url.pathname === '/dsh-pet-7340/pic/memes/main/' + picture + '.png') {
        counts.image++;
        res.writeHead(200, { 'content-type': 'image/png' });
        return res.end(png);
      }
      if (
        [idle, walking, voice].some(
          (name) => url.pathname === '/dsh-pet-7340/thumb/main/' + encodeURIComponent(name) + '.webm',
        )
      ) {
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
        const start = range ? Number(range[1]) : 0;
        const end = range?.[2] ? Math.min(Number(range[2]), videoBytes.length - 1) : videoBytes.length - 1;
        const partial = start > 0 || end < videoBytes.length - 1;
        res.writeHead(partial ? 206 : 200, {
          'content-type': 'video/webm',
          'content-length': end - start + 1,
          'accept-ranges': 'bytes',
          'cache-control': 'no-store',
          ...(partial ? { 'content-range': `bytes ${start}-${end}/${videoBytes.length}` } : {}),
        });
        return res.end(videoBytes.subarray(start, end + 1));
      }
      const file =
        url.pathname === '/pet/' ? 'index.html' : url.pathname.startsWith('/pet/') ? url.pathname.slice(5) : '';
      if (allowedFiles.has(file)) {
        res.writeHead(200, {
          'content-type': file.endsWith('.html') ? 'text/html' : 'application/javascript',
          'cache-control': 'no-store',
          'content-security-policy': securityPolicy,
        });
        return res.end(readFileSync(resolve(runtime, file)));
      }
      res.writeHead(404);
      res.end();
    } catch {
      res.writeHead(500);
      res.end();
    }
  });
  return { server, reply, counts };
}

function rootX(page) {
  return page.evaluate(() => document.querySelector('.pet-stage').parentElement.getBoundingClientRect().x);
}
async function advanceVideo(page) {
  await page.evaluate(() => {
    const v = document.querySelector('video.is-front');
    v.currentTime = Math.min(v.currentTime + v.duration * 0.15, v.duration * 0.8);
  });
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
}

async function runCase(browser, kind) {
  const fixture = createFixture(kind);
  let context;
  const errors = [];
  const consoleLines = [];
  const foreign = [];
  try {
    await new Promise((done) => fixture.server.listen(0, '127.0.0.1', done));
    const base = 'http://127.0.0.1:' + fixture.server.address().port;
    context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => consoleLines.push(message.text()));
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.origin !== base && !['data:', 'blob:'].includes(url.protocol)) foreign.push(url.origin);
    });
    const stateResponse = () =>
      page.waitForResponse((response) => new URL(response.url()).pathname === '/dsh-pet-7340/state');
    await page.goto(base + '/pet/');
    await page.waitForFunction(() => {
      const v = document.querySelector('video.is-front');
      return v && v.readyState >= 2 && !v.paused;
    });
    await (await stateResponse()).finished(); // Next poll proves the initial counter baseline was already consumed.
    const post = async (path, body) => {
      const response = await fetch(base + '/dsh-pet-7340/' + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(response.status, 200);
    };
    if (kind === 'sleeping') {
      await page.keyboard.press('s');
      await page.waitForFunction(() => document.querySelector('video.is-front')?.loop === true);
      const delivery = stateResponse();
      await post('broadcast', { pet: 'fixture', text: fixture.reply, image: picture });
      const delivered = await delivery;
      assert.equal((await delivered.json()).pets.fixture.say.counter, 1);
      await delivered.finished();
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
      assert.equal(await page.locator('.pet-bubble.is-on').count(), 0);
      assert.equal(fixture.counts.image, 0);
      assert.equal(fixture.counts.whisper, 0);
      assert.deepEqual(errors, []);
      assert.deepEqual(foreign, []);
      return { case: kind, stateDelivered: true, bubbleSuppressed: true, imageRequests: 0 };
    }
    await post('anim', { pet: 'fixture', name: walking });
    await page.waitForFunction((name) => {
      const v = document.querySelector('video.is-front');
      return v && v.readyState >= 2 && !v.paused && decodeURIComponent(v.src).endsWith('/' + name + '.webm');
    }, walking);
    await page.evaluate(() => {
      const v = document.querySelector('video.is-front');
      v.playbackRate = 0.1;
      window.__sayCheckFront = v;
      window.__sayCheckSrc = v.src;
    });
    const movingX = await rootX(page);
    await advanceVideo(page);
    assert.ok(Math.abs((await rootX(page)) - movingX) >= 1, 'Fixture must be visibly moving before reply');
    if (kind === 'missing') {
      await page.evaluate(() => PetShared.mountChatDialog({ petId: 'fixture', x: 100, y: 100 }));
      await page.locator('.dsh-pet-chat-input').fill('isolated chat input');
      await page.keyboard.press('Enter');
      await page.waitForFunction(() => !document.querySelector('.dsh-pet-chat'));
    } else {
      await post('broadcast', { pet: 'fixture', text: fixture.reply, image: picture });
    }
    await page.waitForFunction(
      (text) => document.querySelector('.pet-bubble.is-on .pet-bub-row')?.textContent === text,
      fixture.reply,
      { timeout: 4000 },
    );
    const appearedAt = await page.evaluate(() => performance.now());
    await page.waitForFunction(() => {
      const img = document.querySelector('.pet-bubble.is-on img.pet-bub-img');
      return img && img.complete && img.naturalWidth > 0;
    });
    const before = await rootX(page);
    if (kind === 'with-pool') {
      await page.waitForFunction(
        (name) => decodeURIComponent(document.querySelector('video.is-front').src).endsWith('/' + name + '.webm'),
        voice,
      );
      await advanceVideo(page);
      assert.ok(Math.abs((await rootX(page)) - before) <= 1, 'Own voice animation must stop the previous move');
    } else {
      assert.equal(
        await page.evaluate(() => document.querySelector('video.is-front') === window.__sayCheckFront),
        true,
      );
      assert.equal(
        await page.evaluate(() => document.querySelector('video.is-front').src === window.__sayCheckSrc),
        true,
      );
      await advanceVideo(page);
      assert.ok(Math.abs((await rootX(page)) - before) >= 1, 'No-animation reply must leave the current move running');
    }
    let observedLifetimeMs;
    if (kind === 'missing') {
      await page.waitForFunction(() => !document.querySelector('.pet-bubble.is-on'), null, { timeout: 12000 });
      observedLifetimeMs = Math.round((await page.evaluate(() => performance.now())) - appearedAt);
      assert.ok(
        observedLifetimeMs >= 9500 && observedLifetimeMs <= 11500,
        'Bubble lifetime must remain approximately 10 seconds',
      );
    }
    assert.ok(
      !consoleLines.some((line) => line.includes('say-private-check-')),
      'Runtime logs must not contain reply bodies',
    );
    assert.equal(
      fixture.counts.whisper,
      0,
      'No automatic whisper/model generation is enabled by this presentation change',
    );
    assert.ok(fixture.counts.image >= 1);
    assert.deepEqual(errors, []);
    assert.deepEqual(foreign, []);
    return {
      case: kind,
      delivery: kind === 'missing' ? 'chat-state' : 'broadcast-state',
      textAndImageVisible: true,
      animation: kind === 'with-pool' ? 'own-voice' : 'unchanged',
      movement: kind === 'with-pool' ? 'stopped' : 'continues',
      ...(observedLifetimeMs === undefined ? {} : { observedLifetimeMs }),
      chatRequests: fixture.counts.chat,
      imageRequests: fixture.counts.image,
      automaticWhisperRequests: 0,
    };
  } finally {
    await context?.close();
    fixture.server.closeAllConnections();
    await new Promise((done) => fixture.server.close(done));
  }
}

let browser;
try {
  browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const results = [];
  for (const kind of selected) results.push(await runCase(browser, kind));
  const report = {
    capturedAt: new Date().toISOString(),
    result: 'PASS',
    productionRequests: 0,
    userConfigWrites: 0,
    nativeWindowsImeOrElectronVerified: false,
    results,
  };
  mkdirSync(evidence, { recursive: true });
  const file = resolve(evidence, 'stage2-say-bubble-' + choice + '-' + Date.now() + '.json');
  writeFileSync(file, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ evidence: file, ...report }, null, 2));
} finally {
  await browser?.close();
}
