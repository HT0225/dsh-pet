/* Optional Blob L2. The native video HTTP stream is the only network media download.
 * No ServiceWorker, CacheStorage or secure-context crypto is required.
 * configure() accepts host-verified SHA256 metadata, not arbitrary download URLs.
 */
(function () {
  'use strict';
  const DB_NAME = 'dsh-pet-media-cache-v1';
  const MAX_BYTES = 256 * 1024 * 1024;
  const MAX_ITEM_BYTES = 32 * 1024 * 1024;
  const MAX_ITEMS = 256;
  const LOOKUP_MS = 500;
  const OP_MS = 2000;
  const COPY_MS = 10000;
  let manifest = new Map();
  const slots = new WeakMap();
  const promotions = new Map();
  const queue = [];
  const controllers = new Set();
  let databasePromise;
  let generation = 0;
  let running = false;
  const counts = { hits: 0, misses: 0, promoted: 0, skipped: 0, errors: 0 };
  const sessionStartedAt = Date.now();
  const reasons = Object.create(null);
  function note(reason, skipped = false, error = false) {
    reasons[reason] = (reasons[reason] || 0) + 1;
    if (skipped) counts.skipped++;
    if (error) counts.errors++;
  }
  function diagnosticFields() {
    return {
      diagnosticsVersion: 1,
      storageScope: 'current-profile-origin',
      countersScope: 'current-page-session',
      sessionStartedAt,
      sampledAt: Date.now(),
      limits: { maxBytes: MAX_BYTES, maxItemBytes: MAX_ITEM_BYTES, maxEntries: MAX_ITEMS },
      reasons: { ...reasons },
    };
  }

  // All optional storage work has a deadline. Late open connections are closed.
  function bounded(promise, ms, fallback = null) {
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        settled = true;
        resolve(fallback);
      }, ms);
      Promise.resolve(promise).then(
        (value) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(value);
          }
        },
        () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(fallback);
          }
        },
      );
    });
  }
  function database() {
    if (databasePromise) return databasePromise;
    databasePromise = new Promise((resolve) => {
      let settled = false;
      let request;
      const finish = (db) => {
        if (settled) {
          if (db) db.close();
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(db);
      };
      const timer = setTimeout(() => finish(null), LOOKUP_MS);
      try {
        if (!globalThis.indexedDB) return finish(null);
        request = indexedDB.open(DB_NAME, 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          for (const name of ['blobs', 'lru', 'control']) {
            if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'key' });
          }
        };
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => {
            db.close();
            databasePromise = undefined;
          };
          finish(db);
        };
        request.onerror = () => finish(null);
        request.onblocked = () => finish(null);
      } catch {
        finish(null);
      }
    });
    return databasePromise;
  }
  function transaction(db, stores, mode, action) {
    return new Promise((resolve) => {
      let tx;
      let value = null;
      let finished = false;
      const done = (result) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        resolve(result);
      };
      const timer = setTimeout(() => {
        try {
          tx?.abort();
        } catch {
          /* Already settled. */
        }
        done(null);
      }, OP_MS);
      try {
        tx = db.transaction(stores, mode);
        tx.oncomplete = () => done(value);
        tx.onabort = () => done(null);
        tx.onerror = () => done(null);
        action(tx, (result) => {
          value = result;
        });
      } catch {
        try {
          tx?.abort();
        } catch {
          /* Transaction may already be inactive. */
        }
        done(null);
      }
    });
  }
  function guarded(tx, action) {
    return () => {
      try {
        action();
      } catch {
        try {
          tx.abort();
        } catch {
          /* Transaction may already be inactive. */
        }
      }
    };
  }
  function mime(value) {
    return typeof value === 'string' ? value.split(';')[0].trim().toLowerCase() : '';
  }
  function configure(media) {
    const next = new Map();
    for (const [raw, meta] of Object.entries(media || {})) {
      try {
        const url = new URL(raw, location.href);
        const type = mime(meta?.contentType);
        if (
          /^https?:$/.test(location.protocol) &&
          url.origin === location.origin &&
          !url.search &&
          !url.hash &&
          /^\/dsh-pet-7340\/thumb\/[^/]+\/[^/]+\.(webm|mov)$/.test(url.pathname) &&
          meta &&
          /^[a-f0-9]{64}$/i.test(meta.version) &&
          Number.isSafeInteger(meta.size) &&
          meta.size > 0 &&
          (type === 'video/webm' || type === 'video/quicktime')
        )
          next.set(url.pathname, { version: meta.version.toLowerCase(), size: meta.size, contentType: type });
      } catch {
        /* Invalid metadata cannot affect playback. */
      }
    }
    manifest = next;
  }
  function asset(raw) {
    try {
      const url = new URL(raw, location.href);
      if (!/^https?:$/.test(location.protocol) || url.origin !== location.origin) {
        note('unsupported-origin');
        return null;
      }
      const meta = manifest.get(url.pathname);
      if (!meta) {
        note('metadata-missing-or-invalid');
        return null;
      }
      if (meta.size > MAX_ITEM_BYTES) note('item-too-large');
      url.hash = '';
      url.searchParams.set('v', meta.version);
      // Authentication query values never enter persistent keys or stats.
      const key = url.pathname + '?v=' + meta.version;
      return { ...meta, key, url: url.href };
    } catch {
      note('metadata-missing-or-invalid');
      return null;
    }
  }
  function validRecord(record, info) {
    return (
      record &&
      record.version === info.version &&
      record.size === info.size &&
      record.contentType === info.contentType &&
      record.blob instanceof Blob &&
      record.blob.size === info.size &&
      mime(record.blob.type) === info.contentType
    );
  }
  async function cached(info) {
    if (info.size > MAX_ITEM_BYTES) return null;
    const db = await database();
    if (!db) {
      note('db-unavailable');
      return null;
    }
    const record = await transaction(db, ['blobs'], 'readonly', (tx, set) => {
      const request = tx.objectStore('blobs').get(info.key);
      request.onsuccess = () => set(request.result);
    });
    if (!validRecord(record, info)) {
      if (record) note('blob-validation');
      return null;
    }
    // Touch only an extant row: clear() must not resurrect deleted metadata.
    void transaction(db, ['lru'], 'readwrite', (tx) => {
      const store = tx.objectStore('lru');
      const request = store.get(info.key);
      request.onsuccess = guarded(tx, () => {
        if (request.result) store.put({ ...request.result, used: Date.now() });
      });
    });
    return record.blob;
  }
  async function remove(info) {
    const db = await database();
    if (!db) return;
    await transaction(db, ['blobs', 'lru'], 'readwrite', (tx) => {
      tx.objectStore('blobs').delete(info.key);
      tx.objectStore('lru').delete(info.key);
    });
  }
  async function epoch(db) {
    return transaction(db, ['control'], 'readonly', (tx, set) => {
      const request = tx.objectStore('control').get('epoch');
      request.onsuccess = () => set(request.result?.value || 0);
    });
  }
  async function save(db, info, blob, expectedEpoch, expectedGeneration) {
    return transaction(db, ['blobs', 'lru', 'control'], 'readwrite', (tx, set) => {
      const request = tx.objectStore('control').get('epoch');
      request.onsuccess = guarded(tx, () => {
        if ((request.result?.value || 0) !== expectedEpoch || generation !== expectedGeneration) {
          set('stale');
          return;
        }
        const lru = tx.objectStore('lru');
        const rows = lru.getAll();
        rows.onsuccess = guarded(tx, () => {
          if (generation !== expectedGeneration) {
            set('stale');
            return;
          }
          const others = rows.result.filter((row) => row.key !== info.key).sort((a, b) => a.used - b.used);
          let total = others.reduce((sum, row) => sum + row.size, 0) + blob.size;
          while (others.length + 1 > MAX_ITEMS || total > MAX_BYTES) {
            const oldest = others.shift();
            if (!oldest) return;
            total -= oldest.size;
            tx.objectStore('blobs').delete(oldest.key);
            lru.delete(oldest.key);
          }
          tx.objectStore('blobs').put({
            key: info.key,
            version: info.version,
            size: info.size,
            contentType: info.contentType,
            blob,
          });
          lru.put({ key: info.key, size: blob.size, used: Date.now() });
          set(true); // Returned only after transaction.oncomplete, never request.onsuccess.
        });
      });
    });
  }
  async function promote(info, expectedGeneration) {
    let controller;
    let timer;
    try {
      const db = await database();
      if (!db) {
        note('db-unavailable', true);
        return;
      }
      if (expectedGeneration !== generation) {
        note('generation-changed', true);
        return;
      }
      const expectedEpoch = await epoch(db);
      if (expectedEpoch === null) {
        note('db-unavailable', true);
        return;
      }
      if (expectedGeneration !== generation) {
        note('generation-changed', true);
        return;
      }
      controller = new AbortController();
      controllers.add(controller);
      timer = setTimeout(() => controller.abort(), COPY_MS);
      // This request MUST NEVER fall back to any network-capable fetch mode.
      const response = await fetch(info.url, {
        cache: 'only-if-cached',
        mode: 'same-origin',
        signal: controller.signal,
      });
      const length = response.headers.get('content-length');
      const responseFailure =
        response.status !== 200 || response.type === 'opaque'
          ? 'response-status'
          : mime(response.headers.get('content-type')) !== info.contentType
            ? 'content-type'
            : length !== null && Number(length) !== info.size
              ? 'content-length'
              : null;
      if (responseFailure) {
        void response.body?.cancel().catch(() => {});
        note(responseFailure, true);
        return;
      }
      const blob = await response.blob();
      if (expectedGeneration !== generation) {
        note('generation-changed', true);
        return;
      }
      if (blob.size !== info.size || mime(blob.type) !== info.contentType) {
        note('blob-validation', true);
        return;
      }
      const saved = await save(db, info, blob, expectedEpoch, expectedGeneration);
      if (saved === true) counts.promoted++;
      else note(saved === 'stale' || expectedGeneration !== generation ? 'generation-changed' : 'quota-or-write', true);
    } catch {
      note(
        expectedGeneration !== generation
          ? 'generation-changed'
          : controller?.signal.aborted
            ? 'copy-timeout-or-abort'
            : 'cache-only-unavailable',
        true,
      );
    } finally {
      clearTimeout(timer);
      if (controller) controllers.delete(controller);
    }
  }
  function enqueue(info) {
    if (info.size > MAX_ITEM_BYTES || promotions.has(info.key)) return;
    if (queue.length >= 64) {
      note('queue-full', true);
      return;
    }
    const task = { info, generation };
    promotions.set(info.key, task);
    queue.push(task);
    if (!running) void drain();
  }
  async function drain() {
    running = true;
    try {
      while (queue.length) {
        const task = queue.shift();
        if (task.generation === generation) await promote(task.info, task.generation);
        if (promotions.get(task.info.key) === task) promotions.delete(task.info.key);
      }
    } finally {
      running = false;
    }
  }
  function fullyBuffered(video) {
    try {
      if (!Number.isFinite(video.duration) || video.duration <= 0 || !video.buffered.length) return false;
      // Ignore tiny timestamp rounding only; canplaythrough/readyState are NOT completeness evidence.
      const epsilon = 0.01;
      let end = 0;
      for (let i = 0; i < video.buffered.length; i++) {
        if (video.buffered.start(i) > end + epsilon) return false;
        end = Math.max(end, video.buffered.end(i));
      }
      return end >= video.duration - epsilon;
    } catch {
      return false;
    }
  }
  function release(video) {
    const slot = slots.get(video);
    if (slot) {
      slot.cancelled = true;
      for (const [event, listener, capture] of slot.listeners) video.removeEventListener(event, listener, capture);
      if (slot.objectURL) URL.revokeObjectURL(slot.objectURL);
      slots.delete(video);
    }
    // Also release an existing native source on the first bind of a previously unmanaged video.
    video.pause();
    const hadSource = !!video.getAttribute?.('src') || !!video.src;
    video.removeAttribute('src');
    if (hadSource) video.load();
  }
  function bind(video, raw, options = {}) {
    release(video);
    const slot = { cancelled: false, assigned: false, listeners: [], objectURL: null, source: '', attempted: false };
    slots.set(video, slot);
    const expectedGeneration = generation;
    const info = asset(raw);
    const current = () => slots.get(video) === slot && !slot.cancelled && (!options.isCurrent || options.isCurrent());
    const listen = (event, handler, capture = false) => {
      slot.listeners.push([event, handler, capture]);
      video.addEventListener(event, handler, capture);
    };
    const setSource = (url, source) => {
      if (!current()) return;
      slot.source = source;
      slot.assigned = true;
      video.src = url;
      video.load();
    };
    const check = () => {
      if (!info || !current() || slot.source !== 'http' || slot.attempted || !fullyBuffered(video)) return;
      slot.attempted = true;
      enqueue(info);
    };
    if (info) {
      // Network events may precede the decoder's duration/buffered update; loops never emit ended.
      // Readiness events only trigger the same full-buffer check, not an assumption of completeness.
      for (const event of ['progress', 'suspend', 'ended', 'loadeddata', 'canplaythrough']) listen(event, check);
      listen(
        'error',
        (event) => {
          if (!current()) return;
          if (slot.source === 'blob') {
            note('blob-decode-fallback');
            // Capture before the host's onerror/retry listener; recovery remains transparent.
            event.stopImmediatePropagation();
            if (slot.objectURL) {
              URL.revokeObjectURL(slot.objectURL);
              slot.objectURL = null;
            }
            void remove(info);
            slot.attempted = false;
            setSource(info.url, 'http');
          } else if (slot.source === 'http' && new URL(raw, location.href).href !== info.url) {
            note('versioned-http-fallback');
            event.stopImmediatePropagation();
            slot.attempted = true; // Raw URL fallback is deliberately never promoted.
            setSource(raw, 'raw');
          }
        },
        true,
      );
    }
    void Promise.resolve()
      .then(async () => {
        const blob = info ? await bounded(cached(info), LOOKUP_MS) : null;
        if (!current()) return;
        if (blob && expectedGeneration === generation) {
          try {
            slot.objectURL = URL.createObjectURL(blob);
            counts.hits++;
            setSource(slot.objectURL, 'blob');
            return;
          } catch {
            note('object-url', false, true);
          }
        }
        if (info) counts.misses++;
        setSource(info ? info.url : raw, info ? 'http' : 'raw');
      })
      .catch(() => {
        if (current() && !slot.assigned) setSource(info ? info.url : raw, info ? 'http' : 'raw');
      });
    return {
      cancelPending() {
        if (!slot.assigned) slot.cancelled = true;
      },
    };
  }
  async function stats() {
    const db = await bounded(database(), LOOKUP_MS);
    if (!db) return { entries: 0, bytes: 0, available: false, ...counts, ...diagnosticFields() };
    const rows = await transaction(db, ['lru'], 'readonly', (tx, set) => {
      const request = tx.objectStore('lru').getAll();
      request.onsuccess = () => set(request.result);
    });
    return {
      entries: rows?.length || 0,
      bytes: rows?.reduce((sum, row) => sum + row.size, 0) || 0,
      available: rows !== null,
      ...counts,
      ...diagnosticFields(),
    };
  }
  async function clear() {
    generation++;
    queue.length = 0;
    promotions.clear();
    for (const controller of controllers) controller.abort();
    const db = await bounded(database(), LOOKUP_MS);
    if (!db) return false;
    return !!(await transaction(db, ['blobs', 'lru', 'control'], 'readwrite', (tx, set) => {
      const control = tx.objectStore('control');
      const request = control.get('epoch');
      request.onsuccess = guarded(tx, () => {
        control.put({ key: 'epoch', value: (request.result?.value || 0) + 1 });
        tx.objectStore('blobs').clear();
        tx.objectStore('lru').clear();
        set(true);
      });
    }));
  }
  globalThis.PetMediaCache = { configure, bind, release, stats, clear };
})();
