// Arranging on a phone held upright (390 pixels wide, a touch screen): Arrange is in the account menu
// and a tile's menu; each entry of the column is dragged to its place, or moves up and down with its
// arrows. A tile goes off the board in its own menu, and "Taken off the board" under + puts it back at
// the end of the column. The order is the phone's own, kept as `phone` on each entry of board.json: it survives a reload, and the wide board's places stay
// as they were. A folder's tiles have a column of their own. Nothing scrolls sideways, in German too.
// While arranging every entry is its bar (its title and the buttons, nothing peeks out between them), so
// fourteen entries fit on about two screens; no frame loads again, and after Done every tile is as it was.

import path from 'node:path';
import type { Page } from '@playwright/test';
import type { FakeRunner, PinnedEntry } from '../support/fake-runner.ts';
import { boardFiles, expect, test, type World } from '../support/server.ts';
import { chooseInMenu, readHint, takeOff, takenOff, tileMenuEntry } from '../support/menu.ts';
import { G } from '../support/german.ts';
import { sideways } from '../support/page.ts';

const PHONE = { width: 390, height: 844 };
const SHOTS = process.env.SHOTS_DIR;

/** The column as it stands on the screen, from the top: each entry's widget, or `folder:<key>`. */
async function column(page: Page): Promise<string[]> {
  return page.locator('.zone-pinned .grid > .cell').evaluateAll((cells) =>
    cells
      .map((cell) => {
        const el = cell as HTMLElement;
        const name = el.dataset.folder ? `folder:${el.dataset.folder}` : (el.querySelector(':scope > article[data-widget]')?.getAttribute('data-widget') ?? '');
        return { name, top: el.getBoundingClientRect().top };
      })
      .sort((a, b) => a.top - b.top)
      .map((c) => c.name),
  );
}

/** Where a pinned tile is on the wide grid, from its cell. */
async function placeOf(page: Page, widget: string) {
  return page.locator(`.cell:has(> article[data-widget="${widget}"])`).evaluate((cell) => {
    const value = (name: string) => Number((cell as HTMLElement).style.getPropertyValue(name));
    return { x: value('--x') - 1, y: value('--y') - 1, w: value('--w'), h: value('--h') };
  });
}

function pinnedOf(runner: FakeRunner): PinnedEntry[] {
  return (JSON.parse(runner.draft['board.json'] ?? '{}') as { pinned: PinnedEntry[] }).pinned;
}

async function onPhone(world: World, prefix: string, files?: () => Record<string, string>) {
  const user = await world.user(prefix, { viewport: PHONE, touch: true, ...(files ? { files } : {}) });
  await user.runner.connect();
  await user.page.goto('/');
  await expect(user.page.locator('.tile[data-widget="echo"], .cell[data-folder]').first()).toBeVisible();
  return user;
}

const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });

