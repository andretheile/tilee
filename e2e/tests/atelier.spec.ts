// The Atelier look's page parts, end to end: the tile bar on a touch screen; the chat's shortcut,
// which never acts
// while the person types and never loses what was not sent; and the dock, which lies neither over
// the keyboard guard's "Press to use" nor over the account menu's entries.

import type { Locator, Page } from '@playwright/test';
import type { AgentState } from '../support/fake-runner.ts';
import { boardFiles, expect, frame, pinned, test, type UserOptions, type World } from '../support/server.ts';
import { adjustLook, openSetting } from '../support/menu.ts';
import { themeBase } from '../../shell/src/shared/theme.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

/** A user with the board open, the workspace connected and Claude Code chosen; `apple`: the page runs on a Mac. */
async function ready(world: World, prefix: string, options: UserOptions & { apple?: boolean } = {}) {
  const user = await world.user(prefix, { name: 'Ada Example', ...options });
  await user.runner.connect();
  await user.runner.reportAgents({ claude: agent });
  const { page } = user;
  if (options.apple) {
    await page.addInitScript(() => {
      Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' });
      Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => undefined });
    });
  }
  await page.goto('/');
  await page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
  await expect(frame(page, 'echo').locator('#value')).toBeAttached();
  const status = (
    await page.request.fetch('/api/agents/active', {
      method: 'PUT',
      headers: { origin: new URL(page.url()).origin, 'content-type': 'application/json' },
      data: JSON.stringify({ agent: 'claude' }),
    })
  ).status();
  expect(status).toBe(200);
  return user;
}

// --- the first look after a load ----------------------------------------------------------

/** Counts the page's view transitions, and every style and mode its root shows while the board is on it. */
const WATCH_LOOK = () => {
  const w = window as unknown as { __reveals: number; __looks: string[]; __modes: string[] };
  w.__reveals = 0;
  w.__looks = [];
  w.__modes = [];
  const start = (document as unknown as { startViewTransition?: (cb: () => void) => unknown }).startViewTransition?.bind(document);
  if (start) (document as unknown as { startViewTransition: (cb: () => void) => unknown }).startViewTransition = (cb) => (w.__reveals++, start(cb));
  const note = () => {
    const root = document.documentElement;
    if (root.dataset.mode) w.__modes.push(root.dataset.mode);
    if (document.querySelector('.topbar, .gallery-card')) w.__looks.push(`${root.dataset.style}:${root.dataset.mode}:${root.dataset.look ?? ''}`);
  };
  new MutationObserver(note).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-style', 'data-mode', 'data-look'] });
};

for (const [name, theme, scheme, look] of [
  ['a dark board that names no style on a light system', { version: 1, mode: 'dark', accent: '#4f7cff' }, 'light', 'tilee:dark:'],
  ['a board with the first version of Calm, the standard before', { version: 1, mode: 'light', style: 'calm', background: { kind: 'gradient', preset: 'mist' }, accent: '#57534e' }, 'light', 'calm:light:'],
  ['a dark atelier board on a dark system', { version: 1, mode: 'dark', style: 'atelier' }, 'dark', 'atelier:dark:'],
  ['a board that names clean', { version: 1, mode: 'light', style: 'clean' }, 'light', 'clean:light:'],
  ['a light atelier board', { version: 1, mode: 'light', style: 'atelier' }, 'light', 'atelier:light:'],
] as const) {
  test(`a load shows ${name} in its own look at once: no reveal, and no other look while the board is there`, async ({ world }) => {
    const user = await world.user('look', { name: 'Ada Example', files: () => ({ ...boardFiles(1), 'theme.json': JSON.stringify(theme) }) });
    await user.runner.connect();
    const { page } = user;
    await page.emulateMedia({ colorScheme: scheme });
    await page.addInitScript(WATCH_LOOK);
    for (const where of ['/', '/gallery']) {
      await page.goto(where);
      await expect(page.locator(where === '/' ? '.board-title' : '.gallery-card').first()).toBeVisible();
      await page.waitForTimeout(1000);
      const seen = await page.evaluate(() => {
        const w = window as unknown as { __reveals: number; __looks: string[]; __modes: string[] };
        return { __reveals: w.__reveals, __looks: w.__looks, __modes: w.__modes };
      });
      expect(seen.__reveals, `${where}: view transitions`).toBe(0);
      expect(new Set(seen.__looks), `${where}: looks while the board was there`).toEqual(new Set([look]));
      // Before anything was known the page followed the system: a dark system never saw light.
      if (scheme === 'dark') expect(new Set(seen.__modes), `${where}: every mode the page showed`).toEqual(new Set(['dark']));
    }
  });
}

