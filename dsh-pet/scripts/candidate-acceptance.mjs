#!/usr/bin/env node
// Maintenance driver. It only launches an audited, fresh copy of a candidate when explicitly executed.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { _electron } from 'playwright';
import { createCandidateFixture } from './candidate-fixture.mjs';

const project = path.resolve(import.meta.dirname, '..');
const workspace = path.resolve(project, '..');
const shellRoot = path.join(project, 'shell');
const require = createRequire(path.join(shellRoot, 'package.json'));
const asar = require('@electron/asar');
const { CANDIDATE_IDENTITY } = require(path.join(shellRoot, 'candidate-runtime.cjs'));
const EXPECTED_EXPORT = 'dsh-pet-desktop-diagnostics.json';
const TOKEN = 'candidate-fixture-token-must-not-export';
const PRIVATE_MARKER = 'candidate-private-metadata-must-not-export';
const REASONS = [
  'metadata-missing-or-invalid',
  'unsupported-origin',
  'item-too-large',
  'queue-full',
  'db-unavailable',
  'generation-changed',
  'copy-timeout-or-abort',
  'cache-only-unavailable',
  'response-status',
  'content-type',
  'content-length',
  'blob-validation',
  'quota-or-write',
  'object-url',
  'blob-decode-fallback',
  'versioned-http-fallback',
];
class AcceptanceFailure extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
const check = (condition, code) => {
  if (!condition) throw new AcceptanceFailure(code);
};
const within = (base, target) => {
  const r = path.relative(base, target);
  return r === '' || (!r.startsWith('..' + path.sep) && r !== '..' && !path.isAbsolute(r));
};
const pause = (ms) => new Promise((done) => setTimeout(done, ms));
async function deadline(promise, milliseconds, code) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new AcceptanceFailure(code)), milliseconds);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}
async function hash(file) {
  const sum = createHash('sha256');
  for await (const bytes of fs.createReadStream(file)) sum.update(bytes);
  return sum.digest('hex');
}
function auditTree(root) {
  const canonical = fs.realpathSync(root);
  const visit = (dir) => {
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, item.name);
      check(!fs.lstatSync(file).isSymbolicLink(), 'candidate-symlink-rejected');
      check(within(canonical, fs.realpathSync(file)), 'candidate-tree-escape');
      if (item.isDirectory()) visit(file);
      else check(item.isFile(), 'candidate-special-file-rejected');
    }
  };
  visit(canonical);
  return canonical;
}
async function validateCandidate(input) {
  check(typeof input === 'string' && input.length > 0, 'candidate-root-required');
  const approved = fs.realpathSync(path.join(workspace, '.tools/shell-candidates'));
  check(within(fs.realpathSync(workspace), approved), 'candidate-parent-escape');
  const root = fs.realpathSync(path.resolve(input));
  check(
    path.dirname(root) === approved && /^candidate-\d{4}-\d{2}-\d{2}T[\dZ.-]+$/.test(path.basename(root)),
    'unapproved-candidate-root',
  );
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'candidate-manifest.json'), 'utf8'));
  check(manifest.launched === false && manifest.unsigned === true, 'candidate-manifest-not-fresh');
  for (const [key, value] of Object.entries(CANDIDATE_IDENTITY))
    check(manifest.candidateIdentity?.[key] === value, 'candidate-identity-mismatch');
  const sourcePackage = JSON.parse(fs.readFileSync(path.join(shellRoot, 'package.json'), 'utf8'));
  check(manifest.version === sourcePackage.version, 'candidate-version-stale');
  const files = [...new Set([...sourcePackage.build.files, 'candidate-runtime.cjs'])].sort();
  check(
    files.every((name) => typeof name === 'string' && /^[a-zA-Z0-9.-]+$/.test(name)),
    'candidate-source-map-unsupported',
  );
  check(
    JSON.stringify(Object.keys(manifest.verifiedAppFiles || {}).sort()) === JSON.stringify(files),
    'candidate-file-manifest-mismatch',
  );
  const unpacked = auditTree(path.join(root, 'win-unpacked'));
  check(!fs.existsSync(path.join(unpacked, 'candidate-data')), 'original-candidate-already-has-profile');
  const executableName = CANDIDATE_IDENTITY.executableName + '.exe';
  check((await hash(path.join(unpacked, executableName))) === manifest.exeSha256, 'candidate-exe-hash-mismatch');
  const archive = path.join(unpacked, 'resources/app.asar');
  check((await hash(archive)) === manifest.asarSha256, 'candidate-asar-hash-mismatch');
  check(typeof manifest.zip === 'string' && path.basename(manifest.zip) === manifest.zip, 'candidate-zip-name-invalid');
  check((await hash(path.join(root, manifest.zip))) === manifest.zipSha256, 'candidate-zip-hash-mismatch');
  const packedNames = asar
    .listPackage(archive)
    .map((name) => name.replace(/^[/\\]+/, ''))
    .sort();
  check(
    JSON.stringify(packedNames) === JSON.stringify([...files, 'package.json'].sort()),
    'candidate-asar-allowlist-mismatch',
  );
  for (const name of files) {
    const packed = asar.extractFile(archive, name);
    const digest = createHash('sha256').update(packed).digest('hex');
    check(digest === manifest.verifiedAppFiles[name], 'candidate-packed-file-hash-mismatch');
    check(digest === (await hash(path.join(shellRoot, name))), 'candidate-current-source-mismatch');
  }
  const packedPackage = JSON.parse(asar.extractFile(archive, 'package.json').toString());
  for (const [key, value] of Object.entries(CANDIDATE_IDENTITY))
    check(packedPackage[key] === value, 'candidate-packed-identity-mismatch');
  check(packedPackage.version === manifest.version, 'candidate-packed-version-mismatch');
  return { root, unpacked, manifest, executableName };
}
function environment(runRoot, url) {
  const system = process.env.SystemRoot || process.env.WINDIR;
  check(typeof system === 'string' && fs.existsSync(system), 'windows-system-root-unavailable');
  const local = (name) => {
    const dir = path.join(runRoot, name);
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  };
  // This GUI host exports ELECTRON_RUN_AS_NODE=1. Playwright supplies `env` as the complete
  // Electron environment, so inheriting it makes the candidate parse Electron switches as Node
  // options and exit before the DevTools line. Start from the host env minus Electron/Node
  // runner overrides; all app data paths are then pinned below to the fresh run root.
  const clean = { ...process.env };
  for (const key of Object.keys(clean)) {
    if (/^(?:ELECTRON_|NODE_OPTIONS$|DSH_|CHROME_|PLAYWRIGHT_|PW_)/.test(key)) delete clean[key];
  }
  return {
    ...clean,
    SystemRoot: system,
    WINDIR: system,
    COMSPEC: path.join(system, 'System32/cmd.exe'),
    PATH: path.dirname(process.execPath) + path.delimiter + path.join(system, 'System32'),
    TEMP: local('temp'),
    TMP: local('temp'),
    APPDATA: local('roaming'),
    LOCALAPPDATA: local('local'),
    USERPROFILE: local('home'),
    DSH_PET_URL: url,
  };
}
async function closeOwned(application) {
  if (!application) return;
  const child = application.process();
  try {
    await deadline(application.close(), 12000, 'candidate-close-timeout');
  } catch {
    if (child?.pid && child.exitCode === null) {
      if (process.platform === 'win32') {
        await deadline(
          new Promise((done, reject) => {
            const kill = spawn(
              path.join(process.env.SystemRoot || process.env.WINDIR, 'System32/taskkill.exe'),
              ['/PID', String(child.pid), '/T', '/F'],
              { stdio: 'ignore', windowsHide: true },
            );
            kill.once('error', reject);
            kill.once('exit', done);
          }),
          8000,
          'owned-tree-cleanup-timeout',
        );
      } else child.kill('SIGKILL');
    }
  }
  if (child && child.exitCode === null)
    await deadline(new Promise((done) => child.once('exit', done)), 5000, 'owned-process-still-running');
}
async function waitCache(page, field, minimum, exact = false) {
  return deadline(
    page.evaluate(
      async ({ field, minimum, exact }) => {
        const stop = performance.now() + 20000;
        while (performance.now() < stop) {
          const stats = await globalThis.PetMediaCache.stats();
          if (exact ? stats[field] === minimum : stats[field] >= minimum) return stats;
          await new Promise((done) => setTimeout(done, 50));
        }
        return null;
      },
      { field, minimum, exact },
    ),
    25000,
    'cache-observation-timeout',
  );
}
async function ready(page, count) {
  await page.waitForFunction(
    (count) => {
      const videos = [...document.querySelectorAll('video.is-front')];
      return (
        videos.length === count && videos.every((v) => v.readyState >= 2 && !v.paused) && !!window.__candidateFirstFrame
      );
    },
    count,
    { timeout: 25000 },
  );
}
function auditSnapshot(snapshot) {
  const exactKeys = (object, keys) =>
    object && JSON.stringify(Object.keys(object).sort()) === JSON.stringify([...keys].sort());
  check(exactKeys(snapshot, ['schema', 'capturedAt', 'scope', 'cache', 'runtime']), 'diagnostic-top-level-leak');
  check(snapshot.schema === 'dsh-pet-diagnostics/v1' && snapshot.scope === 'desktop', 'diagnostic-scope-invalid');
  check(
    exactKeys(snapshot.cache, [
      'diagnosticsVersion',
      'available',
      'storageScope',
      'countersScope',
      'entries',
      'bytes',
      'sessionStartedAt',
      'sampledAt',
      'limits',
      'reasons',
      'hits',
      'misses',
      'promoted',
      'skipped',
      'errors',
    ]),
    'diagnostic-cache-field-leak',
  );
  check(exactKeys(snapshot.cache.limits, ['maxBytes', 'maxItemBytes', 'maxEntries']), 'diagnostic-limit-field-leak');
  check(exactKeys(snapshot.runtime, ['cpuPercent', 'workingSetBytes']), 'diagnostic-runtime-field-leak');
  check(
    snapshot.cache.storageScope === 'current-profile-origin' && snapshot.cache.countersScope === 'current-page-session',
    'diagnostic-counter-scope-invalid',
  );
  check(
    Object.keys(snapshot.cache.reasons).every((key) => REASONS.includes(key)),
    'diagnostic-reason-field-leak',
  );
  const numeric = (value) =>
    value === null || (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e15);
  for (const [key, value] of Object.entries(snapshot.cache))
    if (!['available', 'diagnosticsVersion', 'storageScope', 'countersScope', 'limits', 'reasons'].includes(key))
      check(numeric(value), 'diagnostic-number-invalid');
  check(Object.values(snapshot.runtime).every(numeric), 'diagnostic-runtime-number-invalid');
  check(
    Object.values(snapshot.cache.limits).every(numeric) && Object.values(snapshot.cache.reasons).every(numeric),
    'diagnostic-detail-number-invalid',
  );
  const text = JSON.stringify(snapshot);
  check(
    !text.includes(TOKEN) && !text.includes(PRIVATE_MARKER) && !/https?:\/\/|file:\/\/|[a-z]:[\\/]/i.test(text),
    'diagnostic-sensitive-value-leak',
  );
}
async function sample(application, label, instances) {
  const samples = [];
  const start = Date.now();
  for (let index = 0; index < 5; index++) {
    await pause(1000);
    const data = await deadline(
      application.evaluate(({ app, BrowserWindow }) => {
        const metrics = app.getAppMetrics();
        const sum = (pick) => {
          const values = metrics.map(pick);
          return values.length && values.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)
            ? values.reduce((a, b) => a + b, 0)
            : null;
        };
        return {
          cpuPercent: sum((m) => m.cpu?.percentCPUUsage),
          workingSetBytes: sum((m) =>
            typeof m.memory?.workingSetSize === 'number' ? m.memory.workingSetSize * 1024 : null,
          ),
          visible: BrowserWindow.getAllWindows().some((w) => /^https?:/.test(w.webContents.getURL()) && w.isVisible()),
        };
      }),
      10000,
      'metrics-observation-timeout',
    );
    samples.push({ elapsedMs: Date.now() - start, ...data });
  }
  const summary = (key) => {
    const known = samples.map((s) => s[key]).filter((v) => typeof v === 'number' && Number.isFinite(v));
    return {
      knownSamples: known.length,
      mean: known.length === samples.length ? known.reduce((a, b) => a + b, 0) / known.length : null,
      max: known.length ? Math.max(...known) : null,
    };
  };
  return {
    label,
    syntheticInstances: instances,
    samplingIntervalMs: 1000,
    elapsedMs: Date.now() - start,
    visibility: samples.every((s) => s.visible) ? 'visible-inactive' : 'mixed-or-hidden',
    samples,
    cpu: summary('cpuPercent'),
    workingSet: summary('workingSetBytes'),
  };
}
async function verifyPaths(application, profile, version) {
  const actual = await deadline(
    application.evaluate(({ app, session, globalShortcut }) => ({
      name: app.getName(),
      version: app.getVersion(),
      userData: app.getPath('userData'),
      sessionData: app.getPath('sessionData'),
      storage: session.defaultSession.getStoragePath?.(),
      registered: ['Ctrl+Alt+H', 'Ctrl+Alt+Q', 'Ctrl+Alt+S', 'Ctrl+Alt+R'].some((key) =>
        globalShortcut.isRegistered(key),
      ),
    })),
    10000,
    'identity-observation-timeout',
  );
  check(actual.name === CANDIDATE_IDENTITY.name && actual.version === version, 'native-candidate-identity-invalid');
  for (const key of ['userData', 'sessionData', 'storage'])
    check(
      typeof actual[key] === 'string' && within(profile, fs.realpathSync(actual[key])),
      'native-profile-path-escape',
    );
  check(actual.registered === false, 'candidate-registered-global-shortcut');
  return {
    identityMatches: true,
    userDataInsideFreshRoot: true,
    sessionDataInsideFreshRoot: true,
    defaultSessionInsideFreshRoot: true,
    noCandidateGlobalShortcuts: true,
  };
}