test('on a phone: Arrange moves tiles up and down in the column; one taken off in its menu comes back at the end; the order survives a reload and the wide board stays as it was', async ({ world }) => {
  const { page, runner } = await onPhone(world, 'pharr');
  expect(await column(page)).toEqual(['echo', 'version', 'weather', 'linker']);

  // In a tile's menu, and in the account menu, with what it does on a phone.
  const entry = await tileMenuEntry(page.locator('.tile[data-widget="weather"]'), 'Arrange');
  await expect(entry).toBeEnabled();
  await expect(entry).toHaveAttribute('title', 'Move tiles up and down');
  await page.keyboard.press('Escape');
  await chooseInMenu(page, 'Arrange');
  const bar = page.getByRole('region', { name: 'Arranging the board' });
  expect(await readHint(bar, 'Arranging the board')).toContain('Hold a tile and drag it, or move it up and down with its arrows.');
  // No day's order stood: nothing about it.
  await expect(bar).not.toContainText('today’s order');
  // Nothing of the wide grid: no layer to drag, no corner to resize.
  await expect(page.locator('.arrange-layer, .arrange-resize')).toHaveCount(0);
  // And only the order: nothing goes off the board here.
  await expect(page.locator('.arrange-remove, .arrange-tray')).toHaveCount(0);

  // The first has no way up, the last none down; each button takes a finger.
  await expect(button(page, 'Move Echo up')).toHaveCount(0);
  await expect(button(page, 'Move Linker down')).toHaveCount(0);
  for (const name of ['Move Echo down', 'Move Version up', 'Move Weather down']) {
    const box = (await button(page, name).boundingBox())!;
    expect(box.width).toBeGreaterThanOrEqual(44);
    expect(box.height).toBeGreaterThanOrEqual(44);
  }

  // Version up: first now, and the focus goes to its way down.
  await button(page, 'Move Version up').click();
  expect(await column(page)).toEqual(['version', 'echo', 'weather', 'linker']);
  await expect(button(page, 'Move Version down')).toBeFocused();
  await expect(bar.locator('p[aria-live]')).toHaveText('Version: place 1 of 4.');
  await button(page, 'Move Echo down').click();
  expect(await column(page)).toEqual(['version', 'weather', 'echo', 'linker']);
  await expect(button(page, 'Move Echo down')).toBeFocused();

  // Only the order of the column is sent: every place on the grid stays.
  await expect
    .poll(() => pinnedOf(runner))
    .toEqual([
      { widget: 'echo', x: 0, y: 0, w: 4, h: 2, phone: 2 },
      { widget: 'version', x: 4, y: 0, w: 4, h: 2, phone: 0 },
      { widget: 'weather', x: 8, y: 0, w: 4, h: 2, phone: 1 },
      { widget: 'linker', x: 0, y: 2, w: 6, h: 2, phone: 3 },
    ]);
  await expect.poll(() => runner.head?.message).toBe('Rearrange the board');

  await button(page, 'Done').click();
  await expect(page.getByRole('region', { name: 'Arranging the board' })).toHaveCount(0);
  await expect(page.locator('.arrange-phone')).toHaveCount(0);

  // Off the board, and back from the list under +: at the end of the column, and where the wide form puts it.
  await takeOff(page.locator('.tile[data-widget="weather"]'));
  expect(await column(page)).toEqual(['version', 'echo', 'linker']);
  await (await takenOff(page)).getByRole('button', { name: 'Put back: Weather' }).click();
  // (Without a place of its own in the phone's order: after those that have one.)
  await expect.poll(() => column(page)).toEqual(['version', 'echo', 'linker', 'weather']);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await expect
    .poll(() => pinnedOf(runner).find((e) => e.widget === 'weather'))
    .toEqual({ widget: 'weather', x: 8, y: 0, w: 4, h: 2 });
  await page.reload();
  await expect(page.locator('.tile[data-widget="echo"]')).toBeVisible();
  expect(await column(page)).toEqual(['version', 'echo', 'linker', 'weather']);
  expect(await sideways(page)).toBeLessThanOrEqual(0);

  // On a wide screen the board is as it was arranged there.
  await page.setViewportSize({ width: 1280, height: 900 });
  expect(await placeOf(page, 'echo')).toEqual({ x: 0, y: 0, w: 4, h: 2 });
  expect(await placeOf(page, 'version')).toEqual({ x: 4, y: 0, w: 4, h: 2 });
  expect(await placeOf(page, 'weather')).toEqual({ x: 8, y: 0, w: 4, h: 2 });
  expect(await placeOf(page, 'linker')).toEqual({ x: 0, y: 2, w: 6, h: 2 });
});

/** Echo and Version in the folder "Plan"; Weather and Linker on the board beside it. */
function folderFiles(): Record<string, string> {
  const files = boardFiles(1);
  const board = JSON.parse(files['board.json']!) as { pinned: PinnedEntry[] };
  board.pinned = [
    { folder: 'plan', groupTitle: 'Plan', x: 0, y: 0, w: 4, h: 3, subTiles: [{ widget: 'echo', x: 0, y: 0, w: 4, h: 2 }, { widget: 'version', x: 4, y: 0, w: 4, h: 2 }] },
    { widget: 'weather', x: 4, y: 0, w: 4, h: 2 },
    { widget: 'linker', x: 0, y: 3, w: 6, h: 2 },
  ];
  return { ...files, 'board.json': JSON.stringify(board) };
}