test('the reveal plays for a change the person makes in the Look settings, and for nothing that comes from the hub', async ({ world }) => {
  const { page, runner } = await ready(world, 'reveal');
  await page.evaluate(WATCH_LOOK);
  const reveals = () => page.evaluate(() => (window as unknown as { __reveals: number }).__reveals);
  // From the hub: the builder changes theme.json; the board shows it at once.
  await runner.edit({ ...boardFiles(1), 'theme.json': JSON.stringify({ ...themeBase('day'), mode: 'dark' }) });
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark');
  await page.waitForTimeout(500);
  expect(await reveals()).toBe(0);
  // The person picks a variant: that one plays.
  await openSetting(page, 'Look');
  const dialog = page.locator('dialog.settings-dialog');
  await (await adjustLook(dialog, 'Calm')).getByRole('radio', { name: /^Paper/ }).click();
  await expect(page.locator('html')).toHaveAttribute('data-variant', 'paper');
  await expect.poll(reveals).toBe(1);
});

// --- the tile bar -------------------------------------------------------------------------------

test('the tile bar keeps 44 pixels on a touch screen in atelier, and no button of it reaches over the frame; with a mouse it is lower', async ({ world }) => {
  for (const [viewport, touch, height] of [
    [{ width: 390, height: 844 }, true, 44],
    [{ width: 1280, height: 800 }, false, 32],
  ] as const) {
    const user = await world.user(touch ? 'barphone' : 'bardesk', { name: 'Ada Example', viewport, touch });
    await user.runner.connect();
    const { page } = user;
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-style', 'atelier');
    await expect(frame(page, 'echo').locator('#value')).toBeAttached();
    const tile = page.locator(pinned('echo'));
    if (!touch) await tile.hover();
    const bar = (await tile.locator('.tile-bar').boundingBox())!;
    const frameBox = (await tile.locator('iframe').first().boundingBox())!;
    expect(bar.height, touch ? 'phone' : 'desktop').toBe(height);
    expect(frameBox.y).toBeGreaterThanOrEqual(bar.y + bar.height - 0.5);
    for (const button of await tile.locator('.tile-bar button, .tile-bar a').all()) {
      const b = await button.boundingBox();
      if (!b || b.height === 0) continue;
      expect(b.y + b.height, 'a button of the bar reaches into the frame').toBeLessThanOrEqual(frameBox.y + 0.5);
      expect(b.y).toBeGreaterThanOrEqual(bar.y - 0.5);
    }
  }
});

// --- the shortcut -------------------------------------------------------------------------------

test('on an Apple system Cmd+K opens and closes the chat, never while typing; closing keeps what was not sent', async ({ world }) => {
  const { page } = await ready(world, 'kmac', { apple: true });
  const chatButton = page.getByRole('button', { name: 'Chat', exact: true });
  await expect(chatButton.locator('kbd')).toHaveText('⌘K');
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Meta+k');
  await expect(panel).toBeVisible();
  await panel.getByRole('tab', { name: 'Builder' }).click();
  const input = page.getByRole('textbox', { name: 'Message to the builder' });
  await input.fill('A long message I am still writing');
  // In the input: neither Cmd+K nor Ctrl+K does anything to the chat or the text.
  for (const key of ['Meta+k', 'Control+k']) {
    await input.press(key);
    await page.waitForTimeout(200);
    await expect(panel, key).toBeVisible();
    await expect(input, key).toHaveValue('A long message I am still writing');
  }
  // Outside the input Cmd+K closes the chat; opened again, the text is there.
  await input.evaluate((el) => (el as HTMLElement).blur());
  await page.keyboard.press('Meta+k');
  await expect(panel).toHaveCount(0);
  await page.keyboard.press('Meta+k');
  await expect(panel).toBeVisible();
  await panel.getByRole('tab', { name: 'Builder' }).click();
  await expect(input).toHaveValue('A long message I am still writing');
  // So does closing it with the panel's own close (the dock's button is not there while it is open),
  // and Cmd+K opens it while the button is not shown.
  await expect(chatButton).toHaveCount(0);
  await panel.getByRole('button', { name: 'Close the chat' }).click();
  await expect(panel).toHaveCount(0);
  await chatButton.click();
  await panel.getByRole('tab', { name: 'Builder' }).click();
  await expect(input).toHaveValue('A long message I am still writing');
  // Ctrl+K is not the shortcut, also outside a field.
  await input.evaluate((el) => (el as HTMLElement).blur());
  await page.keyboard.press('Control+k');
  await page.waitForTimeout(200);
  await expect(panel).toBeVisible();
});

