// Arrange mode and edits from the page, end to end: by pointer and by keyboard, one step back after the other,
// the layout reaching the fake runner, which writes and commits it like the real one; tiles are taken off the
// board from their own menu (add-tile.spec.ts), while the page's own arrangement takes its tiles off and
// puts them back from its tray; and an edit that fails going back. Where the others go is in shell/test/arranging.test.ts.

import type { Page } from '@playwright/test';
import type { FakeRunner } from '../support/fake-runner.ts';
import { expect, test, type UserOptions, type World } from '../support/server.ts';
import { chooseInMenu, menuEntry, takeOff } from '../support/menu.ts';

type Rect = { x: number; y: number; w: number; h: number };

/** Where a pinned tile is on the grid, from its cell. */
async function placeOf(page: Page, widget: string): Promise<Rect> {
  return page.locator(`.cell:has(> article[data-widget="${widget}"])`).evaluate((cell) => {
    const value = (name: string) => Number((cell as HTMLElement).style.getPropertyValue(name));
    return { x: value('--x') - 1, y: value('--y') - 1, w: value('--w'), h: value('--h') };
  });
}

function pinnedOf(runner: FakeRunner): (Rect & { widget: string })[] {
  return (JSON.parse(runner.draft['board.json'] ?? '{}') as { pinned: (Rect & { widget: string })[] }).pinned;
}

async function arranging(world: World, prefix: string, options: UserOptions = {}) {
  const user = await world.user(prefix, options);
  await user.runner.connect();
  const { page } = user;
  await page.goto('/');
  await expect(page.locator('.tile[data-widget="version"] iframe')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Today' })).toBeVisible();
  await chooseInMenu(page, 'Arrange');
  await expect(page.getByRole('region', { name: 'Arranging the board' })).toBeVisible();
  // Today is the board's, not a tile: it is not there to be arranged.
  await expect(page.getByRole('region', { name: 'Today' })).toHaveCount(0);
  return user;
}

const undo = (page: Page) => page.locator('.arrange-head').getByRole('button', { name: 'Undo', exact: true });
const layer = (page: Page, widget: string) => page.locator(`.arrange-layer[data-widget="${widget}"]`);

test('a tile dragged onto one of its size changes places with it, and the layout reaches the runner and its history', async ({ world }) => {
  const { page, runner } = await arranging(world, 'arr');
  // The frames are there, under a layer that takes the pointer.
  await expect(page.locator('.grid[data-arranging] .widget-frame').first()).toHaveCSS('pointer-events', 'none');

  const from = (await layer(page, 'version').boundingBox())!;
  const to = (await layer(page, 'echo').boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  // While dragging: a dashed outline where it lands, and Echo is where Version was.
  await expect(page.locator('.arrange-target')).toBeVisible();
  expect(await placeOf(page, 'echo')).toEqual({ x: 4, y: 0, w: 4, h: 2 });
  await page.mouse.up();

  const expected = [
    { widget: 'echo', x: 4, y: 0, w: 4, h: 2 },
    { widget: 'version', x: 0, y: 0, w: 4, h: 2 },
    { widget: 'weather', x: 8, y: 0, w: 4, h: 2 },
    { widget: 'linker', x: 0, y: 2, w: 6, h: 2 },
  ];
  const trigger = await runner.waitForTrigger('board-edit');
  expect(trigger.layout).toEqual({ pinned: expected });
  await expect.poll(() => pinnedOf(runner)).toEqual(expected);
  // The runner uploads the draft first and may commit a moment later.
  await expect.poll(() => runner.head?.message).toBe('Rearrange the board');

  // Done: the board stays as arranged, from the runner's upload, also after a reload.
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.locator('.arrange-layer')).toHaveCount(0);
  await page.reload();
  expect(await placeOf(page, 'version')).toEqual({ x: 0, y: 0, w: 4, h: 2 });
  expect(await placeOf(page, 'linker')).toEqual({ x: 0, y: 2, w: 6, h: 2 });
});

test('Escape puts a dragged tile back and keeps arranging; at the lower edge the page scrolls and the tile stays under the pointer', async ({ world }) => {
  const { page } = await arranging(world, 'esc', { viewport: { width: 1280, height: 520 } });
  const pick = async (widget: string) => {
    const box = (await layer(page, widget).boundingBox())!;
    const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    return at;
  };
  const middle = async (widget: string) => {
    const box = (await layer(page, widget).boundingBox())!;
    return box.y + box.height / 2;
  };
  const { x } = await pick('echo');
  await page.mouse.move(x, 515, { steps: 8 });
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(40);
  await expect.poll(() => middle('echo')).toBeCloseTo(515, -1);
  // No further than the board: held at the edge, the page comes to rest.
  await page.waitForTimeout(1500);
  const rest = await page.evaluate(() => window.scrollY);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.scrollY)).toBe(rest);
  await page.keyboard.press('Escape');
  await expect(page.locator('.cell[data-moving]')).toHaveCount(0);
  await page.mouse.up();
  await expect(page.getByRole('region', { name: 'Arranging the board' })).toBeVisible();
  expect(await placeOf(page, 'echo')).toEqual({ x: 0, y: 0, w: 4, h: 2 });
  await expect(undo(page)).toHaveAttribute('aria-disabled', 'true');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('region', { name: 'Arranging the board' })).toHaveCount(0);
});

