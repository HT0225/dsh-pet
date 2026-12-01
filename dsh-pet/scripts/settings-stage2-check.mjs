// Real settings page integration. All API writes are in-memory localhost fixtures.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { createRequestListener } from '../src/standalone/server.ts';

const root = resolve(import.meta.dirname, '..');
const runtime = resolve(root, 'runtime/electron-helper');
const pet = (id, mode = 'wander') => ({
  id,
  name: id,
  size: 260,
  display: 'none',
  mode,
  fixedEnabled: mode !== 'wander',
  whisperEnabled: false,
  balanceEnabled: false,
  assetRoot: id.startsWith('main') ? 'main' : id.startsWith('a') ? 'roleA' : 'roleB',
  position: { corner: 'bottom-right', marginX: 24, marginY: 24 },
  menuItems: [],
  menuStyle: {},
});
const animations = {
  idle: ['own-idle'],
  turn: [],
  drag: [],
  clicks: [],
  moves: { default: {}, actions: [] },
  categories: [],
  events: {},
};
const config = {
  main: {
    pets: [pet('main-1', 'idle'), pet('main-2')],
    animations,
    animationWeights: { idle: 10, turn: 5, move: 45 },
    whisperPrompt: 'preserve-main-persona',
  },
  roleA: {
    pets: [pet('a-1'), pet('a-2', 'idle')],
    animations,
    animationWeights: { idle: 20, turn: 0, move: 0 },
    whisperPrompt: 'preserve-A-persona',
    extraField: { retained: true },
  },
  roleB: {
    pets: [pet('b-1')],
    animations,
    animationWeights: { idle: 30, turn: 5, move: 10 },
    whisperPrompt: 'preserve-B-persona',
  },
};
// Explicit reuse is supported by the host and must not be lost in the extra-role draft.
for (const instance of config.roleA.pets) instance.assetRoot = 'main';
let legacy = false;
let capRequests = 0;
const writes = [];
const staticListener = createRequestListener({
  routes: [],
  webRoot: runtime,
  logger: { info() {}, warn() {}, error() {}, debug() {} },
});
const json = (res, value, status = 200) => {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(value));
};
const server = createServer(async (req, res) => {
  res.setHeader(
    'content-security-policy',
    "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; media-src 'self' blob:; img-src 'self' data: blob:; font-src 'self' data:",
  );
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    const route = url.pathname.replace('/dsh-pet-7340/', '');
    if (route === 'config' && req.method === 'GET') return json(res, config);
    if (route === 'config/meta')
      return json(res, {
        previews: {},
        media: {},
        features: legacy ? {} : { entryWeights: true, roleCapabilities: true },
        roleWeights: Object.fromEntries(
          Object.keys(config).map((entry) => [
            entry,
            { source: entry === 'main' ? 'builtin' : 'role-override', editable: true },
          ]),
        ),
      });
    if (route === 'config/capabilities') {
      capRequests++;
      return json(res, {
        version: 1,
        scope: 'configured-assets',
        complete: true,
        entries: Object.fromEntries(
          Object.keys(config).map((entry) => [
            entry,
            {
              names: ['own-idle'],
              assets: Object.fromEntries(
                [...new Set(config[entry].pets.map((instance) => instance.assetRoot || entry))].map((assetRoot) => [
                  assetRoot,
                  { 'own-idle': { state: 'present', bytes: 441437 } },
                ]),
              ),
            },
          ]),
        ),
      });
    }
    if (req.method === 'PUT' || req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      writes.push({ route, method: req.method, body });
      if (route === 'config/entry') {
        if (legacy) return json(res, { error: 'unsupported' }, 404);
        assert.ok(config[body.entry]);
        config[body.entry].animationWeights = body.animationWeights;
        return json(res, { ok: true, ...body });
      }
      if (route === 'config') {
        Object.assign(config.main, body);
        return json(res, config);
      }
      if (route === 'pet-update') return json(res, { ok: true });
      return json(res, { error: 'unexpected fixture write' }, 400);
    }
    return staticListener(req, res);
  } catch (error) {
    json(res, { error: String(error) }, 500);
  }
});
let browser;
const checks = [];
try {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  browser = await chromium.launch({ headless: true, channel: 'chrome' });
  const page = await browser.newPage();
  const origin = 'http://127.0.0.1:' + server.address().port;
  const foreign = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (/^https?:$/.test(url.protocol) && url.origin !== origin) foreign.push(url.origin);
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + server.address().port + '/pet/settings.html');
  await page.locator('#status').filter({ hasText: '已加载' }).waitFor();
  assert.equal(
    await page.getByRole('button', { name: '缓存与诊断', exact: true }).count(),
    1,
    'settings must expose diagnostics',
  );
  assert.equal(
    await page.getByRole('button', { name: '角色动作', exact: true }).count(),
    1,
    'settings must expose role controls',
  );
  await page.getByRole('button', { name: '缓存与诊断', exact: true }).click();
  await page.getByText('当前浏览器资料目录', { exact: true }).waitFor();
  assert.equal(writes.length, 0);
  checks.push('diagnostics tab is read-only and accurately scoped');

  await page.getByRole('button', { name: '角色动作', exact: true }).click();
  const picker = page.getByRole('combobox', { name: '选择角色实例' });
  await picker.selectOption('2');
  await page.getByText('素材根：main；配置去重动作 1 段。', { exact: true }).waitFor();
  await page.getByText('存在 1；缺失或不可用 0；未知 0', { exact: true }).waitFor();
  checks.push('explicit main assetRoot survives the extra-role draft and selects its verified inventory');
  await page.getByRole('spinbutton', { name: '待机权重', exact: true }).fill('22');
  await page.getByRole('spinbutton', { name: '转向权重', exact: true }).fill('12');
  await page.getByRole('spinbutton', { name: '移动权重', exact: true }).fill('13');
  await picker.selectOption('3');
  assert.equal(await page.getByRole('spinbutton', { name: '待机权重', exact: true }).inputValue(), '22');
  assert.ok((await page.locator('#role-controls').innerText()).includes('转向 0%'));
  assert.ok((await page.locator('#role-controls').innerText()).includes('随机动作 78%'));
  await picker.selectOption('4');
  assert.equal(await page.getByRole('spinbutton', { name: '待机权重', exact: true }).inputValue(), '30');
  await picker.selectOption('2');
  assert.equal(await page.getByRole('spinbutton', { name: '待机权重', exact: true }).inputValue(), '22');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('#status').filter({ hasText: '已保存' }).waitFor();
  assert.equal(writes.length, 1, 'weights-only edit must not submit main or clone forms');
  assert.deepEqual(writes[0], {
    route: 'config/entry',
    method: 'PUT',
    body: { entry: 'roleA', animationWeights: { idle: 22, turn: 12, move: 13 } },
  });
  assert.equal(config.roleA.whisperPrompt, 'preserve-A-persona');
  assert.deepEqual(config.roleA.extraField, { retained: true });
  assert.deepEqual(config.roleB.animationWeights, { idle: 30, turn: 5, move: 10 });
  checks.push('clones share drafts, only selected entry writes once, other settings remain untouched');

  await page.getByRole('button', { name: '宠物配置', exact: true }).click();
  await page.locator('#pet-nav [data-pet-index="0"]').click();
  await page
    .locator('#pet-editor-0')
    .getByRole('textbox', { name: '显示名（给人看，可重复）', exact: true })
    .fill('unsaved-main-name');
  await page.getByRole('button', { name: '角色动作', exact: true }).click();
  await picker.selectOption('4');
  await page.getByRole('spinbutton', { name: '待机权重', exact: true }).fill('100');
  await page.getByRole('spinbutton', { name: '转向权重', exact: true }).fill('10');
  await page.getByRole('button', { name: '保存', exact: true }).click();
  await page.locator('#status').filter({ hasText: '保存被拦下' }).waitFor();
  assert.equal(writes.length, 1, 'invalid role weights must block all writes before main save');
  checks.push('role preflight validation precedes every write');
  await page.getByRole('button', { name: '放弃更改', exact: true }).click();
  await page.locator('#status').filter({ hasText: '已加载' }).waitFor();
  await page.getByRole('button', { name: '角色动作', exact: true }).click();
  assert.equal(await page.getByRole('spinbutton', { name: '待机权重', exact: true }).inputValue(), '30');
  assert.equal(await page.getByRole('button', { name: '保存', exact: true }).isDisabled(), true);
  checks.push('explicit discard resets role and ordinary drafts together');

  legacy = true;
  const beforeLegacy = capRequests;
  await page.reload();
  await page.locator('#status').filter({ hasText: '已加载' }).waitFor();
  await page.getByRole('button', { name: '角色动作', exact: true }).click();
  assert.equal(await page.getByRole('spinbutton', { name: '待机权重', exact: true }).isDisabled(), true);
  assert.equal(capRequests, beforeLegacy);
  assert.deepEqual(errors, []);
  assert.deepEqual(foreign, []);
  checks.push('legacy service disables unsupported edits without probing or false success');
  const report = {
    result: 'PASS',
    capturedAt: new Date().toISOString(),
    checks,
    fixtureWrites: writes.length,
    productionRequests: foreign.length,
  };
  writeFileSync(resolve(root, '../.tools/stage2-settings-ui-result.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
} finally {
  await browser?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
}