test('off Apple systems the chat has no shortcut: Ctrl+K and Cmd+K belong to the browser and the text field, and the button shows none', async ({ world }) => {
  const { page } = await ready(world, 'kpc');
  const chatButton = page.getByRole('button', { name: 'Chat', exact: true });
  await expect(chatButton.locator('kbd')).toHaveCount(0);
  const panel = page.getByRole('complementary', { name: 'Chat' });
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (const key of ['Control+k', 'Meta+k']) {
    await page.keyboard.press(key);
    await page.waitForTimeout(200);
    await expect(panel, key).toHaveCount(0);
  }
  await chatButton.click();
  await panel.getByRole('tab', { name: 'Builder' }).click();
  const input = page.getByRole('textbox', { name: 'Message to the builder' });
  await input.fill('A long message I am still writing');
  for (const key of ['Control+k', 'Meta+k']) {
    await input.press(key);
    await page.waitForTimeout(200);
    await expect(panel, key).toBeVisible();
    await expect(input, key).toHaveValue('A long message I am still writing');
  }
});

// --- the dock -----------------------------------------------------------------------------------

// It fills its tile (t-fill), on a phone too, so that the dock lies over it where the tests say.
const NOTE =
  '<!doctype html><html><head><meta charset="utf-8"></head><body class="t-fill" style="margin:0;padding:8px;height:100vh"><input id="f" aria-label="Note"><p id="v">none</p><script>' +
  'var f = document.getElementById("f"); f.addEventListener("input", function () { document.getElementById("v").textContent = "typed:" + f.value; });' +
  '</script></body></html>\n';

/**
 * Whether whatever of `target` is on the screen is what the page shows there: nothing lies over it.
 * With `faded`, a part of the page that gave way (opacity 0) is no part that lies over it: it shows
 * nothing, though it keeps its area for the pointer.
 */
async function uncovered(page: Page, target: Locator, faded = false): Promise<string[]> {
  return target.evaluate((el, faded) => {
    const gaveWay = (node: Element | null) => {
      for (let at = node; at; at = at.parentElement) if (getComputedStyle(at).opacity === '0') return true;
      return false;
    };
    const r = el.getBoundingClientRect();
    const found: string[] = [];
    const xs = [r.left + 3, r.left + r.width / 2, r.right - 3];
    const ys = [r.top + 3, r.top + r.height / 2, r.bottom - 3];
    for (const x of xs) {
      for (const y of ys) {
        if (x < 0 || y < 0 || x >= window.innerWidth || y >= window.innerHeight) continue;
        const top = document.elementFromPoint(x, y);
        if (faded && gaveWay(top)) continue;
        if (!top || !(top === el || el.contains(top) || top.contains(el))) {
          const what = top instanceof HTMLElement ? `${top.tagName.toLowerCase()}.${[...top.classList].join('.')}` : String(top);
          found.push(`(${Math.round(x)}, ${Math.round(y)}) is ${what}`);
        }
      }
    }
    return found;
  }, faded);
}

