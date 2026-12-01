/**
 * dsh-pet desktop helper —— 宠物本体（PetSprite 类）。
 *
 * 播放 / 拖拽抛掷 / 跨窗碰撞 / 点击穿透 / 右键菜单 / 聊天弹窗 / 气泡渲染。
 * 事件联动（余额 / 碎碎念 / 广播 / 工作状态）不在此文件——见 events.js。
 * 依赖 constants.js 的全局（CONFIG / VIEW / BASE / S / config / sprites 等），须后加载。
 */
'use strict';

// 单位力度下的估算手势速度：普通拖放与明确甩动分开，配置力度只影响甩出后的物理初速。
const PLACE_FLING_SPEED = 1600;

/** 跟随鼠标的基础行走速度（视口 CSS px/s，按宠物尺寸相对 PET_REF_WIDTH 缩放）。
 *  取值依据：漫游走动是「动画驱动」的慢速（约 40~200px/s），跟随需要跟得上光标移动、
 *  又不能快到像瞬移——1500px 的屏宽约 3s 走完一个来回，肉眼是"小跑"而不是滑行。 */
const FOLLOW_SPEED = 460;

/** 行为模式合法值（与 src/shared/types.ts 的 PET_MODES 同步；页面是手写 JS，不 import 构建产物） */
const PET_MODES = ['wander', 'follow', 'idle'];

// ---------- 单只宠物（行为与浏览器 PetCard 一致；纯逻辑来自 src/shared） ----------
class PetSprite {
  constructor(pet) {
    this.pet = pet; // 这只宠物的配置段（拍平后的成品实例，条目级字段已吹入：动画池/权重/周期）
    // 页面级缩放（main 对窗口 setZoomFactor(CONFIG.scale)，见 DESIGN.md §3.5）统一放大整窗：
    // pet.size 即 CSS 像素基准，**不再手工乘 CONFIG.scale**——固定 px UI（菜单/积分/聊天）
    // 随同一缩放自动恢复 DIP 观感；跨进程交换（bounds/几何/碰撞）由 constants.js 的
    // toScreen/toLocal 收口换算，这里与 shared 组件一样零乘除。
    this.size = pet.size;
    this.height = (this.size * 9) / 16;
    this.halfW = this.size / 2;
    this.halfH = this.height / 2;
    this.bottomPad = (this.size * (9 / 16) * (S.CANVAS_H - S.FEET_Y)) / S.CANVAS_H;
    // 窗口高 = 舞台高 + 脚底垫高（stage 被 translateY(bottomPad) 下移的余量，防底部被窗口裁剪）
    this.winH = this.height + this.bottomPad;
    // 窗口内【可交互区域】= 身体命中区（像素，窗口坐标）。浏览器 overlay 只有 .dsh-pet-hit 是
    // pointer-events:auto（root/stage/气泡全 none）——桌面严格对齐：命中区外含透明像素一律穿透到下层应用。
    // HIT_BOX 是 640×360 舞台坐标：x 按窗口宽缩放；y 除舞台高外还要加 bottomPad（舞台被下移）。
    this.hitRect = {
      x: (S.HIT_BOX.x0 / 640) * this.size,
      y: this.bottomPad + (S.HIT_BOX.y0 / 360) * this.height,
      w: ((S.HIT_BOX.x1 - S.HIT_BOX.x0) / 640) * this.size,
      h: ((S.HIT_BOX.y1 - S.HIT_BOX.y0) / 360) * this.height,
    };
    window.__dshPetDebug.hitRect = this.hitRect;
    // 左右透明边余量（视频盒内宠物身体居中）：让边界按"身体"贴边——宠物能走到屏幕边缘，
    // 但身体永不越界（漫游/拖拽都不会弄丢宠物）。与浏览器 overlay 的 sideAllow 同一套语义。
    this.sideAllow = (S.HIT_BOX.x0 / 640) * this.size;
    window.__dshPetDebug.sideAllow = this.sideAllow;
    // 窗口四周外扩（= WINDOW_MARGIN_RATIO×宠物尺寸）：sprite 钉在 (margin.l, margin.t)，
    // 窗口 = sprite + 四边余量——气泡/未来弹窗显示在余量里；余量透明且点击穿透
    const m = this.size * WINDOW_MARGIN_RATIO;
    this.margin = { t: m, r: m, b: m, l: m };
    window.__dshPetDebug.winMargin = this.margin;
    // 宠物包围盒左上角在【工作区】坐标系里的位置（本窗口的位置 = 宠物的位置）
    this.pos = { x: 0, y: 0 };

    // 播放状态（与浏览器同构）
    // 动画池与权重按宠物取：文件宠物（pet/ 目录定义，extra）自带**完整独立**动画池；
    // main 等常规宠物（无 anims 段）用全局 cfg.animations（与浏览器 pet.ts 同一语义）。
    this.animations = pet.animations || cfg.animations;
    this.weights = pet.animationWeights || cfg.animationWeights;
    // 拖拽抛掷物理参数（顶层全局；拍平已吹入实例，兜底回全局/默认）
    this.physics = pet.physics || config.physics || S.DEFAULT_PHYSICS;
    // 抛掷锁定在当前屏幕（根字段；拍平已吹入实例，兜底回主条目/默认）：
    // true = 甩出去只在松手时所在那块屏内弹（屏缝当墙），false = 照常跨屏飞行
    this.confineToScreen = pet.confineToScreen === true || config.confineToScreen === true;
    // 素材根按 assetRoot（文件宠物 = 配置文件前缀，多实例共享同一素材目录）或宠物 id 回落
    this.assetRoot = pet.assetRoot || pet.id;
    this.assetBase = BASE + '/thumb/' + encodeURIComponent(this.assetRoot) + '/';
    this.front = 0; // 0 = A, 1 = B
    this.pending = null;
    this.cancelLoad = null;
    this.gen = 0;
    this.frontPlayback = null; // 实际前台身份与换源请求代际分开，失败回退不丢循环恢复权。
    this.anim = this.animations.idle[0] ?? '';
    this.once = true;
    this.facing = 'left';
    // 交互/移动
    this.dragState = { active: false, dragging: false, sx: 0, sy: 0, petX: 0, petY: 0 };
    this.justDragged = false;
    this._interactive = null; // 已上报的可交互状态（setInteractive 去重用）
    this.interactPaused = false; // 桌宠壳互动开关：true = 宠物对鼠标隐身（托盘切换，见 bind 里的订阅）
    this._inputBusy = null; // 已上报的"正在用输入"状态（syncInputBusy 去重用）
    // 拖拽抛掷物理（与浏览器 pet.ts 同构；纯计算在 shared-core S.*）：
    // 拖拽中弹簧跟随目标（包围盒左上角，工作区 px），松手按指针轨迹估速 → 抛掷（重力+边缘反弹）
    this.dragTrail = []; // 指针轨迹采样（screenX/Y + performance.now()，初速估算用）
    this.dragTarget = null;
    this.dragVel = { vx: 0, vy: 0 };
    this.dragFollow = null; // 弹簧跟随 rAF handle
    this.dragFollowToken = 0;
    this.throwRef = null; // 抛掷 rAF handle
    this.throwToken = 0;
    this.space = null; // 抛掷空间（逐屏 AABB）缓存；显示器变化时由 relayout() 置空重建
    // Q 弹挤压（点击回应 / 抛掷落地）：rAF + 待压标记（等新动画成为前台再压，压新首帧）
    this.squashRef = null;
    this.squashToken = 0;
    this.pendingSquash = false;
    this._interactive = null; // 当前可交互状态（null=未定；只在变化时发 IPC，避免逐帧刷屏）
    this.moveRef = null;
    this.moveToken = 0;
    this.pendingMove = null;
    this.customPos = null; // 拖拽后的会话内位置（{rx, ry} 比例）；restart 回角落
    // 行为模式（pets[].mode：wander=自由散步 / follow=跟随鼠标 / idle=原地待机）。
    // 成品由 host 保证合法并已按 fixedEnabled 迁移；这里的回落只防手改配置漏字段。
    this.mode = PET_MODES.includes(pet.mode) ? pet.mode : pet.fixedEnabled === true ? 'idle' : 'wander';
    this.followRef = null; // 跟随循环 rAF 句柄
    this.followToken = 0; // 跟随循环代际（stopFollow 递增即掐断旧循环）
    this.followWalk = null; // 跟随中循环播放的走路动画名（进入 follow 时定一次）
    this.cursorView = null; // 光标源①：页面 mousemove（{x,y,t}，视口坐标）
    this.cursorShell = null; // 光标源②：壳侧 60ms 推送（{x,y,t}，视口坐标；光标离开窗口时唯一来源）
    // 摸头检测：HIT_BOX 上方 headZoneRatio 比例为头部区域，光标停留 500ms 触发专属动画，冷却 10s
    this.headZoneRatio = 0.35;
    this.headPetTimer = null;
    this.headPetCooldownUntil = 0;
    // 右键菜单（统一自绘组件，两端共用同一份：树+渲染均来自 shared-core）
    this.menuOpen = false; // 菜单开启期间强制整窗可交互（悬停菜单不触发穿透翻转）
    this.menuClose = null; // 当前菜单的 close()（打开时挂载，关闭后置空）
    // 余额气泡
    this.bubbleOn = false;
    this.bubbleTimer = null;
    // 悬浮提示（替代原生 title 属性）：显隐 + 最近一次光标位置（**视口坐标**，见 renderTip）
    this.tipOn = false;
    this.tipCursor = null;
    this.balanceView = null;
    this.prevTick = 0;
    // 睡觉状态（右键「睡觉」/ 页面按 S 触发）：睡着时随机链停在睡觉动画、漫游与跟随停摆、
    // 碎碎念与余额事件一律不播（拒绝打扰），点一下叫醒。会话内状态，不落盘。
    this.sleepState = S.createSleepState();
    this.sleeping = false; // starting/looping 的意图；ending=false，允许 S 取消醒来过渡重新睡。
    this.sleepAnim = null;
    this.activeSleepTicket = null;
    this.sleepBubbleTimer = null;
    // 说话（碎碎念 / 命令气泡 / 对话回复三合一）：文本/配图由容器统一轮询 /state 后经
    // showWhisper 送进来，本精灵不再自己轮询（改造前的 whisperLoopTimer / broadcastLoopTimer 已删）
    this.whisperOn = false;
    this.whisperTimer = null;
    this.whisperView = null;
    this.whisperText = '';
    // 配图名称（配置 memes 的键；whisperImageEnabled 开启时由 host 随机抽定，随文本一起来）
    this.whisperImage = '';
    // 对话弹窗（shared 组件）：当前挂载的 close() 句柄 + 开启标记
    // （chatOpen 是穿透守卫：弹窗是窗口内 DOM，期间整窗保持可交互，与 menuOpen 同语义——否则
    //   光标移到输入框（不在身体命中区）就会被 onMouseMove 翻回穿透，点击全被透传）
    this.chatClose = null;
    this.chatOpen = false;

    // DOM：sprite 钉在窗口内 (margin.l, margin.t)；宠物"位置"= sprite 位置，窗口随余量外扩
    this.el = document.createElement('div');
    this.el.className = 'pet-sprite';
    this.el.dataset.sleepPhase = 'awake';
    this.el.style.left = this.margin.l + 'px';
    this.el.style.top = this.margin.t + 'px';
    this.el.style.setProperty('--pet-size', this.size + 'px');
    const stage = document.createElement('div');
    stage.className = 'pet-stage';
    stage.style.transform = 'translateY(' + this.bottomPad + 'px)';
    this.stage = stage;
    this.videoA = document.createElement('video');
    this.videoA.className = 'pet-video is-front';
    this.videoB = document.createElement('video');
    this.videoB.className = 'pet-video';
    for (const v of [this.videoA, this.videoB]) {
      v.muted = true;
      v.playsInline = true;
      v.autoplay = true;
    }
    this.hit = document.createElement('div');
    this.hit.className = 'pet-hit';
    this.hit.style.left = (S.HIT_BOX.x0 / 640) * 100 + '%';
    this.hit.style.top = (S.HIT_BOX.y0 / 360) * 100 + '%';
    this.hit.style.width = ((S.HIT_BOX.x1 - S.HIT_BOX.x0) / 640) * 100 + '%';
    this.hit.style.height = ((S.HIT_BOX.y1 - S.HIT_BOX.y0) / 360) * 100 + '%';
    // 原先这里挂 title（原生系统提示）：已换成自绘浮层，但无障碍名称不能跟着丢
    this.hit.setAttribute('aria-label', this.pet.name);
    this.bubble = document.createElement('div');
    this.bubble.className = 'pet-bubble';
    // 悬浮提示：与气泡同处 this.el 内的绝对定位浮层，位置/翻转由 renderTip 决定，
    // 样式走 shared 的 TOOLTIP_CSS（renderer.js 注入，与浏览器端同一份）
    this.tip = document.createElement('div');
    this.tip.className = S.TOOLTIP_CLASS;
    this.tip.setAttribute('aria-hidden', 'true');

    stage.appendChild(this.videoA);
    stage.appendChild(this.videoB);
    stage.appendChild(this.hit);
    this.el.appendChild(this.bubble);
    this.el.appendChild(this.tip);
    this.el.appendChild(stage);
    rootEl.appendChild(this.el);
    this.position();

    // 事件（与浏览器同一套：pointerdown/move、click、window pointerup/cancel）
    const ac = new AbortController();
    this.ac = ac;
    this.hit.addEventListener('pointerdown', (e) => this.onPointerDown(e), { signal: ac.signal });
    this.hit.addEventListener('pointermove', (e) => this.onPointerMove(e), { signal: ac.signal });
    this.hit.addEventListener('click', () => this.onClick(), { signal: ac.signal });
    this.hit.addEventListener('contextmenu', (e) => this.onContextMenu(e), { signal: ac.signal });
    // 桌宠壳的互动开关（托盘「互动：暂停」）：暂停期间宠物对鼠标完全隐身 —— 不弹悬浮提示、
    // 永不上报接管（壳侧本来也忽略接管请求，点击/右键全穿透给下层）；动画与漫游照常。
    // 浏览器形态没有 petShell，这段不生效（行为与从前一致）。
    if (window.petShell && typeof window.petShell.onInteractChange === 'function') {
      window.petShell.onInteractChange((enabled) => {
        this.interactPaused = !enabled;
        if (this.interactPaused) {
          this.setTip(false); // 收掉可能正显示的悬浮提示
          this.setInteractive(false); // 立即交还鼠标（若正接管）
        }
      });
    }
    // 光标源②（跟随鼠标模式的兜底）：壳侧每 60ms 推**真实光标**（screen.getCursorScreenPoint
    // 减窗口原点）。页面 mousemove 在光标落到任务栏条 / 更高层置顶窗上时会断流——那里正是
    // 需要继续跟随的时刻。坐标 = 窗口局部 DIP = 本页 CSS px（壳无 zoom、页面原点=窗口原点）。
    if (window.petShell && typeof window.petShell.onCursor === 'function') {
      window.petShell.onCursor((pt) => {
        if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return;
        this.cursorShell = { x: pt.x, y: pt.y, t: performance.now() };
      });
    }
    window.addEventListener('pointerup', (e) => this.onPointerUp(e), { signal: ac.signal });
    window.addEventListener('pointercancel', (e) => this.onPointerUp(e), { signal: ac.signal });
    this.hit.addEventListener('lostpointercapture', (e) => this.onPointerUp(e), { signal: ac.signal });
    // 点击穿透：窗口默认整窗穿透（main 设 setIgnoreMouseEvents(true, {forward:true})），
    // 光标进/出身体命中区时翻转可交互；穿透期间 mousemove 由 main 转发进来（forward:true），
    // mouseleave 保证光标离开窗口立即恢复穿透（透明像素不挡下层应用，与浏览器一致）。
    window.addEventListener('mousemove', (e) => this.onMouseMove(e), { signal: ac.signal });
    window.addEventListener(
      'mouseleave',
      () => {
        // 光标离开窗口：菜单若开着立刻收起（菜单是窗口内 DOM，离开即不可达），再恢复穿透。
        // 拖拽中与对话弹窗开着都不恢复：前者会绕过 busy 造成穿透并丢失 pointerup，
        // 后者要留光标回来点输入框。
        this.closeMenu();
        if (!this.chatOpen && !this.dragState.active) this.setInteractive(false);
      },
      { signal: ac.signal },
    );

    // 宠物间碰撞（跨窗 broker）：订阅其它宠物状态广播（碰撞检测用）+ 「被撞」事件 → onDeskHit。
    // 注意：退订由窗口销毁自然回收（webContents 销毁后 ipc 事件不再派发），无需显式取消。
    this.others = {}; // petId -> {x,y,vx,vy,size,bottomPad}（其它宠物的最新状态，来自主进程广播）
    this.throwState = null; // 飞行中的实时状态（被撞查询 / 其它窗碰撞检测时上报用）
    this.pressScoreFired = false; // 按下瞬间已触发过积分（pointerdown 即触发；click 据此不重复弹，同浏览器）
    this.lastFlightReport = 0;
    if (window.petBridge && window.petBridge.onFlightStates) {
      window.petBridge.onFlightStates((states) => {
        if (!states || typeof states !== 'object') return;
        const next = {};
        for (const pid of Object.keys(states)) {
          if (pid === this.pet.id) continue; // 排除自己
          const s = states[pid];
          next[pid] = {
            // 碰撞 broker 协议单位是物理像素（与窗口 bounds 一致）：÷scale 进本窗口 CSS 系（§3.5）
            x: toLocal(Number(s && s.x) || 0),
            y: toLocal(Number(s && s.y) || 0),
            vx: toLocal(Number(s && s.vx) || 0),
            vy: toLocal(Number(s && s.vy) || 0),
            size: toLocal(Number(s && s.size) || 0),
            bottomPad: toLocal(Number(s && s.bottomPad) || 0),
          };
        }
        this.others = next;
      });
      window.petBridge.onPetHit((payload) => {
        const vx = Number(payload && payload.vx);
        const vy = Number(payload && payload.vy);
        if (Number.isFinite(vx) && Number.isFinite(vy)) this.onDeskHit(toLocal(vx), toLocal(vy));
      });
    } else {
      // 浏览器模式同页碰撞：无 petBridge broker，从 window.__petCollision 共享注册表读其它 sprite 状态
      this._collisionRegistry = window.__petCollision || null;
    }
    // 配置就是跟随模式（含设置页保存后 storage 事件整只重建）：建完即进入跟随循环。
    // 循环本身在拿到光标位置前不会动（cursorNow() 返回 null → 空转），无副作用。
    if (this.mode === 'follow') this.startFollow();
  }

