import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readAllConfig } from './config.ts';
import { pickSleepSequence, pickSleepFallback } from '../shared/sleep.ts';

test('内置主角色选择固定三段，旧用户与其它角色整段覆盖保持自有单段且不写用户配置', () => {
  const directory = mkdtempSync(fileURLToPath(new URL('../../../.tools/stage2-sleep-config-', import.meta.url)));
  const paths = {
    defaultFile: fileURLToPath(new URL('../../assets/config.jsonc', import.meta.url)),
    userFile: join(directory, 'main-config.jsonc'),
    petDir: join(directory, 'pet'),
  };
  mkdirSync(paths.petDir);
  const defaults = readAllConfig(paths);
  assert.deepEqual(
    pickSleepSequence(defaults.main.animations, () => 0),
    { start: '睡觉-开始', loop: '睡觉-循环', end: '睡觉-起来' },
  );
  const own = JSON.parse(JSON.stringify(defaults.main.animations));
  delete own.sleep;
  own.events.sleep = ['自己的睡姿'];
  own.idle = ['自己的待机'];
  const userText = JSON.stringify({ animations: own, whisperPrompt: 'preserved-persona' });
  writeFileSync(paths.userFile, userText);
  writeFileSync(join(paths.petDir, 'other-config.json'), JSON.stringify({ animations: own, pets: [{ id: 'other' }] }));
  const merged = readAllConfig(paths);
  assert.equal(pickSleepSequence(merged.main.animations), null);
  assert.equal(pickSleepFallback(merged.main.animations), '自己的睡姿');
  assert.equal(pickSleepSequence(merged.other.animations), null);
  assert.equal(pickSleepFallback(merged.other.animations), '自己的睡姿');
  assert.equal(readFileSync(paths.userFile, 'utf8'), userText);
});