/** Alice, with a note on her board that she shares to be viewed (`PUT /api/shares/note`); the note's reference, `@<handle>/note`. */
async function aliceSharesNote(world: World, prefix: string): Promise<string> {
  const alice = await world.user(prefix, {
    name: 'Alice',
    files: () => {
      const base = boardFiles(1);
      const board = JSON.parse(base['board.json']!) as { pinned: object[] };
      board.pinned = [{ widget: 'note', x: 0, y: 0, w: 4, h: 2 }];
      return { ...base, 'board.json': JSON.stringify(board), 'widgets/note/index.html': NOTE, 'widgets/note/widget.json': JSON.stringify({ version: 1, title: 'Note', description: 'Note for the test', size: { w: 4, h: 2 }, dataVersion: 1 }) };
    },
  });
  await alice.runner.connect();
  await alice.page.goto('/');
  const shared = await alice.page.request.fetch('/api/shares/note', {
    method: 'PUT',
    headers: { origin: new URL(alice.page.url()).origin, 'content-type': 'application/json' },
    data: JSON.stringify({ lists: [], instance: 'view' }),
  });
  expect(shared.status()).toBe(200);
  return `@${alice.handle}/note`;
}

test('the dock never lies over "Press to use" on another account\'s tile, wherever the tile is on the screen', async ({ world }) => {
  const ref = await aliceSharesNote(world, 'dock-alice-');
  // On Bob's board, in the middle of the grid, where the dock is.
  const bob = await world.user('dock-bob-', {
    name: 'Bob',
    files: () => {
      const base = boardFiles(1);
      const board = JSON.parse(base['board.json']!) as { pinned: object[] };
      board.pinned = [{ widget: ref, x: 4, y: 0, w: 4, h: 3 }];
      return { ...base, 'board.json': JSON.stringify(board) };
    },
  });
  await bob.runner.connect();
  const page = bob.page;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  const tile = page.locator(pinned(ref));
  await expect(tile.locator('iframe')).toHaveCount(1);
  const cover = tile.getByRole('button', { name: /^Press to use: / });
  const label = cover.locator('span');
  const dock = page.getByRole('navigation', { name: 'Board controls' });
  const box = (await tile.boundingBox())!;
  const dockHeight = (await dock.boundingBox())!.height;

  // The screen ends so that the dock is at the tile's lower edge, at its middle, and then higher and
  // higher up the tile, until the tile's top is right above the dock.
  for (const below of [10, 40, 80, 160, box.height - 60, box.height - 10]) {
    const height = Math.round(box.y + box.height - below + 16 + dockHeight);
    await page.setViewportSize({ width: 1280, height });
    await page.mouse.move(5, 5);
    await expect.poll(() => label.evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
    // The pointer onto the tile where it shows, beside the dock.
    await page.mouse.move(box.x + 12, box.y + 12, { steps: 3 });
    await expect.poll(() => label.evaluate((el) => getComputedStyle(el).opacity), `${below} px of the tile under the dock's top`).toBe('1');
    const shown = (await label.boundingBox())!;
    const docked = (await dock.boundingBox())!;
    const givesWay = (await dock.getAttribute('data-give-way')) !== null;
    if (!givesWay) {
      const apart = shown.y + shown.height <= docked.y || shown.y >= docked.y + docked.height || shown.x + shown.width <= docked.x || shown.x >= docked.x + docked.width;
      expect(apart, `${below}: the label and the dock overlap`).toBe(true);
    }
    expect(await uncovered(page, label, true), `${below} px of the tile under the dock's top`).toEqual([]);
    // Giving way, the dock still takes the pointer in its area.
    expect(await dock.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('auto');
    // It stays inside its tile.
    expect(shown.y).toBeGreaterThanOrEqual(box.y);
  }
  // The pointer goes: the dock is there again, and takes the pointer.
  await page.mouse.move(5, 5);
  await expect(dock).not.toHaveAttribute('data-give-way', '');
  expect(await dock.evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('auto');
  // And the label is back at the tile's lower edge.
  expect(await cover.evaluate((el) => (el as HTMLElement).style.getPropertyValue('--cover-lift'))).toBe('');
});

/**
 * Where Chat lies with the dock at rest, rounded to the pixel: once the page's fonts are in and two
 * looks one after the other agree. A label drawn in the fallback font, which another system draws
 * wider, or a move still running puts it a pixel or two from where it rests.
 */
async function dockAtRest(page: Page, chat: Locator): Promise<number> {
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  let last = Number.NaN;
  await expect
    .poll(async () => {
      const x = Math.round((await chat.boundingBox())!.x);
      const steady = x === last;
      last = x;
      return steady;
    }, 'the dock at rest')
    .toBe(true);
  return last;
}

test('a press aimed at the dock is the dock\'s, never a tile\'s, also while the dock gives way for "Press to use"', async ({ world }) => {
  const ref = await aliceSharesNote(world, 'press-alice-');
  // One row high, in the middle of the grid: at the bottom of the screen it has no room for the label above the dock.
  const bob = await world.user('press-bob-', {
    name: 'Bob',
    files: () => {
      const base = boardFiles(1);
      const board = JSON.parse(base['board.json']!) as { pinned: object[] };
      board.pinned = [{ widget: ref, x: 4, y: 0, w: 4, h: 1 }];
      return { ...base, 'board.json': JSON.stringify(board) };
    },
  });
  await bob.runner.connect();
  const page = bob.page;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  const tile = page.locator(pinned(ref));
  await expect(tile.locator('iframe')).toHaveCount(1);
  const dock = page.getByRole('navigation', { name: 'Board controls' });
  const chat = page.getByRole('button', { name: 'Chat', exact: true });
  const cover = tile.getByRole('button', { name: /^Press to use: / });
  const panel = page.getByRole('complementary', { name: 'Chat' });
  const box = (await tile.boundingBox())!;
  const dockHeight = (await dock.boundingBox())!.height;
  const atRest = await dockAtRest(page, chat);
  let pressed = 0;
  for (let below = Math.round(box.height + 20); below > 0; below -= 6) {
    await page.setViewportSize({ width: 1280, height: Math.round(box.y + box.height - below + 16 + dockHeight) });
    await page.mouse.move(5, 5);
    await expect(dock).not.toHaveAttribute('data-give-way', '');
    const target = (await chat.boundingBox())!;
    // The pointer comes onto the tile beside the dock, then goes to where Chat is, and presses.
    await page.mouse.move(box.x + 12, box.y + 6, { steps: 2 });
    await page.waitForTimeout(80);
    if ((await dock.getAttribute('data-give-way')) !== null) pressed++;
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 4 });
    // On the dock's area the dock is there again, and what the pointer is on is the dock.
    await expect(dock).not.toHaveAttribute('data-give-way', '');
    await page.mouse.down();
    await page.mouse.up();
    await expect(panel, `${below} px of the tile under the dock's top`).toBeVisible();
    expect(await cover.getAttribute('aria-pressed'), `${below}`).toBe('false');
    await page.getByRole('button', { name: 'Close the chat' }).click();
    await expect(panel).toHaveCount(0);
    // The dock, which made room for the chat, slides back to the middle.
    await expect.poll(async () => Math.round((await chat.boundingBox())!.x)).toBe(atRest);
  }
  // The dock gave way at some of these heights: the case the probe found.
  expect(pressed).toBeGreaterThan(0);
});

// --- the dock at rest, beside the open chat and while arranging -----------------------------------

for (const size of [
  { width: 1440, touch: false },
  { width: 390, touch: true },
] as const) {
  test(`at ${size.width}: the dock is not there while the chat is open or the board is arranged, gives way to the tile the person is in, and stays over an opened tile`, async ({ world }) => {
    const { page, runner } = await world.user(`dockrest${size.width}`, {
      name: 'Ada Example',
      viewport: { width: size.width, height: 900 },
      touch: size.touch,
      files: () => {
        const base = boardFiles(1);
        const board = JSON.parse(base['board.json']!) as { pinned: object[] };
        board.pinned = [{ widget: 'note', x: 4, y: 0, w: 4, h: 3 }];
        return { ...base, 'board.json': JSON.stringify(board), 'widgets/note/index.html': NOTE, 'widgets/note/widget.json': JSON.stringify({ version: 1, title: 'Note', description: 'Note for the test', size: { w: 4, h: 3 } }) };
      },
    });
    await runner.connect();
    await runner.reportAgents({ claude: agent });
    await page.goto('/');
    const tile = page.locator(pinned('note'));
    await expect(frame(page, 'note').locator('#f')).toBeVisible();
    const wrap = page.locator('.board-dock-wrap');
    const dock = page.getByRole('navigation', { name: 'Board controls' });
    const chat = dock.getByRole('button', { name: 'Chat', exact: true });
    const press = (target: Locator) => (size.touch ? target.tap() : target.click());
    // The screen ends so that the dock lies over the tile's lower part.
    const box = (await tile.boundingBox())!;
    const dockHeight = (await dock.boundingBox())!.height;
    await page.setViewportSize({ width: size.width, height: Math.round(box.y + box.height - 40 + 16 + dockHeight) });
    await expect(wrap).not.toHaveAttribute('data-give-way');

    if (!size.touch) {
      // The pointer in the tile, away from the dock: the dock gives way; on the dock it is there again.
      await page.mouse.move(box.x + 20, box.y + 60, { steps: 3 });
      await expect(wrap).toHaveAttribute('data-give-way', '');
      await expect.poll(() => dock.evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
      const at = (await chat.boundingBox())!;
      await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2, { steps: 3 });
      await expect(wrap).not.toHaveAttribute('data-give-way');
      await page.mouse.move(box.x + 20, box.y + 60, { steps: 3 });
      await expect(wrap).toHaveAttribute('data-give-way', '');
      await page.mouse.move(5, 5);
      await expect(wrap).not.toHaveAttribute('data-give-way');
    }
    // The focus in the tile (typing into it): the dock gives way, and comes back when the focus leaves.
    await press(frame(page, 'note').locator('#f'));
    await page.keyboard.type('milk');
    await expect(frame(page, 'note').locator('#v')).toHaveText('typed:milk');
    if (!size.touch) await page.mouse.move(5, 5);
    await expect(wrap).toHaveAttribute('data-give-way', '');
    await page.locator('.board-title').focus();
    await expect(wrap).not.toHaveAttribute('data-give-way');

    // The chat open: no dock, on a phone nothing of it under the chat either.
    await press(chat);
    const panel = page.getByRole('complementary', { name: 'Chat' });
    await expect(panel).toBeVisible();
    await expect(page.locator('.board-dock')).toHaveCount(0);
    await press(page.getByRole('button', { name: size.touch ? 'Back to the board' : 'Close the chat' }));
    await expect(panel).toHaveCount(0);
    await expect(chat).toBeVisible();

    // Arranging: neither the dock nor "Back to the top".
    await page.locator('.account > button').click();
    await page.getByRole('menuitem', { name: 'Arrange' }).click();
    await expect(page.getByRole('button', { name: 'Done' })).toBeVisible();
    await expect(page.locator('.board-dock')).toBeHidden();
    expect(await page.locator('.to-top').evaluate((el) => getComputedStyle(el).display)).toBe('none');
    await press(page.getByRole('button', { name: 'Done' }));
    await expect(chat).toBeVisible();

    // An opened tile: the dock stays over it whatever the person does in it, and opens the chat there.
    await page.setViewportSize({ width: size.width, height: 900 });
    await press(tile.getByRole('button', { name: 'Open Note', exact: true }));
    const sheet = page.getByRole('dialog');
    const sheetDock = sheet.locator('.board-dock-wrap');
    await expect(sheetDock).toBeVisible();
    await press(sheet.frameLocator('iframe').locator('#f'));
    if (!size.touch) {
      const opened = (await sheet.locator('iframe').boundingBox())!;
      await page.mouse.move(opened.x + opened.width / 2, opened.y + opened.height - 20, { steps: 3 });
    }
    await page.waitForTimeout(150);
    await expect(sheetDock).not.toHaveAttribute('data-give-way');
    await press(sheet.getByRole('button', { name: 'Chat', exact: true }));
    await expect(panel).toBeVisible();
    await expect(page.locator('.board-dock')).toHaveCount(0);
  });
}

// --- the dock and an open folder ----------------------------------------------------

/** Alice shares her note; Bob has it in a folder of his own board, "Plan", opened at its address. */
async function inFolder(world: World) {
  const ref = await aliceSharesNote(world, 'folder-alice-');
  const bob = await world.user('folder-bob-', {
    name: 'Bob',
    files: () => {
      const base = boardFiles(1);
      const board = JSON.parse(base['board.json']!) as { pinned: object[] };
      board.pinned = [{ folder: 'plan', groupTitle: 'Plan', x: 4, y: 0, w: 4, h: 3, subTiles: [{ widget: ref, x: 0, y: 0, w: 4, h: 3 }] }];
      return { ...base, 'board.json': JSON.stringify(board) };
    },
  });
  await bob.runner.connect();
  const page = bob.page;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  await page.locator('.cell[data-folder="plan"]').getByRole('button', { name: 'Open Plan', exact: true }).click();
  await expect(page.locator('.board-title')).toHaveText('Plan');
  return { page, ref };
}

/**
 * The screen's lower edge moved over the tile in steps: "Press to use" shows with nothing visible over
 * it, and a press where Chat is opens the chat and never puts the tile to use.
 */
async function dockAgainst(page: Page, tile: Locator) {
  const dock = page.getByRole('navigation', { name: 'Board controls' });
  const chat = page.getByRole('button', { name: 'Chat', exact: true });
  const cover = tile.getByRole('button', { name: /^Press to use: / });
  const label = cover.locator('span');
  const panel = page.getByRole('complementary', { name: 'Chat' });
  const box = (await tile.boundingBox())!;
  const dockHeight = (await dock.boundingBox())!.height;
  const atRest = await dockAtRest(page, chat);
  for (const below of [10, 50, Math.round(box.height / 2), box.height - 20]) {
    await page.setViewportSize({ width: 1280, height: Math.round(box.y + box.height - below + 16 + dockHeight) });
    await page.mouse.move(5, 5);
    await page.mouse.move(box.x + 12, box.y + 12, { steps: 3 });
    await expect.poll(() => label.evaluate((el) => getComputedStyle(el).opacity), `${below} px under the dock's top`).toBe('1');
    expect(await uncovered(page, label, true), `${below} px under the dock's top`).toEqual([]);
    const target = (await chat.boundingBox())!;
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 4 });
    await page.mouse.down();
    await page.mouse.up();
    await expect(panel, `${below}`).toBeVisible();
    expect(await cover.getAttribute('aria-pressed'), `${below}`).toBe('false');
    await page.getByRole('button', { name: 'Close the chat' }).click();
    await expect(panel).toHaveCount(0);
    await expect.poll(async () => Math.round((await chat.boundingBox())!.x)).toBe(atRest);
  }
}