let application = null;
let fixture = null;
let outputRoot = null;
let stage = 'argument-validation';
const report = {
  result: 'FAIL',
  executed: false,
  artifactScope: 'shell-candidate-with-workspace-runtime-fixture',
  stages: [],
  baseline: [],
  limitations: [
    'Synthetic instances explicitly share one main asset; not eight distinct roles.',
    'Working-set sums can double-count shared pages; not exclusive physical memory.',
    'First observed video frame is not physical desktop first paint.',
    'OS IME, physical multi-monitor/DPI, signing and real provider/model behavior are not proved.',
  ],
};
const mark = (name) => {
  stage = name;
  console.log(JSON.stringify({ stage: name }));
};
try {
  const args = process.argv.slice(2);
  check(process.platform === 'win32', 'windows-required');
  check(args.length === 1 && args[0].startsWith('--candidate-root='), 'expected-candidate-root-option');
  mark('candidate-integrity');
  const source = await validateCandidate(args[0].slice('--candidate-root='.length));
  const tools = fs.realpathSync(path.join(workspace, '.tools'));
  check(within(fs.realpathSync(workspace), tools), 'tool-root-escape');
  outputRoot = path.join(tools, 'stage2-native-' + Date.now());
  fs.mkdirSync(outputRoot);
  const appRoot = path.join(outputRoot, 'app');
  fs.cpSync(source.unpacked, appRoot, { recursive: true, errorOnExist: true, force: false });
  auditTree(appRoot);
  const profile = path.join(appRoot, 'candidate-data');
  fs.mkdirSync(profile);
  check(path.dirname(fs.realpathSync(profile)) === fs.realpathSync(appRoot), 'fresh-profile-escape');
  fixture = await createCandidateFixture({ projectRoot: project });
  const url = fixture.origin + '/pet/?token=' + TOKEN;
  fs.writeFileSync(
    path.join(profile, 'config.json'),
    JSON.stringify({ url, autoStart: false, interactEnabled: false }) + '\n',
    { flag: 'wx' },
  );
  const env = environment(outputRoot, url);
  const exe = path.join(appRoot, source.executableName);
  const requestObservations = { expectedMappedProbeAttempts: 0, unexpectedHttpOrigins: 0 };
  const watch = (page) =>
    page.on('request', (request) => {
      const address = new URL(request.url());
      if (!['http:', 'https:', 'ws:', 'wss:'].includes(address.protocol)) return;
      if (address.hostname === 'blocked-peer.test') requestObservations.expectedMappedProbeAttempts++;
      else if (address.origin !== fixture.origin) requestObservations.unexpectedHttpOrigins++;
    });
  const launch = async (count) => {
    fixture.setInstances(count);
    const started = Date.now();
    application = await _electron.launch({
      executablePath: exe,
      cwd: appRoot,
      // This sandbox host blocks Chromium's own renderer sandbox; Playwright adds --no-sandbox
      // for Chrome but not for Electron on Windows. Candidate network isolation relies on the
      // session webRequest guard, which is independent of the Chromium sandbox.
      args: ['--no-sandbox', '--no-proxy-server', '--host-resolver-rules=MAP blocked-peer.test 127.0.0.1'],
      env,
      timeout: 30000,
    });
    report.executed = true;
    const page = await application.firstWindow({ timeout: 15000 });
    page.setDefaultTimeout(10000);
    watch(page);
    await ready(page, count);
    const frame = await page.evaluate(() => window.__candidateFirstFrame);
    const startupMs = frame.epochMs - started;
    check(Number.isFinite(startupMs) && startupMs >= 0, 'first-frame-clock-invalid');
    report.stages.push({
      stage,
      syntheticInstances: count,
      startupToFirstObservedVideoFrameMs: startupMs,
      measurement: frame.measurement,
      paths: await verifyPaths(application, fs.realpathSync(profile), source.manifest.version),
    });
    return page;
  };
  mark('one-cold');
  let petPage = await launch(1);
  const cold = await waitCache(petPage, 'promoted', 1);
  check(cold?.available === true && cold.entries === 1, 'cold-l2-promotion-failed');
  check(fixture.metrics().videoGets === 1, 'cold-multiple-video-gets');
  report.baseline.push(await sample(application, 'one-cold', 1));
  await closeOwned(application);
  application = null;
  mark('one-warm-restart');
  petPage = await launch(1);
  const warm = await waitCache(petPage, 'hits', 1);
  check(warm?.entries === 1, 'warm-blob-hit-failed');
  check(
    await petPage.evaluate(() => document.querySelector('video.is-front').src.startsWith('blob:')),
    'warm-source-not-blob',
  );
  check(fixture.metrics().videoGets === 1, 'warm-restart-downloaded-video');
  report.baseline.push(await sample(application, 'one-warm', 1));
  await closeOwned(application);
  application = null;
  mark('eight-synthetic-warm');
  petPage = await launch(8);
  check((await waitCache(petPage, 'hits', 8))?.entries === 1, 'eight-shared-blob-hits-failed');
  check(fixture.metrics().videoGets === 1, 'eight-warm-downloaded-video');
  report.baseline.push(await sample(application, 'eight-synthetic-warm', 8));
  mark('native-diagnostics');
  await petPage.evaluate(
    ({ marker, token }) => {
      const cache = globalThis.PetMediaCache;
      window.__candidateOriginalStats = cache.stats;
      cache.stats = async () => ({
        ...(await window.__candidateOriginalStats()),
        url: 'https://example.invalid/?token=' + token,
        profilePath: 'C:/' + marker,
        persona: marker,
        reasons: { ['unknown-' + marker]: 999 },
        unknown: { secret: marker },
      });
    },
    { marker: PRIVATE_MARKER, token: TOKEN },
  );
  const nextWindow = application.waitForEvent('window', { timeout: 15000 });
  void nextWindow.catch(() => {}); // The original promise is still awaited; opening failure must not leak a rejection.
  const opened = await petPage.evaluate(() => window.petShell.openDiagnostics());
  check(opened?.ok === true, 'diagnostics-open-failed');
  const diagnostics = await nextWindow;
  diagnostics.setDefaultTimeout(10000);
  await diagnostics.waitForURL(/\/diagnostics\.html$/, { timeout: 15000 });
  await diagnostics.waitForFunction(() => !!window.petDiagnostics && !document.getElementById('refresh').disabled, {
    timeout: 15000,
  });
  const snap = await diagnostics.evaluate(() => window.petDiagnostics.getSnapshot());
  check(snap?.ok === true, 'native-snapshot-unavailable');
  auditSnapshot(snap.snapshot);
  check(snap.snapshot.cache.hits === 8 && snap.snapshot.cache.entries === 1, 'native-snapshot-not-current-pet');
  const exportFile = path.join(outputRoot, EXPECTED_EXPORT);
  await application.evaluate(
    ({ session }, { file, name }) => {
      globalThis.__candidateDownload = null;
      session.defaultSession.on('will-download', (event, item) => {
        if (item.getFilename() !== name) {
          event.preventDefault();
          return;
        }
        item.setSavePath(file);
        item.once('done', (_event, state) => {
          globalThis.__candidateDownload = { state, bytes: item.getReceivedBytes() };
        });
      });
    },
    { file: exportFile, name: EXPECTED_EXPORT },
  );
  await diagnostics.locator('#export').click();
  const downloadEnd = Date.now() + 20000;
  let download;
  while (Date.now() < downloadEnd) {
    download = await deadline(
      application.evaluate(() => globalThis.__candidateDownload),
      5000,
      'download-observation-timeout',
    );
    if (download) break;
    await pause(50);
  }
  check(download?.state === 'completed' && fs.existsSync(exportFile), 'native-export-download-failed');
  const exported = JSON.parse(fs.readFileSync(exportFile, 'utf8'));
  auditSnapshot(exported);
  report.stages.push({
    stage: 'native-export',
    scope: exported.scope,
    petSessionHits: exported.cache.hits,
    bytes: download.bytes,
    downloadInsideFreshRoot: true,
  });
  await petPage.evaluate(() => {
    globalThis.PetMediaCache.stats = window.__candidateOriginalStats;
  });
  await application.evaluate(({ dialog }) => {
    globalThis.__candidateDialog = { confirm: false, calls: 0, original: dialog.showMessageBox };
    dialog.showMessageBox = async () => {
      globalThis.__candidateDialog.calls++;
      return { response: globalThis.__candidateDialog.confirm ? 1 : 0 };
    };
  });
  try {
    await diagnostics.waitForFunction(() => !document.getElementById('clear').disabled);
    await diagnostics.locator('#clear').click();
    await diagnostics.locator('#status').filter({ hasText: '已取消清理' }).waitFor();
    check((await waitCache(petPage, 'entries', 1, true))?.entries === 1, 'cancel-cleared-cache');
    await application.evaluate(() => {
      globalThis.__candidateDialog.confirm = true;
    });
    await petPage.evaluate(() => {
      window.__candidateWarmVideo = document.querySelector('video.is-front');
    });
    await diagnostics.waitForFunction(() => !document.getElementById('clear').disabled);
    await diagnostics.locator('#clear').click();
    await diagnostics.locator('#status').filter({ hasText: '清理完成' }).waitFor();
    check((await waitCache(petPage, 'entries', 0, true))?.entries === 0, 'confirmed-clear-did-not-empty-l2');
    const continues = await deadline(
      petPage.evaluate(
        () =>
          new Promise((done) => {
            const video = window.__candidateWarmVideo;
            if (
              !video ||
              video !== document.querySelector('video.is-front') ||
              !video.src.startsWith('blob:') ||
              video.paused
            )
              return done(false);
            video.requestVideoFrameCallback(() =>
              video.requestVideoFrameCallback(() =>
                done(!video.paused && video === document.querySelector('video.is-front')),
              ),
            );
          }),
      ),
      5000,
      'cleared-video-frame-timeout',
    );
    check(continues && fixture.metrics().videoGets === 1, 'clear-interrupted-playback-or-redownloaded');
    const calls = await application.evaluate(() => globalThis.__candidateDialog.calls);
    check(calls === 2, 'clear-confirmation-branches-not-observed');
    report.stages.push({
      stage: 'native-clear',
      cancelPreservedEntries: true,
      confirmedEntries: 0,
      blobFramesContinue: true,
      confirmationMode: 'automated Electron dialog responses, not physical OS interaction',
      confirmationCalls: calls,
    });
  } finally {
    await deadline(
      application.evaluate(({ dialog }) => {
        if (globalThis.__candidateDialog) dialog.showMessageBox = globalThis.__candidateDialog.original;
      }),
      5000,
      'dialog-restore-timeout',
    );
  }
  await diagnostics.close();
  mark('network-session-guard');
  await petPage.goto(fixture.origin + '/pet/?acceptance-network-probe=1');
  await ready(petPage, 8);
  let reloads = 0;
  const onNavigation = (frame) => {
    if (frame === petPage.mainFrame()) reloads++;
  };
  petPage.on('framenavigated', onNavigation);
  let probeContextLost = false;
  try {
    await deadline(
      petPage.evaluate(
        async ({ port }) => {
          const base = 'http://blocked-peer.test:' + port;
          // Record probe intent in-page: Playwright's request event does not cover every
          // WebSocket/no-cors/redirect kind, so the observed-request count alone is not
          // proof that all probe classes were attempted.
          window.__candidateProbeAttempts = 0;
          const attempted = () => {
            window.__candidateProbeAttempts++;
          };
          const frame = document.createElement('iframe');
          attempted();
          frame.src = base + '/blocked-frame';
          document.body.append(frame);
          const websocket = (scheme) =>
            new Promise((done) => {
              attempted();
              const socket = new WebSocket(scheme + '://blocked-peer.test:' + port + '/blocked-socket');
              socket.onopen = () => {
                socket.close();
                done();
              };
              socket.onerror = () => done();
              setTimeout(() => {
                socket.close();
                done();
              }, 1500);
            });
          await Promise.all([
            (attempted(), fetch(base + '/blocked-fetch', { mode: 'no-cors' }).catch(() => null)),
            (attempted(), fetch('/probe-redirect', { mode: 'no-cors' }).catch(() => null)),
            websocket('ws'),
            websocket('wss'),
            new Promise((done) => setTimeout(done, 1500)),
          ]);
        },
        { port: fixture.port },
      ),
      10000,
      'network-probe-timeout',
    );
  } catch {
    probeContextLost = true;
  }
  await pause(6500);
  petPage.off('framenavigated', onNavigation);
  const probeAttempts = await petPage.evaluate(() => window.__candidateProbeAttempts ?? 0);
  const network = fixture.metrics();
  report.stages.push({
    stage: 'network-session-guard',
    mainDocumentReloads: reloads,
    probeContextLost,
    blockedPeerRequests: network.blockedPeerRequests,
    blockedPeerUpgrades: network.blockedPeerUpgrades,
    tlsProbeConnections: network.tlsProbeConnections,
    mappedProbeAttempts: requestObservations.expectedMappedProbeAttempts,
    inPageProbeAttempts: probeAttempts,
  });
  check(
    network.blockedPeerRequests === 0 && network.blockedPeerUpgrades === 0 && network.tlsProbeConnections === 0,
    'nonloopback-probe-reached-local-listener',
  );
  check(reloads === 0 && !probeContextLost, 'blocked-subframe-reloaded-main-document');
  check(probeAttempts >= 5, 'network-probe-classes-not-attempted');
  check(requestObservations.expectedMappedProbeAttempts >= 1, 'network-probes-not-observed');
  check(
    requestObservations.unexpectedHttpOrigins === 0 && network.modelActionRequests === 0,
    'unexpected-network-or-model-action',
  );
  report.network = {
    ...network,
    unexpectedHttpOrigins: requestObservations.unexpectedHttpOrigins,
    accounting: 'HTTP response body bytes scheduled; not TCP wire bytes',
  };
  report.runtimeHashes = fixture.runtimeHashes;
  report.mediaSha256 = fixture.mediaSha256;
  check(
    (await hash(path.join(source.unpacked, source.executableName))) === source.manifest.exeSha256 &&
      (await hash(path.join(source.unpacked, 'resources/app.asar'))) === source.manifest.asarSha256 &&
      (await hash(path.join(source.root, source.manifest.zip))) === source.manifest.zipSha256,
    'original-candidate-changed-during-acceptance',
  );
  report.integrity = {
    exeSha256: source.manifest.exeSha256,
    asarSha256: source.manifest.asarSha256,
    zipSha256: source.manifest.zipSha256,
    originalCandidateUnmodified: true,
  };
  report.result = 'PASS';
} catch (error) {
  report.failure = {
    stage,
    code: error instanceof AcceptanceFailure ? error.code : 'unexpected-native-or-fixture-error',
    type: /^[A-Za-z]{1,40}$/.test(error?.name || '') ? error.name : 'Error',
  };
} finally {
  try {
    await closeOwned(application);
    application = null;
    report.ownedProcessClosed = true;
  } catch {
    report.result = 'FAIL';
    report.ownedProcessClosed = false;
    report.cleanupFailure = 'owned-process-cleanup-failed';
  }
  try {
    await fixture?.close();
    report.localServerClosed = true;
  } catch {
    report.result = 'FAIL';
    report.localServerClosed = false;
  }
  report.completedAt = new Date().toISOString();
  if (outputRoot) {
    fs.writeFileSync(path.join(outputRoot, 'acceptance-report.json'), JSON.stringify(report, null, 2) + '\n', {
      flag: 'wx',
    });
    fs.writeFileSync(
      path.join(outputRoot, 'performance-baseline.json'),
      JSON.stringify(
        {
          schema: 'dsh-pet-candidate-baseline/v1',
          executed: report.executed,
          result: report.result,
          samples: report.baseline,
          limitations: report.limitations,
        },
        null,
        2,
      ) + '\n',
      { flag: 'wx' },
    );
    console.log(JSON.stringify({ reportDirectory: path.relative(workspace, outputRoot), ...report }, null, 2));
  } else console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.result === 'PASS' ? 0 : 1;
}
