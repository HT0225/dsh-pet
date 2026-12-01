/** Bounded, opportunistic content revisions. Never guesses a version on failure. */
import { createHash } from 'node:crypto';
import type { BigIntStats } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { setImmediate as yieldTurn } from 'node:timers/promises';

export const MAX_MEDIA_BYTES = 32 * 1024 * 1024;
export const MAX_MEDIA_ENTRIES = 512;
export const MEDIA_SCAN_BYTES = 256 * 1024 * 1024;
export type MediaRevision = { version: string; size: number; contentType: string };
export type HashBudget = { remaining: number };

export function mediaFingerprint(stat: BigIntStats): string {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.birthtimeNs].join(':');
}

/** Cache only hashes, not bodies; per host instance, bounded to 1024 fingerprints. */
export class MediaRevisions {
  declare private readonly cache: Map<string, { fingerprint: string; version: string }>;
  declare private active: number;

  constructor() {
    this.cache = new Map();
    this.active = 0;
  }

  async version(
    file: string,
    handle: FileHandle,
    stat: BigIntStats,
    budget: HashBudget = { remaining: MAX_MEDIA_BYTES },
    cancelled: () => boolean = () => false,
  ): Promise<string | undefined> {
    if (!stat.isFile() || stat.size > BigInt(MAX_MEDIA_BYTES) || cancelled()) return undefined;
    const fingerprint = mediaFingerprint(stat);
    const cached = this.cache.get(file);
    if (cached?.fingerprint === fingerprint) return cached.version;
    const size = Number(stat.size);
    // Limit cold concurrent work as well as each caller's total bytes. Busy callers safely use native HTTP.
    if (size > budget.remaining || this.active >= 2) return undefined;
    budget.remaining -= size;
    this.active += 1;
    try {
      const hash = createHash('sha256');
      const buffer = Buffer.allocUnsafe(Math.min(256 * 1024, Math.max(1, size)));
      let position = 0;
      while (position < size) {
        if (cancelled()) return undefined;
        const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, size - position), position);
        if (bytesRead === 0 || cancelled()) return undefined;
        hash.update(buffer.subarray(0, bytesRead));
        position += bytesRead;
        // Hash updates are small; give playback/cancellation a turn between chunks, not just files.
        await yieldTurn();
      }
      if (cancelled() || mediaFingerprint(await handle.stat({ bigint: true })) !== fingerprint) return undefined;
      if (cancelled()) return undefined;
      const version = hash.digest('hex');
      this.cache.delete(file);
      this.cache.set(file, { fingerprint, version });
      if (this.cache.size > 1024) this.cache.delete(this.cache.keys().next().value!);
      return version;
    } catch {
      return undefined;
    } finally {
      this.active -= 1;
    }
  }
}