  dispose() {
    if (this.sleepState) this.sleepState = S.disposeSleep(this.sleepState);
    this.sleeping = false;
    this.activeSleepTicket = null;
    if (this.el.dataset) this.el.dataset.sleepPhase = 'awake';
    ++this.gen;
    if (this.cancelLoad) this.cancelLoad();
    this.pending = null;
    this.frontPlayback = null;
    for (const video of [this.videoA, this.videoB]) {
      video.onended = null;
      video.pause();
      window.PetMediaCache?.release(video);
    }
    this.ac.abort();
    if (this.bubbleTimer !== null) window.clearTimeout(this.bubbleTimer);
    if (this.whisperTimer !== null) window.clearTimeout(this.whisperTimer);
    if (this.chatClose) {
      this.chatClose();
      this.chatClose = null;
    }
    this.closeMenu();
    this.stopThrow();
    this.stopDragFollow();
    this.stopSquash();
    this.stopMove();
    this.stopFollow();
    if (this.headPetTimer) window.clearTimeout(this.headPetTimer);
    this.el.remove();
  }

  // 目标包围盒左上角（视口相对坐标）→ 移动窗口：窗口 = sprite + 四周外扩余量
  // （sprite 钉在窗口 (margin.l, margin.t)，气泡/弹窗显示在余量里）。
  // setContentBounds 要**屏幕**坐标：pos 是视口（桌面外接矩形）相对坐标，先加 VIEW.x/y
  // 再统一 ×scale 回物理像素（§3.5 IPC 收口）——主进程收到的数字与线性化旧行为逐位一致，
  // 主进程侧（bounds/去重/碰撞 broker）完全不用改。
  sendBounds(px, py) {
    this.pos = { x: Math.round(px), y: Math.round(py) };
    window.__dshPetDebug.dragPos = { x: this.pos.x, y: this.pos.y };
    if (window.petBridge) {
      // 完整状态一次捎带：size/bottomPad 让静止宠物从首帧起就登记进碰撞站场
      // （此前只有 report-flight 带尺寸，从没飞过的宠物 size=0 被碰撞检测直接跳过）；
      // vx/vy 带当前速度——飞行中实时值、静止/拖拽 = 0，避免落地后残留上次飞行速度干扰碰撞动量。
      const fly = this.throwState;
      window.petBridge.setBounds(
        toScreen(this.pos.x - this.margin.l + VIEW.x),
        toScreen(this.pos.y - this.margin.t + VIEW.y),
        toScreen(this.size + this.margin.l + this.margin.r),
        toScreen(this.winH + this.margin.t + this.margin.b),
        toScreen(this.pos.x), // 包围盒左上角（碰撞站场用：窗口坐标 ≠ 包围盒坐标）
        toScreen(this.pos.y),
        toScreen(this.size),
        toScreen(this.bottomPad),
        fly ? toScreen(fly.vx) : 0,
        fly ? toScreen(fly.vy) : 0,
      );
    } else {
      // 浏览器页形态：没有窗口可移，直接摆元素本身——pos 即 sprite 左上角在页面里的坐标
      // （桌面端 sprite 的屏幕位置同样是 pos：窗口原点 = pos − 余量，sprite 在窗口内偏移余量，
      //   两者相抵。所以两侧的「窗口内坐标 → 局部坐标」换算口径完全一致，见 pointerLocal。）
      this.el.style.left = this.pos.x + 'px';
      this.el.style.top = this.pos.y + 'px';
    }
    // 位置变了（宠物漫游/拖拽/飞行，窗口跟着动）：提示若正显示必须重摆一次——它跟的是光标，
    // 而光标存的是视口坐标，窗口一移，光标相对窗口的位置就变了，不重摆提示会跟着窗口漂走。
    // 只在显示时重摆：漫游逐帧调本函数，没显示提示时不做无谓的 DOM 写入。
    if (this.tipOn) this.renderTip();
  }

  /**
   * 事件坐标 → 「窗口内坐标」（口径与桌面端一致，其余几何代码零改动）。
   *
   * 桌面：事件来自 Electron 窗口内容，clientX/Y 本就是窗口内坐标；clientX 缺失时（个别
   * 合成事件）退回屏幕坐标减窗口屏幕位置推算。窗口屏幕位置 = pos + VIEW 原点 − 余量。
   * 浏览器页：整页就是「窗口」（无外扩余量），事件坐标是页面坐标 → 扣掉窗口原点即窗口内坐标
   * （窗口原点 = pos − 余量，与桌面同一式子，所以下面两分支可以共用）。
   */
  pointerLocal(e) {
    const bx = this.pos.x + VIEW.x - this.margin.l;
    const by = this.pos.y + VIEW.y - this.margin.t;
    if (IS_WINDOWED) {
      return {
        x: Number.isFinite(e.clientX) ? e.clientX : toLocal(e.screenX) - bx,
        y: Number.isFinite(e.clientY) ? e.clientY : toLocal(e.screenY) - by,
      };
    }
    return { x: toLocal(e.clientX) - bx, y: toLocal(e.clientY) - by };
  }

  /**
   * 「窗口」矩形（视口坐标）——提示/菜单的允许显示范围按它算。
   * 桌面 = sprite + 四周外扩余量（窗口随宠物移动）；浏览器页 = 整个页面视口（无窗口概念）。
   */
  winRect() {
    if (IS_WINDOWED) {
      return {
        x: this.pos.x - this.margin.l,
        y: this.pos.y - this.margin.t,
        w: this.size + this.margin.l + this.margin.r,
        h: this.winH + this.margin.t + this.margin.b,
      };
    }
    return { x: 0, y: 0, w: VIEW.w, h: VIEW.h };
  }

  // 角落/边距 → 窗口位置；拖拽后按会话内位置（比例）还原。
  // 松手时 onPointerUp 已用 clampPointToRegion 把 customPos 夹进工作区（宠物永远可见），
  // 这里直接用 customPos 即可；漫游另有 planMove 边界检查兜底。
  position() {
    const W = VIEW.w;
    const H = VIEW.h;
    let x;
    let y;
    if (this.customPos) {
      x = this.customPos.rx * W - this.halfW;
      y = this.customPos.ry * H - this.halfH;
    } else {
      // 角落取**主屏**而不是外接矩形：不规则多屏布局下外接矩形的角落可能不属于任何显示器
      // （实测右倒 T 型双屏，top-left 落在主屏上方的空洞里），配了该角落的宠物开机即隐身。
      const anchor = S.anchorPixel({
        corner: this.pet.position.corner,
        // marginX/marginY 是配置里的绝对像素：页面级缩放（§3.5）已统一放大整窗，
        // 配置值不再手工乘 CONFIG.scale——150% 屏上与「线性化 + 旧 CONFIG.scale 补偿」观感一致
        marginX: this.pet.position.marginX,
        marginY: this.pet.position.marginY,
        size: this.size,
        W,
        H,
        area: PRIMARY_AREA || undefined,
      });
      x = anchor.x;
      y = anchor.y;
    }
    this.sendBounds(x, y);
  }

  /** 抛掷空间（逐屏 AABB）。AREAS/PANELS 变化时由 relayout() 置空重建——飞行中每帧重算太浪费 */
  throwSpaceOf() {
    if (!this.space || this.space.areas !== AREAS || this.space.panels !== PANELS) {
      this.space = S.throwSpace({ areas: AREAS, panels: PANELS, size: this.size, sideAllow: this.sideAllow });
    }
    return this.space;
  }

