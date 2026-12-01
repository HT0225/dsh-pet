import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../../runtime/electron-helper/settings.js', import.meta.url), 'utf8');

test('设置页允许专属预览 Blob，脚本策略仍仅允许同源', () => {
  const html = readFileSync(new URL('../../runtime/electron-helper/settings.html', import.meta.url), 'utf8');
  const policy = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1];
  assert.ok(policy);
  const directives = new Map(
    policy.split(';').map((part) => {
      const [name, ...sources] = part.trim().split(/\s+/);
      return [name, sources];
    }),
  );
  assert.deepEqual(directives.get('media-src'), ["'self'", 'http:', 'https:', 'blob:']);
  assert.deepEqual(directives.get('script-src'), ["'self'"]);
});
const config = { main: { pets: [{ id: 'main', name: '原主宠' }] }, other: { pets: [{ id: 'other', name: '原角色' }] } };
function observe(code: string, disabled = false) {
  return JSON.parse(
    runInNewContext(source + '\nmerged=' + JSON.stringify(config) + ';deriveDraft();JSON.stringify(' + code + ');', {
      location: { origin: 'https://test.invalid' },
      document: { addEventListener() {} },
      localStorage: {
        getItem() {
          if (disabled) throw Error('disabled');
          return JSON.stringify([JSON.stringify(['other', 'other']), JSON.stringify(['main', 'main'])]);
        },
      },
    }) as string,
  ) as unknown;
}
test('浏览器排序只影响视图原索引，不改变保存负载和草稿顺序', () => {
  assert.deepEqual(
    observe('({indices:petViewIndices(),ids:draft.pets.map(p=>p.id),saved:saveBody().pets.map(p=>p.id),dirty})'),
    { indices: [1, 0], ids: ['main', 'other'], saved: ['main'], dirty: false },
  );
});
test('名称和id编辑不改变会话身份或误用另一角色预览', () => {
  assert.deepEqual(
    observe(
      `(()=>{const p=draft.pets[0],key=petViewKey(p);meta={previews:{[key]:{url:'/dsh-pet-7340/thumb/main/own.webm',assetRoot:'main',name:'own'}}};p.id='edited';p.name='edited';return {key:petViewKey(p),indices:petViewIndices(),preview:previewFor(p)}})()`,
    ),
    {
      key: JSON.stringify(['main', 'main']),
      indices: [1, 0],
      preview: { url: '/dsh-pet-7340/thumb/main/own.webm', assetRoot: 'main', name: 'own' },
    },
  );
});
test('确认保存新id后迁移排序键，同时保留已校验的原预览身份', () => {
  assert.deepEqual(
    observe(
      `(()=>{const p=draft.pets[0],key=petViewKey(p);meta={previews:{[key]:{url:'/dsh-pet-7340/thumb/main/own.webm',assetRoot:'main',name:'own'}}};p.id='edited';merged.main.pets[0].id='edited';deriveDraft(true);return {key:petViewKey(draft.pets[0]),indices:petViewIndices(),preview:previewFor(draft.pets[0])}})()`,
    ),
    {
      key: JSON.stringify(['main', 'edited']),
      indices: [1, 0],
      preview: { url: '/dsh-pet-7340/thumb/main/own.webm', assetRoot: 'main', name: 'own' },
    },
  );
});

test('合法交换两个main实例id时，排序与缓存按原会话身份批量迁移', () => {
  assert.deepEqual(
    observe(`(()=>{
    merged.main.pets=[{id:'a',name:'A'},{id:'b',name:'B'}];deriveDraft();
    petOrder=[petViewKey(draft.pets[0]),petViewKey(draft.pets[1])];
    const a=petOrder[0],b=petOrder[1];
    previewCache.set(a+'/desktop',{marker:'A'});previewCache.set(b+'/desktop',{marker:'B'});
    draft.pets[0].id='b';draft.pets[1].id='a';
    merged.main.pets=[{id:'b',name:'A'},{id:'a',name:'B'}];deriveDraft(true);
    return {order:petOrder,indices:petViewIndices(),cache:[previewCache.get(JSON.stringify(['main','b'])+'/desktop')?.marker,previewCache.get(JSON.stringify(['main','a'])+'/desktop')?.marker]};
  })()`),
    { order: [JSON.stringify(['main', 'b']), JSON.stringify(['main', 'a'])], indices: [0, 1, 2], cache: ['A', 'B'] },
  );
});

