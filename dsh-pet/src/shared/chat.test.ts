import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mountChatDialog } from './chat.ts';

/** DOM-facing fixture: dispatch input events and observe requests/visible dialog, not private helpers. */
class Element extends EventTarget {
  children: Element[] = [];
  parent: Element | null = null;
  style: Record<string, string> = {};
  dataset: Record<string, string> = {};
  value = '';
  textContent = '';
  className = '';
  disabled = false;
  scrollHeight = 22;
  appendChild(child: Element) {
    this.children.push(child);
    child.parent = this;
    return child;
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((child) => child !== this);
    this.parent = null;
  }
  contains(target: Element): boolean {
    return target === this || this.children.some((child) => child.contains(target));
  }
  getBoundingClientRect() {
    return { width: 160, height: 40 };
  }
  getContext() {
    return { font: '', measureText: (text: string) => ({ width: text.length * 8 }) };
  }
  focus() {}
}

function fixture(t: TestContext) {
  let now = 1000;
  let ok = false;
  let closed = 0;
  const requests: { text: string }[] = [];
  const body = new Element();
  const document = Object.assign(new EventTarget(), {
    body,
    head: new Element(),
    createElement: () => new Element(),
  });
  const replacements = {
    document,
    window: { innerWidth: 1000, innerHeight: 800 },
    getComputedStyle: () => ({ font: '14px sans-serif' }),
    performance: { now: () => now },
    fetch: async (_url: string, options: { body: string }) => {
      requests.push(JSON.parse(options.body) as { text: string });
      return { json: async () => (ok ? { ok: true } : { ok: false, message: 'isolated failure' }) };
    },
  };
  const previous = Object.keys(replacements).map(
    (name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const,
  );
  for (const [name, value] of Object.entries(replacements)) {
    Object.defineProperty(globalThis, name, { value, writable: true, configurable: true });
  }
  t.after(() => {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else Reflect.deleteProperty(globalThis, name);
    }
  });
  const dialog = mountChatDialog({ petId: 'own-pet', x: 10, y: 10, onClose: () => closed++ });
  const input = body.children[0].children[0];
  input.value = 'nihao';
  return {
    input,
    requests,
    body,
    document,
    dialog,
    closed: () => closed,
    time: (value: number) => {
      now = value;
    },
    succeed: () => {
      ok = true;
    },
    key(fields: { key?: string; shiftKey?: boolean; isComposing?: boolean; keyCode?: number; repeat?: boolean } = {}) {
      const event = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Enter', ...fields });
      input.dispatchEvent(event);
      return event;
    },
    compose(type: 'compositionstart' | 'compositionend') {
      input.dispatchEvent(new Event(type));
    },
    async settle() {
      for (let i = 0; i < 8; i++) await Promise.resolve();
    },
  };
}

test('输入法选字的回车交给组合输入，不发送原始拼音或阻止上屏', async (t) => {
  const f = fixture(t);
  f.compose('compositionstart');
  const event = f.key();
  assert.equal(f.requests.length, 0, '选字回车不能调用对话接口');
  assert.equal(event.defaultPrevented, false, '组合态不能阻止输入法上屏');
  await f.settle();
});

for (const fields of [{ isComposing: true }, { keyCode: 229 }]) {
  test(`原生组合标志独立防误发 ${JSON.stringify(fields)}`, async (t) => {
    const f = fixture(t);
    const event = f.key(fields);
    assert.equal(f.requests.length, 0);
    assert.equal(event.defaultPrevented, false);
    await f.settle();
  });
}

test('上屏结束后的回车静默50ms，边界后正常发送中文一次', async (t) => {
  const f = fixture(t);
  f.compose('compositionstart');
  f.compose('compositionend');
  f.input.value = '你好';
  f.time(1049);
  assert.equal(f.key().defaultPrevented, true);
  assert.equal(f.requests.length, 0);
  f.time(1050);
  assert.equal(f.key().defaultPrevented, true);
  assert.deepEqual(f.requests, [{ text: '你好' }]);
  await f.settle();
});

test('长按重复回车被吞掉，Shift+Enter保留原生换行', async (t) => {
  const f = fixture(t);
  assert.equal(f.key({ repeat: true }).defaultPrevented, true);
  assert.equal(f.key({ shiftKey: true }).defaultPrevented, false);
  assert.equal(f.requests.length, 0);
  await f.settle();
});

test('正常提交期间只发送一次，成功关闭对话框', async (t) => {
  const f = fixture(t);
  f.succeed();
  f.key();
  f.key();
  assert.equal(f.requests.length, 1);
  await f.settle();
  assert.equal(f.body.children.length, 0);
  assert.equal(f.closed(), 1);
});

test('发送失败保留内容与可重试输入框，Esc仍可关闭', async (t) => {
  const f = fixture(t);
  f.key();
  await f.settle();
  assert.equal(f.body.children.length, 1);
  assert.equal(f.input.value, 'nihao');
  assert.equal(f.input.disabled, false);
  const escape = Object.assign(new Event('keydown'), { key: 'Escape' });
  f.document.dispatchEvent(escape);
  assert.equal(f.body.children.length, 0);
  assert.equal(f.closed(), 1);
});
