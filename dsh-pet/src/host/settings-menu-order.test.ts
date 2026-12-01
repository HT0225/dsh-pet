import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const settings = readFileSync(new URL('../../runtime/electron-helper/settings.js', import.meta.url), 'utf8');
test('读取和保存设置保留原菜单顺序、睡觉文字与显隐，不重排成默认值', () => {
  const items = [
    { id: 'animations', label: '我的动作', visible: true },
    { id: 'sleep', label: '小睡', visible: false },
    { id: 'home', label: '回家', visible: true },
  ];
  const data = { main: { pets: [{ id: 'main', name: '原名称', menuItems: items }] } };
  const result = runInNewContext(
    settings + '\nmerged = ' + JSON.stringify(data) + '; deriveDraft(); JSON.stringify(saveBody().pets[0]);',
    {
      location: { origin: 'https://preview.invalid' },
      document: { addEventListener() {} },
    },
  ) as string;
  const pet = JSON.parse(result) as { name: string; menuItems: typeof items };
  assert.equal(pet.name, '原名称');
  assert.deepEqual(pet.menuItems.slice(0, 3), items);
  assert.equal(new Set(pet.menuItems.map((item) => item.id)).size, pet.menuItems.length);
});