test('on a phone: a folder is one entry of the column to move, and in the open folder its tiles move; one taken off comes back at its end', async ({ world }) => {
  const { page, runner } = await onPhone(world, 'phfold', folderFiles);
  expect(await column(page)).toEqual(['folder:plan', 'weather', 'linker']);
  await chooseInMenu(page, 'Arrange');
  await expect(page.getByRole('group', { name: 'Folder Plan' })).toBeVisible();
  await button(page, 'Move Plan down').click();
  expect(await column(page)).toEqual(['weather', 'folder:plan', 'linker']);
  await expect
    .poll(() => pinnedOf(runner).map((e) => [e.folder ?? e.widget, e.phone]))
    .toEqual([
      ['plan', 1],
      ['weather', 0],
      ['linker', 2],
    ]);
  await button(page, 'Done').click();

  // In the open folder, its own column.
  await page.locator('.cell[data-folder="plan"]').getByRole('button', { name: 'Open Plan', exact: true }).click();
  await expect(page).toHaveURL(/\/folder\/plan$/);
  expect(await column(page)).toEqual(['echo', 'version']);
  await chooseInMenu(page, 'Arrange');
  await expect(page.locator('.arrange-bar')).toContainText('Arranging the folder “Plan”');
  await button(page, 'Move Version up').click();
  expect(await column(page)).toEqual(['version', 'echo']);
  await expect
    .poll(() => pinnedOf(runner).find((e) => e.folder === 'plan'))
    .toEqual({
      folder: 'plan',
      groupTitle: 'Plan',
      x: 0,
      y: 0,
      w: 4,
      h: 3,
      phone: 1,
      subTiles: [
        { widget: 'echo', x: 0, y: 0, w: 4, h: 2, phone: 1 },
        { widget: 'version', x: 4, y: 0, w: 4, h: 2, phone: 0 },
      ],
    });

  await button(page, 'Done').click();

  // Off the board, then back into the folder from the list under +: at the end of its column.
  await takeOff(page.locator('.tile[data-widget="version"]'));
  expect(await column(page)).toEqual(['echo']);
  await (await takenOff(page)).getByRole('button', { name: 'Put into this folder: Version' }).click();
  await expect.poll(() => column(page)).toEqual(['echo', 'version']);
  await expect.poll(() => pinnedOf(runner).find((e) => e.folder === 'plan')?.subTiles?.map((s) => [s.widget, s.phone])).toEqual([
    ['echo', 1],
    ['version', undefined],
  ]);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await expect(page).toHaveURL(/\/folder\/plan$/);
  await page.reload();
  await expect(page.locator('.tile[data-widget="echo"]')).toBeVisible();
  expect(await column(page)).toEqual(['echo', 'version']);
});

test('on a phone in German: the words of arranging, and nothing scrolls sideways', async ({ world }) => {
  const { page, runner } = await onPhone(world, 'phde');
  const origin = new URL(page.url()).origin;
  // The first page saves the browser's language for the account; German after that.
  await expect.poll(async () => ((await (await page.request.get(`${origin}/api/me`)).json()) as { language: string | null }).language).not.toBeNull();
  expect((await page.request.fetch(`${origin}/api/me`, { method: 'PUT', headers: { origin }, data: { language: 'de' } })).status()).toBe(200);
  await page.goto('/');
  await chooseInMenu(page, 'Anordnen');
  const bar = page.getByRole('region', { name: 'Board anordnen' });
  expect(await readHint(bar, 'Board anordnen', G)).toContain('Halte eine Kachel und zieh sie, oder schieb sie mit ihren Pfeilen nach oben und unten.');
  await expect(bar.getByRole('button', { name: 'Lücken schließen' })).toHaveCount(0);
  await expect(button(page, 'Version nach oben schieben')).toHaveAttribute('title', 'Nach oben');
  await button(page, 'Echo nach unten schieben').click();
  expect(await column(page)).toEqual(['version', 'echo', 'weather', 'linker']);
  await expect(bar.locator('p[aria-live]')).toHaveText('Echo: Platz 2 von 4.');
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await expect.poll(() => pinnedOf(runner).find((e) => e.widget === 'echo')?.phone).toBe(1);
  await button(page, 'Fertig').click();
});

