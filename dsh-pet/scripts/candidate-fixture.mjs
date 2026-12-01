// Controlled localhost service for native candidate acceptance; never loads user configuration.
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash } from 'node:crypto';

const runtimeFiles = [
  'index.html',
  'shared-core.js',
  'constants.js',
  'sprite.js',
  'events.js',
  'renderer.js',
  'media-cache.js',
];
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const policy =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; media-src 'self' blob:; img-src 'self' data: blob:; connect-src 'self'; frame-src 'self'; font-src 'self' data:";
const observer = `(() => {
  const seen = new WeakSet();
  const watch = () => {
    for (const video of document.querySelectorAll('video')) {
      if (seen.has(video)) continue;
      seen.add(video);
      const record = () => {
        if (!window.__candidateFirstFrame && video.classList.contains('is-front') && video.readyState >= 2 && !video.paused)
          window.__candidateFirstFrame = { epochMs: performance.timeOrigin + performance.now(), measurement: 'requestVideoFrameCallback' };
      };
      if (typeof video.requestVideoFrameCallback === 'function') {
        const next = () => { record(); if (!window.__candidateFirstFrame && video.isConnected) video.requestVideoFrameCallback(next); };
        video.requestVideoFrameCallback(next);
      } else video.addEventListener('loadeddata', () => { record(); if (window.__candidateFirstFrame) window.__candidateFirstFrame.measurement = 'loadeddata-fallback'; }, {once:true});
    }
  };
  new MutationObserver(watch).observe(document, {childList:true,subtree:true});
  document.addEventListener('DOMContentLoaded', watch, {once:true});
})();`;

