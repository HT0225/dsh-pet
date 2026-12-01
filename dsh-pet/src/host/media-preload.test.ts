import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';

// Boot is the user-facing seam: record requests made by the actual renderer,
// with geometry/DOM and sprite playback supplied by its embedding environment.
test('启动与重载配置不突发下载尚未播放的动画', async () => {
  const mediaRequests: string[] = [];
  const idle: Array<() => void> = [];
  let ready!: () => void;
  const booted = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const pet = {
    id: 'fixture',
    assetRoot: 'fixture',
    display: 'both',
    animations: {
      idle: ['idle-a', 'idle-b'],
      turn: ['turn'],
      clicks: ['click'],
      moves: { actions: [{ name: 'walk' }] },
    },
  };
  class EmbeddedSprite {
    pet = pet;
    dispose() {}
    playIdle() {}
  }
  const context = createContext({
    console: { log() {}, warn() {}, error() {} },
    BASE: 'http://fixture/dsh-pet-7340',
    CONFIG: { petIndex: 0 },
    IS_WINDOWED: false,
    config: null,
    sprites: [],
    clickSoundEnabled: true,
    bootTimer: null,
    window: { __dshPetDebug: {}, addEventListener() {} },
    document: { createElement: () => ({ textContent: '' }), head: { appendChild() {} } },
    errorEl: { textContent: '', classList: { add() {}, remove() {} } },
    S: {
      flattenConfigPets: () => [pet],
      DEFAULT_PHYSICS: {},
      isWebVisible: () => true,
      MENU_CSS: '',
      TOOLTIP_CSS: '',
      ANIMATION_EXT: '.webm',
    },
    PetSprite: EmbeddedSprite,
    startLoops: () => ready(),
    setTimeout: () => 0,
    clearTimeout() {},
    requestIdleCallback: (callback: () => void) => idle.push(callback),
    fetch: async (url: string) => {
      if (url.includes('/thumb/')) mediaRequests.push(url);
      return { ok: true, json: async () => ({ main: { pets: [pet] } }) };
    },
  });
  runInContext(readFileSync(new URL('../../runtime/electron-helper/renderer.js', import.meta.url), 'utf8'), context);
  await booted;
  for (const callback of idle.splice(0)) callback();
  assert.deepEqual(mediaRequests, [], '不能在前台播放外再批量下载全部动作');
});