  /**
   * 显示器几何变化（改分辨率/缩放、插拔屏、旋转）后就地重挂：
   * 抛掷空间作废，并把宠物从可能变成空洞的位置拉回可见区。
   * 拖拽中不动它（用户正握着，位置由指针决定）；飞行中也不动（下一帧物理自会按新边界夹取）。
   */
  /**
   * 桌面几何变化（显示器拔插 / 合盖 / 改分辨率 / 旋转）后重摆位置。
   *
   * 拖拽中不动它（用户正握着，位置由指针决定）；飞行中也不动（下一帧物理自会按新边界夹取）。
   *
   * prevView 是**变化前**的视口原点/尺寸（renderer 在 applyDeskGeometry 之前取）。
   * 宠物位置是「视口相对」坐标，而视口原点会随显示器拓扑平移（外接屏在主屏左侧时合盖，
   * hull 原点从 −2560 变 0）。旧实现直接把旧坐标当新坐标去夹取：宠物被误判越界、夹到最近屏
   * 边缘，夹取后的比例在新拓扑里又不对应原位置 —— 每开合一次漂一次（#193）。这里改由
   * S.rebaseCenter 做「世界坐标守恒 + 越界才夹」，并把比例**无条件**跟着新视口重写。
   *
   * （上游 9fce72d）
   */
  relayout(prevView) {
    this.space = null;
    if (this.dragState.active || this.throwRef !== null) return;
    this.stopMove();
    if (!this.pos) {
      // 还没摆过位（position() 首次调用前）：没有旧位置可守恒，直接按新几何定位
      this.position();
      return;
    }
    const from = prevView || VIEW;
    const centerOld = { x: this.pos.x + this.halfW, y: this.pos.y + this.halfH };
    const center = S.rebaseCenter(centerOld, from, VIEW, AREAS);
    // 平移后（世界坐标守恒）本应落在的位置；与夹取结果不同 = 那块屏真的没了
    const moved = { x: centerOld.x + from.x - VIEW.x, y: centerOld.y + from.y - VIEW.y };
    const clamped = center.x !== moved.x || center.y !== moved.y;
    // customPos 非空 = 用户摆过的位置，语义是「相对视口的比例」：视口变了就必须重写，
    // 否则同一个比例在新视口里是另一个世界坐标。customPos 为空 = 角落模式：没越界就保持
    // 「跟主屏角落」的配置语义，只有真的越界才转成锁定坐标。
    if (this.customPos || clamped) {
      this.customPos = { rx: center.x / VIEW.w, ry: center.y / VIEW.h };
    }
    this.position();
  }

  currentCenterX() {
    if (this.customPos) return this.customPos.rx * VIEW.w;
    return this.pos.x + this.halfW;
  }
  currentCenterY() {
    if (this.customPos) return this.customPos.ry * VIEW.h;
    return this.pos.y + this.halfH;
  }

  // 双缓冲切换（与浏览器同一套：前台 opacity 切换 + 降级视频清 handler 并停播，防残留 ended 雪崩）
  switchTo(next, nextOnce, sleepTicket = null) {
    if (!next) return;
    const pending = this.pending;
    if (
      pending &&
      pending.anim === next &&
      pending.once === nextOnce &&
      (pending.sleepTicket ?? null) === sleepTicket
    ) {
      // 防重命中（单动画点击时目标=当前动画，不重播）：仍消费 Q 弹标记，压当前前台视频，
      // 保证「点击唯一动画」时挤压反馈不丢（与浏览器同构）。
      if (this.pendingSquash) {
        this.pendingSquash = false;
        this.startSquash(this.front === 0 ? this.videoA : this.videoB);
      }
      return;
    }
    if (this.cancelLoad) this.cancelLoad();
    const gen = ++this.gen;
    this.activeSleepTicket = sleepTicket;
    this.pending = { anim: next, once: nextOnce, gen, ...(sleepTicket === null ? {} : { sleepTicket }) };
    const target = this.front === 0 ? this.videoB : this.videoA;
    const el = target;
    if (!el) return;
    let retries = 0;
    const beginLoad = () => {
      if (this.gen !== gen) return;
      this.pending = { anim: next, once: nextOnce, gen, ...(sleepTicket === null ? {} : { sleepTicket }) };
      let cancelled = false;
      let retryTimer = null;
      let loadTimer = null;
      let mediaBinding = null;
      const cleanup = () => {
        cancelled = true;
        mediaBinding?.cancelPending();
        el.removeEventListener('loadeddata', onReady);
        window.clearTimeout(loadTimer);
        window.clearTimeout(retryTimer);
        el.onerror = null;
        if (this.cancelLoad === cleanup) this.cancelLoad = null;
      };
      // 超时不立即取消视频：慢网络的迟到首帧仍可恢复。只重试同角色同目标两次，
      // 保留旧前台；成功、换目标和销毁均清理任务，404 不会造成无限请求。
      const loadGuard = (why) => {
        if (cancelled || this.gen !== gen) return;
        window.clearTimeout(loadTimer);
        this.pending = null;
        console.warn('[dsh-pet] 素材加载失败 pet=' + this.pet.id + ' anim=' + next + '：' + why);
        if (retryTimer !== null) return;
        if (retries >= 2) {
          if (sleepTicket !== null && this.sleepState?.revision === sleepTicket) {
            // 只有阶段的最终失败才换安全段；重试中不复活旧源，失效首帧也不再接管。
            cleanup();
            this.sleepLoadFailed(sleepTicket);
            return;
          }
          // 非睡眠新目标的有限重试已耗尽，仍显示的旧循环可继续恢复；迟到首帧仍能接管。
          if (this.frontPlayback) {
            this.frontPlayback.resumeGen = gen;
            if (this.frontPlayback.endedWhileReplacing) this.frontPlayback.recover();
          }
          return;
        }
        retryTimer = window.setTimeout(
          () => {
            cleanup();
            ++retries;
            beginLoad();
          },
          2000 * (retries + 1),
        );
      };
      const onReady = () => {
        if (cancelled || this.gen !== gen) return;
        cleanup();
        const old = this.front === 0 ? this.videoA : this.videoB;
        el.classList.add('is-front');
        if (old && old !== el) {
          old.classList.remove('is-front');
          old.onended = null;
          old.pause();
        }
        this.front = el === this.videoA ? 0 : 1;
        this.pending = null;
        const playback = {
          resumeGen: gen,
          endedWhileReplacing: false,
          endedConsumed: false,
          recover: null,
          ...(sleepTicket === null ? {} : { sleepTicket }),
        };
        this.frontPlayback = playback;
        // 原生 loop 偶尔仍会提前 ended；只允许当前前台/当前代际续播。
        // 重入、拒播和密集 ended 均有界，不靠网络重抓或无限定时重试自救。
        let replaying = false;
        let recoveryBlocked = false;
        let lastReplayAt = -Infinity;
        const recoverLoop = () => {
          const front = this.front === 0 ? this.videoA : this.videoB;
          if (this.frontPlayback !== playback || front !== el || !el.loop) return;
          if (playback.resumeGen !== this.gen || this.pending) {
            // 替换期间唯一一次 ended 不能丢失：失败耗尽后主动恢复，而非等待不存在的第二次事件。
            playback.endedWhileReplacing = true;
            return;
          }
          if (replaying || recoveryBlocked) return;
          playback.endedWhileReplacing = false;
          const now = performance.now();
          if (now - lastReplayAt < 250) {
            recoveryBlocked = true;
            console.warn('[dsh-pet] 循环恢复过于频繁，停止自动重试 pet=' + this.pet.id + ' anim=' + next);
            return;
          }
          replaying = true;
          lastReplayAt = now;
          try {
            el.currentTime = 0;
            Promise.resolve(el.play())
              .catch(() => {
                recoveryBlocked = true;
                console.warn('[dsh-pet] 循环恢复失败 pet=' + this.pet.id + ' anim=' + next);
              })
              .finally(() => {
                replaying = false;
                if (playback.endedWhileReplacing) recoverLoop();
              });
          } catch {
            replaying = false;
            recoveryBlocked = true;
            console.warn('[dsh-pet] 循环恢复失败 pet=' + this.pet.id + ' anim=' + next);
          }
        };
        const finishOnce = () => {
          const front = this.front === 0 ? this.videoA : this.videoB;
          if (this.frontPlayback !== playback || front !== el || playback.endedConsumed) return;
          if (playback.resumeGen !== this.gen || this.pending) {
            playback.endedWhileReplacing = true;
            return;
          }
          playback.endedWhileReplacing = false;
          playback.endedConsumed = true;
          if (this.gen !== gen) {
            // 失败目标未出画；不能把其移动/Q弹计划带入旧动作的后续链。
            this.pendingMove = null;
            this.pendingSquash = false;
          }
          this.anim = next;
          this.once = true;
          this.handleEnded();
        };
        playback.recover = nextOnce ? finishOnce : recoverLoop;
        el.onended = playback.recover;
        el.style.transform = this.facing === 'right' ? 'scaleX(-1)' : '';
        el.play().catch(() => {});
        // 等新点击动画就位后才消费 Q 弹/移动标记。
        if (this.pendingSquash) {
          this.pendingSquash = false;
          this.startSquash(el);
        }
        if (this.pendingMove) this.startMoveDrive(el);
      };
      this.cancelLoad = cleanup;
      const source = this.assetBase + encodeURIComponent(next) + (S.ANIMATION_EXT || '.webm');
      el.loop = !nextOnce;
      el.muted = true;
      el.autoplay = true;
      el.playsInline = true;
      el.onended = null;
      el.onerror = () => loadGuard('video error');
      el.addEventListener('loadeddata', onReady);
      loadTimer = window.setTimeout(() => loadGuard('10s 超时'), 10000);
      if (window.PetMediaCache && typeof window.PetMediaCache.bind === 'function') {
        mediaBinding = window.PetMediaCache.bind(el, source, { isCurrent: () => this.gen === gen });
      } else {
        el.src = source;
        el.load();
        if (el.readyState >= 2) onReady();
      }
    };
    beginLoad();
  }

  playOnce(name) {
    this.anim = name;
    this.once = true;
    this.switchTo(name, true);
  }

  // 动画链（与浏览器 pickNext 语义一致，纯逻辑在 shared）
  playIdle() {
    // 睡着：不掷骰、不漫游，停在睡觉动画上（它是 loop，不会 ended；点一下才醒）
    if (this.isSleepQuiet?.() ?? this.sleeping) {
      this.ensureSleeping();
      return;
    }
    this.stopMove();
    const { animations, animationWeights } = { animations: this.animations, animationWeights: this.weights };
    const roll = Math.random();
    // 宠物固定 / 非散步模式（pets[].fixedEnabled 或 mode≠wander）：掷骰时把「转向 / 移动」两档
    // 权重按 0 算（与浏览器同一份决策）——随机链不再让宠物自己翻朝向或走开。idle 模式靠这行
    // 保证「不动他就不会有位置变化」；follow 模式的原地待机也共用它（位移由跟随循环负责）。
    // 右键菜单点播与 /anim 接口不走这里，不受影响。注意写法受 pickers.test.ts 源码守卫钉住
    // （`fixed: this.pet.fixedEnabled` 的字面形态），改动前先看那个测试。
    const k = S.rollKind(roll, animationWeights, { fixed: this.pet.fixedEnabled === true || this.mode !== 'wander' });
    let next;
    if (k === 'idle') {
      next = S.pick(animations.idle, this.anim);
    } else if (k === 'turn') {
      next = S.pick(animations.turn, this.anim);
    } else if (k === 'move') {
      const moved = this.tryMove();
      if (moved === false) {
        const act = S.pickCategoryAction(animations.categories, animations.idle, this.facing, this.anim);
        next = act.name;
      } else if (typeof moved === 'string') {
        next = moved;
      } else {
        // 已有一场移动进行中（占用）：与浏览器一致，重播当前动画，不另设（绝不重复加载不存在的动作）
        this.playOnce(this.anim);
        return;
      }
    } else {
      const act = S.pickCategoryAction(animations.categories, animations.idle, this.facing, this.anim);
      next = act.name;
    }
    this.playOnce(next);
  }

  // ---- 睡觉 / 叫醒 ----
  /**
   * 睡觉动画名，三级回落：
   *   ① 条目级 `animations.events.sleep` 池（想指定就在配置里写，支持档内候选数组）
   *   ② 该宠物自己动画池里名字带「睡 / 憩 / 眠」的那段（角色素材常自带）
   *   ③ 待机池首项（最后兜底，至少不会白屏）
   * 注意：绝不引用**别的宠物**的动画名 —— 素材按素材根分配，串用会 404。
   */
  sleepAnimName() {
    return S.pickSleepFallback(this.animations);
  }

  /** 免打扰覆盖开始/循环/醒来过渡；sleeping 仍是可被 S 反转的睡眠意图。 */
  isSleepQuiet() {
    return this.sleepState ? S.sleepIsQuiet(this.sleepState) : this.sleeping === true;
  }

  applySleepTransition(transition) {
    if (transition.state === this.sleepState) return false;
    this.sleepState = transition.state;
    this.sleeping = this.sleepState.phase === 'starting' || this.sleepState.phase === 'looping';
    this.sleepAnim = this.sleepState.names?.loop ?? null;
    this.el.dataset.sleepPhase = this.sleepState.phase;
    this.pendingMove = null;
    this.pendingSquash = false;
    const clip = transition.playback;
    if (clip) {
      this.anim = clip.name;
      this.once = clip.once;
      this.switchTo(clip.name, clip.once, clip.ticket);
    } else {
      // 无播放命令（清醒/失败耗尽）也须撤销旧请求，不能让迟到首帧或 ended 重新接管。
      ++this.gen;
      if (this.cancelLoad) this.cancelLoad();
      this.pending = null;
      this.activeSleepTicket = null;
      if (transition.resumeIdle) {
        if (this.animations.idle.length) this.playOnce(S.pick(this.animations.idle, this.anim));
        else this.playIdle();
      }
    }
    return true;
  }