const STYLE = '<style>html,body{margin:0}body{padding:10px 14px;font:14px/1.4 var(--board-font);color:var(--board-fg)}</style>';
const TEXT_HTML = (text: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body><p>${text}</p></body></html>`;
const EMPTY_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body><p>Nothing yet</p><script>board.onData(function () { document.body.classList.add('is-empty'); });</script></body></html>`;
const NAMES = ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india', 'juliet', 'kilo', 'lima'];
const title = (name: string) => name[0]!.toUpperCase() + name.slice(1);

/** Thirteen entries: twelve tiles of two and three rows (Delta collapsed by the person, Golf empty) and the folder Home of two more. */
function longFiles(): Record<string, string> {
  const pinned: PinnedEntry[] = NAMES.map((widget, i) => ({ widget, x: (i % 3) * 4, y: Math.floor(i / 3) * 3, w: 4, h: i % 2 ? 2 : 3, ...(widget === 'delta' ? { collapsed: true } : {}) }));
  pinned.push({ folder: 'home', groupTitle: 'Home', x: 0, y: 12, w: 4, h: 3, subTiles: [{ widget: 'mike', x: 0, y: 0, w: 4, h: 2 }, { widget: 'november', x: 4, y: 0, w: 4, h: 2 }] });
  const files: Record<string, string> = { 'board.json': JSON.stringify({ version: 1, title: 'Long', pinned }), 'theme.json': JSON.stringify({ version: 1, mode: 'light' }) };
  for (const name of [...NAMES, 'mike', 'november']) {
    files[`widgets/${name}/index.html`] = name === 'golf' ? EMPTY_HTML : TEXT_HTML(`${title(name)} says something.`);
    files[`widgets/${name}/widget.json`] = JSON.stringify({ version: 1, title: title(name), size: { w: 4, h: 2 } });
  }
  return files;
}

test('on a phone: while arranging every entry is its bar with only its title, the column of thirteen fits on two screens, the moved one stays in view, no frame loads again; after Done every tile is as it was', async ({ world }) => {
  const user = await world.user('phbars', { viewport: PHONE, touch: true, files: longFiles });
  await user.runner.connect();
  const { page } = user;
  await page.goto('/');
  await expect(page.locator('.tile[data-widget="alpha"]')).toBeVisible();
  await expect(page.locator('.tile[data-widget="golf"]')).toHaveAttribute('data-collapsed', '');
  await expect(page.locator('.tile[data-widget="delta"]')).toHaveAttribute('data-collapsed', '');
  const cells = page.locator('.zone-pinned .grid > .cell');
  await expect(cells).toHaveCount(13);
  const heights = () => cells.evaluateAll((all) => all.map((cell) => Math.round(cell.getBoundingClientRect().height)));
  const before = await heights();
  // A mark in every frame and on every cell, which a frame that loads again, or a cell made anew, loses.
  const frames = await page.locator('.zone-pinned iframe').elementHandles();
  expect(frames.length).toBeGreaterThanOrEqual(12);
  for (const frame of frames) await (await frame.contentFrame())!.evaluate(() => ((window as unknown as { kept: boolean }).kept = true));
  await cells.evaluateAll((all) => all.forEach((cell) => ((cell as HTMLElement).dataset.kept = '')));
  const kept = async () => [
    ...(await Promise.all(frames.map(async (frame) => (await frame.contentFrame())!.evaluate(() => (window as unknown as { kept?: boolean }).kept === true)))),
    ...(await cells.evaluateAll((all) => all.map((cell) => (cell as HTMLElement).dataset.kept !== undefined))),
  ];
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'arrange-bars-before-390.png'), fullPage: true, animations: 'disabled' });

  await chooseInMenu(page, 'Arrange');
  const bar = page.getByRole('region', { name: 'Arranging the board' });
  await expect(bar).toBeVisible();
  // Every entry is its bar, as high as its buttons; nothing of a page, a cover's lines, a mark or an arrow shows.
  await expect.poll(async () => Math.max(...(await heights()))).toBeLessThanOrEqual(56);
  for (const hidden of await page.locator('.zone-pinned :is(.tile-body, .folder-lines, .tile-collapse, .tile-actions)').all()) await expect(hidden).toBeHidden();
  await expect(page.locator('.cell[data-folder="home"] .tile-title')).toBeVisible();
  // The title ends before the buttons: none lies under them.
  for (const name of ['Alpha', 'Lima']) {
    const group = page.getByRole('group', { name, exact: true });
    const buttons = (await group.getByRole('button').first().boundingBox())!;
    const words = (await page.locator(`.tile[data-widget="${name.toLowerCase()}"] .tile-title`).boundingBox())!;
    expect(words.x + words.width).toBeLessThanOrEqual(buttons.x);
  }
  // Thirteen entries, a bar and a gap each, end within two screens of the page's top, the arrange bar above them included.
  const grid = (await page.locator('.zone-pinned .grid').boundingBox())!;
  expect(grid.height).toBeLessThan(13 * 72);
  expect(grid.y + grid.height + (await page.evaluate(() => window.scrollY))).toBeLessThan(2 * PHONE.height);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'arrange-bars-after-390.png'), fullPage: true, animations: 'disabled' });

  // Done stays in view however far down the column the person is, and covers no tile's button they go to.
  await button(page, 'Move Lima up').scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(button(page, 'Done')).toBeInViewport({ ratio: 1 });
  expect((await page.locator('.arrange-head').boundingBox())!.height).toBeLessThanOrEqual(64);

  // The last moved up twice: it stays in view, with the focus on its button.
  await button(page, 'Move Home up').click();
  await button(page, 'Move Home up').click();
  expect(await column(page)).toEqual([...NAMES.slice(0, 10), 'folder:home', 'kilo', 'lima']);
  await expect(button(page, 'Move Home up')).toBeFocused();
  await expect(button(page, 'Move Home up')).toBeInViewport();

  // Done: every tile as it was, Delta and Golf still collapsed, the others open at their heights; no
  // frame loaded again, no cell was made anew.
  await button(page, 'Done').click();
  await expect(bar).toHaveCount(0);
  await expect(page.locator('.tile[data-widget="golf"]')).toHaveAttribute('data-collapsed', '');
  await expect(page.locator('.tile[data-widget="delta"]')).toHaveAttribute('data-collapsed', '');
  await expect(page.locator('.tile[data-widget="alpha"] .tile-body')).toBeVisible();
  await expect(page.locator('.cell[data-folder="home"] .folder-lines')).toBeVisible();
  const height = (name: string) => page.locator(`.cell:has(> article[data-widget="${name}"])`).evaluate((cell) => Math.round(cell.getBoundingClientRect().height));
  // As high as before, to the pixel's rounding: on a phone a tile is as high as what its cover draws, which its page reports again once it shows.
  await expect.poll(async () => Math.abs((await height('alpha')) - before[0]!)).toBeLessThanOrEqual(1);
  await expect.poll(async () => Math.abs((await height('delta')) - before[3]!)).toBeLessThanOrEqual(1);
  expect(await kept()).not.toContain(false);
});

