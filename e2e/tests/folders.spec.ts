// Folders on the board against the server-mode hub: the cover of both kinds, the folder's page at its
// own address with each tile in its sheet, Back, Escape and reload through both, the old address of a
// tile in a folder, a phone, a shared tile in a folder, the folder's chat, and a board of the shape
// from before folders under Problems.

import type { Page } from '@playwright/test';
import type { AgentState, PinnedEntry } from '../support/fake-runner.ts';
import { noticeOf, openNotices } from '../support/menu.ts';
import { sideways } from '../support/page.ts';
import { boardFiles, expect, test, type World } from '../support/server.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };
const PLAIN = (word: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body><p>${word}</p></body></html>`;

/**
 * The snapshot board in two folders: "Plan" with Echo as its cover and Version, and "Misc", whose
 * cover the page makes, two rows high: two lines (Weather, Linker), and Extra named below them.
 */
function folderFiles(extra: PinnedEntry[] = []) {
  const files = boardFiles(1);
  const board = JSON.parse(files['board.json']!) as { title: string; pinned: PinnedEntry[] };
  board.pinned = [
    { folder: 'plan', groupTitle: 'Plan', cover: 'echo', x: 0, y: 0, w: 4, h: 3, subTiles: [{ widget: 'echo', x: 0, y: 0, w: 4, h: 2 }, { widget: 'version', x: 4, y: 0, w: 4, h: 2 }] },
    { folder: 'misc', groupTitle: 'Misc', x: 4, y: 0, w: 4, h: 2, subTiles: [{ widget: 'weather', x: 0, y: 0, w: 4, h: 2 }, { widget: 'linker', x: 4, y: 0, w: 6, h: 2 }, { widget: 'extra', x: 0, y: 2, w: 4, h: 2 }] },
    ...extra,
  ];
  return {
    ...files,
    'board.json': JSON.stringify(board),
    'widgets/extra/index.html': PLAIN('extra'),
    'widgets/extra/widget.json': JSON.stringify({ version: 1, title: 'Extra', size: { w: 4, h: 2 } }),
  };
}

const coverOf = (page: Page, key: string) => page.locator(`.cell[data-folder="${key}"]`);
const openButton = (page: Page, key: string, name: string) => coverOf(page, key).getByRole('button', { name: `Open ${name}`, exact: true });
const sheet = (page: Page) => page.getByRole('dialog');

async function folderUser(world: World, prefix: string, viewport?: { width: number; height: number }) {
  const user = await world.user(prefix, { files: () => folderFiles(), viewport, touch: viewport !== undefined && viewport.width < 600 });
  await user.runner.connect();
  return user;
}

test('both covers: a cover tile with its foot naming the tiles, and lines the page makes, each opening the folder', async ({ world }) => {
  const { page } = await folderUser(world, 'covers');
  await page.goto('/');
  // Every tile is in a folder: the board shows the two covers and nothing else.
  await expect(page.locator('.zone-pinned .grid > .cell')).toHaveCount(2);
  await expect(page.locator('.zone-pinned .grid > .cell:not([data-folder])')).toHaveCount(0);

  // "Plan": Echo's cover, under the folder's name, and a foot that names the tiles, Echo first and in bold.
  await expect(coverOf(page, 'plan').locator('.tile[data-widget="echo"] iframe')).toBeVisible();
  await expect(openButton(page, 'plan', 'Plan')).toHaveText('Plan');
  await expect(coverOf(page, 'plan').locator('.folder-foot')).toHaveText('Echo · Version');
  await expect(coverOf(page, 'plan').locator('.folder-foot strong')).toHaveText('Echo');

  // "Misc": a line for each tile that fits, its title and the tile itself, which takes no pointer and no keyboard.
  const misc = coverOf(page, 'misc');
  await expect(misc.locator('.folder-line-title')).toHaveText(['Weather', 'Linker']);
  await expect(misc.locator('.folder-also')).toHaveText('Also: Extra');
  const frames = misc.locator('.folder-line-frame');
  await expect(frames).toHaveCount(2);
  for (const frame of await frames.all()) {
    await expect(frame).toHaveAttribute('inert', '');
    await expect(frame.locator('iframe')).toBeAttached();
    expect(await frame.locator('.widget-frame').evaluate((el) => getComputedStyle(el).pointerEvents)).toBe('none');
  }

  // A press on a line opens the folder; the way back is the board's name.
  await misc.locator('.folder-line[data-line="linker"]').click();
  await expect(page).toHaveURL(/\/folder\/misc$/);
  await expect(page.locator('h1.board-title')).toHaveText('Misc');
  for (const widget of ['weather', 'linker', 'extra']) await expect(page.locator(`.zone-pinned .tile[data-widget="${widget}"] iframe`)).toBeVisible();
  // The rest of the board is not loaded meanwhile.
  await expect(page.locator('.tile[data-widget="echo"]')).toHaveCount(0);
  await page.getByRole('button', { name: 'Back to Snapshot board 1' }).click();
  await expect(page).toHaveURL(/\/$/);

  // A press on the foot opens "Plan".
  await coverOf(page, 'plan').locator('.folder-foot').click();
  await expect(page).toHaveURL(/\/folder\/plan$/);
  await expect(page.locator('h1.board-title')).toHaveText('Plan');
  await expect(page).toHaveTitle(/Plan/);
});

test('with the keyboard only: the folder opens, a tile in it opens in its sheet, and Escape closes both, the focus coming back each time', async ({ world }) => {
  const { page } = await folderUser(world, 'keys');
  await page.goto('/');
  await expect(coverOf(page, 'misc').locator('.folder-line')).toHaveCount(2);
  // Into "Misc" with Tab: nothing in its lines takes the focus on the way.
  const target = openButton(page, 'misc', 'Misc');
  for (let i = 0; i < 80 && !(await target.evaluate((el) => el === document.activeElement)); i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('.folder-lines')))).toBe(false);
  }
  await expect(target).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/folder\/misc$/);
  await expect(page.locator('h1.board-title')).toBeFocused();

  const weather = page.locator('.zone-pinned .tile[data-widget="weather"]').getByRole('button', { name: 'Open Weather', exact: true });
  await weather.focus();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/folder\/misc\/weather$/);
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/folder\/misc$/);
  await expect(weather).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/$/);
  await expect(target).toBeFocused();
});

test('the addresses: Back goes through the sheet and the folder, a reload keeps either, a tile\'s old address finds its folder, an unknown folder is the board', async ({ world }) => {
  const { page } = await folderUser(world, 'addresses');
  await page.goto('/');
  await openButton(page, 'plan', 'Plan').click();
  await expect(page).toHaveURL(/\/folder\/plan$/);
  await page.locator('.zone-pinned .tile[data-widget="version"]').getByRole('button', { name: 'Open Version', exact: true }).click();
  await expect(page).toHaveURL(/\/folder\/plan\/version$/);
  await expect(sheet(page)).toBeVisible();

  // A reload keeps the sheet over the folder.
  await page.reload();
  await expect(sheet(page).locator('.tile[data-widget="version"] iframe')).toBeVisible();
  await expect(page.locator('h1.board-title')).toHaveText('Plan');

  // Back closes the sheet, then the folder.
  await page.goBack();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/folder\/plan$/);
  await expect(page.locator('h1.board-title')).toHaveText('Plan');
  await page.reload();
  await expect(page.locator('h1.board-title')).toHaveText('Plan');
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(coverOf(page, 'plan')).toBeVisible();

  // The address of a tile on its own leads to the tile in its folder, in place.
  await page.goto('/widget/version');
  await expect(page).toHaveURL(/\/folder\/plan\/version$/);
  await expect(sheet(page).locator('.tile[data-widget="version"] iframe')).toBeVisible();
  // Closing that sheet leaves the folder open.
  await sheet(page).getByRole('button', { name: /^Close / }).click();
  await expect(page).toHaveURL(/\/folder\/plan$/);

  // A folder the board does not have is the board.
  await page.goto('/folder/nowhere');
  await expect(page).toHaveURL(/\/$/);
  await expect(coverOf(page, 'plan')).toBeVisible();
});

test('on a phone: both covers and the folder stay on the screen, nothing scrolls sideways, and the way back is in reach', async ({ world }) => {
  const { page } = await folderUser(world, 'phone', { width: 390, height: 844 });
  await page.goto('/');
  await expect(coverOf(page, 'plan').locator('.folder-foot')).toBeVisible();
  await expect(coverOf(page, 'misc').locator('.folder-line')).toHaveCount(2);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await openButton(page, 'misc', 'Misc').click();
  await expect(page.locator('h1.board-title')).toHaveText('Misc');
  const back = page.getByRole('button', { name: 'Back to Snapshot board 1' });
  await expect(back).toBeInViewport();
  expect((await back.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.locator('.zone-pinned .tile[data-widget="extra"]').getByRole('button', { name: 'Open Extra', exact: true }).click();
  await expect(page).toHaveURL(/\/folder\/misc\/extra$/);
  await expect(sheet(page)).toBeVisible();
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await page.goBack();
  await expect(sheet(page)).toHaveCount(0);
  await back.click();
  await expect(page).toHaveURL(/\/$/);
});

test("a tile another account shares, in a folder: shown there, and its sheet has the folder's address", async ({ world }) => {
  const alice = await world.user('fshare-alice-', { name: 'Alice' });
  await alice.runner.connect();
  await alice.page.goto('/');
  const shared = await alice.page.request.fetch('/api/shares/echo', {
    method: 'PUT',
    headers: { origin: new URL(alice.page.url()).origin, 'content-type': 'application/json' },
    data: JSON.stringify({ lists: [], instance: 'view' }),
  });
  expect(shared.status()).toBe(200);
  const ref = `@${alice.handle}/echo`;
  const bob = await world.user('fshare-bob-', {
    name: 'Bob',
    files: () => {
      const files = boardFiles(1);
      const board = JSON.parse(files['board.json']!) as { pinned: PinnedEntry[] };
      board.pinned = [{ folder: 'together', groupTitle: 'Together', x: 0, y: 0, w: 4, h: 3, subTiles: [{ widget: ref, x: 0, y: 0, w: 4, h: 2 }, { widget: 'version', x: 4, y: 0, w: 4, h: 2 }] }];
      return { ...files, 'board.json': JSON.stringify(board) };
    },
  });
  await bob.runner.connect();
  await bob.page.goto('/folder/together');
  const tile = bob.page.locator(`.zone-pinned .tile[data-widget="${ref}"]`);
  await expect(tile.locator('iframe')).toBeVisible();
  await tile.getByRole('button', { name: /^Open / }).click();
  await expect(bob.page).toHaveURL(new RegExp(`/folder/together/@${alice.handle}/echo$`));
  await expect(sheet(bob.page)).toBeVisible();
  await bob.page.reload();
  await expect(sheet(bob.page).locator('iframe')).toBeVisible();
  await expect(bob.page.locator('h1.board-title')).toHaveText('Together');
});

test("a tile in a folder has the folder's chat: asked for from the tile, it is the folder's, and the dock opens it over the folder and over the tile", async ({ world }) => {
  const { page, runner } = await world.user('fchat', { name: 'Ada Example', files: () => folderFiles() });
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  await page.goto('/');
  await page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
  const origin = new URL(page.url()).origin;
  expect((await page.request.fetch('/api/agents/active', { method: 'PUT', headers: { origin }, data: { agent: 'claude' } })).status()).toBe(200);
  const made = await page.request.fetch('/api/chat/tiles', { method: 'POST', headers: { origin }, data: { widget: 'version', title: 'Version' } });
  expect(made.status()).toBeLessThan(300);

  const dock = page.getByRole('navigation', { name: 'Board controls' });
  const panel = page.getByRole('complementary', { name: 'Chat' });
  const chips = panel.getByRole('group', { name: 'Assistant chats' });
  for (const address of ['/folder/plan/version', '/folder/plan']) {
    await page.goto(address);
    await dock.getByRole('button', { name: 'Chat' }).click();
    await expect(chips.getByRole('button', { name: 'Plan' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByLabel('Message in the chat of Plan')).toBeVisible();
    await page.getByRole('button', { name: 'Close the chat' }).click();
  }
  // The list to open a tile chat names the folder, not its tiles.
  await page.goto('/');
  await dock.getByRole('button', { name: 'Chat' }).click();
  const add = chips.getByRole('combobox', { name: 'Open a chat for one tile' });
  await expect(add.locator('option')).toHaveText(['+ Tile chat…', 'Misc']);
});

test('a board of the shape from before folders: the tile shows alone, and the problem stands under Problems', async ({ world }) => {
  const { page, runner } = await world.user('oldshape', {
    files: () => {
      const files = boardFiles(1);
      const board = JSON.parse(files['board.json']!) as { pinned: object[] };
      board.pinned = [{ widget: 'echo', x: 0, y: 0, w: 4, h: 2, groupTitle: 'Plan', subMode: 'tabs', subTiles: [{ widget: 'version', x: 0, y: 0, w: 4, h: 2 }] }, { widget: 'weather', x: 4, y: 0, w: 4, h: 2 }];
      return { ...files, 'board.json': JSON.stringify(board) };
    },
  });
  await runner.connect();
  await page.goto('/');
  await expect(page.locator('.zone-pinned .tile[data-widget="echo"] iframe')).toBeVisible();
  await expect(page.locator('.zone-pinned .tile[data-widget="version"]')).toHaveCount(0);
  await expect(page.locator('.cell[data-folder]')).toHaveCount(0);
  await expect(page.getByTestId('notices-button')).toHaveAttribute('data-dot', 'problem', { timeout: 10_000 });
  const panel = await openNotices(page);
  const problem = noticeOf(panel, 'problem').filter({ hasText: 'the shape from before folders' });
  await expect(problem).toHaveCount(1);
  await expect(problem).toContainText('board.json');
});
