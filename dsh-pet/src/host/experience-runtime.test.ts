import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { DEFAULT_MENU_ITEMS } from '../shared/types.ts';

const source = (file: string): string =>
  readFileSync(new URL('../../runtime/electron-helper/' + file, import.meta.url), 'utf8');

describe('体验功能实际运行时回归', () => {
  test('设置页菜单清单与运行时同源契约一致，包含可保存的 sleep 项', () => {
    const settings = source('settings.js');
    const match = /const DEFAULT_MENU_ITEMS = (\[[\s\S]*?\n\]);/.exec(settings);
    assert.ok(match);
    const actual = runInNewContext('JSON.stringify(' + match[1] + ')') as string;
    assert.deepEqual(JSON.parse(actual), DEFAULT_MENU_ITEMS);
  });

  test('摸头不打断睡觉，醒来后才允许回应', () => {
    const proto = runInNewContext(source('sprite.js') + '\nPetSprite.prototype;') as {
      playHeadPet(this: object): void;
    };
    let played = 0;
    const sprite = {
      sleeping: true,
      dragState: { active: false },
      throwRef: null,
      menuOpen: false,
      chatOpen: false,
      animations: { clicks: ['点击回应-害羞惊讶'] },
      playOnce: () => {
        played++;
      },
    };
    proto.playHeadPet.call(sprite);
    assert.equal(played, 0, '睡着不能被悬停打断');
    sprite.sleeping = false;
    proto.playHeadPet.call(sprite);
    assert.equal(played, 1, '醒来仍可摸头');
  });

  test('长按 S/R 不反复睡醒或重建，输入框不抢按键', () => {
    const renderer = source('renderer.js');
    const begin = renderer.indexOf("window.addEventListener('keydown'");
    const end = renderer.indexOf('\n});', begin);
    assert.ok(begin >= 0 && end > begin);
    let handler: ((event: Record<string, unknown>) => void) | undefined;
    let sleeps = 0;
    let reboots = 0;
    runInNewContext(renderer.slice(begin, end + 4), {
      window: {
        addEventListener: (_type: string, fn: typeof handler) => {
          handler = fn;
        },
      },
      sprites: [
        {
          sleeping: false,
          sleep: () => {
            sleeps++;
          },
          wake: () => {},
        },
      ],
      boot: () => {
        reboots++;
      },
    });
    assert.ok(handler);
    const key = { key: 's', repeat: true, preventDefault: () => {} };
    handler(key);
    assert.equal(sleeps, 0);
    handler({ ...key, repeat: false, target: { tagName: 'TEXTAREA' } });
    assert.equal(sleeps, 0);
    handler({ ...key, repeat: false });
    assert.equal(sleeps, 1);
    handler({ ...key, key: 'r', repeat: false });
    assert.equal(reboots, 1);
  });
});
