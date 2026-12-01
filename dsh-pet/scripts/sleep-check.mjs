// Owned sleep contract: actual HTTP runtime, S/reload keys and public HTMLVideoElement events.
// All endpoints/profile are isolated. No production config, models, Electron or private PetSprite APIs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(path.join(root, 'package.json'));
const { chromium } = require('playwright');
const runtime = path.join(root, 'runtime/electron-helper');
const bytes = fs.readFileSync(path.join(root, 'assets/webm/待机呼吸休闲.webm'));
const requestedCase = process.argv.find((arg) => arg.startsWith('--case='))?.slice(7) || 'all';
let activeCase = 'sequence';
let stalls = [];
let requests = new Map();
const results = [];
const outsideRequests = [];
let configWrites = 0;
const caseLabel = (name) =>
  [
    'sequence',
    'interrupt',
    'interrupt-same-name',
    'same-name',
    'rapid',
    'fail-start',
    'fail-end',
    'fallback',
    'dispose',
    'drag',
    'assets',
  ].includes(name)
    ? name
    : '<unknown-case>';
const alias = (name) =>
  ['idle', 'start', 'loop', 'end', 'legacy', 'shared-stage'].includes(name) ? name : '<other-alias>';
const selectedNames = () =>
  activeCase === 'same-name'
    ? { start: 'idle', loop: 'loop', end: 'idle' }
    : activeCase === 'interrupt-same-name'
      ? // A fresh alias isolates pending same-name cancellation from Chromium's decoded-idle reuse.
        { start: 'shared-stage', loop: 'loop', end: 'shared-stage' }
      : { start: 'start', loop: 'loop', end: 'end' };