test("a tile's own menu works while arranging, and Undo takes back what was done, one change after the other", async ({ world }) => {
  const { page, runner } = await arranging(world, 'und');
  await expect(undo(page)).toHaveAttribute('title', 'There is no change to undo');
  await layer(page, 'version').focus();
  await page.keyboard.press('ArrowRight');
  expect(await placeOf(page, 'version')).toEqual({ x: 8, y: 0, w: 4, h: 2 });
  await page.getByRole('button', { name: 'More for Echo' }).click();
  await page.getByRole('menuitem', { name: 'Take off the board' }).click();
  await expect(layer(page, 'echo')).toHaveCount(0);
  await expect.poll(() => pinnedOf(runner).some((entry) => entry.widget === 'echo')).toBe(false);

  await undo(page).click();
  await expect(layer(page, 'echo')).toBeVisible();
  await expect(page.locator('.arrange-bar [aria-live]')).toHaveText('The last change is undone.');
  expect(await placeOf(page, 'version')).toEqual({ x: 8, y: 0, w: 4, h: 2 });
  await page.keyboard.press('ControlOrMeta+z');
  expect(await placeOf(page, 'version')).toEqual({ x: 4, y: 0, w: 4, h: 2 });
  await expect(undo(page)).toHaveAttribute('aria-disabled', 'true');
  // It keeps the focus, and presses of it do nothing now.
  await expect(undo(page)).toBeFocused();
  await expect.poll(() => pinnedOf(runner)).toEqual([
    { widget: 'echo', x: 0, y: 0, w: 4, h: 2 },
    { widget: 'version', x: 4, y: 0, w: 4, h: 2 },
    { widget: 'weather', x: 8, y: 0, w: 4, h: 2 },
    { widget: 'linker', x: 0, y: 2, w: 6, h: 2 },
  ]);
});

