export type SleepPhase = 'awake' | 'starting' | 'looping' | 'ending';
export interface SleepPlayback {
  name: string;
  once: boolean;
  ticket: number;
}
export interface SleepState {
  phase: SleepPhase;
  revision: number;
  names: SleepNames | null;
  clip: SleepPlayback | null;
  recovered: boolean;
}
export interface SleepTransition {
  state: SleepState;
  playback: SleepPlayback | null;
  resumeIdle: boolean;
}

export interface SleepNames {
  start?: string;
  loop: string;
  end?: string;
}

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const names = (slot: unknown): string[] => {
  const list = typeof slot === 'string' ? [slot] : Array.isArray(slot) ? slot.slice(0, 256) : [];
  return list.filter(
    (value): value is string =>
      typeof value === 'string' &&
      value.length > 0 &&
      value.length <= 255 &&
      !value.includes('..') &&
      // eslint-disable-next-line no-control-regex -- configured media names cannot contain paths/control bytes.
      !/[\\/:\x00-\x1f*?"<>|]/.test(value),
  );
};
const take = <T>(list: T[], roll: () => number): T => {
  const value = roll();
  const index = Number.isFinite(value) ? Math.max(0, Math.min(list.length - 1, Math.floor(value * list.length))) : 0;
  return list[index];
};

/** Choose one whole suite first; only the chosen suite consumes stage candidate rolls. */
export function pickSleepSequence(value: unknown, roll: () => number = Math.random): SleepNames | null {
  const configured = object(value).sleep;
  if (!Array.isArray(configured)) return null;
  const usable = configured
    .slice(0, 32)
    .map(object)
    .filter(
      (suite) =>
        names(suite.loop).length > 0 &&
        (suite.start === undefined || names(suite.start).length > 0) &&
        (suite.end === undefined || names(suite.end).length > 0),
    );
  if (!usable.length) return null;
  const suite = take(usable, roll);
  const start = suite.start === undefined ? undefined : take(names(suite.start), roll);
  const loop = take(names(suite.loop), roll);
  const end = suite.end === undefined ? undefined : take(names(suite.end), roll);
  return { ...(start ? { start } : {}), loop, ...(end ? { end } : {}) };
}

/** Own-role legacy sleep pool, then own sleep-named category, then own idle. */
export function pickSleepFallback(
  value: unknown,
  excluded: readonly string[] = [],
  roll: () => number = Math.random,
): string | null {
  const animations = object(value);
  const blocked = new Set(excluded);
  const available = (slot: unknown): string[] => names(slot).filter((name) => !blocked.has(name));
  const pool = object(animations.events).sleep;
  if (Array.isArray(pool)) {
    const slots = pool
      .slice(0, 256)
      .map(available)
      .filter((slot) => slot.length > 0);
    if (slots.length) return take(take(slots, roll), roll);
  }
  if (Array.isArray(animations.categories)) {
    for (const category of animations.categories.slice(0, 256)) {
      const found = available(object(category).actions).find((name) => /睡|憩|眠|sleep|dream/i.test(name));
      if (found) return found;
    }
  }
  return available(animations.idle)[0] ?? null;
}

export function createSleepState(): SleepState {
  return { phase: 'awake', revision: 0, names: null, clip: null, recovered: false };
}
const unchanged = (state: SleepState): SleepTransition => ({ state, playback: null, resumeIdle: false });
function change(
  state: SleepState,
  phase: SleepPhase,
  selected: SleepNames | null,
  clip: { name: string; once: boolean } | null,
  recovered = state.recovered,
  resumeIdle = false,
): SleepTransition {
  const revision = state.revision + 1;
  const playback = clip ? { ...clip, ticket: revision } : null;
  return { state: { phase, revision, names: selected, clip: playback, recovered }, playback, resumeIdle };
}

export function sleepIsQuiet(state: SleepState): boolean {
  return state.phase !== 'awake';
}
export function enterSleep(state: SleepState, selected: SleepNames | null, fallback: string | null): SleepTransition {
  if (state.phase === 'starting' || state.phase === 'looping') return unchanged(state);
  const chosen = selected ?? (fallback ? { loop: fallback } : null);
  if (!chosen) return unchanged(state);
  return change(
    state,
    chosen.start ? 'starting' : 'looping',
    chosen,
    { name: chosen.start ?? chosen.loop, once: !!chosen.start },
    false,
  );
}
export function wakeSleep(state: SleepState, withAnimation = true): SleepTransition {
  if (state.phase === 'awake' || (state.phase === 'ending' && withAnimation)) return unchanged(state);
  if (withAnimation && state.names?.end) {
    return change(state, 'ending', state.names, { name: state.names.end, once: true });
  }
  return change(state, 'awake', null, null, false, true);
}
export function finishSleep(state: SleepState, ticket: number): SleepTransition {
  if (ticket !== state.revision) return unchanged(state);
  if (state.phase === 'starting' && state.names) {
    return change(state, 'looping', state.names, { name: state.names.loop, once: false });
  }
  if (state.phase === 'ending') return change(state, 'awake', null, null, false, true);
  return unchanged(state);
}

/** Called only after the playback layer's bounded retries have really terminated. */
export function failSleep(state: SleepState, ticket: number, fallback: string | null): SleepTransition {
  if (ticket !== state.revision || state.phase === 'awake') return unchanged(state);
  if (state.phase === 'ending') return change(state, 'awake', null, null, false, true);
  if (!state.recovered && fallback) {
    return change(state, 'looping', { loop: fallback }, { name: fallback, once: false }, true);
  }
  // No valid source remains. Keep the user's quiet intent but do not request another bad clip.
  return change(state, 'looping', null, null, true);
}

export function disposeSleep(state: SleepState): SleepState {
  return change(state, 'awake', null, null, false).state;
}