export async function createCandidateFixture({ projectRoot }) {
  const files = new Map(
    runtimeFiles.map((name) => [name, readFileSync(resolve(projectRoot, 'runtime/electron-helper', name))]),
  );
  const runtimeHashes = Object.fromEntries([...files].map(([name, bytes]) => [name, sha256(bytes)]));
  const video = readFileSync(resolve(projectRoot, 'assets/webm/待机呼吸休闲.webm'));
  const mediaSha256 = sha256(video);
  const mediaPath = '/dsh-pet-7340/thumb/main/fixture-idle.webm';
  const counters = {
    requests: 0,
    responseBytes: 0,
    videoGets: 0,
    videoBytes: 0,
    configGets: 0,
    stateGets: 0,
    blockedPeerRequests: 0,
    blockedPeerUpgrades: 0,
    tlsProbeConnections: 0,
    modelActionRequests: 0,
  };
  const sockets = new Set();
  let instances = 1;
  let origin;
  const config = () => ({
    main: {
      pets: Array.from({ length: instances }, (_, i) => ({
        id: 'synthetic-' + (i + 1),
        name: 'Synthetic ' + (i + 1),
        size: 160,
        display: 'web',
        assetRoot: 'main',
        mode: 'idle',
        fixedEnabled: true,
        whisperEnabled: false,
        balanceEnabled: false,
        position: { corner: 'bottom-right', marginX: 24 + (i % 4) * 180, marginY: 24 + Math.floor(i / 4) * 180 },
        menuItems: [],
        menuStyle: {},
      })),
      animations: {
        idle: ['fixture-idle'],
        turn: [],
        drag: [],
        clicks: [],
        moves: { default: {}, actions: [] },
        categories: [],
        events: {},
      },
      animationWeights: { idle: 100, turn: 0, move: 0 },
      clickSoundEnabled: false,
      physics: {
        gravity: 1400,
        restitution: 0.78,
        groundFriction: 2.5,
        throwPower: 1,
        ceilingBounce: true,
        petCollision: false,
      },
    },
  });
  const send = (res, status, type, bytes, headers = {}) => {
    const data = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
    counters.responseBytes += data.length;
    res.writeHead(status, {
      'content-type': type,
      'content-length': data.length,
      'cache-control': 'no-store',
      ...headers,
    });
    res.end(data);
  };
  const json = (res, value) => send(res, 200, 'application/json', JSON.stringify(value));
  const server = createServer((req, res) => {
    counters.requests++;
    const host = new URL('http://' + (req.headers.host || '127.0.0.1')).hostname;
    if (!['127.0.0.1', 'localhost'].includes(host)) {
      counters.blockedPeerRequests++;
      return send(res, 200, 'text/plain', 'blocked-peer-was-reached');
    }
    const url = new URL(req.url, origin);
    if (['/dsh-pet-7340/whisper', '/dsh-pet-7340/chat'].includes(url.pathname)) {
      counters.modelActionRequests++;
      return send(res, 405, 'text/plain', 'models are not available in this fixture');
    }
    if (req.method !== 'GET') return send(res, 405, 'text/plain', 'read-only fixture');
    if (url.pathname === '/dsh-pet-7340/config') {
      counters.configGets++;
      return json(res, config());
    }
    if (url.pathname === '/dsh-pet-7340/config/meta')
      return json(res, {
        previews: {},
        media: { [mediaPath]: { version: mediaSha256, size: video.length, contentType: 'video/webm' } },
      });
    if (url.pathname === '/dsh-pet-7340/state') {
      counters.stateGets++;
      return json(res, { sections: {}, pets: {} });
    }
    if (url.pathname === '/acceptance-frame-observer.js') return send(res, 200, 'application/javascript', observer);
    if (url.pathname === '/probe-redirect') {
      res.writeHead(302, {
        location: 'http://blocked-peer.test:' + server.address().port + '/redirect-target',
        'cache-control': 'no-store',
      });
      return res.end();
    }
    if (url.pathname === mediaPath) {
      counters.videoGets++;
      const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
      const start = range ? Number(range[1]) : 0;
      const end = range?.[2] ? Math.min(Number(range[2]), video.length - 1) : video.length - 1;
      if (start > end || start >= video.length)
        return send(res, 416, 'text/plain', '', { 'content-range': 'bytes */' + video.length });
      const data = video.subarray(start, end + 1);
      counters.videoBytes += data.length;
      const partial = start !== 0 || end !== video.length - 1;
      return send(res, partial ? 206 : 200, 'video/webm', data, {
        'cache-control': 'public, max-age=3600, immutable',
        etag: '"' + mediaSha256 + '"',
        'accept-ranges': 'bytes',
        ...(partial ? { 'content-range': `bytes ${start}-${end}/${video.length}` } : {}),
      });
    }
    const name =
      url.pathname === '/pet/' ? 'index.html' : url.pathname.startsWith('/pet/') ? url.pathname.slice(5) : '';
    if (files.has(name)) {
      const html = name === 'index.html';
      const data = html
        ? files.get(name).toString().replace('<head>', '<head><script src="/acceptance-frame-observer.js"></script>')
        : files.get(name);
      // The probe deliberately omits CSP so it tests Electron's session guard, not a CSP false positive.
      return send(
        res,
        200,
        html ? 'text/html; charset=utf-8' : 'application/javascript',
        data,
        url.searchParams.get('acceptance-network-probe') === '1' ? {} : { 'content-security-policy': policy },
      );
    }
    return send(res, 404, 'text/plain', 'fixture resource not found');
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.once('data', (data) => {
      if (data[0] === 22) counters.tlsProbeConnections++;
    });
  });
  server.on('clientError', (_error, socket) => socket.destroy());
  server.on('upgrade', (_req, socket) => {
    counters.blockedPeerUpgrades++;
    socket.destroy();
  });
  await new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', done);
  });
  const port = server.address().port;
  origin = 'http://127.0.0.1:' + port;
  return {
    origin,
    port,
    mediaPath,
    mediaSha256,
    runtimeHashes,
    setInstances(count) {
      if (![1, 8].includes(count)) throw new Error('invalid synthetic instance count');
      instances = count;
    },
    metrics() {
      return { ...counters };
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      server.closeAllConnections();
      await new Promise((done) => server.close(done));
    },
  };
}