/** A finger on the page, as the browser hears it. */
async function finger(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const send = (type: 'touchStart' | 'touchMove' | 'touchEnd', at?: { x: number; y: number }) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: at ? [at] : [] });
  return {
    down: (x: number, y: number) => send('touchStart', { x, y }),
    move: async (from: { x: number; y: number }, to: { x: number; y: number }) => {
      for (let i = 1; i <= 8; i++) {
        await send('touchMove', { x: from.x + ((to.x - from.x) * i) / 8, y: from.y + ((to.y - from.y) * i) / 8 });
        await page.waitForTimeout(16);
      }
    },
    up: () => send('touchEnd'),
  };
}

/** Waits until the page no longer glides on from a swipe: a finger that comes down meanwhile stops it, and drags nothing. */
const stands = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((done) => {
        let y = window.scrollY;
        let since = performance.now();
        const look = (now: number) => {
          if (window.scrollY !== y) [y, since] = [window.scrollY, now];
          if (now - since > 150) done();
          else requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      }),
  );

const row = (page: Page, name: string) => page.getByRole('group', { name, exact: true });
const middleOf = async (page: Page, name: string) => {
  const { x, y, height } = (await row(page, name).boundingBox())!;
  return { x: x + 110, y: y + height / 2 };
};

test('on a phone: a row that is held, or taken by its grip, is dragged to its place; a swipe scrolls, and Escape puts it back', async ({ world }) => {
  const user = await world.user('phdrag', { viewport: PHONE, touch: true, files: longFiles });
  await user.runner.connect();
  const { page, runner } = user;
  await page.goto('/');
  await chooseInMenu(page, 'Arrange');
  const before = await column(page);
  expect(before.slice(0, 5)).toEqual(['alpha', 'bravo', 'charlie', 'delta', 'echo']);
  const touch = await finger(page);

  // Held a moment, then dragged under Delta: while it is held the others stand as they will.
  const bravo = await middleOf(page, 'Bravo');
  const delta = await middleOf(page, 'Delta');
  await touch.down(bravo.x, bravo.y);
  await page.waitForTimeout(450);
  await touch.move(bravo, { x: bravo.x, y: delta.y + 6 });
  await expect.poll(() => column(page)).toEqual(['alpha', 'charlie', 'delta', 'bravo', ...before.slice(4)]);
  expect(pinnedOf(runner).some((entry) => entry.phone !== undefined)).toBe(false);
  await touch.up();
  await expect(page.getByRole('region', { name: 'Arranging the board' }).locator('p[aria-live]')).toHaveText('Bravo: place 4 of 13.');
  await expect.poll(() => pinnedOf(runner).find((entry) => entry.widget === 'bravo')?.phone).toBe(3);

  // By its grip at once, and Undo takes it back as one step.
  const grip = (await row(page, 'Echo').locator('.arrange-grip').boundingBox())!;
  const at = { x: grip.x + grip.width / 2, y: grip.y + grip.height / 2 };
  const alpha = await middleOf(page, 'Alpha');
  await touch.down(at.x, at.y);
  await touch.move(at, { x: at.x, y: alpha.y - 6 });
  await touch.up();
  await expect.poll(async () => (await column(page)).slice(0, 2)).toEqual(['echo', 'alpha']);
  await button(page, 'Undo').tap();
  await expect.poll(async () => (await column(page)).slice(0, 5)).toEqual(['alpha', 'charlie', 'delta', 'bravo', 'echo']);

  // A swipe over the rows scrolls the page and moves none.
  const order = await column(page);
  const from = await middleOf(page, 'Golf');
  await touch.down(from.x, from.y);
  await touch.move(from, { x: from.x, y: from.y - 160 });
  await touch.up();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(40);
  await stands(page);
  expect(await column(page)).toEqual(order);

  // Escape ends the drag and not the arranging.
  await page.evaluate(() => window.scrollTo(0, 0));
  const held = await middleOf(page, 'Charlie');
  await touch.down(held.x, held.y);
  await page.waitForTimeout(450);
  await touch.move(held, { x: held.x, y: held.y + 150 });
  await expect.poll(() => column(page)).not.toEqual(order);
  await page.keyboard.press('Escape');
  await expect.poll(() => column(page)).toEqual(order);
  await touch.up();
  await expect(button(page, 'Done')).toBeVisible();
  expect(await column(page)).toEqual(order);
});