test('a corner dragged resizes a tile, at least 2 by 1', async ({ world }) => {
  const { page, runner } = await arranging(world, 'res');
  const handle = layer(page, 'weather').locator('.arrange-resize');
  const box = (await handle.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  // Far to the left and up: it stops at the minimum size.
  await page.mouse.move(box.x - 900, box.y - 600, { steps: 10 });
  await expect(layer(page, 'weather').locator('.arrange-size')).toHaveText('2 × 1');
  await page.mouse.up();
  await expect.poll(() => pinnedOf(runner).find((e) => e.widget === 'weather')).toEqual({ widget: 'weather', x: 8, y: 0, w: 2, h: 1 });
});

test('with the keyboard: arrows move, Shift and arrows resize, and Delete takes nothing off the board', async ({ world }) => {
  const { page, runner } = await arranging(world, 'key');
  await layer(page, 'version').focus();
  // Below Linker, which reaches under it.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(layer(page, 'version')).toBeFocused();
  await expect(page.locator('.arrange-bar [aria-live]')).toHaveText('Version: column 5, row 5, 3 wide and 2 high.');
  expect(await placeOf(page, 'version')).toEqual({ x: 4, y: 4, w: 3, h: 2 });

  await layer(page, 'weather').focus();
  await page.keyboard.press('Delete');
  await page.keyboard.press('ArrowLeft');
  // Arrange moves and sizes: no button that removes, no list of the tiles that are off.
  await expect(page.locator('.arrange-remove, .arrange-tray')).toHaveCount(0);
  await expect(page.locator('.arrange-bar')).not.toContainText('Delete');

  const expected = [
    { widget: 'echo', x: 0, y: 0, w: 4, h: 2 },
    { widget: 'version', x: 4, y: 4, w: 3, h: 2 },
    { widget: 'weather', x: 7, y: 0, w: 4, h: 2 },
    { widget: 'linker', x: 0, y: 2, w: 6, h: 2 },
  ];
  await expect.poll(() => pinnedOf(runner)).toEqual(expected);
  // Escape leaves arrange mode.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('region', { name: 'Arranging the board' })).toHaveCount(0);
  expect(await placeOf(page, 'version')).toEqual({ x: 4, y: 4, w: 3, h: 2 });
});

test('an edit the workspace does not make goes back, and the board says so', async ({ world }) => {
  const { page, runner } = await arranging(world, 'fai', {
    onEdit: async () => ({ ok: false, message: 'board.json could not be written.' }),
  });
  await layer(page, 'echo').focus();
  await page.keyboard.press('ArrowDown');
  expect(await placeOf(page, 'echo')).toEqual({ x: 0, y: 4, w: 4, h: 2 });
  await runner.waitForTrigger('board-edit');
  await expect(page.getByRole('alert').filter({ hasText: 'The new arrangement was not saved' })).toContainText('board.json could not be written.');
  expect(await placeOf(page, 'echo')).toEqual({ x: 0, y: 0, w: 4, h: 2 });
  expect(pinnedOf(runner).find((e) => e.widget === 'echo')).toEqual({ widget: 'echo', x: 0, y: 0, w: 4, h: 2 });
  // Nothing was changed, so there is nothing to take back.
  await expect(undo(page)).toHaveAttribute('aria-disabled', 'true');
});

test('arranging needs the workspace, on a phone too (phone-arrange.spec.ts arranges there)', async ({ world }) => {
  const { page, runner } = await world.user('nar', { viewport: { width: 390, height: 844 } });
  await runner.connect();
  await page.goto('/');
  await expect(page.locator('.tile[data-widget="echo"]')).toBeVisible();
  const entry = await menuEntry(page, 'Arrange');
  await expect(entry).toBeEnabled();
  await runner.disconnect();
  await expect(entry).toBeDisabled();
  await expect(entry).toHaveAttribute('title', /offline/);
});

test('the board has no gaps: after the top tiles are taken off, the tiles below move up by themselves, in their columns and at their size, and stay there after a reload', async ({ world }) => {
  const { page, runner } = await world.user('gap');
  await runner.connect();
  await page.goto('/');
  await takeOff(page.locator('.tile[data-widget="echo"]'));
  // Linker still sits below Version.
  expect(await placeOf(page, 'linker')).toEqual({ x: 0, y: 2, w: 6, h: 2 });
  await takeOff(page.locator('.tile[data-widget="version"]'));
  await expect.poll(() => placeOf(page, 'linker')).toEqual({ x: 0, y: 0, w: 6, h: 2 });
  expect(await placeOf(page, 'weather')).toEqual({ x: 8, y: 0, w: 4, h: 2 });
  await expect.poll(() => pinnedOf(runner)).toEqual([
    { widget: 'weather', x: 8, y: 0, w: 4, h: 2 },
    { widget: 'linker', x: 0, y: 0, w: 6, h: 2 },
  ]);
  await page.reload();
  await expect(page.locator('.tile[data-widget="linker"]')).toBeVisible();
  expect(await placeOf(page, 'linker')).toEqual({ x: 0, y: 0, w: 6, h: 2 });
});

test("the page's own arrangement: Delete takes its tiles off, which the others close up behind, the tray puts one back, the board stays", async ({ world, server }) => {
  const { page, runner } = await world.user('gappage');
  await runner.connect();
  const put = async (path: string, data: unknown) => {
    const res = await page.request.fetch(`${server.url}${path}`, { method: 'PUT', headers: { origin: server.url, 'content-type': 'application/json' }, data: JSON.stringify(data) });
    expect(res.status()).toBe(200);
  };
  await put('/api/me/page', { enabled: true });
  for (const widget of ['echo', 'version', 'linker']) await put(`/api/shares/${widget}`, { lists: [], instance: false, page: true });
  await page.goto('/?arrange=page');
  await expect(page.getByRole('region', { name: 'Arranging the page' })).toBeVisible();
  await expect(page.locator('.arrange-layer')).toHaveCount(3);
  for (const widget of ['echo', 'version']) {
    await layer(page, widget).focus();
    await page.keyboard.press('Delete');
  }
  await expect(page.locator('.arrange-layer')).toHaveCount(1);
  // The focus stays near: on the tile that is left, and in the tray on the next one to put back.
  await expect(layer(page, 'linker')).toBeFocused();
  const tray = page.getByLabel('Tiles not on the page');
  await tray.getByRole('button', { name: 'Put Echo on the page' }).press('Enter');
  await expect(tray.getByRole('button', { name: 'Put Version on the page' })).toBeFocused();
  await expect(page.locator('.arrange-layer')).toHaveCount(2);
  await layer(page, 'echo').focus();
  await page.keyboard.press('Delete');
  expect(await placeOf(page, 'linker')).toEqual({ x: 0, y: 0, w: 6, h: 2 });
  await page.getByRole('button', { name: 'Done' }).click();
  const edit = await runner.waitForTrigger('board-edit', (t) => t.page?.pinned.length === 1);
  expect(edit.page?.pinned).toEqual([{ widget: 'linker', x: 0, y: 0, w: 6, h: 2 }]);
  // The board keeps its own arrangement.
  expect(pinnedOf(runner).find((e) => e.widget === 'linker')).toEqual({ widget: 'linker', x: 0, y: 2, w: 6, h: 2 });
});

test('the bar in German, on a laptop: Undo and Done both fit its head', async ({ world }) => {
  const { page, runner } = await world.user('gapde', { viewport: { width: 1024, height: 768 } });
  await runner.connect();
  await page.goto('/');
  const origin = new URL(page.url()).origin;
  // The first page saves the browser's language for the account; German after that.
  await expect.poll(async () => ((await (await page.request.get(`${origin}/api/me`)).json()) as { language: string | null }).language).not.toBeNull();
  expect((await page.request.fetch(`${origin}/api/me`, { method: 'PUT', headers: { origin }, data: { language: 'de' } })).status()).toBe(200);
  await page.goto('/?arrange=board');
  await expect(page.getByRole('region', { name: 'Board anordnen' })).toBeVisible();
  for (const name of ['Rückgängig', 'Fertig']) {
    const box = (await page.locator('.arrange-head').getByRole('button', { name, exact: true }).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(1024);
    expect(box.height).toBeLessThan(40);
  }
});
