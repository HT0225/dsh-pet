/**
 * firstPetId 单测 —— 调用方漏传 pet 时的兜底目标必须是真实存在的宠物 id。
 *
 * 背景：/whisper 从 query 读 pet，调用方漏传就是空串。早期实现虽然用 main 的**配置**去生成，
 * 却把空串当键写进 S 的 pets.<id>.say —— state 里于是多出一个 id 为空串的幽灵宠物，
 * 前端按 id 建精灵，表现为一只无配置的野精灵（实测在服务器上真的出现过）。
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { firstPetId } from './index.ts';

const pet = (id: string): Record<string, unknown> => ({ id });

describe('firstPetId —— 兜底目标的选取', () => {
  test('main 条目优先（即使按字母序不是第一）', () => {
    const cfg = {
      aaa: { pets: [pet('aaa1')] },
      main: { pets: [pet('main')] },
    };
    assert.equal(firstPetId(cfg), 'main');
  });

  test('没有 main 条目 → 取按条目名排序后的第一个真实 id', () => {
    const cfg = {
      zebra: { pets: [pet('z1')] },
      alpha: { pets: [pet('a1')] },
    };
    assert.equal(firstPetId(cfg), 'a1');
  });

  test('同一条目多只宠物 → 取第一只', () => {
    const cfg = { main: { pets: [pet('first'), pet('second')] } };
    assert.equal(firstPetId(cfg), 'first');
  });

  test('跳过 id 为空串 / 非字符串 / 缺 id 的坏条目', () => {
    const cfg = {
      main: {
        pets: [{ id: '' }, { id: 42 }, {}, pet('good')],
      },
    };
    assert.equal(firstPetId(cfg), 'good', '必须跳过所有非法 id');
  });

  test('跳过 pets 不是数组的条目', () => {
    const cfg = {
      broken: { pets: 'not-an-array' },
      main: { pets: [pet('main')] },
    };
    assert.equal(firstPetId(cfg), 'main');
  });

  test('完全没有可用宠物 → undefined（调用方自行兜底）', () => {
    assert.equal(firstPetId({}), undefined);
    assert.equal(firstPetId({ main: { pets: [] } }), undefined);
    assert.equal(firstPetId({ main: {} }), undefined);
  });
});
