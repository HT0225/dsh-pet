/** Enter belongs either to the IME/native newline, the repeat guard, or one chat submission. */
export interface EnterKeyEvent {
  key: string;
  shiftKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  repeat?: boolean;
}

export interface CompositionWatch {
  start(): void;
  end(at: number): void;
  isComposing(): boolean;
  endedWithin(now: number): boolean;
}

/** A short post-composition window covers browsers that clear isComposing before keydown. */
export function createCompositionWatch(): CompositionWatch {
  let composing = false;
  let endedAt = Number.NEGATIVE_INFINITY;
  return {
    start: () => {
      composing = true;
    },
    end: (at) => {
      composing = false;
      endedAt = at;
    },
    isComposing: () => composing,
    endedWithin: (now) => now - endedAt < 50,
  };
}

export function decideEnter(event: EnterKeyEvent, watch: CompositionWatch, now: number): 'send' | 'swallow' | 'ignore' {
  if (event.key !== 'Enter' || event.shiftKey) return 'ignore';
  if (event.isComposing || event.keyCode === 229 || watch.isComposing()) return 'ignore';
  if (event.repeat || watch.endedWithin(now)) return 'swallow';
  return 'send';
}
