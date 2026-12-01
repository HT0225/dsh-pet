import type { Weights } from './types';

/** Editing is stricter than legacy reading: it never silently changes an old override. */
export function parseEditedWeights(value: unknown): Weights | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  const keys = Object.keys(input);
  if (keys.length !== 3 || keys.some((key) => !['idle', 'turn', 'move'].includes(key))) return null;
  for (const key of ['idle', 'turn', 'move']) {
    const item = input[key];
    if (typeof item !== 'number' || !Number.isFinite(item) || item < 0 || item > 100) return null;
  }
  const clean = { idle: input.idle as number, turn: input.turn as number, move: input.move as number };
  return clean.idle + clean.turn + clean.move <= 100 ? clean : null;
}

/** Exact rollKind interval lengths, including legacy totals above100 and instance mode. */
export function effectiveWeightView(
  weights: Weights,
  options: { mode?: string; fixedEnabled?: boolean } = {},
): Weights & { action: number } {
  const fixed = options.fixedEnabled === true || (options.mode !== undefined && options.mode !== 'wander');
  const clip = (value: number) => Math.max(0, Math.min(100, value));
  const a = clip(weights.idle);
  const b = clip(weights.idle + (fixed ? 0 : weights.turn));
  const c = clip(weights.idle + (fixed ? 0 : weights.turn) + (fixed ? 0 : weights.move));
  return { idle: a, turn: b - a, move: c - b, action: 100 - c };
}