test('未确认交换id后放弃修改仍按原会话身份保留顺序与选中角色', () => {
  assert.deepEqual(
    observe(`(()=>{
    merged.main.pets=[{id:'a',name:'A'},{id:'b',name:'B'}];deriveDraft();
    petOrder=[petViewKey(draft.pets[0]),petViewKey(draft.pets[1])];selectedPetIndex=0;
    draft.pets[0].id='b';draft.pets[1].id='a';deriveDraft();
    return {order:petOrder,indices:petViewIndices(),selected:draft.pets[selectedPetIndex].id};
  })()`),
    { order: [JSON.stringify(['main', 'a']), JSON.stringify(['main', 'b'])], indices: [0, 1, 2], selected: 'a' },
  );
});

test('配置重载移除角色时释放无效视频缓存，不保留媒体资源', () => {
  assert.deepEqual(
    observe(`(()=>{
    const calls=[]; const key=petViewKey(draft.pets[1]);
    previewCache.set(key+'/desktop',{video:{pause(){calls.push('pause')},removeAttribute(name){calls.push('remove:'+name)},load(){calls.push('load')}},frame:{remove(){calls.push('detach')}}});
    delete merged.other;deriveDraft();return {size:previewCache.size,calls};
  })()`),
    { size: 0, calls: ['pause', 'remove:src', 'load', 'detach'] },
  );
});

test('其他角色缺元数据时不会回退为主宠物视频', () => {
  assert.equal(
    observe(
      `(()=>{meta={previews:{[JSON.stringify(['main','main'])]:{url:'/dsh-pet-7340/thumb/main/own.webm',assetRoot:'main',name:'own'}}};return previewFor(draft.pets[1]);})()`,
    ),
    null,
  );
});

test('存储被禁用或旧服务缺预览时仍可加载真实配置', () => {
  assert.deepEqual(
    observe('({indices:petViewIndices(),preview:previewFor(draft.pets[1]),names:draft.pets.map(p=>p.name)})', true),
    { indices: [0, 1], preview: null, names: ['原主宠', '原角色'] },
  );
});