  /** 只由两次重试耗尽调用；每轮最多一个自有安全段，不反复请求坏序列。 */
  sleepLoadFailed(ticket) {
    if (!this.sleepState || this.sleepState.revision !== ticket) return;
    const selected = this.sleepState.names;
    const blocked = [selected?.start, selected?.loop, selected?.end, this.sleepState.clip?.name].filter(Boolean);
    const fallback = S.pickSleepFallback(this.animations, blocked);
    this.applySleepTransition(S.failSleep(this.sleepState, ticket, fallback));
  }

  /** 恢复当前阶段，不重新选套；加载重试期间相同 ticket 不会刷新请求预算。 */
  ensureSleeping() {
    const clip = this.sleepState?.clip;
    if (!clip) return;
    if (this.anim === clip.name && this.once === clip.once && this.activeSleepTicket === clip.ticket) return;
    this.anim = clip.name;
    this.once = clip.once;
    this.switchTo(clip.name, clip.once, clip.ticket);
  }

  /** 睡下：停一切运动、收起气泡、切睡觉动画（loop） */
  sleep() {
    if (this.sleeping) return;
    const transition = S.enterSleep(this.sleepState, S.pickSleepSequence(this.animations), this.sleepAnimName());
    if (transition.state === this.sleepState) return;
    this.stopMove();
    this.stopDragFollow();
    this.stopThrow();
    // 拒绝打扰：把正在显示的气泡收掉（睡着不说话），并清掉定时器
    this.whisperOn = false;
    this.whisperView = null;
    this.whisperText = '';
    this.whisperImage = '';
    if (this.whisperTimer !== null) {
      window.clearTimeout(this.whisperTimer);
      this.whisperTimer = null;
    }
    this.bubbleOn = false;
    this.balanceView = null;
    if (this.bubbleTimer !== null) {
      window.clearTimeout(this.bubbleTimer);
      this.bubbleTimer = null;
    }
    this.renderBubble();
    this.applySleepTransition(transition);
    console.log(
      '[dsh-pet] ' + new Date().toTimeString().slice(0, 8) + ' pet=' + this.pet.id + ' 睡下（' + this.sleepAnim + '）',
    );
  }

  /**
   * 叫醒。
   * @param withAnim true = 播一段「被惊醒」的点击回应（用户点的）；false = 静默醒来（如模式切换）
   */
  wake(withAnim) {
    if (!this.isSleepQuiet()) return;
    const transition = S.wakeSleep(this.sleepState, withAnim === true);
    if (transition.state === this.sleepState) return;
    // 没配置 end 的旧角色仍保留原来的惊醒回应；三段角色始终使用已选同一套 end。
    const startled =
      transition.resumeIdle && withAnim
        ? (this.animations.clicks || []).find((n) => /惊醒|吓一跳|wake/i.test(n))
        : undefined;
    this.applySleepTransition(startled ? { ...transition, resumeIdle: false } : transition);
    console.log('[dsh-pet] ' + new Date().toTimeString().slice(0, 8) + ' pet=' + this.pet.id + ' 醒来');
    if (startled) {
      this.pendingSquash = true;
      this.playOnce(startled);
    }
  }

  /** 睡 / 醒 切换（右键菜单与快捷键共用） */
  toggleSleep() {
    if (this.sleeping) this.wake(true);
    else this.sleep();
  }

