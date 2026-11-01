// 多显示器几何：把「桌面」建模为**工作区矩形的并集**，而不是它们的外接矩形。
//
// 为什么必须是并集：显示器摆放不规则时（副屏竖置且上下都超出主屏、屏幕错位排列等），
// 外接矩形里会出现大片不属于任何显示器的**空洞**。以外接矩形为边界的漫游/抛掷/角落定位
// 会把宠物放进空洞里——用户完全看不到它。实测一例右倒 T 型双屏：外接矩形 23.7% 的面积是空洞。
//
// 坐标系：本文件所有函数与调用方同坐标系即可（桌面端 = 视口相对坐标 = 屏幕坐标 − VIEW 原点），
// 不假定原点在 0。浏览器 overlay 只有一块「屏」（视口本身），退化为单矩形，行为与以前逐位一致。
import type { Rect } from './types';

/** 矩形右缘（不含） */
export const rectRight = (r: Rect): number => r.x + r.width;
/** 矩形下缘（不含） */
export const rectBottom = (r: Rect): number => r.y + r.height;

/** 外接矩形：视口 VIEW 仍取它（作为坐标系原点与比例换算基准），但**边界判定一律走并集**。
 *  空列表返回 0×0（调用方兜底）。 */
export const boundingRect = (rects: Rect[]): Rect => {
  if (rects.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const r of rects) {
    x0 = Math.min(x0, r.x);
    y0 = Math.min(y0, r.y);
    x1 = Math.max(x1, rectRight(r));
    y1 = Math.max(y1, rectBottom(r));
  }
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
};

/** 点是否落在矩形内（右/下缘不含，与 workArea 拼接语义一致：相邻两屏缝隙为 0 时点归左/上那块） */
export const pointInRect = (r: Rect, x: number, y: number): boolean =>
  x >= r.x && x < rectRight(r) && y >= r.y && y < rectBottom(r);

/** 点被哪块屏覆盖；无则 null。重叠时取列表中第一块（与 Chromium「先发现者优先」一致） */
export const rectAtPoint = (rects: Rect[], x: number, y: number): Rect | null => {
  for (const r of rects) if (pointInRect(r, x, y)) return r;
  return null;
};

/** 同上，返回下标（−1 = 无覆盖）：抛掷需要用下标记住「当前所在屏」 */
export const indexAtPoint = (rects: Rect[], x: number, y: number): number => {
  for (let i = 0; i < rects.length; i++) if (pointInRect(rects[i], x, y)) return i;
  return -1;
};

/** 点到矩形的最短距离平方（点在矩形内为 0） */
export const distToRectSq = (r: Rect, x: number, y: number): number => {
  const dx = Math.max(r.x - x, 0, x - rectRight(r));
  const dy = Math.max(r.y - y, 0, y - rectBottom(r));
  return dx * dx + dy * dy;
};

