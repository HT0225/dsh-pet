/* Role-only settings component. No configuration writes or page boot side effects. */
(() => {
  'use strict';
  const keys = ['idle', 'turn', 'move'];
  const labels = { idle: '待机', turn: '转向', move: '移动', action: '随机动作' };
  const sources = {
    builtin: '内置默认（额外角色不继承用户主角色权重）',
    'main-override': '用户主角色覆盖',
    'role-override': '当前角色条目覆盖',
  };
  const own = (object, key) => object && Object.prototype.hasOwnProperty.call(object, key);

  function mount(root, options) {
    const S = globalThis.PetShared;
    if (!S?.parseEditedWeights || !S?.effectiveWeightView || !S?.deriveRoleCapabilities) {
      throw new Error('角色控件需要先加载 shared-core.js');
    }
    const document = root.ownerDocument;
    let config = options.config || {};
    let meta = options.meta || {};
    let selectedEntry = null;
    let selectedPet = null;
    let disposed = false;
    let revision = 0;
    let inventory = null;
    let inventoryUnavailable = false;
    let capabilityRoot = null;
    const models = new Map();
    const node = (tag, text, className) => {
      const element = document.createElement(tag);
      if (text !== undefined) element.textContent = text;
      if (className) element.className = className;
      return element;
    };
    const editable = (entry) => meta.features?.entryWeights === true && meta.roleWeights?.[entry]?.editable !== false;
    const dirty = () => [...models.values()].some((model) => model.dirty);
    function model(entry) {
      if (!models.has(entry)) {
        const original = config[entry]?.animationWeights || {};
        const values = Object.fromEntries(keys.map((key) => [key, String(Number(original[key]))]));
        models.set(entry, { original, values, initial: { ...values }, dirty: false });
      }
      return models.get(entry);
    }
    const parsedInput = (current) =>
      Object.fromEntries(
        keys.map((key) => [key, current.values[key].trim() === '' ? NaN : Number(current.values[key])]),
      );

    function renderCapabilities() {
      if (!capabilityRoot || disposed || !selectedEntry) return;
      capabilityRoot.replaceChildren();
      const declaration = S.deriveRoleCapabilities(config[selectedEntry]?.animations);
      capabilityRoot.append(node('h4', '动作能力（只读）'));
      const rootName = selectedPet?.assetRoot || selectedEntry;
      const role = own(inventory?.entries, selectedEntry) ? inventory.entries[selectedEntry] : null;
      const assets = own(role?.assets, rootName) ? role.assets[rootName] : null;
      capabilityRoot.append(
        node('p', '素材根：' + rootName + '；配置去重动作 ' + declaration.names.length + ' 段。', 'hint'),
      );
      const stateCount = { present: 0, missing: 0, unknown: 0 };
      const list = node('ul');
      for (const name of declaration.names) {
        const asset = own(assets, name) ? assets[name] : null;
        const state = ['present', 'missing', 'unknown'].includes(asset?.state) ? asset.state : 'unknown';
        stateCount[state]++;
        list.append(
          node('li', name + '：' + { present: '存在', missing: '未找到可用自有文件', unknown: '未知／未扫描' }[state]),
        );
      }
      capabilityRoot.append(
        node(
          'p',
          '存在 ' + stateCount.present + '；缺失或不可用 ' + stateCount.missing + '；未知 ' + stateCount.unknown,
          'hint',
        ),
      );
      capabilityRoot.append(
        node(
          'p',
          '文字气泡：可用；说话动画：' + (declaration.configured.sayAnimation ? '已配置' : '未配置／不支持动画联动'),
          'hint',
        ),
      );
      capabilityRoot.append(
        node(
          'p',
          '睡眠配置：' +
            { sequence: '三段（每段仍须有自有素材）', loop: '单段循环', fallback: '自身待机回退' }[
              declaration.configured.sleep
            ],
          'hint',
        ),
      );
      const countLabels = {
        idle: '待机',
        turn: '转向',
        drag: '拖拽',
        click: '点击',
        move: '移动',
        randomAction: '随机动作',
        balanceAnimation: '余额动画',
      };
      capabilityRoot.append(
        node(
          'p',
          Object.entries(countLabels)
            .map(([key, label]) => label + ' ' + declaration.counts[key])
            .join(' · '),
          'hint',
        ),
      );
      if (declaration.invalidNames)
        capabilityRoot.append(node('p', '有 ' + declaration.invalidNames + ' 项名称不安全，未探测或回显路径。', 'err'));
      if (declaration.truncated || role?.truncated || inventory?.complete === false)
        capabilityRoot.append(node('p', '扫描不完整／达到预算；未知不能当作缺失。', 'hint'));
      if (inventoryUnavailable || !inventory)
        capabilityRoot.append(node('p', '真实文件状态未知：服务端能力清单未提供或尚在加载。', 'hint'));
      capabilityRoot.append(
        node(
          'p',
          '仅检查配置引用的 WebM，不盘点未引用素材；文件存在不等于解码成功。SHA／L2 缺省不代表文件缺失。',
          'hint',
        ),
        list,
      );
    }
    function render() {
      if (disposed) return;
      root.replaceChildren();
      if (!selectedEntry || !own(config, selectedEntry)) {
        root.append(node('p', '请选择角色。', 'hint'));
        return;
      }
      const entry = selectedEntry;
      const current = model(entry);
      const enabled = editable(entry);
      root.append(node('h3', '角色动作频率：' + selectedEntry));
      root.append(node('p', '同一角色条目的所有分身共享；不影响其它角色。类别内部的相对权重是另一层设置。', 'hint'));
      root.append(node('p', '权重来源：' + (sources[meta.roleWeights?.[selectedEntry]?.source] || '未提供'), 'hint'));
      if (!enabled) root.append(node('p', '当前服务端不支持角色权重保存，此区域不会提交。', 'hint'));
      const fields = node('div', undefined, 'grid');
      const view = node('p', '', 'hint');
      const error = node('p', '', 'err');
      error.setAttribute('role', 'status');
      function updateView() {
        const input = parsedInput(current);
        const clean = S.parseEditedWeights(input);
        const shown = current.dirty ? input : current.original;
        const probabilities = S.effectiveWeightView(shown, selectedPet || {});
        view.textContent =
          '实例类别抽选比例（当前输入，空池另行回退）：' +
          Object.entries(labels)
            .map(([key, label]) => {
              const value = probabilities[key];
              return label + ' ' + (Number.isFinite(value) ? Number(value.toFixed(2)) + '%' : '未知');
            })
            .join(' · ');
        error.textContent =
          current.dirty && !clean
            ? '权重须为0..100数字且合计不超过100，不能保存。'
            : !S.parseEditedWeights(current.original) && !current.dirty
              ? '旧配置按原阈值显示，未编辑不会写回或归一化。'
              : '';
      }
      for (const key of keys) {
        const label = node('label', undefined, 'field');
        label.append(node('span', labels[key] + '（%）', 'lbl'));
        const input = node('input');
        input.type = 'number';
        input.min = '0';
        input.max = '100';
        input.step = 'any';
        input.value = current.values[key];
        input.disabled = !enabled;
        input.dataset.roleWeight = key;
        input.setAttribute('aria-label', labels[key] + '权重');
        input.addEventListener('input', () => {
          if (disposed || selectedEntry !== entry || !editable(entry)) return;
          current.values[key] = input.value;
          current.dirty = keys.some((item) => current.values[item] !== current.initial[item]);
          updateView();
          options.onDirty?.(dirty());
        });
        label.append(input);
        fields.append(label);
      }
      root.append(fields, view, error);
      capabilityRoot = node('section');
      root.append(capabilityRoot);
      updateView();
      renderCapabilities();
    }
    async function loadInventory() {
      const token = ++revision;
      inventory = null;
      inventoryUnavailable = false;
      if (meta.features?.roleCapabilities !== true || typeof options.request !== 'function') {
        inventoryUnavailable = true;
        renderCapabilities();
        return;
      }
      try {
        const data = await options.request('/config/capabilities');
        if (disposed || token !== revision) return;
        if (data?.version !== 1 || !data.entries) throw new Error('unsupported');
        inventory = data;
      } catch {
        if (disposed || token !== revision) return;
        inventoryUnavailable = true;
      }
      renderCapabilities();
    }
    const api = {
      select(entry, pet) {
        if (disposed) return;
        selectedEntry = entry;
        selectedPet = pet || config[entry]?.pets?.[0] || {};
        render();
      },
      getEdits() {
        const edits = [];
        for (const [entry, current] of models) {
          if (!current.dirty) continue;
          if (!editable(entry)) throw new Error('当前服务端不支持角色权重保存');
          const clean = S.parseEditedWeights(parsedInput(current));
          if (!clean) throw new Error('角色 ' + entry + '：权重须为0..100数字且合计不超过100');
          edits.push({ entry, animationWeights: clean });
        }
        return edits;
      },
      isDirty: dirty,
      reset(data) {
        if (disposed) return;
        config = data.config || {};
        meta = data.meta || {};
        models.clear();
        inventory = null;
        inventoryUnavailable = false;
        if (!own(config, selectedEntry)) selectedEntry = Object.keys(config)[0] || null;
        selectedPet = config[selectedEntry]?.pets?.[0] || {};
        render();
        void loadInventory();
      },
      dispose() {
        disposed = true;
        revision++;
        models.clear();
        root.replaceChildren();
        capabilityRoot = null;
      },
    };
    selectedEntry = Object.keys(config)[0] || null;
    selectedPet = config[selectedEntry]?.pets?.[0] || {};
    render();
    void loadInventory();
    return api;
  }
  globalThis.PetRoleSettings = { mount };
})();