function config() {
  const names = selectedNames();
  return {
    main: {
      pets: [
        {
          id: 'sleep-fixture',
          name: '睡眠隔离夹具',
          size: 260,
          display: 'web',
          mode: 'idle',
          fixedEnabled: true,
          whisperEnabled: false,
          balanceEnabled: false,
          menuItems: [],
          menuStyle: {},
          position: { corner: 'bottom-right', marginX: 120, marginY: 120 },
        },
      ],
      animations: {
        idle: ['idle'],
        turn: [],
        drag: [],
        clicks: ['idle'],
        moves: { default: {}, actions: [] },
        categories: [],
        events: { balance: Array(6).fill('idle'), whisper: [], sleep: ['legacy'] },
        ...(activeCase === 'fallback'
          ? {}
          : { sleep: [{ start: [names.start], loop: [names.loop], end: [names.end] }] }),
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
}
const json = (res, value) => {
  res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
};
const sendVideo = (res, data = bytes) => {
  if (!res.destroyed) {
    res.writeHead(200, {
      'content-type': 'video/webm',
      'content-length': data.length,
      'cache-control': 'no-store',
      'accept-ranges': 'bytes',
    });
    res.end(data);
  }
};
const server = createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname.startsWith('/dsh-pet-7340/config') && req.method !== 'GET') {
      configWrites++;
      res.writeHead(405);
      return res.end();
    }
    if (url.pathname === '/dsh-pet-7340/config') return json(res, config());
    if (url.pathname === '/dsh-pet-7340/config/meta') return json(res, { media: {}, previews: {} });
    if (url.pathname === '/dsh-pet-7340/state') return json(res, { sections: {}, pets: {} });
    if (url.pathname.startsWith('/dsh-pet-7340/thumb/main/')) {
      const name = decodeURIComponent(url.pathname.split('/').pop()).replace(/\.webm$/, '');
      requests.set(name, (requests.get(name) || 0) + 1);
      console.log(
        JSON.stringify({
          boundary: 'media-request',
          case: caseLabel(activeCase),
          alias: alias(name),
          attempt: requests.get(name),
        }),
      );
      if ((activeCase === 'fail-start' && name === 'start') || (activeCase === 'fail-end' && name === 'end')) {
        res.writeHead(404);
        return res.end();
      }
      if (
        (activeCase === 'interrupt' && name === 'start') ||
        (activeCase === 'interrupt-same-name' && name === 'shared-stage' && requests.get(name) === 1)
      ) {
        stalls.push(res);
        return;
      }
      return sendVideo(res);
    }
    if (url.pathname.startsWith('/assets/')) {
      const name = decodeURIComponent(url.pathname.slice('/assets/'.length));
      if (['睡觉-开始.webm', '睡觉-循环.webm', '睡觉-起来.webm'].includes(name))
        return sendVideo(res, fs.readFileSync(path.join(root, 'assets/webm', name)));
    }
    const name =
      url.pathname === '/pet/' ? 'index.html' : url.pathname.startsWith('/pet/') ? url.pathname.slice(5) : '';
    if (name === 'index.html' || /^[a-z0-9-]+\.js$/.test(name)) {
      const file = path.join(runtime, name);
      if (fs.existsSync(file)) {
        res.writeHead(200, {
          'content-type': name.endsWith('.html') ? 'text/html' : 'application/javascript',
          'cache-control': 'no-store',
          'content-security-policy':
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; img-src 'self' data: blob:; connect-src 'self'",
        });
        return res.end(fs.readFileSync(file));
      }
    }
    res.writeHead(404);
    res.end();
  } catch {
    if (!res.headersSent) res.writeHead(500);
    res.end();
  }
});
let browser;
async function visible(page, expected, phase) {
  await page.waitForFunction(
    ({ expected, phase }) => {
      const v = document.querySelector('video.is-front');
      return (
        v &&
        v.readyState >= 2 &&
        !v.paused &&
        decodeURIComponent(new URL(v.currentSrc || v.src).pathname).endsWith('/' + expected + '.webm') &&
        (!phase || document.querySelector('.pet-sprite')?.dataset.sleepPhase === phase)
      );
    },
    { expected, phase },
  );
}
async function finish(page) {
  const video = await page.$('video.is-front');
  await video.evaluate((v) => {
    v.pause();
    v.dispatchEvent(new Event('ended'));
  });
  return video;
}
async function afterSwitch(page, previous) {
  await page.waitForFunction((old) => {
    const video = document.querySelector('video.is-front');
    return video && video !== old && video.readyState >= 2 && !video.paused;
  }, previous);
}
async function phase(page) {
  return page.locator('.pet-sprite').getAttribute('data-sleep-phase');
}
async function runCase(name, base) {
  activeCase = name;
  requests = new Map();
  stalls = [];
  console.log(JSON.stringify({ boundary: 'case-start', case: caseLabel(name) }));
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && url.origin !== base) outsideRequests.push(url.origin);
  });
  try {
    await page.goto(base + '/pet/');
    await visible(page, 'idle');
    await page.evaluate(() => {
      window.__firstFront = document.querySelector('video.is-front');
    });
    await page.keyboard.press('s');
    if (name === 'interrupt' || name === 'interrupt-same-name') {
      await page.waitForFunction(() => document.querySelector('.pet-sprite')?.dataset.sleepPhase === 'starting');
      const waitUntil = Date.now() + 5000;
      while (stalls.length === 0 && Date.now() < waitUntil) await new Promise((resolve) => setTimeout(resolve, 20));
      const interrupted = await page.locator('video').evaluateAll((videos) =>
        videos.map((video) => {
          const source = video.currentSrc || video.src;
          const known = ['idle.webm', 'start.webm', 'loop.webm', 'end.webm', 'legacy.webm', 'shared-stage.webm'];
          const basename = source ? decodeURIComponent(new URL(source).pathname).split('/').pop() : '';
          const assigned = video.src ? decodeURIComponent(new URL(video.src).pathname).split('/').pop() : '';
          return {
            alias: known.includes(basename) ? basename : '<empty-or-other>',
            assignedAlias: known.includes(assigned) ? assigned : '<empty-or-other>',
            front: video.classList.contains('is-front'),
            readyState: video.readyState,
            networkState: video.networkState,
            paused: video.paused,
            loop: video.loop,
          };
        }),
      );
      console.log(
        JSON.stringify({
          boundary: 'interrupt-check',
          case: caseLabel(name),
          phase: await phase(page),
          configured: selectedNames(),
          requests: Object.fromEntries([...requests].map(([key, value]) => [alias(key), value])),
          stalled: stalls.length,
          videos: interrupted,
          pageErrors: errors.length,
        }),
      );
      assert.equal(
        stalls.length,
        1,
        'wake must interrupt pending video; case=' +
          caseLabel(name) +
          ' requests=' +
          JSON.stringify(Object.fromEntries([...requests].map(([key, value]) => [alias(key), value]))),
      );
      const beforeWake = await page.$('video.is-front');
      await page.keyboard.press('s');
      await afterSwitch(page, beforeWake);
      await visible(page, selectedNames().end, 'ending');
      for (const res of stalls) sendVideo(res);
      stalls = [];
      assert.equal(await phase(page), 'ending');
      await finish(page);
      await visible(page, 'idle', 'awake');
    } else if (name === 'fail-start') {
      await visible(page, 'legacy', 'looping');
      assert.equal(requests.get('start'), 3, 'failed start gets exactly its original+two retries');
    } else if (name === 'fallback') {
      await visible(page, 'legacy', 'looping');
      await page.keyboard.press('s');
      await visible(page, 'idle', 'awake');
    } else {
      // Wait for the newly selected front instead of racing old ready idle metadata.
      await page.waitForFunction(() => {
        const v = document.querySelector('video.is-front');
        return v && v !== window.__firstFront && v.readyState >= 2 && !v.paused;
      });
      const expected = selectedNames();
      const actual = await page.locator('video.is-front').evaluate((v) =>
        decodeURIComponent(new URL(v.currentSrc || v.src).pathname)
          .split('/')
          .pop(),
      );
      assert.equal(actual, expected.start + '.webm', 'sleep begins with suite start, never the legacy loop');
      assert.equal(await phase(page), 'starting');
      await page.evaluate(() => {
        const v = document.querySelector('video.is-front');
        window.__oldStart = { video: v, ended: v.onended };
      });
      await finish(page);
      await visible(page, 'loop', 'looping');
      await page.locator('video.is-front').evaluate((v) => {
        v.pause();
        v.currentTime = 1;
        v.dispatchEvent(new Event('ended'));
      });
      await visible(page, 'loop', 'looping');
      if (name === 'drag') {
        const stageTransform = await page.locator('.pet-stage').evaluate((node) => node.style.transform);
        const box = await page.locator('.pet-hit').boundingBox();
        assert.ok(box);
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 - 20, { steps: 5 });
        await page.mouse.up();
        await page.waitForFunction(() => document.querySelector('.pet-sprite')?.dataset.sleepPhase === 'awake');
        assert.equal(await page.locator('.pet-stage').evaluate((node) => node.style.transform), stageTransform);
      } else {
        const beforeWake = await page.$('video.is-front');
        await page.keyboard.press('s');
        if (name === 'fail-end') {
          await visible(page, 'idle', 'awake');
          assert.equal(requests.get('end'), 3);
        } else {
          await afterSwitch(page, beforeWake);
          await visible(page, expected.end, 'ending');
          await page.evaluate(() => window.__oldStart.ended?.call(window.__oldStart.video, new Event('ended')));
          assert.equal(await phase(page), 'ending', 'old start callback cannot consume end');
          if (name === 'rapid') {
            await page.evaluate(() => {
              const v = document.querySelector('video.is-front');
              window.__oldEnd = { video: v, ended: v.onended };
            });
            const beforeSleep = await page.$('video.is-front');
            await page.keyboard.press('s');
            await afterSwitch(page, beforeSleep);
            await visible(page, expected.start, 'starting');
            await page.evaluate(() => window.__oldEnd.ended?.call(window.__oldEnd.video, new Event('ended')));
            assert.equal(await phase(page), 'starting');
          } else if (name === 'dispose') {
            await page.evaluate(() => {
              const v = document.querySelector('video.is-front');
              window.__oldEnd = { video: v, ended: v.onended };
            });
            await page.keyboard.press('r');
            await visible(page, 'idle', 'awake');
            await page.evaluate(() => window.__oldEnd.ended?.call(window.__oldEnd.video, new Event('ended')));
            assert.equal(await phase(page), 'awake');
          } else {
            await finish(page);
            await visible(page, 'idle', 'awake');
          }
        }
      }
    }
    assert.deepEqual(errors, []);
    results.push({ case: name, result: 'PASS', requests: Object.fromEntries(requests) });
    console.log(JSON.stringify({ boundary: 'case-pass', case: caseLabel(name) }));
  } finally {
    for (const res of stalls) res.destroy();
    stalls = [];
    await page.close();
  }
}
async function runAssets(base) {
  const page = await browser.newPage();
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && url.origin !== base) outsideRequests.push(url.origin);
  });
  try {
    await page.goto(base + '/pet/');
    const decoded = await page.evaluate(async () => {
      const output = [];
      for (const file of ['睡觉-开始.webm', '睡觉-循环.webm', '睡觉-起来.webm']) {
        const video = document.createElement('video');
        video.muted = true;
        video.preload = 'auto';
        document.body.append(video);
        try {
          await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(Error('asset decode timeout: ' + file)), 15000);
            video.onloadeddata = () => {
              clearTimeout(timeout);
              resolve();
            };
            video.onerror = () => {
              clearTimeout(timeout);
              reject(Error('asset decode failed: ' + file));
            };
            video.src = '/assets/' + encodeURIComponent(file);
            video.load();
          });
          await video.play();
          await new Promise((resolve, reject) => {
            const timeout = setTimeout(() => reject(Error('decoded frame timeout: ' + file)), 10000);
            video.requestVideoFrameCallback(() => {
              clearTimeout(timeout);
              resolve();
            });
          });
          video.pause();
          const canvas = document.createElement('canvas');
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          const context = canvas.getContext('2d', { willReadFrequently: true });
          context.drawImage(video, 0, 0);
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
          let minAlpha = 255,
            maxAlpha = 0;
          for (let i = 3; i < pixels.length; i += 4) {
            minAlpha = Math.min(minAlpha, pixels[i]);
            maxAlpha = Math.max(maxAlpha, pixels[i]);
          }
          output.push({
            file,
            width: video.videoWidth,
            height: video.videoHeight,
            duration: video.duration,
            minAlpha,
            maxAlpha,
          });
        } finally {
          video.pause();
          video.removeAttribute('src');
          video.load();
          video.remove();
        }
      }
      return output;
    });
    for (const asset of decoded) {
      assert.ok(asset.width > 0 && asset.height > 0 && Number.isFinite(asset.duration) && asset.duration > 0);
      assert.equal(asset.minAlpha, 0, 'decoded frame has transparency: ' + asset.file);
      assert.ok(asset.maxAlpha > 0, 'decoded frame has visible content: ' + asset.file);
    }
    results.push({ case: 'assets', result: 'PASS', decoded });
  } finally {
    await page.close();
  }
}
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const base = 'http://127.0.0.1:' + server.address().port;
  const cases =
    requestedCase === 'all'
      ? [
          'sequence',
          'interrupt',
          'interrupt-same-name',
          'same-name',
          'rapid',
          'fail-start',
          'fail-end',
          'fallback',
          'dispose',
          'drag',
          'assets',
        ]
      : [requestedCase];
  for (const name of cases) {
    if (name === 'assets') await runAssets(base);
    else await runCase(name, base);
  }
  assert.deepEqual(outsideRequests, [], 'runtime makes no requests outside the isolated endpoint');
  assert.equal(configWrites, 0);
  const report = {
    capturedAt: new Date().toISOString(),
    productionRequests: outsideRequests.length,
    configWrites,
    result: 'PASS',
    results,
  };
  const output = path.resolve(root, '../.tools/stage2-sleep-browser-' + Date.now() + '.json');
  fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ output, ...report }, null, 2));
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
