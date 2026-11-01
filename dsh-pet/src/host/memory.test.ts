/**
 * 记忆文件结构清理单测（上游 f913c23 回归）。
 *
 * 记忆文件可能"合法 JSON 但形状不对"：根是数组、桶不是对象、条目不是对象、messages 不是数组。
 * 旧实现照单全收，随后 GET /chat 的 `messages.slice()` 直接抛 `slice is not a function` ——
 * 一条坏数据就能把整条对话接口打挂。
 *
 * sanitizeMemoryStore 是纯函数（不碰磁盘），这里把每种坏形状都钉死：
 *   - 坏桶 / 坏条目 → 丢弃
 *   - messages 非数组 → 换成空数组
 *   - 好数据 → 原样保留（repaired=false）
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { sanitizeMemoryStore } from './index.ts';

describe('sanitizeMemoryStore —— 记忆文件结构清理', () => {
  test('正常结构原样保留，repaired=false', () => {
    const input = {
      main: {
        main: { messages: [{ role: 'user', text: '你好' }] },
      },
    };
    const { clean, repaired } = sanitizeMemoryStore(input);
    assert.equal(repaired, false, '好数据不得被标记为已修复');
    assert.deepEqual(clean, input, '好数据必须原样保留');
  });

  test('根是数组 → 空记忆 + repaired=true', () => {
    const { clean, repaired } = sanitizeMemoryStore([1, 2, 3]);
    assert.equal(repaired, true);
    assert.deepEqual(clean, {});
  });

  test('根是 null / 标量 / undefined → 空记忆 + repaired=true', () => {
    for (const bad of [null, 42, 'text', undefined]) {
      const { clean, repaired } = sanitizeMemoryStore(bad);
      assert.equal(repaired, true, `${String(bad)} 应标记为已修复`);
      assert.deepEqual(clean, {});
    }
  });

  test('桶不是对象（数组 / 字符串 / 数字）→ 丢弃该桶', () => {
    const { clean, repaired } = sanitizeMemoryStore({
      good: { pet1: { messages: [] } },
      badArray: [1, 2, 3],
      badString: 'garbage',
      badNumber: 7,
    });
    assert.equal(repaired, true);
    assert.deepEqual(Object.keys(clean), ['good'], '只保留形状合法的桶');
  });

  test('条目不是对象 → 丢弃该条目，同桶其他条目保留', () => {
    const { clean, repaired } = sanitizeMemoryStore({
      main: {
        goodPet: { messages: [{ role: 'user', text: 'hi' }] },
        badPet: 'garbage-string',
        badPet2: [1, 2],
      },
    });
    assert.equal(repaired, true);
    assert.deepEqual(Object.keys(clean.main!), ['goodPet'], '坏条目丢弃、好条目保留');
  });

  test('messages 不是数组 → 换成空数组（保留条目本身）', () => {
    const { clean, repaired } = sanitizeMemoryStore({
      main: { main: { messages: 'not-an-array' } },
    });
    assert.equal(repaired, true);
    assert.deepEqual(clean.main!.main!.messages, [], 'messages 必须变成空数组而不是被丢掉');
  });

  test('messages 字段缺失 → 换成空数组', () => {
    const { clean, repaired } = sanitizeMemoryStore({ main: { main: {} } });
    assert.equal(repaired, true);
    assert.deepEqual(clean.main!.main!.messages, []);
  });

  test('messages 是空数组 → 合法，不算修复', () => {
    const { clean, repaired } = sanitizeMemoryStore({ main: { main: { messages: [] } } });
    assert.equal(repaired, false, '空数组是合法形状');
    assert.deepEqual(clean.main!.main!.messages, []);
  });

  test('清理结果永远可直接 .slice()（不抛 slice is not a function）', () => {
    // 这是本修复的核心目的：任何输入经过清理后，messages 都必须是真数组
    const nasty = [
      [1, 2, 3],
      null,
      { a: { b: 'x' } },
      { a: { messages: { not: 'array' } } },
      { a: { b: { messages: 123 } }, c: 'drop-me' },
    ];
    for (const input of nasty) {
      const { clean } = sanitizeMemoryStore(input);
      for (const bucket of Object.values(clean)) {
        for (const entry of Object.values(bucket)) {
          assert.ok(Array.isArray(entry.messages), '清理后 messages 必须是数组');
          assert.doesNotThrow(() => entry.messages.slice(), '必须能安全调用 slice()');
        }
      }
    }
  });

  test('多宠物多桶：只坏一个不影响其余', () => {
    const { clean, repaired } = sanitizeMemoryStore({
      main: {
        main: { messages: [{ role: 'user', text: 'a' }] },
        clone1: { messages: 'bad' },
      },
      ojousama: {
        ojousama: { messages: [{ role: 'user', text: 'b' }] },
      },
    });
    assert.equal(repaired, true);
    assert.equal(clean.main!.main!.messages.length, 1, '好的条目不受影响');
    assert.deepEqual(clean.main!.clone1!.messages, [], '坏条目被修成空数组');
    assert.equal(clean.ojousama!.ojousama!.messages.length, 1, '另一个桶完全不受影响');
  });
});
