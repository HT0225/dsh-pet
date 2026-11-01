/**
 * 素材应答的 Range 解析单测（上游 4864269 回归）。
 *
 * 背景：视频会在播放中途按 `Range: bytes=N-` 补数据。服务端若忽略 Range 一律回整份 200，
 * 播放器会把整份当"后半段"拼上去，解到错位处提前触发 ended —— 表现为动作播到一半就跳回待机。
 * 这里钉住三态契约：
 *   - 三种合法单段形式 → 返回闭区间 { start, end }
 *   - 起点越界 / start > end → 'unsatisfiable'（调用方回 416）
 *   - 多段、单位不符、语法非法、无头、总长为 0 → null（调用方回整份 200，保持原行为）
 */
import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { parseRange } from './index.ts';

const TOTAL = 1000;

describe('parseRange —— 单段 Range 解析', () => {
  test('bytes=0-999 → 整份闭区间', () => {
    assert.deepEqual(parseRange('bytes=0-999', TOTAL), { start: 0, end: 999 });
  });

  test('bytes=100-199 → 精确切片', () => {
    assert.deepEqual(parseRange('bytes=100-199', TOTAL), { start: 100, end: 199 });
  });

  test('bytes=500- → 从 500 到末尾（视频补数据的常见形式）', () => {
    assert.deepEqual(parseRange('bytes=500-', TOTAL), { start: 500, end: 999 });
  });

  test('bytes=-100 → 末尾 100 字节（后缀形式）', () => {
    assert.deepEqual(parseRange('bytes=-100', TOTAL), { start: 900, end: 999 });
  });

  test('end 超过总长 → 夹到末尾（不是错误）', () => {
    assert.deepEqual(parseRange('bytes=900-99999', TOTAL), { start: 900, end: 999 });
  });

  test('后缀长度超过总长 → start 夹到 0', () => {
    assert.deepEqual(parseRange('bytes=-99999', TOTAL), { start: 0, end: 999 });
  });

  test('start 越界 → unsatisfiable（应回 416）', () => {
    assert.equal(parseRange('bytes=1000-', TOTAL), 'unsatisfiable');
    assert.equal(parseRange('bytes=5000-6000', TOTAL), 'unsatisfiable');
  });

  test('start > end → unsatisfiable', () => {
    assert.equal(parseRange('bytes=500-100', TOTAL), 'unsatisfiable');
  });

  test('最后 1 字节仍是可达的（边界不off-by-one）', () => {
    assert.deepEqual(parseRange('bytes=999-999', TOTAL), { start: 999, end: 999 });
    assert.deepEqual(parseRange('bytes=999-', TOTAL), { start: 999, end: 999 });
  });

  test('多段 Range → null（回整份，不支持 multipart）', () => {
    assert.equal(parseRange('bytes=0-99,200-299', TOTAL), null);
  });

  test('单位不符 / 语法非法 → null', () => {
    assert.equal(parseRange('items=0-99', TOTAL), null);
    assert.equal(parseRange('bytes=abc-def', TOTAL), null);
    assert.equal(parseRange('bytes=-', TOTAL), null);
    assert.equal(parseRange('', TOTAL), null);
    assert.equal(parseRange(undefined, TOTAL), null);
  });

  test('总长非正 → 一律忽略 Range（null）', () => {
    assert.equal(parseRange('bytes=0-99', 0), null);
    assert.equal(parseRange('bytes=0-99', -1), null);
  });

  test('前后空白可容忍', () => {
    assert.deepEqual(parseRange('  bytes=0-99  ', TOTAL), { start: 0, end: 99 });
  });
});
