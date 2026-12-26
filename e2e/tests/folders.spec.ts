// Folders on the board against the server-mode hub: the cover of both kinds, the folder's page at its
// own address with each tile in its sheet, Back, Escape and reload through both, the old address of a
// tile in a folder, a phone, a shared tile in a folder, the folder's chat, and a tile with the fields
// of a folder under Problems. Then the commands of a tile's menu and of the folder's own,
// by mouse and by keyboard (a new folder, into one, out of one, the cover tile, rename, dissolve),
// what bin/board check reads of a folder the page made, the problem mark on a cover, and a tile's name
// with its folder's in the notices and in Today. And a folder's Share: the owner's own tiles shared in
// one go, the receiver's one notice and their own folder, a tile put in later asked about once; in
// German at a phone's width.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { chatAbout, chatMenu } from '../support/chat.ts';
import type { AgentState, PinnedEntry } from '../support/fake-runner.ts';
import { noticeOf, openNotices, readHint, tileMenuEntry, tileMenuWindows } from '../support/menu.ts';
import { G } from '../support/german.ts';
import { TEMPLATE_WORKSPACE as TEMPLATE } from '../support/hub.ts';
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
/** The head of a folder's page, where the folder's own menu stands beside its name. */
const headOf = (page: Page) => page.locator('.topbar-title-row');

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
  await expect(coverOf(page, 'plan').locator('.folder-foot')).toHaveText('Echo, Version');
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
  await tile.getByRole('button', { name: 'Open Echo', exact: true }).click();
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
  for (const address of ['/folder/plan/version', '/folder/plan']) {
    await page.goto(address);
    await dock.getByRole('button', { name: 'Chat' }).click();
    await expect(chatAbout(panel)).toHaveText('Plan');
    await expect(page.getByLabel('Message in the chat of Plan')).toBeVisible();
    await page.getByRole('button', { name: 'Close the chat' }).click();
  }
  // The menu that opens a tile chat names the folder, not its tiles.
  await page.goto('/');
  await dock.getByRole('button', { name: 'Chat' }).click();
  const menu = await chatMenu(panel);
  await expect(menu.getByRole('menuitemradio')).toHaveText(['Whole board', 'Plan']);
  await expect(menu.getByRole('menuitem').filter({ hasNotText: 'Remove this tile chat' })).toHaveText(['Misc']);
});