test('in an open folder, the dock lies neither over its head nor over "Press to use" of another account\'s tile in it, and a press at it stays its own', async ({ world }) => {
  const { page } = await inFolder(world);
  // The folder's head: nothing of the dock over the way back or the name, on a wide and on a low screen.
  for (const height of [900, 420]) {
    await page.setViewportSize({ width: 1280, height });
    expect(await uncovered(page, page.locator('.folder-back'))).toEqual([]);
    expect(await uncovered(page, page.locator('.board-title'))).toEqual([]);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  const tile = page.locator('.zone-pinned .tile').first();
  await expect(tile.getByRole('button', { name: /^Press to use: / })).toBeVisible();
  await dockAgainst(page, tile);
});

test('the dock never lies over the account menu\'s entries, also on a short screen', async ({ world }) => {
  for (const [viewport, touch] of [
    [{ width: 1280, height: 420 }, false],
    [{ width: 844, height: 390 }, true],
    [{ width: 390, height: 844 }, true],
    [{ width: 390, height: 600 }, true],
  ] as const) {
    const { page, runner } = await world.user(touch ? 'menuphone' : 'menudesk', { name: 'Ada Example', viewport, touch });
    await runner.connect();
    await runner.reportAgents({ claude: agent });
    await page.goto('/');
    await expect(page.getByRole('navigation', { name: 'Board controls' })).toBeVisible();
    await page.getByRole('button', { name: 'Account: Ada Example' }).click();
    const menu = page.getByRole('menu', { name: 'Account' });
    await expect(menu).toBeVisible();
    // Every entry of the menu is uncovered.
    const items = await menu.getByRole('menuitem').all();
    expect(items.length).toBeGreaterThan(2);
    for (const item of items) {
      await item.scrollIntoViewIfNeeded();
      expect(await uncovered(page, item), `${viewport.width}x${viewport.height}: ${await item.textContent()}`).toEqual([]);
    }
  }
});