test('on a phone: pressing on at one place moves the same tile on, to the end and no further', async ({ world }) => {
  const user = await world.user('phpress', { viewport: PHONE, touch: true, files: longFiles });
  await user.runner.connect();
  const { page } = user;
  await page.goto('/');
  await chooseInMenu(page, 'Arrange');
  const press = async (name: string, times: number) => {
    const { x, y, width, height } = (await button(page, name).boundingBox())!;
    for (let i = 0; i < times; i++) {
      await page.touchscreen.tap(x + width / 2, y + height / 2);
      await page.waitForTimeout(120);
    }
    return y;
  };
  // The page goes along with the tile: its arrow is still where the finger is.
  const y = await press('Move Echo down', 2);
  expect((await column(page)).indexOf('echo')).toBe(6);
  expect(Math.abs((await button(page, 'Move Echo down').boundingBox())!.y - y)).toBeLessThanOrEqual(1);
  await press('Move Echo down', 1);
  expect((await column(page)).indexOf('echo')).toBe(7);
  // At the top the page cannot go along; the presses still mean the same tile, and one too many means none.
  await page.evaluate(() => window.scrollTo(0, 0));
  await press('Move Charlie up', 4);
  expect((await column(page)).slice(0, 4)).toEqual(['charlie', 'alpha', 'bravo', 'delta']);
});