// Public seam: boot/load buttons and rendered preview DOM events. This DOM/media
// collaborator models delayed readiness, not browser decoding, CSP, or HTTP caching.
class PreviewNode {
  children: PreviewNode[] = [];
  parent: PreviewNode | null = null;
  attributes = new Map<string, string>();
  listeners = new Map<string, ((event: { relatedTarget?: PreviewNode; target: PreviewNode }) => void)[]>();
  dataset: Record<string, string> = {};
  className = '';
  id = '';
  hidden = false;
  disabled = false;
  value: unknown = '';
  checked = false;
  muted = false;
  readyState = 0;
  paused = true;
  playCalls = 0;
  style = { display: '' };
  private text = '';
  readonly tag: string;
  constructor(tag: string) {
    this.tag = tag;
  }
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(value: string) {
    this.text = value;
    for (const child of this.children) child.parent = null;
    this.children = [];
  }
  get src() {
    return this.attributes.get('src') || '';
  }
  set src(value: string) {
    this.attributes.set('src', value);
  }
  get isConnected(): boolean {
    return this.tag === 'document' || !!this.parent?.isConnected;
  }
  get classList() {
    return { toggle: () => {} };
  }
  append(...nodes: (PreviewNode | string)[]) {
    for (const value of nodes) {
      const node = typeof value === 'string' ? new PreviewNode('#text') : value;
      if (typeof value === 'string') node.textContent = value;
      node.remove();
      node.parent = this;
      this.children.push(node);
    }
  }
  remove() {
    if (this.parent) this.parent.children = this.parent.children.filter((node) => node !== this);
    this.parent = null;
  }
  setAttribute(name: string, value: unknown) {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
    if (name.startsWith('data-'))
      this.dataset[name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())] = String(value);
  }
  getAttribute(name: string) {
    return this.attributes.get(name) ?? null;
  }
  removeAttribute(name: string) {
    this.attributes.delete(name);
  }
  addEventListener(name: string, listener: (event: { relatedTarget?: PreviewNode; target: PreviewNode }) => void) {
    this.listeners.set(name, [...(this.listeners.get(name) || []), listener]);
  }
  emit(name: string, relatedTarget?: PreviewNode) {
    for (const listener of this.listeners.get(name) || []) listener({ relatedTarget, target: this });
  }
  contains(node?: PreviewNode): boolean {
    return this === node || this.children.some((child) => child.contains(node));
  }
  matches(selector: string): boolean {
    if (selector === '[hidden]') return this.hidden;
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    if (selector.startsWith('.')) return this.className.split(' ').includes(selector.slice(1));
    if (selector.startsWith('[')) return this.attributes.has(selector.slice(1, -1));
    return this.tag === selector;
  }
  closest(selector: string): PreviewNode | null {
    return this.matches(selector) ? this : this.parent?.closest(selector) || null;
  }
  querySelectorAll(selector: string): PreviewNode[] {
    const parts = selector.split(' '),
      last = parts.pop()!;
    return this.children
      .flatMap((node) => [node, ...node.querySelectorAll('*')])
      .filter(
        (node) => (last === '*' || node.matches(last)) && (!parts.length || !!node.parent?.closest(parts.join(' '))),
      );
  }
  querySelector(selector: string): PreviewNode | null {
    return this.querySelectorAll(selector)[0] || null;
  }
  getClientRects() {
    return this.isConnected && !this.closest('[hidden]') ? [{}] : [];
  }
  load() {
    this.readyState = 0;
    this.paused = true;
  }
  play() {
    this.playCalls++;
    if (this.readyState < 2) return Promise.reject(Error('not ready'));
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
}
async function previewUI() {
  const document = new PreviewNode('document');
  const html = readFileSync(new URL('../../runtime/electron-helper/settings.html', import.meta.url), 'utf8');
  for (const [, id] of html.matchAll(/\bid="([^"]+)"/g)) {
    const node = new PreviewNode('div');
    node.id = id;
    document.append(node);
  }
  const get = (selector: string) => {
    const node = document.querySelector(selector);
    assert.ok(node, selector);
    return node;
  };
  for (const id of ['sec-pets', 'sec-global', 'sec-physics', 'sec-files']) {
    const panel = get('#' + id);
    panel.className = 'settings-panel';
    panel.hidden = id !== 'sec-pets';
    const button = new PreviewNode('button');
    button.setAttribute('data-panel', id);
    document.append(button);
  }
  get('#sec-pets').append(get('#pet-nav'), get('#pet-mobile-preview'), get('#pet-list'));
  const thumb = '/dsh-pet-7340/thumb/main/own.webm';
  let version: string | null = 'a'.repeat(64);
  const pending = new Map<PreviewNode, { raw: string; isCurrent?: () => boolean; cancelled: boolean }>();
  const released: PreviewNode[] = [];
  const apiConfig = structuredClone(config);
  const globals = {
    URL,
    location: { origin: 'https://test.invalid' },
    document,
    window: { scrollTo() {} },
    localStorage: {
      getItem() {
        return null;
      },
      setItem() {},
    },
    fetch: async (url: string, options: { method?: string; body?: string } = {}) => {
      if (options.method === 'PUT') Object.assign(apiConfig.main, JSON.parse(options.body || '{}'));
      return {
        ok: true,
        json: async () =>
          url.endsWith('/meta')
            ? {
                previews: { '["main","main"]': { url: thumb, assetRoot: 'main', name: 'own' } },
                ...(version === null ? {} : { media: { [thumb]: { version, size: 100, contentType: 'video/webm' } } }),
              }
            : structuredClone(apiConfig),
      };
    },
    PetMediaCache: {
      configure() {},
      bind(video: PreviewNode, raw: string, options: { isCurrent?: () => boolean } = {}) {
        const entry = { raw, isCurrent: options.isCurrent, cancelled: false };
        pending.set(video, entry);
        return {
          cancelPending() {
            entry.cancelled = true;
          },
        };
      },
      release(video: PreviewNode) {
        released.push(video);
        const entry = pending.get(video);
        if (entry) entry.cancelled = true;
      },
    },
  };
  Object.assign(document, { createElement: (tag: string) => new PreviewNode(tag) });
  runInNewContext(source, globals);
  const settled = async (status = /^已加载/) => {
    for (let n = 0; n < 50 && get('#btn-discard').disabled; n++) await Promise.resolve();
    assert.equal(get('#btn-discard').disabled, false, get('#status').textContent);
    assert.match(get('#status').textContent, status);
  };
  document.emit('DOMContentLoaded');
  await settled();
  return {
    document,
    get,
    released,
    setVersion(value: string | null) {
      version = value;
    },
    async reload() {
      get('#btn-discard').emit('click');
      await settled();
    },
    async save() {
      get('#btn-save').emit('click');
      await settled(/^已保存/);
    },
    ready() {
      for (const [video, entry] of pending) {
        if (entry.cancelled || entry.isCurrent?.() === false) continue;
        video.src = entry.raw;
        video.load();
        video.readyState = 2;
        video.emit('loadeddata');
      }
      pending.clear();
    },
  };
}

