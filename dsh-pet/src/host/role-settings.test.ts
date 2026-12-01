import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { effectiveWeightView, parseEditedWeights } from '../shared/weights.ts';
import { deriveRoleCapabilities } from '../shared/role-capabilities.ts';

// DOM adapter tests exercise the public mount/input/select/getEdits boundary.
// A real Chrome page is covered by the parent's eventual settings integration acceptance.
class Element extends EventTarget {
  ownerDocument: DocumentAdapter;
  children: Element[] = [];
  dataset: Record<string, string> = {};
  attributes: Record<string, string> = {};
  value = '';
  disabled = false;
  hidden = false;
  className = '';
  text = '';
  constructor(document: DocumentAdapter) {
    super();
    this.ownerDocument = document;
  }
  set textContent(value: string) {
    this.text = value;
    this.children = [];
  }
  get textContent(): string {
    return this.text + this.children.map((child) => child.textContent).join('');
  }
  append(...children: Element[]) {
    this.children.push(...children);
  }
  replaceChildren(...children: Element[]) {
    this.text = '';
    this.children = [...children];
  }
  setAttribute(key: string, value: string) {
    this.attributes[key] = value;
  }
  find(key: string, value: string): Element | undefined {
    if (this.dataset[key] === value) return this;
    for (const child of this.children) {
      const found = child.find(key, value);
      if (found) return found;
    }
    return undefined;
  }
}
class DocumentAdapter {
  createElement() {
    return new Element(this);
  }
}
type Mounted = {
  select(entry: string, pet?: Record<string, unknown>): void;
  getEdits(): unknown[];
  reset(data: { config: unknown; meta: unknown }): void;
  dispose(): void;
};
function mount(meta: Record<string, unknown> = { features: { entryWeights: true, roleCapabilities: true } }) {
  const document = new DocumentAdapter();
  const root = new Element(document);
  const requests: string[] = [];
  const context = {
    PetShared: { effectiveWeightView, parseEditedWeights, deriveRoleCapabilities },
    document,
  };
  runInNewContext(
    readFileSync(new URL('../../runtime/electron-helper/role-settings.js', import.meta.url), 'utf8'),
    context,
  );
  const config = {
    one: {
      animationWeights: { idle: 10, turn: 5, move: 45 },
      animations: { idle: ['own'] },
      pets: [
        { id: 'one-a', mode: 'wander' },
        { id: 'one-b', mode: 'fixed' },
      ],
    },
    two: {
      animationWeights: { idle: 80, turn: 50, move: 20 },
      animations: { idle: ['other'] },
      pets: [{ id: 'two-a' }],
    },
  };
  const api = (context as unknown as { PetRoleSettings: { mount(root: Element, options: unknown): Mounted } })
    .PetRoleSettings;
  const mounted = api.mount(root, {
    config,
    meta,
    request: async (path: string) => {
      requests.push(path);
      return {
        version: 1,
        complete: true,
        entries: { one: { assets: { one: { own: { state: 'present', bytes: 3 } } } } },
      };
    },
  });
  const input = (key: string, value: string) => {
    const field = root.find('roleWeight', key);
    assert.ok(field);
    field.value = value;
    field.dispatchEvent(new Event('input'));
  };
  return { root, mounted, input, config, meta, requests };
}

test('role drafts are shared by clones, isolated by entry, and unchanged legacy totals are not submitted', async () => {
  const f = mount();
  f.mounted.select('one', { id: 'one-a', mode: 'wander' });
  f.input('idle', '20');
  f.mounted.select('one', { id: 'one-b', mode: 'fixed' });
  assert.equal(f.root.find('roleWeight', 'idle')?.value, '20');
  assert.ok(f.root.textContent.includes('随机动作 80%'));
  f.mounted.select('two');
  assert.equal(f.root.find('roleWeight', 'idle')?.value, '80');
  assert.ok(f.root.textContent.includes('旧配置'));
  assert.deepEqual(JSON.parse(JSON.stringify(f.mounted.getEdits())), [
    { entry: 'one', animationWeights: { idle: 20, turn: 5, move: 45 } },
  ]);
  f.input('idle', '60');
  assert.throws(() => f.mounted.getEdits(), /合计/);
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(f.requests, ['/config/capabilities']);
  f.mounted.reset({ config: f.config, meta: f.meta });
  assert.deepEqual(JSON.parse(JSON.stringify(f.mounted.getEdits())), []);
  f.mounted.dispose();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(f.root.children.length, 0, 'late inventory cannot restore a disposed component');
});

test('old servers cannot create unsavable role edits and absent inventory remains explicitly unknown', async () => {
  const f = mount({});
  f.mounted.select('one');
  assert.equal(f.root.find('roleWeight', 'idle')?.disabled, true);
  f.input('idle', '50');
  assert.deepEqual(JSON.parse(JSON.stringify(f.mounted.getEdits())), []);
  assert.ok(f.root.textContent.includes('不支持角色权重保存'));
  assert.ok(f.root.textContent.includes('未知'));
  await Promise.resolve();
  assert.deepEqual(f.requests, []);
});
