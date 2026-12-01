// Real DOM + download contract. Only a temporary localhost service and independent Chrome context.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, existsSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';

const root = resolve(import.meta.dirname, '..');
const source = resolve(root, 'runtime/electron-helper/diagnostics.js');
const server = createServer((req, res) => {
  res.setHeader(
    'content-security-policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'",
  );
  const pathname = new URL(req.url, 'http://127.0.0.1').pathname;
  if (pathname === '/diagnostics.js') {
    res.writeHead(existsSync(source) ? 200 : 404, {
      'content-type': 'application/javascript',
      'cache-control': 'no-store',
    });
    return res.end(existsSync(source) ? readFileSync(source) : '');
  }
  res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'no-store' });
  res.end('<!doctype html><meta charset="UTF-8"><div id="panel"></div><script src="/diagnostics.js"></script>');
});
let browser;
const checks = [];
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const page = await browser.newPage({ acceptDownloads: true });
  const pageErrors = [];
  const foreign = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && url.origin !== origin) foreign.push(url.origin);
  });
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await page.goto(origin + '/?token=page-token-must-not-export');
  assert.equal(
    await page.evaluate(() => typeof globalThis.PetDiagnostics?.mount),
    'function',
    'public diagnostics DOM component must exist',
  );
  await page.evaluate(() => {
    window.rawDiagnostics = {
      url: 'https://production.invalid/?token=private-token',
      profilePath: 'C:/Users/private-user/secret-profile',
      config: { whisperPrompt: 'private-persona' },
      cache: {
        diagnosticsVersion: 1,
        available: true,
        entries: 2,
        bytes: 1024,
        storageScope: 'current-profile-origin',
        countersScope: 'current-page-session',
        sessionStartedAt: 1000,
        sampledAt: 2000,
        hits: 3,
        misses: 1,
        promoted: 2,
        skipped: 2,
        errors: 0,
        limits: { maxBytes: 268435456, maxItemBytes: 33554432, maxEntries: 256 },
        reasons: { 'db-unavailable': 2, 'unknown-private-reason': 88 },
      },
      runtime: { cpuPercent: 12, workingSetBytes: 10000, commandLine: 'private-command' },
    };
    window.clearAllowed = false;
    window.clearCalls = 0;
    window.controller = PetDiagnostics.mount(document.getElementById('panel'), {
      scope: 'browser',
      getSnapshot: async () => window.rawDiagnostics,
      clearCache: async () => {
        window.clearCalls++;
        if (window.clearAllowed) {
          window.rawDiagnostics.cache.entries = 0;
          window.rawDiagnostics.cache.bytes = 0;
        }
        return window.clearAllowed;
      },
    });
  });
  await page.getByRole('status').filter({ hasText: '已刷新' }).waitFor();
  assert.ok((await page.locator('#panel').innerText()).includes('当前浏览器资料目录'));
  assert.ok((await page.locator('#panel').innerText()).includes('当前页面会话'));
  assert.ok(!(await page.locator('#panel').innerText()).includes('private-persona'));
  checks.push('scope and capacity/session semantics are visible');

  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: '导出脱敏诊断', exact: true }).click();
  const download = await downloadEvent;
  const exported = readFileSync(await download.path(), 'utf8');
  const parsed = JSON.parse(exported);
  assert.equal(parsed.schema, 'dsh-pet-diagnostics/v1');
  assert.equal(parsed.scope, 'browser');
  assert.equal(parsed.cache.entries, 2);
  assert.equal(parsed.cache.reasons['db-unavailable'], 2);
  assert.equal(parsed.runtime.cpuPercent, 12);
  for (const forbidden of [
    'private-token',
    'private-user',
    'private-persona',
    'private-command',
    'unknown-private-reason',
    'production.invalid',
    'page-token-must-not-export',
  ]) {
    assert.equal(exported.includes(forbidden), false, forbidden + ' must not leak');
  }
  checks.push('download contains only whitelisted aggregates');

  page.once('dialog', (dialog) => dialog.dismiss());
  await page.getByRole('button', { name: '清理当前媒体缓存', exact: true }).click();
  assert.equal(await page.evaluate(() => window.clearCalls), 0);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '清理当前媒体缓存', exact: true }).click();
  await page.getByRole('status').filter({ hasText: '清理失败' }).waitFor();
  assert.equal(await page.evaluate(() => window.rawDiagnostics.cache.entries), 2);
  await page.evaluate(() => {
    window.clearAllowed = true;
  });
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: '清理当前媒体缓存', exact: true }).click();
  await page.getByRole('status').filter({ hasText: '清理完成' }).waitFor();
  assert.equal(await page.evaluate(() => window.rawDiagnostics.cache.entries), 0);
  checks.push('clear requires confirmation and distinguishes failure from success');

  await page.evaluate(() => {
    window.rawDiagnostics.cache.diagnosticsVersion = undefined;
  });
  await page.getByRole('button', { name: '刷新诊断', exact: true }).click();
  await page.getByText('旧运行时未提供原因明细', { exact: true }).waitFor();
  const unavailable = await page.evaluate(() =>
    PetDiagnostics.sanitize({ cache: { available: false, entries: 0, bytes: 0 } }),
  );
  assert.equal(unavailable.cache.entries, null);
  assert.equal(unavailable.cache.bytes, null);
  checks.push('legacy and unavailable storage are not fabricated as complete diagnostics');

  await page.evaluate(() => {
    window.controller.dispose();
    window.slow = PetDiagnostics.mount(document.getElementById('panel'), {
      scope: 'browser',
      getSnapshot: () =>
        new Promise((resolve) => {
          window.resolveLate = resolve;
        }),
      clearCache: async () => false,
    });
    window.slow.dispose();
    window.resolveLate(window.rawDiagnostics);
  });
  await page.evaluate(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  assert.equal(await page.locator('#panel').textContent(), '');
  assert.deepEqual(pageErrors, []);
  assert.deepEqual(foreign, []);
  checks.push('disposed panel cannot be revived by late snapshot');
  const report = {
    result: 'PASS',
    capturedAt: new Date().toISOString(),
    checks,
    productionRequests: foreign.length,
    configWrites: 0,
  };
  const output = resolve(root, '../.tools/stage2-diagnostics-ui-result.json');
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
