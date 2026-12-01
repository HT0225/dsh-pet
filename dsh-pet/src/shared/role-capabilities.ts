export interface RoleDeclaration {
  names: string[];
  counts: Record<string, number>;
  configured: Record<string, boolean | string>;
  truncated: boolean;
  invalidNames: number;
}

/** Config declarations only: availability is an independent, bounded host inventory. */
export function deriveRoleCapabilities(value: unknown): RoleDeclaration {
  const object = (input: unknown): Record<string, unknown> =>
    input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const animations = object(value);
  const events = object(animations.events);
  const names = new Set<string>();
  const groups: Record<string, Set<string>> = Object.create(null);
  let values = 0;
  let truncated = false;
  let invalidNames = 0;
  const add = (group: string, input: unknown, depth = 0): void => {
    if (++values > 2048) {
      truncated = true;
      return;
    }
    if (Array.isArray(input)) {
      if (input.length > 256) truncated = true;
      if (depth >= 2) {
        truncated = true;
        return;
      }
      for (const item of input.slice(0, 256)) add(group, item, depth + 1);
    } else if (typeof input === 'string') {
      // eslint-disable-next-line no-control-regex -- animation names must reject NUL/control bytes.
      if (!input || input.length > 255 || input.includes('..') || /[\\/:\x00-\x1f*?"<>|]/.test(input)) {
        invalidNames++;
        return;
      }
      if (!names.has(input) && names.size >= 256) {
        truncated = true;
        return;
      }
      names.add(input);
      (groups[group] ??= new Set()).add(input);
    }
  };
  for (const key of ['idle', 'turn', 'drag', 'clicks']) add(key === 'clicks' ? 'click' : key, animations[key]);
  const actions = object(animations.moves).actions;
  if (Array.isArray(actions)) {
    if (actions.length > 256) truncated = true;
    for (const action of actions.slice(0, 256)) add('move', object(action).name);
  }
  if (Array.isArray(animations.categories)) {
    if (animations.categories.length > 256) truncated = true;
    for (const category of animations.categories.slice(0, 256)) add('randomAction', object(category).actions);
  }
  let eventCount = 0;
  for (const key in events) {
    if (++eventCount > 256) {
      truncated = true;
      break;
    }
    add(
      key === 'balance'
        ? 'balanceAnimation'
        : key === 'whisper'
          ? 'sayAnimation'
          : key === 'sleep'
            ? 'sleepLoop'
            : 'otherEvents',
      events[key],
    );
  }
  let sequence = false;
  if (Array.isArray(animations.sleep)) {
    if (animations.sleep.length > 32) truncated = true;
    for (const item of animations.sleep.slice(0, 32)) {
      const suite = object(item);
      add('sleepStart', suite.start);
      add('sleepLoop', suite.loop);
      add('sleepEnd', suite.end);
      const validSlot = (slot: unknown): boolean =>
        typeof slot === 'string'
          ? names.has(slot)
          : Array.isArray(slot) && slot.some((name) => typeof name === 'string' && names.has(name));
      if (validSlot(suite.start) && validSlot(suite.loop) && validSlot(suite.end)) sequence = true;
      // Keep individual stage counts even for incomplete suites; never assemble unrelated suites.
    }
  }
  const counts: Record<string, number> = {};
  for (const key of [
    'idle',
    'turn',
    'drag',
    'click',
    'move',
    'randomAction',
    'balanceAnimation',
    'sayAnimation',
    'otherEvents',
    'sleepStart',
    'sleepLoop',
    'sleepEnd',
  ])
    counts[key] = groups[key]?.size ?? 0;
  const configured: Record<string, boolean | string> = { sayBubble: true };
  for (const key of ['idle', 'turn', 'drag', 'click', 'move', 'randomAction', 'balanceAnimation', 'sayAnimation'])
    configured[key] = counts[key] > 0;
  configured.sleep = sequence ? 'sequence' : counts.sleepLoop > 0 ? 'loop' : 'fallback';
  return { names: [...names], counts, configured, truncated, invalidNames };
}