  // ---- 点击音效（内置合成，不依赖任何音频素材文件） ----
  /**
   * 短促的「啵」一声：正弦 880→520Hz 下滑 + 快速起落包络（约 140ms）。
   * 全部现场合成，因此不需要额外的 .wav/.mp3 素材，也不会增加包体。
   * 开关：全局 clickSoundEnabled（设置页「点击音效」）。
   */
  clickBlip() {
    if (!clickSoundEnabled) return;
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!window.__petAudioCtx) window.__petAudioCtx = new Ctx();
      const ac = window.__petAudioCtx;
      // 浏览器要求音频上下文在用户手势后才能启动：点击本身就是手势，这里唤醒即可
      if (ac.state === 'suspended') void ac.resume();
      const t = ac.currentTime;
      const osc = ac.createOscillator();
      const gain = ac.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(880, t);
      osc.frequency.exponentialRampToValueAtTime(520, t + 0.12);
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.12, t + 0.01);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.14);
      osc.connect(gain);
      gain.connect(ac.destination);
      osc.start(t);
      osc.stop(t + 0.16);
    } catch {
      /* 无音频设备 / 被浏览器策略阻止：静默跳过，绝不影响点击本身 */
    }
  }

  handleEnded() {
    // 阶段优先于 idle/click/event 同名分类；过时前台票据不能推进新一轮睡眠。
    if (this.isSleepQuiet?.() ?? this.sleeping) {
      if (this.sleepState && this.frontPlayback?.sleepTicket === this.sleepState.revision) {
        const transition = S.finishSleep(this.sleepState, this.frontPlayback.sleepTicket);
        if (this.applySleepTransition(transition)) return;
      }
      this.ensureSleeping();
      return;
    }
    if (this.dragState.active) return;
    const { animations } = { animations: this.animations };
    // 角色常用同一段素材兼任待机/点击/事件。待机结束必须先回随机链，
    // 否则按事件或互动分类会永远再播同一段待机（角色只会观望）。
    if (animations.idle.includes(this.anim)) {
      this.playIdle();
      return;
    }
    // 事件动画播完：回 idle（与 drag/clicks 同分支，不进随机链）；气泡由定时器自动消失，与动画解耦
    const isEvent = S.isEventAnim(animations.events, this.anim);
    if (isEvent) {
      if (animations.idle.length) this.playOnce(S.pick(animations.idle, this.anim));
      return;
    }
    if (animations.turn.includes(this.anim)) {
      const next = this.facing === 'left' ? 'right' : 'left';
      this.facing = next; // 立即同步：翻转后的 pickNext 用新朝向过滤 noMirror
    }
    if (animations.drag.includes(this.anim) || animations.clicks.includes(this.anim)) {
      // 互动动画播完：回 idle（与浏览器同一语义）
      if (animations.idle.length) this.playOnce(S.pick(animations.idle, this.anim));
      return;
    }
    this.playIdle();
  }

  // ---- 漫游（rAF 驱动，动画首尾各 leadSec/tailSec 秒原地不动；几何在 shared/planMove） ----
  // preferredName 传入时固定使用该动画（右键菜单点播移动动画），否则与随机链一致随机选
  tryMove(preferredName) {
    if (this.moveRef !== null || this.pendingMove || this.throwRef !== null) return true;
    const moves = this.animations.moves;
    const actions = moves.actions;
    if (!actions.length) return false;
    const chosen = preferredName
      ? actions.find((a) => a.name === preferredName) || null
      : actions[Math.floor(Math.random() * actions.length)];
    if (!chosen) return false;
    const mp = Object.assign({}, moves.default, chosen.params || {});
    // 朝向 → 走路方向：**只看当前 facing**（与浏览器 pet.ts 的 tryMove 同一条）。原式的 XOR 是用来
    // 补"turn 播完 setFacing 异步、紧随的随机链还读到旧 facing"，双端都改成立即同步之后它反而把方向
    // 多翻一次：turn 播完朝右，这里算出 dir=-1，于是镜像朝右、人往左走。故删掉。
    const dir = this.facing === 'right' ? 1 : -1;
    const W = VIEW.w;
    const H = VIEW.h;
    const distScale = this.size / S.PET_REF_WIDTH;
    const plan = S.planMove({
      cx: this.currentCenterX(),
      cy: this.currentCenterY(),
      W,
      H,
      dir,
      minDist: mp.minDist * distScale,
      maxDist: mp.maxDist * distScale,
      margin: mp.margin, // 同 position() 的 marginX/marginY：页面级缩放统一放大，配置值不再乘 scale（§3.5）
      halfW: this.halfW,
      sideAllow: this.sideAllow,
      // 落点按显示器并集判定：能骑缝跨屏走，但走不进外接矩形里的空洞
      areas: AREAS,
      // 自由散步（wander）：加 Y 随机偏移让宠物满屏走；planMove 内部校验 Y 边界，
      // 底部没空间 → 退回纯水平（左右走），绝不越界。其它模式不传 = 纯水平（旧行为）。
      ...(this.mode === 'wander' ? { halfH: this.halfH, yDist: { min: mp.minDist, max: mp.maxDist } } : {}),
    });
    if (!plan) return false;
    this.pendingMove = { ...plan, dir, leadSec: mp.leadSec, tailSec: mp.tailSec };
    this.anim = chosen.name;
    this.once = true;
    this.switchTo(chosen.name, true);
    return chosen.name;
  }

  startMoveDrive(el) {
    const pm = this.pendingMove;
    if (!pm || this.moveRef !== null) return;
    this.pendingMove = null;
    const { startRatio, startYRatio, targetRatio, leadSec, tailSec } = pm;
    // targetYRatio：planMove 新增字段（纯水平计划时 = startYRatio，插值恒定 = 旧行为逐位不变）
    const targetYRatio = pm.targetYRatio ?? startYRatio;
    const totalYRatio = targetYRatio - startYRatio;
    const duration = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : 10.09;
    const travelWindow = Math.max(0.1, duration - leadSec - tailSec);
    const token = ++this.moveToken;
    const W = VIEW.w;
    const H = VIEW.h;
    const step = () => {
      if (this.moveToken !== token) return;
      const t = el.currentTime || 0;
      let ratioX;
      let ratioY;
      if (t <= leadSec) {
        ratioX = startRatio;
        ratioY = startYRatio;
      } else if (t >= duration - tailSec) {
        ratioX = targetRatio;
        ratioY = targetYRatio;
      } else {
        const p = (t - leadSec) / travelWindow;
        // 按规划落点插值而不是 dir × 距离：minDist/maxDist 为负时符号必须保留，
        // 否则规划往左、驱动往右，走完再跳回原本的方向（上游 86181ce）。
        ratioX = startRatio + (targetRatio - startRatio) * p;
        ratioY = startYRatio + totalYRatio * p;
      }
      // 移动的是窗口（宠物包围盒跟随），sprite 在本窗口内不动
      this.sendBounds(ratioX * W - this.halfW, ratioY * H - this.halfH);
      if (t < duration - tailSec) {
        this.moveRef = requestAnimationFrame(step);
      } else {
        this.moveRef = null;
        this.customPos = { rx: targetRatio, ry: targetYRatio };
      }
    };
    this.moveRef = requestAnimationFrame(step);
  }

  stopMove() {
    this.pendingMove = null;
    this.moveToken++;
    if (this.moveRef !== null) {
      cancelAnimationFrame(this.moveRef);
      this.moveRef = null;
    }
  }

  // ---- 跟随鼠标（mode='follow'）：rAF 朝光标自由移动（XY 都跟，沿目标方向走直线） ----
  // 漫游/拖拽都是"地面生物"语义，但跟随模式下宠物可以走到光标的 y 位置（包括往上走）——

  /** 取最新光标位置（视口坐标）：mousemove 与壳侧推送**取较新者**，没有则 null（跟随空转） */
  cursorNow() {
    const ev = this.cursorView;
    const sh = this.cursorShell;
    if (!ev) return sh ? { x: sh.x, y: sh.y } : null;
    if (!sh) return { x: ev.x, y: ev.y };
    return sh.t >= ev.t ? { x: sh.x, y: sh.y } : { x: ev.x, y: ev.y };
  }

  /** 朝向切换（跟随专用）：资产默认朝左画，朝右 = scaleX(-1) 镜像（与漫游/点播同一语义）。
   *  只更新前台视频的 transform——pending 那路由 switchTo 的 onReady 按 this.facing 补上。 */
  setFacing(f) {
    if (this.facing === f) return;
    this.facing = f;
    const front = this.front === 0 ? this.videoA : this.videoB;
    if (front) front.style.transform = f === 'right' ? 'scaleX(-1)' : '';
  }

  /** 跟随单帧：朝光标自由移动（XY 都跟），到位/被占用时停在原地 */
  followTick(dt) {
    if (this.isSleepQuiet?.() ?? this.sleeping) return; // 开始/循环/醒来过渡都不跟随。
    const cur = this.cursorNow();
    if (!cur) return;
    // 手握宠物、飞行、右键菜单、对话框、点击回应动画期间：跟随让位（这些交互优先）
    if (this.dragState.active || this.throwRef !== null || this.menuOpen || this.chatOpen) return;
    if (this.once && this.animations.clicks.includes(this.anim)) return;
    // 目标夹进显示器并集：光标在屏外/空洞时，走到最近的屏幕边缘即止
    const t = S.clampPointToRegion(AREAS, cur.x, cur.y);
    if (!t) return;
    const cx = this.pos.x + this.halfW;
    const cy = this.pos.y + this.halfH;
    const dx = t.x - cx;
    const dy = t.y - cy;
    const dist = Math.hypot(dx, dy);
    const dead = Math.max(20, this.halfW * 0.4); // 圆形死区：约 0.4 倍身宽，走到光标附近即停
    if (dist <= dead) {
      // 到位：还在播走路动画就回随机链（follow 模式掷骰按 fixed 算，只会选原地动画）
      const moves = this.animations.moves.actions.map((a) => a.name);
      if (moves.includes(this.anim)) this.playIdle();
      return;
    }
    const distScale = this.size / S.PET_REF_WIDTH;
    const stepLen = Math.min(FOLLOW_SPEED * distScale * dt, dist - dead);
    // 沿目标方向走一步（XY 自由），dist>0 保证不除零（上面已保证 dist>dead>0）
    const ratio = stepLen / dist;
    const nx = cx + dx * ratio;
    const ny = cy + dy * ratio;
    // 朝向：以水平分量为主（动画资产左右朝向，垂直分量不翻转——上下走时保持当前朝向）
    if (Math.abs(dx) > 4) this.setFacing(dx > 0 ? 'right' : 'left');
    // 同步会话位置（resize/relayout 的 position() 会按它复位，不更新会被拉回旧落点）
    this.customPos = { rx: nx / VIEW.w, ry: ny / VIEW.h };
    this.sendBounds(nx - this.halfW, ny - this.halfH);
    // 走路动画：不在走路池里就切到跟随专用走路动画（loop 播放，不触发 ended → 不与随机链打架）
    const walk = this.followWalk;
    if (walk && this.anim !== walk && !this.pending) {
      this.anim = walk; // 与 tryMove 同一约定：anim 先行，switchTo 只管换视频
      this.once = false;
      this.switchTo(walk, false);
    }
  }

  /** 进入跟随循环（rAF；token 代际防旧循环复活；异常单帧兜底，绝不让循环静默死掉） */
  startFollow() {
    if (this.followRef !== null) return;
    if (!this.followWalk && this.animations.moves.actions.length) {
      this.followWalk = this.animations.moves.actions[0].name;
    }
    const token = ++this.followToken;
    let last = performance.now();
    const step = () => {
      if (this.followToken !== token) return;
      const now = performance.now();
      const dt = Math.min((now - last) / 1000, 1 / 15); // 掉帧钳制：单帧最多按 66ms 计步
      last = now;
      try {
        this.followTick(dt);
      } catch (err) {
        console.warn('[dsh-pet] 跟随循环单帧异常（已跳过本帧）pet=' + this.pet.id, err);
      }
      this.followRef = requestAnimationFrame(step);
    };
    this.followRef = requestAnimationFrame(step);
  }

  stopFollow() {
    this.followToken++;
    if (this.followRef !== null) {
      cancelAnimationFrame(this.followRef);
      this.followRef = null;
    }
  }

  // ---- 摸头检测 ----
  /** 头部区域触发的专属动画（冷却10s；拖拽/飞行/菜单/对话中不触发） */
  playHeadPet() {
    // 悬停不是叫醒手势，不应打断睡姿；点击才叫醒。
    if (
      (this.isSleepQuiet?.() ?? this.sleeping) ||
      this.dragState.active ||
      this.throwRef !== null ||
      this.menuOpen ||
      this.chatOpen
    )
      return;
    const anim = '点击回应-害羞惊讶';
    if (this.animations.clicks.includes(anim)) this.playOnce(anim);
  }

  /** 模式切换（右键菜单「模式」叶子）：切完立刻按新模式重掷动画链，并把选择写回配置。
   *  同模式点击 = 空操作（不发请求）。 */
  setMode(mode) {
    if (!PET_MODES.includes(mode) || mode === this.mode) return;
    this.mode = mode;
    // 切模式意味着"要它动起来/换个活法"——睡着就先静默叫醒，否则新模式看起来毫无反应
    if (this.isSleepQuiet?.() ?? this.sleeping) this.wake(false);
    if (mode === 'follow') this.startFollow();
    else this.stopFollow();
    this.playIdle(); // wander=放开随机链 / idle=按 fixed 掷骰 / follow=原地动画（位移交给跟随循环）
    console.log('[dsh-pet] ' + new Date().toTimeString().slice(0, 8) + ' 模式切换 pet=' + this.pet.id + ' -> ' + mode);
    void this.persistMode(mode);
  }

  /** 模式落盘：与设置页同一条 PUT /config 白名单通道（GET 成品 → 只改本宠物 mode → PUT）。
   *  只带 pets，其余顶层字段宿主从磁盘透传保留；文件宠物（extra）不进请求。
   *  失败只记日志——会话内模式已经生效，绝不因为写不进去吞掉这次点击。 */
  async persistMode(mode) {
    try {
      const res = await fetch(CONFIG.configUrl, { cache: 'no-store' });
      if (!res.ok) throw new Error('config http ' + res.status);
      const merged = await res.json();
      const main = merged && merged.main;
      if (!main || !Array.isArray(main.pets)) return;
      const pets = main.pets
        .filter((p) => p && p.extra !== true)
        .map((p) => (String(p.id) === this.pet.id ? { ...p, mode } : p));
      const put = await fetch(CONFIG.configUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pets }),
      });
      if (!put.ok) {
        const txt = await put.text().catch(() => '');
        console.warn('[dsh-pet] 模式落盘失败 http ' + put.status + ' ' + String(txt).slice(0, 200));
        return;
      }
      console.log('[dsh-pet] 模式已落盘 pet=' + this.pet.id + ' mode=' + mode);
    } catch (e) {
      console.warn('[dsh-pet] 模式落盘异常（本轮仍生效，刷新后回配置值）pet=' + this.pet.id, e);
    }
  }

  // ---- 拖拽抛掷物理（弹簧跟手 + 甩抛 + 重力反弹；与浏览器 pet.ts 同构）----
  stopDragFollow() {
    this.dragFollowToken++;
    if (this.dragFollow !== null) {
      cancelAnimationFrame(this.dragFollow);
      this.dragFollow = null;
    }
    this.dragTarget = null;
    this.dragVel = { vx: 0, vy: 0 };
  }

  /** rAF 弹簧跟随：窗口朝拖拽目标过阻尼追赶（不再硬贴指针），抹平高频抖动 */
  startDragFollow() {
    if (this.dragFollow !== null) return;
    const token = ++this.dragFollowToken;
    let last = performance.now();
    const step = () => {
      if (this.dragFollowToken !== token) return;
      const target = this.dragTarget;
      if (!target) {
        this.dragFollow = null;
        return;
      }
      const now = performance.now();
      const dt = Math.min((now - last) / 1000, 1 / 30);
      last = now;
      const vel = this.dragVel;
      let x = this.pos.x;
      let y = this.pos.y;
      vel.vx = S.springStep(vel.vx, x, target.x, dt, this.physics.throwPower);
      vel.vy = S.springStep(vel.vy, y, target.y, dt, this.physics.throwPower);
      x += vel.vx * dt;
      y += vel.vy * dt;
      this.sendBounds(x, y); // 移动的是窗口（this.pos 实时更新）；sprite 在本窗口内不动
      this.dragFollow = requestAnimationFrame(step);
    };
    this.dragFollow = requestAnimationFrame(step);
  }

  /** 停止抛掷（空中被抓/点菜单/回家时立即定格在当前落点）。
   *  同时清速度状态 throwState——否则「抓住后温柔放下」会残留最后一次飞行速度，
   *  静止的宠物点一下就误判为飞行中。点击积分用的飞行动态由 onPointerDown 提前记录。 */
  stopThrow() {
    this.throwToken++;
    if (this.throwRef !== null) {
      cancelAnimationFrame(this.throwRef);
      this.throwRef = null;
    }
    this.throwState = null;
  }

  /** 抛掷驱动：重力 + 边缘反弹 + 落地摩擦，落定后写入 customPos */
  startThrow(px, py, vx, vy) {
    this.stopDragFollow();
    this.stopMove();
    // 边界 = 显示器工作区**并集**：空洞是墙（宠物再也飞不进不可见区域），屏缝不是墙（跨屏弹跳照旧）
    // confineToScreen 开启时改为锁定**松手这一刻所在的那块屏**：屏缝同样当墙，只在目标屏内弹。
    // 锁定屏在抛掷开始时定下、飞行途中不重取；relayout 改了屏数时由 throwStepRegion 退回不锁定。
    const lockScreen = this.confineToScreen ? S.screenOfBox(this.throwSpaceOf(), px, py) : -1;
    const token = ++this.throwToken;
    let state = { x: px, y: py, vx, vy };
    let last = performance.now();
    let prevGrounded = false; // 落地 Q 弹：只在空中→地面转换帧触发一次
    const step = () => {
      if (this.throwToken !== token) return;
      const now = performance.now();
      const dt = (now - last) / 1000;
      last = now;
      const fallingVy = state.vy; // 本帧积分前的竖直速度（正=下落）：即落地冲击速度
      // 每帧重取：显示器变化时 relayout() 会让缓存失效，res.screen 必须与这一份对应
      const sp = this.throwSpaceOf();
      const res = S.throwStepRegion(state, dt, sp, this.physics, lockScreen);
      state = { x: res.x, y: res.y, vx: res.vx, vy: res.vy };
      this.throwState = state;
      // 上报飞行状态（节流 ~30ms）：主进程 broker 汇聚后广播，其它窗口用它做跨窗碰撞检测；
      // broker 协议单位 = 物理像素，这里 ×scale（§3.5 收口）
      if (window.petBridge && window.petBridge.reportFlight && now - this.lastFlightReport > 30) {
        window.petBridge.reportFlight({
          x: toScreen(state.x),
          y: toScreen(state.y),
          vx: toScreen(state.vx),
          vy: toScreen(state.vy),
          size: toScreen(this.size),
          bottomPad: toScreen(this.bottomPad),
        });
        this.lastFlightReport = now;
      }
      // 宠物间碰撞（仅 petCollision 开启）：飞行中的自己撞到其它宠物 → 动量弹开
      if (this.physics && this.physics.petCollision) {
        const myBody = S.bodyPixelBox({ x: state.x, y: state.y, size: this.size, bottomPad: this.bottomPad });
        // 浏览器模式：从共享注册表读其它 sprite 状态；桌面模式：从 broker 广播的 this.others
        let othersSource;
        if (this._collisionRegistry && this._collisionRegistry.sprites) {
          // 同页模式：直接从其它 sprite 对象取实时状态（CSS 僐素，无需转换）
          othersSource = {};
          for (const [pid, s] of this._collisionRegistry.sprites) {
            if (pid === this.pet.id || !s || s.pos == null) continue;
            const ts = s.throwState; // 飞行中才有速度；静止 = 0
            othersSource[pid] = {
              x: s.pos.x,
              y: s.pos.y,
              vx: ts ? ts.vx : 0,
              vy: ts ? ts.vy : 0,
              size: s.size,
              bottomPad: s.bottomPad,
            };
          }
        } else {
          othersSource = this.others;
        }
        for (const pid of Object.keys(othersSource)) {
          const o = othersSource[pid];
          if (!o || !o.size) continue;
          const otherBody = S.bodyPixelBox({ x: o.x, y: o.y, size: o.size, bottomPad: o.bottomPad });
          if (!S.rectsOverlap(myBody, otherBody)) continue;
          const hit = S.collidePet(
            { x: state.x, y: state.y, vx: state.vx, vy: state.vy, size: this.size },
            { x: o.x, y: o.y, vx: o.vx, vy: o.vy, size: o.size },
          );
          if (hit) {
            state.vx = hit.fvx;
            state.vy = hit.fvy;
            this.throwState = state;
            if (window.petBridge && window.petBridge.reportCollide) {
              // 桌面模式：主进程转发给目标窗口
              window.petBridge.reportCollide(pid, toScreen(hit.hvx), toScreen(hit.hvy));
            } else if (this._collisionRegistry && this._collisionRegistry.sprites) {
              // 浏览器模式：直接调用被撞 sprite 的 onDeskHit
              const target = this._collisionRegistry.sprites.get(pid);
              if (target && typeof target.onDeskHit === 'function') {
                target.onDeskHit(hit.hvx, hit.hvy);
              }
            }
            break; // 一帧只处理一次碰撞（避免连锁触发抖动）
          }
        }
      }
      this.sendBounds(res.x, res.y);
      // 落地 Q 弹：只在空中→地面转换帧触发一次，力度随冲击速度（轻落 0.8 ~ 重砸 0.55）。
      // 「地面」是**当前所在屏**的底边——多屏各有各的地面高度
      const curBounds = sp.bounds[res.screen] || sp.bounds[0];
      const grounded = curBounds ? res.y >= curBounds.maxY - 1 : false;
      if (res.bounced && grounded && !prevGrounded) {
        const frontEl = this.front === 0 ? this.videoA : this.videoB;
        this.startSquash(frontEl, S.landingSquash(fallingVy));
      }
      prevGrounded = grounded;
      if (res.atRest) {
        this.throwRef = null;
        this.throwState = null;
        this.customPos = { rx: (this.pos.x + this.halfW) / VIEW.w, ry: (this.pos.y + this.halfH) / VIEW.h };
        window.__dshPetDebug.lastDragRelease = { x: this.pos.x, y: this.pos.y };
        return;
      }
      this.throwRef = requestAnimationFrame(step);
    };
    this.throwRef = requestAnimationFrame(step);
  }

  /** 被撞回调（跨窗碰撞 broker 转发）：停当前动作，从落点以新初速抛出去（全复用现有物理） */
  onDeskHit(vx, vy) {
    this.stopMove();
    this.stopDragFollow();
    this.stopThrow();
    this.startThrow(this.pos.x, this.pos.y, vx, vy);
  }

  /** Q 弹挤压：前台视频垂直压扁（贴地锚定，transform-origin:bottom）再回弹；
   *  与浏览器同构，曲线在 shared（S.squashScale）。depth = 下压幅度（点击固定 0.55；
   *  落地按冲击速度 S.landingSquash 动态取）。reduce-motion 时跳过。 */
  startSquash(el, depth = S.SQ_SQUASH) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const token = ++this.squashToken;
    if (this.squashRef !== null) cancelAnimationFrame(this.squashRef);
    const origin = el.style.transformOrigin;
    el.style.transformOrigin = 'bottom';
    const t0 = performance.now();
    const step = () => {
      if (this.squashToken !== token) return;
      const u = Math.min((performance.now() - t0) / S.SQ_DURATION_MS, 1);
      const scale = S.squashScale(u, depth);
      el.style.transform = (this.facing === 'right' ? 'scaleX(-1) ' : '') + 'scaleY(' + scale + ')';
      if (u < 1) {
        this.squashRef = requestAnimationFrame(step);
      } else {
        this.squashRef = null;
        el.style.transformOrigin = origin;
        // 恢复纯镜像（若期间 switchTo 重置过 transform，也以镜像为准）
        el.style.transform = this.facing === 'right' ? 'scaleX(-1)' : '';
      }
    };
    this.squashRef = requestAnimationFrame(step);
  }

  stopSquash() {
    this.squashToken++;
    if (this.squashRef !== null) {
      cancelAnimationFrame(this.squashRef);
      this.squashRef = null;
    }
  }

  // ---- 点击 vs 拖拽（与浏览器一致：阈值/抓取偏移/释放回循环待机；移动的是窗口） ----
  onPointerDown(e) {
    // 只认左键：右键进入拖拽判定会与右键菜单打架（右键不拖拽，两端一致）
    if (e.button !== 0) return;
    // 抓取速度日志：stopThrow 之前读，否则飞行速度就没了；静止时记录 0（与浏览器同构）
    const grabState = this.throwState;
    console.log(
      '[dsh-pet] ' +
        new Date().toTimeString().slice(0, 8) +
        ' pet=' +
        this.pet.id +
        ' grab vx=' +
        (grabState ? Math.round(grabState.vx) : 0) +
        ' vy=' +
        (grabState ? Math.round(grabState.vy) : 0) +
        ' |v|=' +
        (grabState ? Math.round(Math.hypot(grabState.vx, grabState.vy)) : 0),
    );
    // 点击积分：**按下瞬间即触发**（不等松开）。读取 stopThrow 之前的飞行速度，
    // 在飞行中且达标 → 立即粒子爆发 + 积分弹窗；pressScoreFired 标记本次按下已触发，
    // 松开的 click 据此不再重复弹、也不再播普通点击动画（与浏览器同构）。
    this.pressScoreFired = false;
    if (grabState) {
      const grabSpeed = Math.hypot(grabState.vx, grabState.vy);
      if (grabSpeed >= S.SCORE_MIN_SPEED) {
        this.pressScoreFired = true;
        console.log(
          '[dsh-pet] ' +
            new Date().toTimeString().slice(0, 8) +
            ' pet=' +
            this.pet.id +
            ' click-score speed=' +
            Math.round(grabSpeed) +
            ' size=' +
            this.size +
            ' -> +' +
            S.clickScore(grabSpeed, this.size),
        );
        S.spawnScoreBurst(e.clientX, e.clientY);
        S.mountScorePopup({
          x: e.clientX,
          y: e.clientY,
          score: S.clickScore(grabSpeed, this.size),
          speed: grabSpeed,
          size: this.pet.size,
        });
      }
    }
    this.stopThrow(); // 空中抓取：从当前落点开始新拖拽（this.pos 实时）
    this.stopDragFollow();
    this.stopMove();
    this.dragTrail = [];
    this.hit.classList.add('dragging');
    // 收起悬浮提示：拖拽期间窗口逐帧跟随光标，指针始终在身体内、onMouseMove 的 inBody 恒为真，
    // 不主动收就会让提示跟着宠物一路飘（松开后由 onPointerUp 按指针位置复位）
    this.setTip(false);
    this.stopMove();
    try {
      this.hit.setPointerCapture(e.pointerId);
    } catch {
      /* 忽略捕获失败 */
    }
    // 记录【按下时的指针屏幕坐标】与【按下时的宠物窗口位置】——之后全部用 e.screenX/Y
    // 做增量：指针屏幕坐标与窗口位置无关，不受窗口被逐帧移动影响（window.screenX 会滞后/缓存）。
    // 屏幕坐标是物理像素，除以 CONFIG.scale 进 CSS 系（§3.5）——增量公式两边同一单位。
    this.dragState = {
      active: true,
      dragging: false,
      sx: toLocal(e.screenX),
      sy: toLocal(e.screenY),
      petX: this.pos.x,
      petY: this.pos.y,
    };
    // 拖拽信号（桌面端专有）：主进程的兜底穿透通道按**光标与窗口矩形**判定，而窗口比宠物身体大一圈；
    // 拖拽中宠物滞后于光标，光标可能跑到窗口外→窗口翻回穿透→本窗口收不到 pointermove/pointerup
    // （宠物"飞"出去，见 pointer-target.js）。这里上报"我正在用输入"，主进程据此绝不翻回穿透。
    this.syncInputBusy();
    // 舞台脚底偏移始终保持初始化值；点击、起拖和松手都不切换 transform，
    // 否则跨过拖拽阈值的瞬间身体会上跳 bottomPad，松手时又跳回来。
  }

  onPointerMove(e) {
    const d = this.dragState;
    if (!d.active) return;
    // 阈值判定用屏幕坐标增量（clientX 会随窗口移动而变化，屏幕坐标稳定）；屏幕坐标 ÷scale 进 CSS 系
    const dx = toLocal(e.screenX) - d.sx;
    const dy = toLocal(e.screenY) - d.sy;
    if (!d.dragging) {
      if (Math.hypot(dx, dy) < S.DRAG_THRESHOLD) return;
      // 真正跨阈值才唤醒；仅按下仍由 click 播本套醒来，脚底偏移/拖拽物理保持原样。
      if (this.isSleepQuiet?.() ?? this.sleeping) this.wake(false);
      d.dragging = true;
      if (this.animations.drag.length) {
        this.playOnce(S.pick(this.animations.drag));
      }
      this.syncInputBusy(); // 拖拽成立：主进程兜底通道闭嘴（见 inputBusy）
    }
    // 记录指针轨迹（screenX/Y 采样：与视口坐标只差常数偏移，速度一致；初速估算用；÷scale 进 CSS 系）
    const now = performance.now();
    this.dragTrail.push({ t: now, x: toLocal(e.screenX), y: toLocal(e.screenY) });
    this.dragTrail = S.trimTrail(this.dragTrail, now);
    // 弹簧目标 = 按下时的宠物位置 + 指针屏幕增量（窗口怎么动都不影响坐标）——不再硬贴指针，
    // 由 rAF 弹簧跟随逐帧追赶（抹平高频抖动，与浏览器同构）
    this.dragTarget = { x: d.petX + dx, y: d.petY + dy };
    this.startDragFollow();
  }

  onPointerUp(e) {
    const d = this.dragState;
    const wasDragging = d.dragging;
    const capturedTarget = this.dragTarget;
    d.active = false;
    d.dragging = false;
    this.hit.classList.remove('dragging');
    this.stopDragFollow();
    this.syncInputBusy(); // 拖拽结束：交还给常规判定（幂等，非拖拽时多调一次不发 IPC）
    // 提示复位：点击/拖拽期间收起的悬浮提示，指针仍在命中区内就恢复（与浏览器 handlePointerUp 同一处理）。
    // 用 hitRect 几何判定而不是 getBoundingClientRect：命中区是窗口坐标里的权威几何，与 onMouseMove 同源。
    // 位置有讲究：必须留在 syncInputBusy() 之后——pointer-target.test.ts 只扫本函数开头 400 字符
    // 来找上报调用，插到它前面会把上报挤出窗口（该断言守的是"松手必上报，否则窗口粘在可交互"）。
    if (e && Number.isFinite(e.clientX)) {
      const r = this.hitRect;
      const w = this.pointerLocal(e);
      const px = w.x - this.margin.l;
      const py = w.y - this.margin.t;
      // 先按松手位置更新光标再摆位/显示，否则会重现拖拽前的位置（与浏览器 placeTip 同一处理）
      this.tipCursor = {
        x: this.pos.x - this.margin.l + w.x,
        y: this.pos.y - this.margin.t + w.y,
      };
      this.setTip(px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h);
    }
    if (wasDragging) {
      this.justDragged = true;
      setTimeout(() => {
        this.justDragged = false;
      }, 100);
      if (e && Number.isFinite(e.screenX)) {
        // 原始输入留痕（实机排查用：验证指针屏幕坐标与窗口位移是否一致，如 DPI 缩放问题）
        window.__dshPetDebug.lastDragRaw = {
          petX: d.petX,
          petY: d.petY,
          sxDown: d.sx,
          syDown: d.sy,
          xUp: e.screenX,
          yUp: e.screenY,
        };
      }
      // 拖拽松手：回 idle（与浏览器 handlePointerUp 一致）
      // 修复：旧实现 switchTo(idle,false)（loop=true，ended 永不触发）→ 随机链永远回不来，
      // 永远卡在同一段待机动画；改为 playOnce（once=true）播一遍 → ended → handleEnded → playIdle 随机链
      if (this.animations.idle.length) this.playOnce(S.pick(this.animations.idle, this.anim));
      // 甩动从弹簧实时位置起飞；普通放置另外采用最终指针目标，消除跟手滞后。
      const px = this.pos.x;
      const py = this.pos.y;
      // 初速估算：够快就抛掷（重力+边缘反弹+落地摩擦），否则原地放下
      // 手势分类先按单位力度估算，避免throwPower把慢拖放大成甩动或吞掉低力度快甩。
      const gesture = S.estimateReleaseVelocity(this.dragTrail, performance.now(), { ...this.physics, throwPower: 1 });
      const flinging =
        AREAS.length > 0 &&
        e?.type === 'pointerup' &&
        gesture &&
        Math.hypot(gesture.vx, gesture.vy) >= PLACE_FLING_SPEED;
      const vel = flinging
        ? { vx: gesture.vx * this.physics.throwPower, vy: gesture.vy * this.physics.throwPower }
        : null;
      this.dragTrail = [];
      // 先统一验证几何：慢放和快甩都不能在无效视口里提交位置或启动飞行。
      if (!Number.isFinite(VIEW.w) || VIEW.w <= 0 || !Number.isFinite(VIEW.h) || VIEW.h <= 0) return;
      if (vel) {
        console.log(
          '[dsh-pet] ' +
            new Date().toTimeString().slice(0, 8) +
            ' pet=' +
            this.pet.id +
            ' release vx=' +
            Math.round(vel.vx) +
            ' vy=' +
            Math.round(vel.vy) +
            ' |v|=' +
            Math.round(Math.hypot(vel.vx, vel.vy)),
        );
        this.startThrow(px, py, vel.vx, vel.vy);
      } else {
        // customPos 语义 = 宠物**中心**比例（position() 用 rx*W - halfW 还原左上角）。
        // 松手夹取：按 planMove 同一边界把角色身体（HIT_BOX）夹回工作区内——
        // sideAllow 让身体贴屏幕边缘（与漫游一致），但不允许拖到屏幕外丢失。
        // 真实up可能比最后move更晚；取消/捕获丢失的零坐标不可信，退回捕获目标。
        const target =
          e?.type === 'pointerup' && Number.isFinite(e.screenX) && Number.isFinite(e.screenY)
            ? { x: d.petX + toLocal(e.screenX) - d.sx, y: d.petY + toLocal(e.screenY) - d.sy }
            : capturedTarget || { x: px, y: py };
        // 舞台偏移在整个手势中恒定，窗口只跟随指针增量，不再重复减去 bottomPad。
        const cx = target.x + this.halfW;
        const cy = target.y + this.halfH;
        const side = this.sideAllow;
        const m = 20; // 安全边距（与 moves.default.margin 一致）
        // 无屏区域（例如初次几何同步前）退回有效视口，仍执行同一安全夹取。
        const area = S.resolveRect(AREAS, cx, cy) || { x: 0, y: 0, width: VIEW.w, height: VIEW.h };
        const minX = area.x + m + this.halfW - side;
        const maxX = area.x + area.width - m - this.halfW + side;
        const minY = area.y + m + this.halfH;
        const maxY = area.y + area.height - m - this.halfH;
        this.customPos = {
          rx: (minX > maxX ? area.x + area.width / 2 : Math.max(minX, Math.min(cx, maxX))) / VIEW.w,
          ry: (minY > maxY ? area.y + area.height / 2 : Math.max(minY, Math.min(cy, maxY))) / VIEW.h,
        };
        this.position();
        // 释放后的最终窗口位置（position() 换算后），冒烟断言"释放不位移"用
        window.__dshPetDebug.lastDragRelease = { x: this.pos.x, y: this.pos.y };
      }
    }
  }

  // ---- 点击穿透（严格对齐浏览器：只有身体命中区可交互，透明像素穿透到下层应用） ----
  /**
   * 本窗口是否**必须保持可交互**（= "我正在用这个窗口的鼠标输入"）。
   *
   * 三个来源：拖拽中 / 右键菜单开着 / 对话弹窗开着——它们都是"窗口内的 DOM 或事件链正在被使用"，
   * 而它们的输入全部来自**窗口级鼠标事件**（pointermove/pointerup/click）：窗口一旦变回穿透，
   * 输入链就断了（拖拽会定格在最后一次采样上，松手也没人报 pointerup → 宠物按旧速度飞出去）。
   *
   * 这个信号是**渲染端专有的知识**：只有它知道"我正在用输入"，主进程无从推断（光看光标位置和窗口
   * 位移分不清"拖拽跟手"和"漫游/抛掷"）。所以由渲染端上报，主进程的兜底通道据此闭嘴。
   */
  inputBusy() {
    return this.dragState.active || this.menuOpen || this.chatOpen;
  }

  /**
   * 上报一次"要不要保持可交互"。**所有**状态变化点都走这里（幂等：值没变不发 IPC）。
   * 与 setInteractive 的分工：setInteractive 表达"光标在不在身体上"（常规判定），
   * 本方法表达"我有没有在用输入"（优先级更高，覆写常规判定）。
   */
  syncInputBusy() {
    const busy = this.inputBusy();
    if (busy === this._inputBusy) return;
    this._inputBusy = busy;
    window.__dshPetDebug.inputBusy = busy;
    if (window.petBridge) window.petBridge.setInputBusy(busy);
  }

  setInteractive(flag) {
    let next = !!flag;
    if (next && this.interactPaused) next = false; // 互动暂停：永不接管（点击/右键由壳穿透给下层）
    if (next === this._interactive) return; // 只在状态变化时发 IPC，避免逐帧刷屏
    this._interactive = next;
    window.__dshPetDebug.interactive = next;
    if (window.petBridge) window.petBridge.setInteractive(next);
    // 桌宠壳（shell/，本机全屏透明窗）：同一状态上报给壳的 IPC —— true=壳接管鼠标（点宠物/菜单），
    // false=壳恢复穿透（点桌面透到下层应用）。壳只注入 petShell 不注入 petBridge，因此
    // IS_WINDOWED 仍为 false：渲染继续走浏览器分支（DOM 定位），全屏窗即整块屏幕。
    if (window.petShell) window.petShell.setInteractive(next);
  }

  /**
   * 悬浮提示显隐（替代原先挂在命中层 title 上的原生系统提示）。
   *
   * 由 onMouseMove 的「光标在不在身体命中区」驱动，而不是 pointerenter/pointerleave：
   * 身体外整窗是穿透的（main 的 setIgnoreMouseEvents(true, {forward:true})），光标离开身体时
   * pointerleave 未必派发，提示会赖在屏幕上不走；几何判定与点击穿透翻转同源，才不会有第二种口径。
   */
  setTip(on) {
    const next = !!on;
    if (next === this.tipOn) return;
    this.tipOn = next;
    this.renderTip();
  }

  /**
   * 悬浮提示渲染：文本 = 宠物显示名（host 已保证 name = rawName || id，不会空）；
   * 位置 = 光标右下（装不下自动翻边），摆位判据与浏览器端共用 shared 的 tooltipPlacement。
   *
   * 坐标要绕一次：光标存的是**视口坐标**（this.tipCursor），而提示是 position:fixed、
   * DOM 坐标相对**窗口**，所以这里减掉窗口原点（= 宠物包围盒左上角 − 四周余量）。
   * 为什么要存视口坐标而不是窗口坐标：宠物自己走动/被抛出时窗口会移动，存视口坐标就只需
   * 在这里按当前窗口原点重算一次，贴光标不会漂（sendBounds 每帧会调本函数）。
   */
  renderTip() {
    if (this.tip.textContent !== this.pet.name) this.tip.textContent = this.pet.name;
    const cursor = this.tipCursor;
    if (cursor) {
      // 「窗口」矩形与光标**同坐标系**（都是视口坐标）：
      //   桌面 = sprite + 外扩余量（窗口随宠物移动，光标存的是视口坐标）；
      //   浏览器页 = 整个页面视口（原点 0,0），减 0 即原值。
      const win = this.winRect();
      const winX = win.x;
      const winY = win.y;
      const winW = win.w;
      const winH = win.h;
      // 允许显示范围 = 窗口 ∩ 光标所在屏的工作区，两者必须取交集：
      // 只按窗口夹，窗口能贴到屏幕外，提示会被画到看不见的地方；只按工作区夹，提示会落到窗口外
      // （index.html 的 html,body 是 overflow:hidden，一样看不见）。
      const area = S.resolveRect(AREAS, cursor.x, cursor.y) ?? { x: winX, y: winY, width: winW, height: winH };
      const x0 = Math.max(winX, area.x);
      const y0 = Math.max(winY, area.y);
      const x1 = Math.min(winX + winW, area.x + area.width);
      const y1 = Math.min(winY + winH, area.y + area.height);
      const p = S.tooltipPlacement(
        { x: cursor.x - winX, y: cursor.y - winY },
        { w: this.tip.offsetWidth, h: this.tip.offsetHeight },
        { x: x0 - winX, y: y0 - winY, w: Math.max(0, x1 - x0), h: Math.max(0, y1 - y0) },
        this.size * S.TOOLTIP_GAP_RATIO,
      );
      this.tip.style.left = p.x + 'px';
      this.tip.style.top = p.y + 'px';
    }
    this.tip.classList.toggle('is-on', this.tipOn);
    window.__dshPetDebug.tooltipOn = this.tipOn;
  }

  onMouseMove(e) {
    // 记录光标（跟随鼠标模式的数据源①）：**视口坐标**，与 tipCursor 同一套换算（窗口原点 +
    // 窗口内坐标）。必须先于下面所有早退分支——拖拽/菜单/互动暂停期间光标照样要记，
    // 否则这些交互一结束，跟随就会朝着一个过期的位置走。
    if (Number.isFinite(e.clientX) && Number.isFinite(e.clientY)) {
      const wc = this.pointerLocal(e);
      this.cursorView = {
        x: this.pos.x - this.margin.l + wc.x,
        y: this.pos.y - this.margin.t + wc.y,
        t: performance.now(),
      };
    }
    // 拖拽态下所有按键已松开：说明 pointerup/pointercancel/lostpointercapture 全部丢失，
    // 就地按松手收尾，否则 dragState.active 与 inputBusy 永久为 true（穿透永不恢复）。
    if (this.dragState.active && e.buttons === 0) {
      this.onPointerUp(e);
      return;
    }
    // 拖拽中窗口逐帧跟随光标、指针相对窗口坐标会有帧级抖动——强制保持可交互，绝不翻转（翻转会断拖拽）
    if (this.dragState.active) {
      this.setInteractive(true);
      return;
    }
    // 互动暂停：宠物对鼠标完全隐身（不弹提示、不做命中响应）；光标位置不再驱动任何 UI。
    // 上面的拖拽救急收尾保留（暂停瞬间若正拖着，松手仍能就地收尾）。
    if (this.interactPaused) {
      this.setTip(false);
      this.setInteractive(false);
      return;
    }
    // 右键菜单/对话弹窗开启：整窗保持可交互（悬停菜单项/点输入框都不触发穿透翻转）；关闭后恢复命中区判定
    if (this.menuOpen || this.chatOpen) {
      this.setInteractive(true);
      this.setTip(false); // 菜单/弹窗期间提示让位：光标已不在身体上，也不该跟浮层抢注意力
      return;
    }
    const r = this.hitRect;
    // 事件坐标 → 窗口内坐标（桌面 = Electron 窗口；浏览器页 = 整页视口，见 pointerLocal）；
    // 再扣掉窗口余量得到 sprite 局部坐标（hitRect 就在这个坐标系里）。
    const w = this.pointerLocal(e);
    const px = w.x - this.margin.l;
    const py = w.y - this.margin.t;
    const inBody = px >= r.x && px <= r.x + r.w && py >= r.y && py <= r.y + r.h;
    // 摸头检测：光标在头部区域（HIT_BOX 上方 headZoneRatio）停留 500ms 触发专属动画，冷却 10s。
    // 与点击不冲突：点击时会取消摸头计时器（onClick 里 clearTimeout）。
    if (inBody) {
      const headBottom = r.y + r.h * this.headZoneRatio;
      if (py <= headBottom) {
        if (!this.headPetTimer && Date.now() >= this.headPetCooldownUntil) {
          this.headPetTimer = window.setTimeout(() => {
            this.headPetTimer = null;
            this.headPetCooldownUntil = Date.now() + 10000;
            this.playHeadPet();
          }, 500);
        }
      } else if (this.headPetTimer) {
        window.clearTimeout(this.headPetTimer);
        this.headPetTimer = null;
      }
    } else if (this.headPetTimer) {
      window.clearTimeout(this.headPetTimer);
      this.headPetTimer = null;
    }
    // 光标位置存**视口坐标**（窗口原点 + 窗口内坐标）：窗口随宠物移动时贴光标不会漂，见 renderTip。
    // 必须在 setTip 之前更新：setTip 变显隐时会立刻渲染一次，晚一步就会用上一次的光标摆位。
    if (inBody) this.tipCursor = { x: this.pos.x - this.margin.l + w.x, y: this.pos.y - this.margin.t + w.y };
    this.setInteractive(inBody);
    // 悬浮提示与可交互判定同源（同一个 inBody）：光标进身体 → 提示出现，离开 → 收起
    this.setTip(inBody);
    // 跟随光标：位置依赖光标，所以每次移动都得重摆一次（setTip 只在显隐变化时才渲染）
    if (this.tipOn) this.renderTip();
  }

  onClick() {
    // 点击有自己的动画，取消可能正在计时的摸头触发（避免两个动画叠播）
    if (this.headPetTimer) {
      window.clearTimeout(this.headPetTimer);
      this.headPetTimer = null;
    }
    const d = this.dragState;
    if (d.active || d.dragging || this.justDragged) return;
    this.clickBlip(); // 点击音效（开关在设置页；睡着了也叫醒时响一下）
    // 睡着：点一下就叫醒（播一段惊醒回应），不走进下面的点击回应/积分逻辑
    if (this.isSleepQuiet?.() ?? this.sleeping) {
      if (this.sleeping) this.wake(true);
      return; // ending 不被普通点击动画抢占；S 仍可重新睡下。
    }
    // 积分判定已在 onPointerDown（按下即触发）完成：
    // 本次按下已触发过积分 → 只收手停住、**不**再播普通点击动画（粒子+弹窗即反馈，与浏览器同构）
    if (this.pressScoreFired) {
      this.pressScoreFired = false;
      this.stopThrow();
      this.stopMove();
      return;
    }
    this.stopThrow(); // 点击飞行中的宠物 = 收手停住（再播点击回应）
    this.stopMove();
    if (!this.animations.clicks.length) return;
    this.pendingSquash = true; // 等新点击动画切到前台后 Q 弹（压新首帧，与浏览器一致）
    this.playOnce(S.pick(this.animations.clicks));
  }

  // ---- 右键菜单（统一自绘组件：树+渲染都来自 shared-core 的同一份 menu 模块） ----
  // 菜单/弹窗可视矩形（窗口局部坐标）= 窗口 ∩ 工作区（#41）：宠物贴屏幕底/右时窗口外扩余量
  // 伸出屏幕，窗口内固定定位的菜单/弹窗会走进被屏幕裁掉的部分。把菜单/弹窗约束到这个矩形内
  // 即可完整显示——**窗口和宠物零移动**，不存在跨进程位移竞态，也就不会瞬移闪帧。
  // 退化（可视区过小/窗口整体出屏，光标也点不到宠物）返回 null → 调用方按窗口视口兜底。
  visibleClampRect() {
    // 浏览器页形态：菜单/弹窗就挂在整页上，没有「被 OS 裁掉的外扩余量」问题——
    // 返回 null 让调用方走缺省（整个视口，见 menu.ts/chat.ts 的 clamp 缺省语义）。
    if (!IS_WINDOWED) return null;
    // pos 是视口相对坐标，窗口屏幕位置 = pos + VIEW 原点 − 外扩余量（见 sendBounds）；
    // 比较双方都用屏幕坐标（坐标系不混），返回的夹取矩形仍是窗口局部坐标。
    // 夹取用**宠物所在的那块屏**而不是外接矩形：外接矩形含空洞，按它夹菜单会伸进
    // 不属于任何显示器的区域（看不见）；菜单本来也不该跨屏显示。
    const area = S.resolveRect(AREAS, this.pos.x + this.halfW, this.pos.y + this.halfH);
    if (!area) return null;
    const winX = this.pos.x + VIEW.x - this.margin.l;
    const winY = this.pos.y + VIEW.y - this.margin.t;
    const winW = this.size + this.margin.l + this.margin.r;
    const winH = this.winH + this.margin.t + this.margin.b;
    const ax = area.x + VIEW.x;
    const ay = area.y + VIEW.y;
    const vx0 = Math.max(ax, winX);
    const vy0 = Math.max(ay, winY);
    const vx1 = Math.min(ax + area.width, winX + winW);
    const vy1 = Math.min(ay + area.height, winY + winH);
    const w = vx1 - vx0;
    const h = vy1 - vy0;
    if (w < 40 || h < 40) return null;
    return { x: vx0 - winX, y: vy0 - winY, w, h };
  }

  onContextMenu(e) {
    const d = this.dragState;
    if (d.active || d.dragging || this.justDragged || this.menuOpen) return;
    e.preventDefault();
    this.stopThrow(); // 菜单弹出前停住飞行中的宠物
    this.stopMove(); // 菜单悬停期间宠物不漫游
    // 菜单 = 条目级 menuItems 配置驱动（顺序/文字/显隐在设置页「右键菜单」区编辑，保存即生效；
    // 没配置 = 默认清单，与本行硬编码时代逐字一致）。site 项按形态给动作：桌面=打开网站、
    // 浏览器=桌宠设置页；balance 项还要该宠物开了余额；animations 项 = 整棵动画树。
    // 碎碎念/对话手动触发不受 whisperEnabled 限制（该字段只关自动周期轮询）。
    const tree = S.buildToolItems(this.pet.menuItems, {
      windowed: IS_WINDOWED,
      balanceEnabled: this.pet.balanceEnabled === true,
      animations: this.animations,
      currentMode: this.mode, // 模式子菜单：给当前档打 ✓（shared/menu.ts 按它加前缀）
      sleeping: this.sleeping, // 动作内的睡觉入口，睡着时显示叫醒
    });
    if (!tree.length) return;
    this.menuOpen = true;
    this.setInteractive(true); // 菜单是窗口内 DOM：悬停期间整窗保持可交互，关闭后恢复命中区穿透
    this.syncInputBusy();
    window.__dshPetDebug.menuOpen = true;
    const m = S.mountContextMenu({
      tree,
      x: e.clientX,
      y: e.clientY,
      // 只允许在「窗口 ∩ 工作区」内显示：宠物贴边时外扩余量伸出屏幕，菜单走进那里会被 OS 裁掉（#41）
      clamp: this.visibleClampRect(),
      // 外观（条目级 menuStyle）：字号/圆角/配色经 CSS 变量注入、anim 驱动弹出动画；缺省=原样式
      style: this.pet.menuStyle,
      onAction: (leaf) => this.onMenuAction(leaf),
      // 菜单被点外/Esc 关闭（非菜单项路径）：同样复位可交互标记，恢复命中区判定
      onClose: () => {
        this.menuOpen = false;
        window.__dshPetDebug.menuOpen = false;
        this.syncInputBusy();
      },
    });
    this.menuClose = m.close;
  }

  onMenuAction(leaf) {
    this.closeMenu();
    if (!leaf || typeof leaf !== 'object') return;
    if (leaf.action === 'settings') {
      // 浏览器页形态：设置页与本页同源同目录（/pet/settings.html），新开标签页打开
      window.open(new URL('settings.html', location.href).href, '_blank', 'noopener');
      return;
    }
    if (leaf.action === 'open-site') {
      if (window.petBridge) window.petBridge.openDshSite(ORIGIN); // 系统默认浏览器打开（等效 Ctrl+点击链接）
      return;
    }
    if (leaf.action === 'show-balance') {
      this.showBalanceFromMenu(); // 立即拉余额并展示（无需等 1s 触发轮询，展示路径与周期触发一致）
      return;
    }
    if (leaf.action === 'whisper') {
      this.showWhisperFromMenu(); // 立即让 host 强制新生成一句并展示（绕过节流；展示路径与周期触发一致）
      return;
    }
    if (leaf.action === 'chat') {
      this.showChatFromMenu(); // 打开对话弹窗（记忆经 host /chat 读写，浏览器/桌面同一实例共享）
      return;
    }
    if (leaf.action === 'sleep') {
      this.toggleSleep(); // 睡下 / 叫醒（睡着时点菜单本身就是"叫醒"）
      return;
    }
    if (leaf.action === 'home') {
      this.goHome(); // 停漫游/移动，清会话位置，回配置角落
      return;
    }
    if (leaf.action === 'reload') {
      this.reloadDesktop(); // 请宿主重启桌面 Helper：全部桌面宠物窗口按最新配置重建
      return;
    }
    if (leaf.action === 'set-mode') {
      this.setMode(leaf.mode); // 模式子菜单叶子：切模式 + 落盘（同模式点击是空操作）
      return;
    }
    if (!leaf.anim) return;
    // 显式点播不是自动打扰：静默退出阶段后执行，不能留下一个等待旧 ended 的醒来状态。
    if (this.isSleepQuiet?.() ?? this.sleeping) this.wake(false);
    // 文字类（noMirror）朝右站姿是镜像的：点播前强制朝左，避免文字镜像（与浏览器随机链"朝右不选文字"同语义）
    if (S.isNoMirrorAnimation(this.animations.categories, leaf.anim) && this.facing === 'right') {
      this.facing = 'left';
    }
    // 点播移动动画：走真实移动（与随机游走同一套：边界检查 / 随机距离 / leadSec·tailSec / dir），
    // 仅"选哪个动画"由菜单决定；挪不动（false）退化纯播放
    if (this.animations.moves.actions.some((a) => a.name === leaf.anim)) {
      if (this.tryMove(leaf.anim) === false) this.playOnce(leaf.anim);
      return;
    }
    this.playOnce(leaf.anim);
  }

  closeMenu() {
    if (this.menuClose) {
      this.menuClose();
      this.menuClose = null;
    }
    this.menuOpen = false;
    window.__dshPetDebug.menuOpen = false;
    this.syncInputBusy(); // 菜单关：若没有别的占用（拖拽/弹窗）则交还常规判定
  }

  // 「查看余额」菜单：POST 动作让 host 刷新余额（写进 S），随即**立刻跑一拍 /state** 拿结果展示
  // （0 延迟，不用等下一个 1s；成功走 showBalanceNow，失败静默）。
  // 注意这里不再直接拉余额：数据只有一个出口（S），菜单只负责"让它刷新"。
  showBalanceFromMenu() {
    if (!this.pet.balanceEnabled) return;
    S.postAction(BALANCE_URL)
      .then((ok) => {
        if (!ok) console.warn('[dsh-pet] 菜单查看余额：刷新动作未成功');
        pollStateNow(); // 立即拉一拍：结果 0 延迟可见（失败也会由 /state 里的 ok:false 弹文字说明）
      })
      .catch((e) => {
        console.error('[dsh-pet] 菜单查看余额异常', e);
      });
  }

  // 「碎碎念」菜单：POST 动作让 host 立即新生成一句（写进 S），随即立刻跑一拍 /state 拿文本展示
  // （0 延迟，不用等下一个 1s）。动作不回文本——文本只有一个出口（S）。
  // 手动触发不受 whisperEnabled 限制——该字段只关自动周期，手动永远可用。
  showWhisperFromMenu() {
    S.postAction(WHISPER_URL + '?pet=' + encodeURIComponent(this.pet.id))
      .then((ok) => {
        if (!ok) console.warn('[dsh-pet] 菜单碎碎念：生成动作未成功 pet=' + this.pet.id);
        pollStateNow(); // 立即拉一拍：文本随这一拍到达并展示
      })
      .catch((e) => {
        console.warn('[dsh-pet] 菜单碎碎念异常', e);
      });
  }

  // 「对话」菜单：最简输入框（shared 组件，与浏览器同一份）——回车发送后弹窗消失，
  // 回复用**碎碎念同款显示**（说话动画 + 白色气泡 10s），只多一步用户输入。
  // 记忆经 host /chat 读写（memory.json，同一实例的浏览器/桌面共享同一份）。
  // 弹窗跟随宠物：基准是**身体命中区** this.hit（与气泡同一定位源——桌宠在视频中间，
  // 视频框右上角 ≠ 宠物右上角），取身体右上角，超出视口自动夹回（窗口右侧外扩区容纳）；
  // 弹窗是窗口内 DOM，期间整窗保持可交互（可点输入框），关闭后恢复命中区穿透。
  showChatFromMenu() {
    if (this.chatClose) {
      this.chatClose();
      this.chatClose = null;
      return; // 已开着：先关旧的
    }
    const m = S.mountChatDialog({
      petId: this.pet.id,
      baseUrl: BASE + '/chat',
      x: Math.max(4, this.hit.getBoundingClientRect().right + 6),
      y: Math.max(4, this.hit.getBoundingClientRect().top + 6),
      // 弹窗同菜单：只允许在「窗口 ∩ 工作区」内显示，贴边时不被屏幕裁掉（#41）
      clamp: this.visibleClampRect(),
      onSent: () => {
        // 发送成功：回复已写进 S，立刻跑一拍 /state 让气泡 0 延迟出现（不必等下一个 1s）
        console.info('[dsh-pet] 对话已发送 pet=' + this.pet.id);
        pollStateNow();
      },
      onClose: () => {
        this.chatClose = null;
        this.chatOpen = false;
        window.__dshPetDebug.chatOpen = false;
        this.syncInputBusy(); // 弹窗关：交还常规判定（菜单还开着的话仍保持忙，见 inputBusy）
        if (!this.menuOpen) this.setInteractive(false); // 弹窗关了且无菜单：恢复命中区穿透
      },
    });
    this.chatClose = m.close;
    this.chatOpen = true; // 穿透守卫：弹窗期间整窗保持可交互，光标移到输入框不被翻回穿透
    window.__dshPetDebug.chatOpen = true;
    this.syncInputBusy();
    this.setInteractive(true);
  }

  // 「回到初始位置」菜单：停掉漫游/移动，清掉拖拽/漫游留下的会话位置，回到配置角落
  goHome() {
    this.stopThrow();
    this.stopMove();
    this.customPos = null;
    this.position();
  }

  // 「重载配置」菜单：请宿主重启桌面 Helper —— 与设置页「保存」**同一条**重启路径
  // （宿主 POST /reload → syncDesktop：串行队列 + 等旧进程真正退出再起新的）。
  // 为什么不在渲染端就地重拉配置：① 每只宠物一个窗口是宿主按 DSH_PET_PETS 建的，
  // 就地重拉改不了宠物数量/display/size；② 本页的余额/工作状态等全局轮询是一次性启动的
  // （events.js 的 loopsStarted 门控），就地重建 sprite 会漏启新循环或留下旧定时器。
  // 本请求由**即将被重启的这个进程**发出：响应可能永远不回（宿主杀进程时回调地址已失效），
  // 故不 await、不重试，失败只记日志——重载本身就是把本进程换掉。
  reloadDesktop() {
    fetch(BASE + '/reload', { method: 'POST' }).catch((e) => {
      console.warn('[dsh-pet] 重载配置请求失败（宿主不可达？）', e);
    });
  }

  renderBubble() {
    // 气泡单槽：同一时刻只显示一个（优先级：碎碎念/对话 > 余额）。
    // 工作气泡与碎碎念同款弹窗样式：宽度自适应 + 自动换行（is-whisper：正常 white-space、宽随内容）
    // 配图标记交给 CSS：带图时取消 min-width（样式在 shared 的 MEME_BUBBLE_CSS，两端同一份）。
    // 图片 URL 与视频同规则：传 BASE 前缀（桌面是 file:// 页面，必须绝对地址）
    // 素材根同理（配图的归属与动画一致：pet/<素材根>-memes/ 独占 → 用户目录 → 包内）
    const whisperOn = !!(this.whisperOn && this.whisperView);
    const balanceOn = !!(this.bubbleOn && this.balanceView);
    const slot = whisperOn ? 'whisper' : balanceOn ? 'balance' : 'none';
    const whisperImg = slot === 'whisper' ? S.createMemeImage(this.whisperImage, BASE, this.assetRoot) : null;
    // 余额气泡恒为单行（nowrap）；不可用的「文字说明」已随精简移除，不再需要换行变体
    this.bubble.classList.toggle('is-whisper', slot === 'whisper');
    this.bubble.classList.toggle(S.MEME_BUBBLE_CLASS, !!whisperImg);
    if (slot === 'none') {
      // 都没有可显示的内容：隐藏（不占位，也就不会挡住任何一层）
      this.bubble.classList.remove('is-on');
      window.__dshPetDebug.lastBubbleTitle = '';
      return;
    }
    this.bubble.innerHTML = '';
    if (slot === 'whisper') {
      // 配图（shared 生成的 <img> + 共用样式）：先看图再读话，符合"配图"的阅读顺序
      if (whisperImg) this.bubble.appendChild(whisperImg);
      const line = document.createElement('div');
      line.className = 'pet-bub-row';
      line.textContent = this.whisperView[0]?.text ?? '';
      this.bubble.appendChild(line);
    } else {
      const rows = this.balanceView;
      const hasTier = rows.some((r) => r.role === 'tier');
      if (hasTier) {
        // deepseek 余额单行：余额（峰/谷）¥x — 档位字着色
        const line = document.createElement('div');
        line.className = 'pet-bub-row';
        for (const r of rows) {
          const span = document.createElement('span');
          if (r.role === 'tier') span.className = 'pet-bub-tier pet-bub-tier-' + r.tier;
          span.textContent = r.text;
          line.appendChild(span);
        }
        this.bubble.appendChild(line);
      } else {
        for (const r of rows) {
          const div = document.createElement('div');
          if (r.role === 'error') div.className = 'pet-bub-err';
          else if (r.role === 'sub') div.className = 'pet-bub-row pet-bub-sub';
          else div.className = 'pet-bub-row';
          div.textContent = r.text;
          this.bubble.appendChild(div);
        }
      }
    }
    this.bubble.classList.add('is-on');
    window.__dshPetDebug.lastBubbleTitle = this.bubble.textContent.slice(0, 60);
  }
}
