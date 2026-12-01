/* Safe diagnostics UI: aggregates only, scoped to the adapter's current profile/origin. */
(function () {
  'use strict';
  const REASONS = Object.freeze({
    'metadata-missing-or-invalid': '缺少或无效的受信元数据',
    'unsupported-origin': '不支持的协议或来源',
    'item-too-large': '超过单段缓存上限（仍可原生播放）',
    'queue-full': '缓存提升队列已满',
    'db-unavailable': '可选存储不可用',
    'generation-changed': '清理或换代后丢弃旧任务',
    'copy-timeout-or-abort': '缓存副本超时或取消',
    'cache-only-unavailable': '原生HTTP缓存副本不可用',
    'response-status': '缓存副本响应状态不符',
    'content-type': '缓存副本类型不符',
    'content-length': '缓存副本长度不符',
    'blob-validation': 'Blob校验不符',
    'quota-or-write': '存储配额或事务写入失败',
    'object-url': 'Object URL创建失败',
    'blob-decode-fallback': 'Blob解码失败，回退HTTP',
    'versioned-http-fallback': '版本化HTTP失败，回退原始地址',
  });
  const numeric = (value) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1e15 ? value : null;
  function sanitize(input, kind = 'browser') {
    const raw = input?.cache || {};
    const available = raw.available === true;
    const supported = raw.diagnosticsVersion === 1;
    const reasons = {};
    if (supported) {
      for (const code of Object.keys(REASONS)) {
        const value = numeric(raw.reasons?.[code]);
        if (value !== null) reasons[code] = value;
      }
    }
    const cache = {
      diagnosticsVersion: supported ? 1 : null,
      available,
      storageScope: 'current-profile-origin',
      countersScope: 'current-page-session',
      entries: available ? numeric(raw.entries) : null,
      bytes: available ? numeric(raw.bytes) : null,
      sessionStartedAt: numeric(raw.sessionStartedAt),
      sampledAt: numeric(raw.sampledAt),
      limits: {
        maxBytes: numeric(raw.limits?.maxBytes),
        maxItemBytes: numeric(raw.limits?.maxItemBytes),
        maxEntries: numeric(raw.limits?.maxEntries),
      },
      reasons,
    };
    for (const key of ['hits', 'misses', 'promoted', 'skipped', 'errors']) cache[key] = numeric(raw[key]);
    return {
      schema: 'dsh-pet-diagnostics/v1',
      capturedAt: new Date().toISOString(),
      scope: kind === 'desktop' ? 'desktop' : 'browser',
      cache,
      runtime: {
        cpuPercent: numeric(input?.runtime?.cpuPercent),
        workingSetBytes: numeric(input?.runtime?.workingSetBytes),
      },
    };
  }
  function serialize(snapshot, kind = 'browser') {
    return JSON.stringify(sanitize(snapshot, kind), null, 2) + '\n';
  }
  function mount(root, adapter) {
    let alive = true;
    let operation = 0;
    let busy = false;
    const urls = new Map();
    const make = (tag, text, className) => {
      const element = document.createElement(tag);
      if (text !== undefined) element.textContent = text;
      if (className) element.className = className;
      return element;
    };
    const number = (value) => (value === null ? '未提供' : value.toLocaleString('zh-CN'));
    const box = make('div', undefined, 'pet-diagnostics');
    const scope = adapter.scope === 'desktop' ? 'desktop' : 'browser';
    box.appendChild(make('h3', scope === 'desktop' ? '当前桌宠壳资料目录' : '当前浏览器资料目录'));
    box.appendChild(
      make('p', '容量属于当前资料目录及站点；计数仅为当前页面会话。原因是事件次数，不等于素材数。', 'hint'),
    );
    box.appendChild(
      make(
        'p',
        scope === 'desktop'
          ? '此处读取当前桌宠页面会话；不含系统HTTP缓存、安装下载缓存或其他客户端。'
          : '此处读取当前设置页会话；浏览器数字不代表桌宠壳。不含系统HTTP缓存或安装下载缓存。',
        'hint',
      ),
    );
    const values = make('dl', undefined, 'meta');
    const reasons = make('dl', undefined, 'meta');
    const detail = make('p', '', 'hint');
    const status = make('p', '', 'hint');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    const buttons = make('div', undefined, 'row');
    const refreshButton = make('button', '刷新诊断', 'btn');
    const clearButton = make('button', '清理当前媒体缓存', 'btn danger');
    const exportButton = make('button', '导出脱敏诊断', 'btn');
    for (const button of [refreshButton, clearButton, exportButton]) {
      button.type = 'button';
      buttons.appendChild(button);
    }
    for (const element of [values, detail, reasons, buttons, status]) box.appendChild(element);
    root.replaceChildren(box);
    const active = (id) => alive && id === operation;
    const setBusy = (value) => {
      busy = value;
      for (const button of [refreshButton, clearButton, exportButton]) button.disabled = value;
    };
    const addValue = (parent, label, value) => {
      parent.appendChild(make('dt', label));
      parent.appendChild(make('dd', value));
    };
    function render(snapshot) {
      const cache = snapshot.cache;
      values.replaceChildren();
      addValue(values, '媒体L2存储', cache.available ? 'L2可用' : 'L2不可用，仍可原生播放');
      for (const [label, value] of [
        ['已存条目', cache.entries],
        ['已用容量（字节）', cache.bytes],
        ['容量上限（字节）', cache.limits.maxBytes],
        ['单段上限（字节）', cache.limits.maxItemBytes],
        ['条目上限', cache.limits.maxEntries],
        ['本页绑定命中', cache.hits],
        ['本页绑定未命中', cache.misses],
        ['本页已提升', cache.promoted],
        ['本页提升跳过', cache.skipped],
        ['本页Object URL错误', cache.errors],
        ['已连接进程CPU（%）', snapshot.runtime.cpuPercent],
        ['已连接进程工作集（字节）', snapshot.runtime.workingSetBytes],
      ])
        addValue(values, label, number(value));
      reasons.replaceChildren();
      detail.textContent =
        cache.diagnosticsVersion === 1 ? '本页原因明细（无素材URL或异常原文）' : '旧运行时未提供原因明细';
      for (const [code, count] of Object.entries(cache.reasons)) {
        if (count > 0) addValue(reasons, REASONS[code], number(count));
      }
      if (cache.diagnosticsVersion === 1 && !reasons.children.length) addValue(reasons, '原因事件', '本页尚无事件');
    }
    async function refresh() {
      const id = ++operation;
      if (!alive) return;
      setBusy(true);
      try {
        const snapshot = sanitize(await adapter.getSnapshot(), scope);
        if (!active(id)) return;
        render(snapshot);
        status.textContent = '已刷新诊断';
      } catch {
        if (active(id)) status.textContent = '诊断暂不可用；未读取或更改配置';
      } finally {
        if (active(id)) setBusy(false);
      }
    }
    async function clearCache() {
      if (!alive || busy || !window.confirm('只清当前资料目录及站点的媒体L2，不删除素材源文件。继续吗？')) return;
      const id = ++operation;
      setBusy(true);
      try {
        const ok = await adapter.clearCache();
        if (!active(id)) return;
        const snapshot = sanitize(await adapter.getSnapshot(), scope);
        if (!active(id)) return;
        render(snapshot);
        status.textContent =
          ok === true ? '清理完成；会话计数保留，当前播放不受影响' : '清理失败；未删除任何素材源文件';
      } catch {
        if (active(id)) status.textContent = '清理失败；未删除任何素材源文件';
      } finally {
        if (active(id)) setBusy(false);
      }
    }
    async function exportSnapshot() {
      if (!alive || busy) return;
      const id = ++operation;
      setBusy(true);
      try {
        const snapshot = await adapter.getSnapshot();
        if (!active(id)) return;
        const url = URL.createObjectURL(new Blob([serialize(snapshot, scope)], { type: 'application/json' }));
        const link = make('a');
        link.href = url;
        link.download = 'dsh-pet-diagnostics.json';
        link.hidden = true;
        root.appendChild(link);
        link.click();
        link.remove();
        urls.set(
          url,
          window.setTimeout(() => {
            URL.revokeObjectURL(url);
            urls.delete(url);
          }, 1000),
        );
        status.textContent = '已导出脱敏诊断（仅白名单聚合数据）';
      } catch {
        if (active(id)) status.textContent = '诊断导出失败；没有导出配置或原始日志';
      } finally {
        if (active(id)) setBusy(false);
      }
    }
    refreshButton.addEventListener('click', refresh);
    clearButton.addEventListener('click', clearCache);
    exportButton.addEventListener('click', exportSnapshot);
    void refresh();
    return {
      refresh,
      dispose() {
        if (!alive) return;
        alive = false;
        operation++;
        refreshButton.removeEventListener('click', refresh);
        clearButton.removeEventListener('click', clearCache);
        exportButton.removeEventListener('click', exportSnapshot);
        for (const [url, timer] of urls) {
          window.clearTimeout(timer);
          URL.revokeObjectURL(url);
        }
        urls.clear();
        root.replaceChildren();
      },
    };
  }
  globalThis.PetDiagnostics = Object.freeze({ sanitize, serialize, mount });
})();