test('a tile with the fields of a folder: it shows alone, and the problem stands under Problems', async ({ world }) => {
  const { page, runner } = await world.user('mixedup', {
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
  const problem = noticeOf(panel, 'problem').filter({ hasText: 'pinned[0].subTiles is not a known field' });
  await expect(problem).toHaveCount(1);
  await expect(problem).toContainText('board.json');
});

// ---------------------------------------------------------------- making and changing folders on the page

/** The snapshot board with Echo, Version and Weather on their own and Linker in the folder "Plan". */
function looseFiles() {
  const files = boardFiles(1);
  const board = JSON.parse(files['board.json']!) as { title: string; pinned: PinnedEntry[] };
  board.pinned = [
    { widget: 'echo', x: 0, y: 0, w: 4, h: 2 },
    { widget: 'version', x: 4, y: 0, w: 4, h: 2 },
    { widget: 'weather', x: 8, y: 0, w: 4, h: 2 },
    { folder: 'plan', groupTitle: 'Plan', x: 0, y: 2, w: 4, h: 3, subTiles: [{ widget: 'linker', x: 0, y: 0, w: 6, h: 2 }] },
  ];
  return { ...files, 'board.json': JSON.stringify(board) };
}

/** Exactly `n` dialogs are open, and still 300 ms later: none piles up. */
async function openDialogs(page: Page, n: number) {
  await expect(page.locator('dialog[open]')).toHaveCount(n);
  await page.waitForTimeout(300);
  await expect(page.locator('dialog[open]')).toHaveCount(n);
}

const tileOf = (page: Page, widget: string) => page.locator(`.zone-pinned .tile[data-widget="${widget}"]`);
/** The tile's menu, opened by a press on its "…". */
async function tileMenu(page: Page, widget: string, title: string) {
  await tileOf(page, widget).hover();
  await tileOf(page, widget).getByRole('button', { name: `More for ${title}`, exact: true }).click();
  const menu = page.getByRole('menu', { name: `More for ${title}` });
  await expect(menu).toBeVisible();
  return menu;
}
/** The tile's menu, opened from the keyboard: its "…" focused and Enter. */
async function tileMenuByKeys(page: Page, widget: string, title: string) {
  await tileOf(page, widget).getByRole('button', { name: `More for ${title}`, exact: true }).focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: `More for ${title}` });
  await expect(menu).toBeVisible();
  return menu;
}
/** Focuses the menu's entry `name` with Tab, then presses Enter. */
async function chooseByKeys(page: Page, menu: ReturnType<Page['locator']>, name: string | RegExp) {
  const entry = menu.getByRole('menuitem', { name });
  for (let i = 0; i < 12 && !(await entry.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(entry).toBeFocused();
  await page.keyboard.press('Enter');
}

/** The newest layout the page sent that `match` accepts. */
async function sentLayout(runner: { waitForTrigger: (type: 'board-edit', match: (t: { layout?: { pinned: PinnedEntry[] } }) => boolean) => Promise<{ layout?: { pinned: PinnedEntry[] } }> }, match: (pinned: PinnedEntry[]) => boolean) {
  const edit = await runner.waitForTrigger('board-edit', (t) => Boolean(t.layout && match(t.layout.pinned)));
  return edit.layout!.pinned;
}
const folderIn = (pinned: PinnedEntry[], key: string) => pinned.find((e) => e.folder === key);

test('"Put into folder…" by mouse and by keyboard: a new folder named with umlauts and blanks stands where the tile stood, another tile goes into it, and bin/board check reads the board', async ({ world }) => {
  const { page, runner } = await world.user('putinto', { files: looseFiles });
  await runner.connect();
  await page.goto('/');

  // By mouse: Echo into a new folder.
  await (await tileMenuEntry(tileOf(page, 'echo'), 'Put into folder…')).click();
  const dialog = page.getByTestId('put-into-folder');
  await expect(dialog.getByRole('heading')).toHaveText('Put “Echo” into a folder');
  await expect(dialog.locator('.folder-choice')).toHaveText(['Plan']);
  await openDialogs(page, 1);
  await dialog.getByRole('button', { name: 'New folder…' }).click();
  const name = dialog.getByLabel('Name of the new folder');
  await expect(name).toBeFocused();
  // A name of more than 60 characters, or none, makes no folder.
  const make = dialog.getByRole('button', { name: 'Create folder' });
  await expect(make).toBeDisabled();
  await name.fill('x'.repeat(61));
  await expect(make).toBeDisabled();
  await name.fill('  Küche und Bäder ');
  await make.click();
  await expect(dialog).toHaveCount(0);
  let pinned = await sentLayout(runner, (p) => Boolean(folderIn(p, 'kueche-und-baeder')));
  expect(pinned[0]).toEqual({ folder: 'kueche-und-baeder', groupTitle: 'Küche und Bäder', x: 0, y: 0, w: 3, h: 3, subTiles: [{ widget: 'echo', x: 0, y: 0, w: 4, h: 2 }] });
  expect(pinned.filter((e) => e.widget === 'echo')).toEqual([]);
  // The page makes its cover, a line for Echo.
  await expect(coverOf(page, 'kueche-und-baeder').locator('.folder-line-title')).toHaveText(['Echo']);
  await expect(page.locator('.board-page [aria-live]').filter({ hasText: 'Echo is in the new folder “Küche und Bäder”.' })).toHaveCount(1);

  // By keyboard: Version into that folder, at its first free spot, at its own size.
  const keys = await tileMenuByKeys(page, 'version', 'Version');
  await chooseByKeys(page, keys, 'Put into folder…');
  await expect(dialog).toBeVisible();
  const choice = dialog.locator('.folder-choice[data-folder="kueche-und-baeder"]');
  for (let i = 0; i < 6 && !(await choice.evaluate((el) => el === document.activeElement)); i++) await page.keyboard.press('Tab');
  await expect(choice).toBeFocused();
  await page.keyboard.press('Enter');
  pinned = await sentLayout(runner, (p) => Boolean(folderIn(p, 'kueche-und-baeder')?.subTiles?.some((t) => t.widget === 'version')));
  expect(folderIn(pinned, 'kueche-und-baeder')!.subTiles).toEqual([
    { widget: 'echo', x: 0, y: 0, w: 4, h: 2 },
    { widget: 'version', x: 4, y: 0, w: 4, h: 2 },
  ]);
  // Escape in the dialog closes it alone, and nothing is sent.
  await (await tileMenuEntry(tileOf(page, 'weather'), 'Put into folder…')).click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);

  // A tile in a folder offers no "Put into folder…" there; the menu on its folder's page has its own.
  await openButton(page, 'plan', 'Plan').click();
  await expect(await tileMenuEntry(tileOf(page, 'linker'), 'Take out of Plan')).toBeVisible();
  await expect(await tileMenuEntry(tileOf(page, 'linker'), 'Put into folder…')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // What the page wrote is a board that bin/board check reads without a problem.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'folders-check-'));
  try {
    const files = { ...looseFiles(), 'board.json': JSON.stringify({ version: 1, title: 'Snapshot board 1', pinned }) };
    for (const [file, text] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), text);
    }
    fs.writeFileSync(path.join(dir, 'widgets/weather/refresh.mjs'), '#!/usr/bin/env node\n', { mode: 0o755 });
    fs.mkdirSync(path.join(dir, 'bin'));
    fs.copyFileSync(path.join(TEMPLATE, 'bin', 'board'), path.join(dir, 'bin', 'board'));
    const cli = spawnSync(process.execPath, [path.join(dir, 'bin', 'board'), 'check'], { cwd: dir, env: { ...process.env, BOARD_HUB_URL: 'http://127.0.0.1:9' }, encoding: 'utf8' });
    const lines = cli.stdout.split('\n').filter((line) => /^(error|warning)\s/.test(line));
    expect(lines.filter((line) => line.includes('board.json')), cli.stdout).toEqual([]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('inside a folder, by mouse and by keyboard: a tile shown on the cover, the cover given back to the page, a tile taken out, and the last one out takes the folder', async ({ world }) => {
  const { page, runner } = await world.user('inside', { files: () => folderFiles() });
  await runner.connect();
  await page.goto('/folder/plan');
  await expect(page.locator('h1.board-title')).toHaveText('Plan');

  // Echo is the cover: its menu gives the cover back to the page; Version's makes Version the cover.
  const echo = await tileMenu(page, 'echo', 'Echo');
  await expect(echo.locator('[data-entry="take-out"], [data-entry="cover"], [data-entry="page-cover"]')).toHaveText(['Take out of Plan', 'Let the page make the cover']);
  await page.keyboard.press('Escape');
  await (await tileMenuEntry(tileOf(page, 'version'), 'Show on the cover')).click();
  let pinned = await sentLayout(runner, (p) => folderIn(p, 'plan')?.cover === 'version');
  expect(folderIn(pinned, 'plan')!.groupTitle).toBe('Plan');

  // By keyboard, Version's menu now gives the cover back to the page; the name stays.
  const keys = await tileMenuByKeys(page, 'version', 'Version');
  await chooseByKeys(page, keys, 'Let the page make the cover');
  pinned = await sentLayout(runner, (p) => Boolean(folderIn(p, 'plan')) && folderIn(p, 'plan')!.cover === undefined);
  expect(folderIn(pinned, 'plan')).toMatchObject({ folder: 'plan', groupTitle: 'Plan' });

  // Echo out by keyboard: to the board's first free spot, at its size.
  const out = await tileMenuByKeys(page, 'echo', 'Echo');
  await chooseByKeys(page, out, 'Take out of Plan');
  pinned = await sentLayout(runner, (p) => p.some((e) => e.widget === 'echo'));
  expect(folderIn(pinned, 'plan')!.subTiles!.map((t) => t.widget)).toEqual(['version']);
  expect(pinned.find((e) => e.widget === 'echo')).toEqual({ widget: 'echo', x: 8, y: 0, w: 4, h: 2 });
  await expect(page.locator('.board-page [aria-live]').filter({ hasText: 'Echo is on the board again.' })).toHaveCount(1);

  // The last one out by mouse: the folder goes, without a question, and the page is the board.
  await (await tileMenuEntry(tileOf(page, 'version'), 'Take out of Plan')).click();
  pinned = await sentLayout(runner, (p) => !folderIn(p, 'plan'));
  expect(pinned.filter((e) => e.widget === 'version')).toHaveLength(1);
  await expect(page).toHaveURL(/\/$/);
  await expect(coverOf(page, 'plan')).toHaveCount(0);
  await expect(tileOf(page, 'version')).toBeVisible();
});

test("the folder's menu beside its name: renamed by mouse, dissolved by keyboard after one question that says no tile is removed and what becomes of its chat; a name is needed without a cover tile", async ({ world }) => {
  const { page, runner } = await world.user('head', { name: 'Ada Example', files: () => folderFiles() });
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  await page.goto('/');
  await page.getByRole('button', { name: 'Account: Ada Example' }).waitFor();
  const origin = new URL(page.url()).origin;
  expect((await page.request.fetch('/api/agents/active', { method: 'PUT', headers: { origin }, data: { agent: 'claude' } })).status()).toBe(200);
  expect((await page.request.fetch('/api/chat/tiles', { method: 'POST', headers: { origin }, data: { widget: 'version', title: 'Version' } })).status()).toBeLessThan(300);

  // "Misc" has no cover tile: its name may not be emptied.
  await page.goto('/folder/misc');
  await (await tileMenuEntry(headOf(page), 'Rename…')).click();
  const rename = page.getByTestId('rename-folder');
  await expect(rename.getByRole('heading')).toHaveText('Rename the folder “Misc”');
  await openDialogs(page, 1);
  const field = rename.getByLabel('Name');
  await field.fill('');
  await expect(rename.getByRole('button', { name: 'Save' })).toBeDisabled();
  await field.fill('Garten & Haus');
  await rename.getByRole('button', { name: 'Save' }).click();
  let pinned = await sentLayout(runner, (p) => folderIn(p, 'misc')?.groupTitle === 'Garten & Haus');
  // The key stays what it was.
  expect(pinned.map((e) => e.folder ?? e.widget)).toEqual(['plan', 'misc']);
  await expect(page.locator('h1.board-title')).toHaveText('Garten & Haus');
  await expect(page).toHaveURL(/\/folder\/misc$/);

  // "Plan" has a cover tile, whose title then names it; its chat is named in the question.
  await page.goto('/folder/plan');
  await headOf(page).getByRole('button', { name: 'More for Plan', exact: true }).focus();
  await page.keyboard.press('Enter');
  const more = page.getByRole('menu', { name: 'More for Plan' });
  await expect(more.getByRole('menuitem')).toHaveText(['Chat about Plan', 'What “Plan” knows', 'Share', 'Rename…', 'Arrange', 'Dissolve folder']);
  await chooseByKeys(page, more, 'Dissolve folder');
  const ask = page.getByTestId('dissolve-folder');
  await expect(ask.getByRole('heading')).toHaveText('Dissolve the folder “Plan”?');
  await openDialogs(page, 1);
  await expect(ask).toContainText('No tile is removed.');
  await expect(ask).toContainText('Its chat stays in the list of chats, marked as not on the board.');
  // Escape asks no more and changes nothing.
  await page.keyboard.press('Escape');
  await expect(ask).toHaveCount(0);
  await expect(page).toHaveURL(/\/folder\/plan$/);
  // The bar's menu has nothing of the folder; its cover on the board has the same menu as its page.
  await page.goto('/');
  await (await tileMenuEntry(coverOf(page, 'plan'), 'Dissolve folder')).click();
  await ask.getByRole('button', { name: 'Dissolve folder' }).focus();
  await page.keyboard.press('Enter');
  pinned = await sentLayout(runner, (p) => !folderIn(p, 'plan'));
  expect(pinned.filter((e) => e.widget === 'echo' || e.widget === 'version').map((e) => e.widget)).toEqual(['echo', 'version']);
  await expect(page).toHaveURL(/\/$/);
  await expect(tileOf(page, 'echo')).toBeVisible();
  await expect(tileOf(page, 'version')).toBeVisible();
});

test("on a phone, a tile's menu has \"Put into folder…\" too, and the dialog fits the screen", async ({ world }) => {
  const { page, runner } = await world.user('putphone', { files: looseFiles, viewport: { width: 390, height: 844 }, touch: true });
  await runner.connect();
  await page.goto('/');
  // Pressed once the tiles above are as high as what they draw: in a browser that never saw them they
  // shrink a moment after the first paint, and what is under them moves up.
  for (const widget of ['echo', 'version', 'weather']) await expect(tileOf(page, widget).locator('.tile-body')).toHaveAttribute('style', /--band-h/);
  await (await tileMenuEntry(tileOf(page, 'weather'), 'Put into folder…')).tap();
  const dialog = page.getByTestId('put-into-folder');
  const choice = dialog.locator('.folder-choice[data-folder="plan"]');
  // Measured once the dialog has come in.
  await expect.poll(async () => (await choice.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await choice.tap();
  const pinned = await sentLayout(runner, (p) => Boolean(folderIn(p, 'plan')?.subTiles?.some((t) => t.widget === 'weather')));
  expect(folderIn(pinned, 'plan')!.subTiles).toEqual([
    { widget: 'linker', x: 0, y: 0, w: 6, h: 2 },
    { widget: 'weather', x: 6, y: 0, w: 4, h: 2 },
  ]);
});

test("a problem of a tile in a folder: one mark on the folder's cover and the tile's own inside, and \"{tile} ({folder})\" in the notice and in Today, each opening the tile in its folder", async ({ world }) => {
  const { page, runner } = await world.user('marks', {
    files: () => ({ ...folderFiles(), 'widgets/extra/widget.json': JSON.stringify({ version: 1, title: 'Extra', size: { w: 4, h: 2 }, colour: 'blue' }) }),
  });
  await runner.connect();
  await page.goto('/');
  // The cover the page makes has the mark in its head; the other folder has none.
  await expect(coverOf(page, 'misc').getByRole('img', { name: /^Something is wrong with Misc/ })).toBeVisible();
  await expect(coverOf(page, 'plan').locator('.tile-mark')).toHaveCount(0);
  // A mark, not a button: the notices say what.
  const panel = await openNotices(page);
  const notice = panel.locator('.notice').filter({ hasText: 'Something is wrong in “Extra (Misc)”' });
  await expect(notice).toHaveCount(1);
  await notice.getByRole('button', { name: 'Show' }).click();
  await expect(page).toHaveURL(/\/folder\/misc\/extra$/);
  await expect(sheet(page)).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/folder\/misc$/);
  // Inside, the tile keeps its own mark.
  await expect(tileOf(page, 'extra').locator('.tile-mark')).toBeVisible();
  await expect(tileOf(page, 'weather').locator('.tile-mark')).toHaveCount(0);

  // Now names a tile in a folder with its folder, and its line opens it there.
  const until = new Date(Date.now() + 3600_000).toISOString();
  const res = await fetch(`${runner.hubUrl}/api/now`, {
    method: 'PUT',
    headers: { authorization: `Bearer ${runner.token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ entries: [{ widget: 'version', reason: 'New version', until }] }),
  });
  expect(res.status).toBe(200);
  await page.goto('/');
  const line = page.locator('section.today [data-now-line="version"]');
  await expect(line.locator('.today-line-title')).toHaveText('Version (Plan)');
  await line.getByRole('button', { name: 'Open Version (Plan): New version' }).click();
  await expect(page).toHaveURL(/\/folder\/plan\/version$/);
  await expect(sheet(page)).toBeVisible();
  // Closed, the person is on the board again, where they were, and not in the folder.
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  await expect(line).toBeVisible();
});

test("a tile of a folder whose file is broken: its line on the cover the page makes carries the alert sign and the folder's bar the mark; at a phone's width too", async ({ world }) => {
  const SHOTS = process.env.SHOTS_DIR;
  const files = () => {
    const base = folderFiles();
    const board = JSON.parse(base['board.json']!) as { title: string; pinned: PinnedEntry[] };
    board.pinned = [
      board.pinned[0]!,
      { folder: 'family', groupTitle: 'Family', x: 4, y: 0, w: 4, h: 3, subTiles: [{ widget: 'weather', x: 0, y: 0, w: 4, h: 2 }, { widget: 'owes', x: 4, y: 0, w: 4, h: 2 }, { widget: 'linker', x: 0, y: 2, w: 4, h: 2 }] },
    ];
    return {
      ...base,
      'board.json': JSON.stringify(board),
      'widgets/owes/index.html': PLAIN('owes'),
      'widgets/owes/widget.json': '{ "version": 1, "title": "Owes" "size": { "w": 4, "h": 2 } }',
    };
  };
  const { page, runner } = await world.user('brokenline', { files });
  await runner.connect();
  await page.goto('/');
  const family = coverOf(page, 'family');
  await expect(family.locator('.folder-line')).toHaveCount(3);
  // The broken tile's line: its name and the sign, nothing of a page; the other lines have none.
  const owes = family.locator('.folder-line[data-line="owes"]');
  await expect(owes.locator('.folder-line-title')).toHaveText('owes');
  await expect(owes.getByRole('img', { name: 'Something is wrong with owes. The notifications say what.' })).toBeVisible();
  await expect(family.locator('.folder-line[data-line="weather"] .folder-line-mark, .folder-line[data-line="linker"] .folder-line-mark')).toHaveCount(0);
  // The folder's bar carries the one mark; the other folder none.
  await expect(family.getByRole('img', { name: 'Something is wrong with Family. The notifications say what.' })).toBeVisible();
  await expect(coverOf(page, 'plan').locator('.tile-mark')).toHaveCount(0);
  // The notice says what.
  const panel = await openNotices(page);
  await expect(panel.locator('.notice-title').filter({ hasText: 'can’t be shown' })).toHaveText('The tile “owes (Family)” can’t be shown');
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(owes.locator('.folder-line-mark')).toBeVisible();
  await expect(family.locator('.tile-bar .tile-mark')).toBeVisible();
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  if (SHOTS) await family.screenshot({ path: path.join(SHOTS, 'folder-broken-390.png'), animations: 'disabled' });
});

test("a tile opened in a folder: every window of its More opens alone over the sheet, Escape closes that window only, and full screen opens none", async ({ world }) => {
  const { page, runner } = await world.user('folderwalk', { files: () => folderFiles(), viewport: { width: 1440, height: 900 } });
  await runner.connect();
  await page.goto('/folder/plan');
  await tileOf(page, 'version').getByRole('button', { name: 'Open Version', exact: true }).click();
  const opened = sheet(page);
  await expect(page).toHaveURL(/\/folder\/plan\/version$/);
  await openDialogs(page, 1);
  const inSheet = () => page.evaluate(() => Boolean(document.activeElement?.closest('dialog.tile-sheet')));
  const entries = await tileMenuWindows(opened);
  expect(entries).toContain('Share');
  const actions: { name: string; open: () => Promise<void> }[] = [
    ...entries.map((entry) => ({
      name: entry,
      open: async () => {
        await (await tileMenuEntry(opened, entry, { exact: true })).click();
      },
    })),
  ];
  for (const action of actions) {
    await action.open();
    await openDialogs(page, 2);
    await page.keyboard.press('Escape');
    await openDialogs(page, 1);
    await expect(opened, action.name).toBeVisible();
    expect(await inSheet(), action.name).toBe(true);
    await expect(page).toHaveURL(/\/folder\/plan\/version$/);
  }
  // Full screen is the same sheet, larger: still one dialog, over the folder.
  await opened.getByRole('button', { name: 'Full screen', exact: true }).click();
  await expect(page).toHaveURL(/\/folder\/plan\/version\?full$/);
  await openDialogs(page, 1);
  await (await tileMenuEntry(opened, 'Share')).click();
  await openDialogs(page, 2);
  await page.keyboard.press('Escape');
  await openDialogs(page, 1);
  await expect(page).toHaveURL(/\?full$/);
  // Escape: the normal size, then the folder.
  await opened.getByRole('button', { name: 'Leave full screen' }).focus();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/folder\/plan\/version$/);
  await opened.getByRole('button', { name: 'Close Version' }).focus();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/folder\/plan$/);
  await openDialogs(page, 0);
});

test("\"Arrange\" in a tile's menu arranges the page the tile is on: the board, or its folder", async ({ world }) => {
  const { page, runner } = await world.user('tilearrange', { files: () => folderFiles(), viewport: { width: 1440, height: 900 } });
  await runner.connect();
  await page.goto('/folder/plan');
  // The same entry as the board's own menu.
  await tileOf(page, 'version').hover();
  const entry = await tileMenuEntry(tileOf(page, 'version'), 'Arrange');
  await expect(entry).toHaveAttribute('title', 'Move and resize tiles');
  await entry.click();
  await expect(page.locator('main[data-arranging]')).toHaveCount(1);
  await expect(page).toHaveURL(/\/folder\/plan$/);
  await expect(page.locator('h1.board-title')).toHaveText('Plan');
  // Escape ends it.
  await page.keyboard.press('Escape');
  await expect(page.locator('main[data-arranging]')).toHaveCount(0);
  // On the board, a folder's cover has it too.
  await page.goto('/');
  await coverOf(page, 'plan').hover();
  await (await tileMenuEntry(coverOf(page, 'plan'), 'Arrange')).click();
  await expect(page.locator('main[data-arranging]')).toHaveCount(1);
  await expect(page).toHaveURL(/\/$/);
});

// --- sharing a folder, step 1: its own tiles shared in one go; the folder itself is never shared ---------

/** Bob shares his Linker with everyone; Alice has Echo, Version and Bob's Linker in her folder "Family", Weather beside it, and a list "Family" with Bob on it. */
async function familyWorld(world: World, prefix: string, aliceOptions: { viewport?: { width: number; height: number }; lang?: 'de' } = {}) {
  const bob = await world.user(`${prefix}-bob-`, { name: 'Bob Example' });
  await bob.runner.connect();
  await bob.page.goto('/');
  const bobOrigin = new URL(bob.page.url()).origin;
  expect((await bob.page.request.fetch('/api/shares/linker', { method: 'PUT', headers: { origin: bobOrigin }, data: { lists: [], instance: 'view' } })).status()).toBe(200);
  const linker = `@${bob.handle}/linker`;
  const alice = await world.user(`${prefix}-alice-`, {
    name: 'Alice Example',
    viewport: aliceOptions.viewport,
    touch: aliceOptions.viewport !== undefined && aliceOptions.viewport.width < 600,
    files: () => {
      const files = boardFiles(1);
      const board = JSON.parse(files['board.json']!) as { pinned: PinnedEntry[] };
      board.pinned = [
        { folder: 'family', groupTitle: 'Family', x: 0, y: 0, w: 4, h: 3, subTiles: [{ widget: 'echo', x: 0, y: 0, w: 4, h: 2 }, { widget: 'version', x: 4, y: 0, w: 4, h: 2 }, { widget: linker, x: 8, y: 0, w: 4, h: 2 }] },
        { widget: 'weather', x: 4, y: 0, w: 4, h: 2 },
      ];
      return { ...files, 'board.json': JSON.stringify(board) };
    },
  });
  await alice.runner.connect();
  // The same hub as Bob's page, so its origin before any page of Alice's has loaded.
  const origin = bobOrigin;
  const call = async (method: string, url: string, data?: unknown) => {
    const res = await alice.page.request.fetch(url, { method, headers: { origin }, ...(data === undefined ? {} : { data }) });
    return { status: res.status(), body: JSON.parse((await res.text()) || 'null') };
  };
  // The account's language before any page of it loads: a page that finds an account without one
  // saves its own (the browser's English) once, without waiting, and that save could come after this one.
  if (aliceOptions.lang) expect((await call('PUT', '/api/me', { language: aliceOptions.lang })).status).toBe(200);
  await alice.page.goto('/');
  if (aliceOptions.lang) await expect(alice.page.locator('html')).toHaveAttribute('lang', aliceOptions.lang);
  const list = (await call('POST', '/api/lists', { name: 'Family' })).body.id as string;
  expect((await call('PUT', `/api/lists/${list}/members/${bob.handle}`)).status).toBe(200);
  return { alice, bob, call, list };
}

test('a folder made of shared tiles from the bell keeps what was moved on the board a moment before, still on its way', async ({ world }) => {
  const { alice, bob, call, list } = await familyWorld(world, 'fway');
  expect((await call('POST', '/api/shares', { widgets: ['echo', 'version'], lists: [{ id: list, access: 'view' }], persons: [], instance: false })).status).toBe(200);
  const page = bob.page;
  await page.goto('/');
  let go = (): void => {};
  const held = new Promise<void>((resolve) => (go = resolve));
  await page.route('**/api/layout', async (route) => (await held, route.continue()));
  await (await tileMenuEntry(tileOf(page, 'weather'), 'Take off the board')).click();
  await expect(tileOf(page, 'weather')).toHaveCount(0);
  await noticeOf(await openNotices(page), 'shares').getByRole('button', { name: 'Put them into a folder' }).click();
  await page.getByTestId('shared-folder').getByRole('button', { name: 'Create folder' }).click();
  go();
  const pinned = await sentLayout(bob.runner, (p) => Boolean(folderIn(p, 'family')));
  expect(folderIn(pinned, 'family')!.subTiles!.map((t) => t.widget).sort()).toEqual([`@${alice.handle}/echo`, `@${alice.handle}/version`]);
  expect(pinned.map((entry) => entry.widget)).not.toContain('weather');
});

test('a folder’s Share: one choice shares each of the owner’s own tiles in it, says first which not and why; the receiver has one notice that makes a folder of their own; a tile put in later is asked about once', async ({ world }) => {
  const { alice, bob, call, list } = await familyWorld(world, 'fsh');
  const page = alice.page;
  await page.goto('/folder/family');
  await (await tileMenuEntry(headOf(page), 'Share', { exact: true })).click();
  const dialog = page.getByTestId('folder-share');
  await expect(dialog.getByRole('heading', { level: 2 })).toHaveText('Share the tiles of “Family”');
  await expect(dialog.getByTestId('folder-share-own').locator('li')).toHaveText(['Echo', 'Version']);
  await expect(dialog.getByTestId('folder-share-left').locator('li')).toHaveText(['Linker Bob Example shares this one themself.']);
  expect(await readHint(dialog, 'Share the tiles of “Family”')).toContain('To stop sharing a tile, open its own Share.');
  const button = dialog.getByRole('button', { name: 'Share 2 tiles' });
  await expect(button).toBeDisabled();
  await dialog.locator('.share-row[data-list="Family"]').getByRole('checkbox').check();
  await button.click();
  await expect(dialog.getByRole('status')).toHaveText('2 tiles are shared with them now.');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  const shares = (await call('GET', '/api/shares')).body.widgets;
  expect(Object.keys(shares).sort()).toEqual(['echo', 'version']);
  expect(shares.echo.lists).toEqual([{ id: list, name: 'Family', access: 'view' }]);

  // Bob: one notice for both, which makes a folder of his own, named as Alice's to start with.
  await bob.page.goto('/');
  const panel = await openNotices(bob.page);
  await expect(noticeOf(panel, 'share')).toHaveCount(0);
  const notice = noticeOf(panel, 'shares');
  await expect(notice).toContainText('Alice Example shared 2 tiles with you');
  await notice.getByRole('button', { name: 'Put them into a folder' }).click();
  const made = bob.page.getByTestId('shared-folder');
  await expect(made.getByLabel('Name of the folder')).toHaveValue('Family');
  await made.getByRole('button', { name: 'Create folder' }).click();
  const pinned = await sentLayout(bob.runner, (p) => Boolean(folderIn(p, 'family')));
  expect(folderIn(pinned, 'family')!.subTiles!.map((t) => t.widget).sort()).toEqual([`@${alice.handle}/echo`, `@${alice.handle}/version`]);

  // Weather put into the folder later: asked once, and shared alike on the yes.
  await page.goto('/');
  await (await tileMenuEntry(tileOf(page, 'weather'), 'Put into folder…')).click();
  await page.getByTestId('put-into-folder').locator('.folder-choice[data-folder="family"]').click();
  const ask = page.getByTestId('share-like-folder');
  await expect(ask.getByRole('heading', { level: 2 })).toHaveText('Share “Weather” with the same people as the rest of “Family”?');
  await expect(ask).toContainText('That is Family.');
  await ask.getByRole('button', { name: 'Share it' }).click();
  await expect(ask).toHaveCount(0);
  expect((await call('GET', '/api/shares')).body.widgets.weather.lists).toEqual([{ id: list, name: 'Family', access: 'view' }]);
  // Out and in again: it is shared alike already, so nothing is asked.
  await page.goto('/folder/family');
  await expect(tileOf(page, 'weather')).toBeVisible();
  await (await tileMenuEntry(tileOf(page, 'weather'), 'Take out of Family')).click();
  await page.goto('/');
  // (Shared, its menu is longer: this entry stands behind "More…".)
  await tileOf(page, 'weather').hover();
  await (await tileMenuEntry(tileOf(page, 'weather'), 'Put into folder…')).click();
  await page.getByTestId('put-into-folder').locator('.folder-choice[data-folder="family"]').click();
  await openDialogs(page, 0);
});

test('a folder’s Share in German at a phone’s width: the dialog fits, and shares', async ({ world }) => {
  const { alice } = await familyWorld(world, 'fshde', { viewport: { width: 390, height: 844 }, lang: 'de' });
  const page = alice.page;
  await page.goto('/folder/family');
  await (await tileMenuEntry(headOf(page), G('Share'), { exact: true })).click();
  const dialog = page.getByTestId('folder-share');
  await expect(dialog.getByRole('heading', { level: 2 })).toHaveText(G('Share the tiles of “{folder}”', { folder: 'Family' }));
  await expect(dialog.getByTestId('folder-share-left')).toContainText(G('{name} shares this one themself.', { name: 'Bob Example' }));
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await dialog.locator('.share-row[data-list="Family"]').getByRole('checkbox').check();
  await dialog.getByRole('button', { name: G('Share {n} tile|Share {n} tiles', { n: 2 }) }).click();
  await expect(dialog.getByRole('status')).toHaveText(G('{n} tile is shared with them now.|{n} tiles are shared with them now.', { n: 2 }));
});