test('重新加载相同专属路径的新服务校验版本会替换视频，旧服务仍安全回退', async () => {
  const ui = await previewUI();
  const original = ui.get('.pet-choice video');
  ui.ready();
  await ui.reload();
  assert.equal(ui.get('.pet-choice video'), original, 'same verified revision reuses rendered video');
  ui.setVersion('b'.repeat(64));
  await ui.reload();
  assert.notEqual(ui.get('.pet-choice video'), original, 'new verified revision must replace same-path video');
  assert.equal(original.isConnected, false);
  assert.equal(original.getAttribute('src'), null);
  assert.ok(ui.released.includes(original));
  assert.equal(ui.document.querySelectorAll('.pet-choice')[1].querySelector('video'), null);
  ui.setVersion(null);
  await ui.reload();
  ui.ready();
  assert.equal(ui.get('.pet-choice video').src, 'https://test.invalid/dsh-pet-7340/thumb/main/own.webm');
});

test('预览查找期间保存新 id 后，原会话视频仍可完成异步绑定', async () => {
  const ui = await previewUI(),
    original = ui.get('.pet-choice video');
  const idInput = ui.get('#pet-0-basic').querySelectorAll('input')[1];
  idInput.value = 'edited';
  idInput.emit('input');
  await ui.save();
  assert.equal(ui.get('.pet-choice video'), original);
  ui.ready();
  assert.equal(original.src, 'https://test.invalid/dsh-pet-7340/thumb/main/own.webm');
});

test('异步预览就绪后兑现悬停意图，鼠标或焦点任一保留时继续播放', async () => {
  const ui = await previewUI(),
    target = ui.get('.pet-choice'),
    video = ui.get('.pet-choice video');
  target.emit('mouseenter');
  assert.equal(video.src, '');
  ui.ready();
  assert.equal(video.paused, false, 'loadeddata retries a still-current hover intent');
  target.emit('focusin');
  target.emit('mouseleave');
  assert.equal(video.paused, false, 'focus keeps playback after mouse leaves');
  target.emit('mouseenter');
  target.emit('focusout');
  assert.equal(video.paused, false, 'hover keeps playback after focus leaves');
  target.emit('mouseleave');
  assert.equal(video.paused, true, 'no remaining intent pauses playback');
});

test('移出、失焦、隐藏页面或分区、隐藏或移除目标后迟到就绪不得后台启动', async () => {
  for (const stop of ['leave', 'blur', 'page', 'panel', 'target-hidden', 'target-removed']) {
    const ui = await previewUI(),
      target = ui.get('.pet-choice'),
      video = ui.get('.pet-choice video');
    target.emit(stop === 'blur' ? 'focusin' : 'mouseenter');
    if (stop === 'leave') target.emit('mouseleave');
    if (stop === 'blur') target.emit('focusout');
    if (stop === 'page') {
      ui.document.hidden = true;
      ui.document.emit('visibilitychange');
    }
    if (stop === 'panel') ui.document.querySelectorAll('[data-panel]')[1].emit('click');
    if (stop === 'target-hidden') target.hidden = true;
    if (stop === 'target-removed') target.remove();
    ui.ready();
    assert.equal(video.paused, true, stop);
    assert.equal(video.playCalls, 0, stop + ': readiness must not issue a background play');
  }
});

test('播放中的预览切分区或页面隐藏立即暂停，迟到事件和页面恢复不自启动', async () => {
  for (const stop of ['page', 'panel']) {
    const ui = await previewUI(),
      target = ui.get('.pet-choice'),
      video = ui.get('.pet-choice video');
    target.emit('focusin');
    ui.ready();
    assert.equal(video.paused, false);
    if (stop === 'page') {
      ui.document.hidden = true;
      ui.document.emit('visibilitychange');
    } else ui.document.querySelectorAll('[data-panel]')[1].emit('click');
    assert.equal(video.paused, true, stop + ': pause immediately');
    video.emit('loadeddata');
    assert.equal(video.paused, true, stop + ': ignore late readiness');
    if (stop === 'page') {
      ui.document.hidden = false;
      ui.document.emit('visibilitychange');
    } else ui.document.querySelectorAll('[data-panel]')[0].emit('click');
    video.emit('loadeddata');
    assert.equal(video.paused, true, stop + ': restoring visibility requires a new intent');
  }
});
