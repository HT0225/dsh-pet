/* Local native diagnostics view. Only the main-process whitelist snapshot crosses its narrow bridge. */
(function () {
  'use strict';
  const api = window.petDiagnostics;
  const element = (id) => document.getElementById(id);
  const status = element('status');
  const summary = element('summary');
  const preview = element('snapshot');
  const buttons = ['refresh', 'clear', 'export'].map(element);
  const urls = new Set();
  let alive = true;
  let busy = false;
  const number = (value) =>
    typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('zh-CN') : '未知';
  element('scope-note').textContent = '当前桌宠壳页面会话；不是浏览器设置页计数，不代表其它客户端或站点。';
  function setBusy(value) {
    busy = value;
    for (const button of buttons) button.disabled = value;
  }
  function render(snapshot) {
    const cache = snapshot.cache;
    const rows = [
      ['最近成功采样（UTC）', snapshot.capturedAt],
      ['媒体 L2 状态', cache.available === true ? '可用' : '不可用／未知（原生播放不受此可选缓存控制）'],
      ['L2 条目', number(cache.entries)],
      ['L2 字节', number(cache.bytes)],
      ['当前页面命中', number(cache.hits)],
      ['当前页面未命中', number(cache.misses)],
      ['当前页面提升', number(cache.promoted)],
      ['当前页面跳过', number(cache.skipped)],
      ['当前页面错误', number(cache.errors)],
      ['当前壳应用 CPU（多进程合计，%）', number(snapshot.runtime.cpuPercent)],
      ['当前壳工作集合计（字节，含共享页重复）', number(snapshot.runtime.workingSetBytes)],
    ];
    summary.replaceChildren();
    for (const [label, value] of rows) {
      const term = document.createElement('dt');
      term.textContent = label;
      const detail = document.createElement('dd');
      detail.textContent = value;
      summary.append(term, detail);
    }
    preview.textContent = JSON.stringify(snapshot, null, 2);
  }
  async function snapshot() {
    const reply = await api.getSnapshot();
    if (
      !alive ||
      reply?.ok !== true ||
      reply.snapshot?.schema !== 'dsh-pet-diagnostics/v1' ||
      reply.snapshot.scope !== 'desktop'
    )
      throw new Error('unavailable');
    return reply.snapshot;
  }
  async function run(action) {
    if (!alive || busy) return;
    setBusy(true);
    try {
      await action();
    } catch {
      if (alive) status.textContent = '当前桌宠诊断不可用（加载、导航、关闭或超时）；未导出原始数据。';
    } finally {
      if (alive) setBusy(false);
    }
  }
  element('refresh').addEventListener('click', () => {
    void run(async () => {
      const current = await snapshot();
      if (!alive) return;
      render(current);
      status.textContent = '已刷新当前桌宠快照。';
    });
  });
  element('clear').addEventListener('click', () => {
    void run(async () => {
      const result = await api.clearCache();
      if (!alive) return;
      if (result?.ok === true) {
        try {
          render(await snapshot());
        } catch {
          /* Keep the last explicitly dated successful snapshot. */
        }
        if (alive) status.textContent = '清理完成；仅操作当前桌宠媒体 L2，会话计数保留，素材源文件未操作。';
      } else
        status.textContent = result?.reason === 'cancelled' ? '已取消清理。' : '清理未确认成功；素材源文件未操作。';
    });
  });
  element('export').addEventListener('click', () => {
    void run(async () => {
      const current = await snapshot();
      if (!alive) return;
      render(current);
      const url = URL.createObjectURL(
        new Blob([JSON.stringify(current, null, 2) + '\n'], { type: 'application/json' }),
      );
      urls.add(url);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'dsh-pet-desktop-diagnostics.json';
      link.hidden = true;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => {
        URL.revokeObjectURL(url);
        urls.delete(url);
      }, 1000);
      status.textContent = '已导出脱敏快照，不含原始日志、地址或资料路径。';
    });
  });
  window.addEventListener('unload', () => {
    alive = false;
    for (const url of urls) URL.revokeObjectURL(url);
    urls.clear();
  });
  void run(async () => {
    const current = await snapshot();
    if (!alive) return;
    render(current);
    status.textContent = '已刷新当前桌宠快照。';
  });
})();
