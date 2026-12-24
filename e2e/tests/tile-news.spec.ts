// "Mira added 3 things", in the browser: the quiet line under the title of a tile that others changed
// since the person last looked. What makes it go (opened, put away) and what makes it stay away next time
// (ten seconds in view, on a page that is visible and with nothing over the tile; a change made in it); a
// page that comes back after ten minutes; a second browser; a folder's one line for its tiles; the switch
// in the tile's menu; a wall, which says nothing and counts for nothing; and a phone. What counts as
// changed, and who is named, is in e2e/api/sharing/news.test.ts.

import type { Page } from '@playwright/test';
import { accountMenu, tileMenuEntry } from '../support/menu.ts';
import { apiCall, boardFiles, expect, pinned, test, type World } from '../support/server.ts';

type Server = Parameters<typeof apiCall>[1];
type Size = { viewport?: { width: number; height: number }; touch?: boolean };
const SECOND = 1000;
const MINUTE = 60 * SECOND;

/** Shows its list; a press on a line ticks it off. */
const LIST = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>body{margin:0;padding:6px 14px;font:var(--board-fs-m,14px)/1.4 var(--board-font,sans-serif);color:var(--board-fg,#222)}button{display:block;min-height:44px;border:0;background:none;color:inherit;font:inherit}</style></head><body>
<div id="list"></div>
<script>
  board.onData(function (data) {
    var list = document.getElementById('list');
    list.textContent = '';
    ((data || {}).items || []).forEach(function (item) {
      var line = document.createElement('button');
      line.type = 'button';
      line.textContent = (item.done ? '☑ ' : '☐ ') + item.text;
      line.disabled = board.readOnly;
      line.onclick = function () { board.update(function (now) { now.items.forEach(function (one) { if (one.id === item.id) one.done = true; }); return now; }); };
      list.append(line);
    });
  });
</script></body></html>`;

const things = (...names: string[]) => ({ items: names.map((text) => ({ id: text, text, done: false })) });
const SHOPPING = { version: 1, title: 'Shopping list', de: { title: 'Einkaufsliste' }, size: { w: 5, h: 5 } };
const CHORES = { version: 1, title: 'Chores', de: { title: 'Putzplan' }, size: { w: 5, h: 5 } };

/** A board with `entries` on it, and for its owner the two lists. */
const board = (entries: object[], own: boolean): Record<string, string> => ({
  ...boardFiles(1),
  'board.json': JSON.stringify({ version: 1, title: 'Board', pinned: entries }),
  ...(own
    ? {
        'widgets/shopping/index.html': LIST,
        'widgets/shopping/widget.json': JSON.stringify(SHOPPING),
        'widgets/chores/index.html': LIST,
        'widgets/chores/widget.json': JSON.stringify(CHORES),
      }
    : {}),
});
const flat = (prefix = '') => [
  { widget: `${prefix}shopping`, x: 0, y: 0, w: 4, h: 5 },
  { widget: `${prefix}chores`, x: 4, y: 0, w: 4, h: 5 },
];

/** Mira's two lists, shared with Theo (who may change them) and Ivy (who may look); each has seen their board once. */
async function team(world: World, server: Server, prefix: string, { layout = flat, ...size }: Size & { layout?: (prefix: string) => object[] } = {}) {
  const mira = await world.user(`${prefix}mira`, { name: 'Mira Example', files: () => board(layout(''), true), ...size });
  await mira.runner.putData('shopping', things('Milk'));
  await mira.runner.putData('chores', things('Sweep'));
  const at = `@${mira.handle}/`;
  const theo = await world.user(`${prefix}theo`, { name: 'Theo Example', files: () => board(layout(at), false), ...size });
  const ivy = await world.user(`${prefix}ivy`, { name: 'Ivy Example', files: () => board(layout(at), false), ...size });
  for (const tile of ['shopping', 'chores']) {
    expect(await apiCall(mira.page, server, 'PUT', `/api/shares/${tile}/people/${theo.handle}`, { access: 'edit' })).toBe(200);
    expect(await apiCall(mira.page, server, 'PUT', `/api/shares/${tile}/people/${ivy.handle}`, { access: 'view' })).toBe(200);
  }
  for (const { page } of [mira, theo, ivy]) expect((await page.request.get(`${server.url}/api/board`)).status()).toBe(200);
  /** Theo changes one of the lists, as in his own browser. */
  const theoPuts = async (tile: string, ...names: string[]) => expect(await apiCall(theo.page, server, 'PUT', `/api/shared/${mira.handle}/${tile}/data`, things(...names))).toBe(200);
  const miraPuts = async (tile: string, ...names: string[]) => expect(await apiCall(mira.page, server, 'PUT', `/api/data/${tile}`, things(...names))).toBe(200);
  return { mira, theo, ivy, at, theoPuts, miraPuts };
}

const line = (page: Page, tile: string) => page.locator(pinned(tile)).getByTestId('tile-news');
const words = (page: Page, tile: string) => line(page, tile).locator('.tile-news-text');
const list = (page: Page, tile: string) => page.locator(pinned(tile)).frameLocator('iframe').locator('#list');
/** The requests that say the person looked, with the tiles they name. */
function looks(page: Page): string[][] {
  const seen: string[][] = [];
  page.on('request', (request) => {
    if (request.url().endsWith('/api/tile-news/looked')) seen.push((request.postDataJSON() as { tiles: string[] }).tiles);
  });
  return seen;
}
/** Opens the board and waits until the lists show. */
async function open(page: Page, at = '', address = '/'): Promise<void> {
  await page.goto(address);
  await expect(list(page, `${at}shopping`)).toContainText('Milk');
}
/** Lets the page's clock run on by whole seconds, as they pass. */
const seconds = (page: Page, n: number) => page.clock.runFor(n * SECOND);
async function setVisible(page: Page, state: DocumentVisibilityState): Promise<void> {
  await page.evaluate((now) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => now });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

test('for the owner and for someone who may look: who and how many, never what; × puts it away, a press opens the tile, and neither comes back', async ({ world, server }) => {
  const { mira, theo, ivy, at, theoPuts } = await team(world, server, 'nw1');
  await theoPuts('shopping', 'Milk', 'Bread', 'Eggs', 'Salt');
  await theoPuts('chores', 'Sweep', 'Cook');

  await open(ivy.page, at);
  await expect(words(ivy.page, `${at}shopping`)).toHaveText('Theo Example added 3 things');
  await expect(words(ivy.page, `${at}chores`)).toHaveText('Theo Example added something');
  // Quiet: nothing in the bell, and no alarm for a screen reader.
  await expect(ivy.page.locator('.notices-button .badge, .bell-badge')).toHaveCount(0);
  await expect(line(ivy.page, `${at}shopping`).locator('[role="status"], [role="alert"]')).toHaveCount(0);

  await line(ivy.page, `${at}shopping`).getByRole('button', { name: 'Dismiss “Theo Example added 3 things”' }).click();
  await expect(line(ivy.page, `${at}shopping`)).toHaveCount(0);
  await expect(line(ivy.page, `${at}chores`)).toHaveCount(1);
  await expect.poll(() => ivy.page.evaluate(() => document.activeElement !== document.body)).toBe(true);

  // With the keyboard: the line opens the tile, and closing it goes back to the tile's title.
  const press = line(ivy.page, `${at}chores`).getByRole('button', { name: 'Theo Example added something. Open Chores' });
  await press.focus();
  await ivy.page.keyboard.press('Enter');
  await expect(ivy.page.locator('dialog.tile-sheet')).toBeVisible();
  await expect(line(ivy.page, `${at}chores`)).toHaveCount(0);
  await ivy.page.keyboard.press('Escape');
  await expect(ivy.page.locator('dialog.tile-sheet')).toHaveCount(0);
  await expect(ivy.page.locator(pinned(`${at}chores`)).locator('.tile-title-button')).toBeFocused();

  await open(ivy.page, at);
  await expect(ivy.page.getByTestId('tile-news')).toHaveCount(0);

  // The owner has their own, and it is still there. Theo's own changes are no news to him.
  await open(mira.page);
  await expect(words(mira.page, 'shopping')).toHaveText('Theo Example added 3 things');
  await open(theo.page, at);
  await expect(theo.page.getByTestId('tile-news')).toHaveCount(0);
});

test('ten seconds in view are a look: the line stays for this visit and is gone at the next, in every browser; behind something, or in a hidden tab, they do not count', async ({ world, server }) => {
  const { ivy, at, theoPuts } = await team(world, server, 'nw2');
  await theoPuts('shopping', 'Milk', 'Bread');
  const { page } = ivy;
  const told = looks(page);
  await page.clock.install();
  await open(page, at);
  await expect(line(page, `${at}shopping`)).toHaveCount(1);

  // Another browser of hers, opened before she has looked.
  const other = await world.page(ivy.handle);
  await open(other, at);
  await expect(line(other, `${at}shopping`)).toHaveCount(1);

  // The account's settings lie over the board.
  const menu = await accountMenu(page);
  await menu.locator('.menu-item[data-entry="settings"]').click();
  await expect(page.locator('dialog.settings-dialog')).toBeVisible();
  await seconds(page, 30);
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog.settings-dialog')).toHaveCount(0);
  await setVisible(page, 'hidden');
  await seconds(page, 30);
  await setVisible(page, 'visible');
  expect(told).toEqual([]);

  await seconds(page, 7);
  expect(told).toEqual([]);
  await seconds(page, 5);
  await expect.poll(() => told).toEqual([[`${at}shopping`, `${at}chores`]]);
  await expect(words(page, `${at}shopping`)).toHaveText('Theo Example added something');
  await seconds(page, 60);
  expect(told).toHaveLength(1);

  // Her other browser goes on saying what it said when its visit began, until its next.
  await expect(line(other, `${at}shopping`)).toHaveCount(1);
  for (const one of [other, page]) {
    await open(one, at);
    await expect(one.getByTestId('tile-news')).toHaveCount(0);
  }
});

test('what changes while the person looks shows by itself and is looked at too; a page away for ten minutes begins a new visit, one away for less does not', async ({ world, server }) => {
  const { ivy, at, theoPuts, miraPuts } = await team(world, server, 'nw3');
  const { page } = ivy;
  const told = looks(page);
  await page.clock.install();
  await open(page, at);
  await seconds(page, 11);
  await expect.poll(() => told.flat().sort()).toEqual([`${at}chores`, `${at}shopping`]);
  await theoPuts('shopping', 'Milk', 'Bread');
  await expect(list(page, `${at}shopping`)).toContainText('Bread');
  await expect(page.getByTestId('tile-news')).toHaveCount(0);
  await seconds(page, 11);
  await expect.poll(() => told.length).toBe(2);
  expect(told[1]).toEqual([`${at}shopping`]);

  await setVisible(page, 'hidden');
  await miraPuts('chores', 'Sweep', 'Cook', 'Iron');
  await page.clock.fastForward(9 * MINUTE);
  await setVisible(page, 'visible');
  await expect(list(page, `${at}chores`)).toContainText('Iron');
  await expect(page.getByTestId('tile-news')).toHaveCount(0);

  await setVisible(page, 'hidden');
  await page.clock.fastForward(11 * MINUTE);
  await setVisible(page, 'visible');
  await expect(words(page, `${at}chores`)).toHaveText('Mira Example added 2 things');
  await expect(page.getByTestId('tile-news')).toHaveCount(1);

  // A computer that slept with the page in view: its clock jumped, and nobody told the page.
  await seconds(page, 11);
  await expect.poll(() => told.at(-1)).toContain(`${at}chores`);
  await theoPuts('chores', 'Sweep', 'Cook');
  await page.clock.fastForward(8 * 60 * MINUTE);
  await expect(words(page, `${at}chores`)).toHaveText('Theo Example removed something');
});

test('a tick in the tile is a look: the line stays where it is under the hand, and is gone at the next visit', async ({ world, server }) => {
  const { mira, theoPuts } = await team(world, server, 'nw4');
  await theoPuts('shopping', 'Milk', 'Bread');
  await theoPuts('chores', 'Sweep', 'Cook');
  const { page } = mira;
  await open(page);
  await expect(page.getByTestId('tile-news')).toHaveCount(2);
  const saved = page.waitForResponse((res) => res.request().method() === 'PUT' && res.url().includes('/api/data/shopping'));
  // The pointer first, as a hand moves it: a frame that has the keyboard without it is stopped (focus-guard.ts).
  await page.locator(`${pinned('shopping')} iframe`).hover();
  await list(page, 'shopping').getByRole('button', { name: 'Milk' }).click();
  expect(new URL((await saved).url()).searchParams.get('looked')).toBe('1');
  await expect(list(page, 'shopping')).toContainText('☑ Milk');
  await expect(page.getByTestId('tile-news')).toHaveCount(2);
  await open(page);
  await expect(line(page, 'chores')).toHaveCount(1);
  await expect(line(page, 'shopping')).toHaveCount(0);
});

test('a folder names its tiles that others changed, on either kind of cover; it opens to their own lines, and × puts all of them away', async ({ world, server }) => {
  const layout = (prefix: string) => [
    { folder: 'home', groupTitle: 'Home', cover: `${prefix}shopping`, x: 0, y: 0, w: 4, h: 5, subTiles: flat(prefix) },
    { folder: 'more', groupTitle: 'More', x: 4, y: 0, w: 4, h: 4, subTiles: [{ widget: 'echo', x: 0, y: 0, w: 4, h: 2 }] },
  ];
  const { mira, ivy, at, theoPuts } = await team(world, server, 'nw5', { layout });
  await theoPuts('chores', 'Sweep', 'Cook');
  const { page } = mira;
  await open(page);
  const cover = page.locator('.tile[data-widget="shopping"]').getByTestId('tile-news');
  await expect(cover.locator('.tile-news-text')).toHaveText('New in Chores');
  await cover.getByRole('button', { name: 'New in Chores. Open Home' }).click();
  await expect(page).toHaveURL(/\/folder\/home$/);
  await expect(words(page, 'chores')).toHaveText('Theo Example added something');
  await expect(line(page, 'shopping')).toHaveCount(0);

  // Ivy's folder has no cover tile: the page makes its lines.
  await theoPuts('shopping', 'Milk', 'Bread');
  const plain = layout(at).map((folder) => ({ ...folder, cover: undefined }));
  await ivy.runner.commit('No cover', board(plain, false));
  await ivy.page.goto('/');
  const made = ivy.page.locator('.folder-cover', { hasText: 'Home' }).getByTestId('tile-news');
  await expect(made.locator('.tile-news-text')).toHaveText('New in Shopping list and Chores');
  await made.getByRole('button', { name: /^Dismiss/ }).click();
  await expect(made).toHaveCount(0);
  await ivy.page.goto('/folder/home');
  await expect(list(ivy.page, `${at}shopping`)).toContainText('Bread');
  await expect(ivy.page.getByTestId('tile-news')).toHaveCount(0);
});

test('the switch in the tile’s menu is each person’s own; a tile nobody else may change has none', async ({ world, server }) => {
  const { mira, theo, ivy, at, theoPuts } = await team(world, server, 'nw6');
  await theoPuts('shopping', 'Milk', 'Bread');
  const { page } = ivy;
  await open(page, at);
  await expect(line(page, `${at}shopping`)).toHaveCount(1);
  const entry = () => tileMenuEntry(page.locator(pinned(`${at}shopping`)), 'Say what others changed', { role: 'menuitemcheckbox' });
  await expect(await entry()).toHaveAttribute('aria-checked', 'true');
  await (await entry()).click();
  await expect(line(page, `${at}shopping`)).toHaveCount(0);
  await expect(await entry()).toHaveAttribute('aria-checked', 'false');
  await page.keyboard.press('Escape');
  await open(page, at);
  await expect(page.getByTestId('tile-news')).toHaveCount(0);
  await open(mira.page);
  await expect(line(mira.page, 'shopping')).toHaveCount(1);

  // Theo may no longer change the chores: nobody but Mira does, so there is nothing to tell her.
  expect(await apiCall(mira.page, server, 'PUT', `/api/shares/chores/people/${theo.handle}`, { access: 'view' })).toBe(200);
  await open(mira.page);
  await expect(await tileMenuEntry(mira.page.locator(pinned('chores')), 'Say what others changed', { role: 'menuitemcheckbox' })).toHaveCount(0);
});

test('a wall says nothing of it, and what stands on it counts as looked at by nobody', async ({ world, server }) => {
  const { ivy, at, theoPuts } = await team(world, server, 'nw7');
  await theoPuts('shopping', 'Milk', 'Bread');
  const wall = await world.page(ivy.handle);
  const told = looks(wall);
  await wall.clock.install();
  await open(wall, at, '/?wall=1');
  await seconds(wall, 60);
  await expect(wall.getByTestId('tile-news')).toHaveCount(0);
  expect(told).toEqual([]);
  await open(ivy.page, at);
  await expect(words(ivy.page, `${at}shopping`)).toHaveText('Theo Example added something');
});

for (const [width, language] of [[360, 'de'], [390, 'en']] as const) {
  test(`on a phone of ${width} pixels (${language}): the words and the × are as large as a finger, and nothing is cut off`, async ({ world, server }) => {
    const { ivy, at, theoPuts, miraPuts } = await team(world, server, `nw${width}`, { viewport: { width, height: 800 }, touch: true });
    await theoPuts('shopping', 'Milk', 'Bread', 'Eggs');
    await miraPuts('shopping', 'Milk');
    const { page } = ivy;
    if (language === 'de') await page.addInitScript(() => localStorage.setItem('board-language', 'de'));
    expect(await apiCall(page, server, 'PUT', '/api/me', { language })).toBe(200);
    await open(page, at);
    const one = line(page, `${at}shopping`);
    await expect(words(page, `${at}shopping`)).toHaveText(language === 'de' ? 'Theo Example und Mira Example haben 4 Dinge geändert' : 'Theo Example and Mira Example changed 4 things');
    for (const button of await one.getByRole('button').all()) {
      const box = (await button.boundingBox())!;
      expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    }
    const fits = await one.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= el.closest('article')!.getBoundingClientRect().right);
    expect(fits).toBe(true);
    await one.getByRole('button').last().tap();
    await expect(one).toHaveCount(0);
  });
}