/** 离点最近的屏下标（并集非空时恒有解；空列表返回 −1）。用于宠物落在空洞/屏幕被拔掉后归位 */
export const nearestIndex = (rects: Rect[], x: number, y: number): number => {
  let best = -1;
  let bestD = Infinity;
  for (let i = 0; i < rects.length; i++) {
    const d = distToRectSq(rects[i], x, y);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  return best;
};

/** 点所在屏；不在任何屏上时取最近的那块（恒非 null，除非列表为空） */
export const resolveRect = (rects: Rect[], x: number, y: number): Rect | null => {
  const hit = rectAtPoint(rects, x, y);
  if (hit) return hit;
  const i = nearestIndex(rects, x, y);
  return i < 0 ? null : rects[i];
};

/** 把点夹进指定矩形（右/下缘留 1px，保证夹取结果仍满足 pointInRect） */
export const clampPointInRect = (r: Rect, x: number, y: number): { x: number; y: number } => ({
  x: Math.min(Math.max(x, r.x), rectRight(r) - 1),
  y: Math.min(Math.max(y, r.y), rectBottom(r) - 1),
});

/** 把点夹进并集：已在并集内原样返回，否则夹进最近的那块屏。
 *  用于显示器拔插/改分辨率后把落在空洞里的宠物拉回可见区。 */
export const clampPointToRegion = (rects: Rect[], x: number, y: number): { x: number; y: number } => {
  if (rectAtPoint(rects, x, y)) return { x, y };
  const i = nearestIndex(rects, x, y);
  return i < 0 ? { x, y } : clampPointInRect(rects[i], x, y);
};

/**
 * 显示器拓扑变化后重定位宠物中心（上游 9fce72d，#193）：**世界坐标守恒**，越界才夹到最近屏。
 *
 * 参数与返回值都是**新视口**的相对坐标（areas 也是新视口下的逐屏工作区）；
 * fromView / toView 是变化前后两套视口的原点（hull 左上角，屏幕坐标）。
 *
 * 为什么不能直接拿旧坐标去夹：旧实现把「旧视口相对坐标」当「新视口相对坐标」用，而视口原点
 * 会随拓扑平移（外接屏在主屏左侧时合盖，hull 原点从 −2560 变 0），于是宠物被误判越界、夹到
 * 最近屏边缘；夹取后的比例写回 customPos，在新拓扑里又不对应原位置 —— 每开合一次漂一次。
 *
 * 这里先把中心还原成世界坐标，再换算进新视口：只要那块屏还在，宠物真正所在的位置不变；
 * 只有屏真的没了（点不落在任何 area 上）才夹到最近的屏。
 */
export const rebaseCenter = (
  center: { x: number; y: number },
  fromView: { x: number; y: number },
  toView: { x: number; y: number },
  areas: Rect[],
): { x: number; y: number } =>
  clampPointToRegion(areas, center.x + fromView.x - toView.x, center.y + fromView.y - toView.y);

/** 并集面积（各屏不重叠时 = 面积和；重叠会重复计，仅作诊断用） */
export const regionArea = (rects: Rect[]): number => rects.reduce((s, r) => s + r.width * r.height, 0);

/** 外接矩形中不属于任何显示器的面积占比 0~1（诊断/日志用；矩形不重叠时精确） */
export const regionHoleRatio = (rects: Rect[]): number => {
  const hull = boundingRect(rects);
  const hullArea = hull.width * hull.height;
  if (hullArea <= 0) return 0;
  return Math.max(0, 1 - regionArea(rects) / hullArea);
};

/** 把一组矩形整体平移（屏幕坐标 → 视口相对坐标：减去 VIEW 原点） */
export const translateRects = (rects: Rect[], dx: number, dy: number): Rect[] =>
  rects.map((r) => ({ x: r.x + dx, y: r.y + dy, width: r.width, height: r.height }));

/**
 * 把**命中区**夹到与视口至少留 minVisible 交集的范围内（上游 a11a9df）。
 *
 * 与 clampPointToRegion 的分工：那个夹的是「中心点」，用于屏幕拔插/空洞归位；这个夹的是
 * 「可点击的那块身体」，用于**拖拽松手提交位置**——只夹提交点、不夹拖拽过程，所以弹弓拉距
 * 与抛掷力度完全不受影响，正常贴边摆放也不会被拉回。
 *
 * 为什么需要：松手时若把屏外坐标原样提交进 customPos，宠物整只会存到视口外，此后右键菜单、
 * 「回到初始位置」都够不到它 —— 用户表现为"宠物拖没了"。
 *
 * @param box    命中区矩形（与视口同坐标系，绝对像素）
 * @param view   视口矩形（浏览器 = {0,0,innerWidth,innerHeight}）
 * @param minVisible 两轴各自至少要留在视口内的像素（默认 24，约等于一个可点中的边角）
 * @returns 夹取后的 box；已在可达范围内时原样返回（同一对象引用，调用方可据此判等跳过写入）
 */
export const clampReachableBox = (box: Rect, view: Rect, minVisible = 24): Rect => {
  const vx0 = view.x;
  const vy0 = view.y;
  const vx1 = rectRight(view);
  const vy1 = rectBottom(view);
  // 两轴各自允许的区间：box 左缘 ∈ [vx0 - box.width + minVisible, vx1 - minVisible]
  // 保证 box 与视口交集在 x 轴至少 minVisible（y 轴同理）。
  // 视口比 minVisible 还窄时区间反向（下界 > 上界）→ 居中摆放，避免 Math.min/max 打架出 NaN。
  const clampAxis = (start: number, size: number, lo: number, hi: number, min: number): number => {
    const a = lo - size + min;
    const b = hi - min;
    if (a > b) return (lo + hi - size) / 2;
    return Math.min(Math.max(start, a), b);
  };
  const x = clampAxis(box.x, box.width, vx0, vx1, minVisible);
  const y = clampAxis(box.y, box.height, vy0, vy1, minVisible);
  if (x === box.x && y === box.y) return box;
  return { x, y, width: box.width, height: box.height };
};
