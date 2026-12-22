// Arrange mode and edits from the page, end to end: by pointer and by keyboard,
// the layout reaching the fake runner, which writes and commits it like the real one; nothing on the
// board is taken off here (add-tile.spec.ts), while the page's own arrangement takes its tiles off and
// puts them back from its tray; and an edit that fails going back.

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

const layer = (page: Page, widget: string) => page.locator(`.arrange-layer[data-widget="${widget}"]`);

test('a tile dragged onto another pushes it down, and the layout reaches the runner and its history', async ({ world }) => {
  const { page, runner } = await arranging(world, 'arr');
  // The frames are there, under a layer that takes the pointer.
  await expect(page.locator('.grid[data-arranging] .widget-frame').first()).toHaveCSS('pointer-events', 'none');

  const from = (await layer(page, 'version').boundingBox())!;
  const to = (await layer(page, 'echo').boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 });
  // While dragging: a dashed outline where it lands, and Echo already made room.
  await expect(page.locator('.arrange-target')).toBeVisible();
  expect(await placeOf(page, 'echo')).toEqual({ x: 0, y: 2, w: 4, h: 2 });
  await page.mouse.up();

  const expected = [
    { widget: 'echo', x: 0, y: 2, w: 4, h: 2 },
    { widget: 'version', x: 0, y: 0, w: 4, h: 2 },
    { widget: 'weather', x: 8, y: 0, w: 4, h: 2 },
    { widget: 'linker', x: 0, y: 4, w: 6, h: 2 },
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
  expect(await placeOf(page, 'linker')).toEqual({ x: 0, y: 4, w: 6, h: 2 });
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
  await layer(page, 'weather').focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Shift+ArrowLeft');
  await expect(layer(page, 'weather')).toBeFocused();
  await expect(page.locator('.arrange-bar [aria-live]')).toHaveText('Weather: column 9, row 2, 3 wide and 2 high.');
  expect(await placeOf(page, 'weather')).toEqual({ x: 8, y: 1, w: 3, h: 2 });

  await layer(page, 'linker').focus();
  await page.keyboard.press('Delete');
  await page.keyboard.press('ArrowDown');
  // Arrange moves and sizes: no button that removes, no list of the tiles that are off.
  await expect(page.locator('.arrange-remove, .arrange-tray')).toHaveCount(0);
  await expect(page.locator('.arrange-bar')).not.toContainText('Delete');

  const expected = [
    { widget: 'echo', x: 0, y: 0, w: 4, h: 2 },
    { widget: 'version', x: 4, y: 0, w: 4, h: 2 },
    { widget: 'weather', x: 8, y: 1, w: 3, h: 2 },
    { widget: 'linker', x: 0, y: 3, w: 6, h: 2 },
  ];
  await expect.poll(() => pinnedOf(runner)).toEqual(expected);
  // Escape leaves arrange mode.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('region', { name: 'Arranging the board' })).toHaveCount(0);
  expect(await placeOf(page, 'linker')).toEqual({ x: 0, y: 3, w: 6, h: 2 });
});

test('an edit the workspace does not make goes back, and the board says so', async ({ world }) => {
  const { page, runner } = await arranging(world, 'fai', {
    onEdit: async () => ({ ok: false, message: 'board.json could not be written.' }),
  });
  await layer(page, 'echo').focus();
  await page.keyboard.press('ArrowDown');
  expect(await placeOf(page, 'echo')).toEqual({ x: 0, y: 1, w: 4, h: 2 });
  await runner.waitForTrigger('board-edit');
  await expect(page.getByRole('alert').filter({ hasText: 'The new arrangement was not saved' })).toContainText('board.json could not be written.');
  expect(await placeOf(page, 'echo')).toEqual({ x: 0, y: 0, w: 4, h: 2 });
  expect(pinnedOf(runner).find((e) => e.widget === 'echo')).toEqual({ widget: 'echo', x: 0, y: 0, w: 4, h: 2 });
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

const closeGaps = (page: Page, name = 'Close gaps') => page.getByRole('region', { name: /^Arranging|anordnen$/ }).getByRole('button', { name, exact: true });

test('close gaps: after the top tiles are taken off, the tiles below move up, in their columns and at their size, and stay there after a reload', async ({ world }) => {
  const { page, runner } = await arranging(world, 'gap');
  // The board has no gap: nothing to close.
  await expect(closeGaps(page)).toBeDisabled();
  await expect(closeGaps(page)).toHaveAttribute('title', 'There is no gap to close');

  await page.getByRole('button', { name: 'Done' }).click();
  await takeOff(page.locator('.tile[data-widget="echo"]'));
  await chooseInMenu(page, 'Arrange');
  // Linker still sits below Version.
  await expect(closeGaps(page)).toBeDisabled();
  await page.getByRole('button', { name: 'Done' }).click();
  await takeOff(page.locator('.tile[data-widget="version"]'));
  // Off the board, and nothing else has moved by itself.
  expect(await placeOf(page, 'linker')).toEqual({ x: 0, y: 2, w: 6, h: 2 });
  await chooseInMenu(page, 'Arrange');
  await expect(closeGaps(page)).toBeEnabled();
  await expect(closeGaps(page)).toHaveAttribute('title', 'Moves every tile up as far as it goes; columns and sizes stay as they are');

  await closeGaps(page).click();
  await expect(page.locator('.arrange-bar [aria-live]')).toHaveText('1 tile moved up.');
  expect(await placeOf(page, 'linker')).toEqual({ x: 0, y: 0, w: 6, h: 2 });
  expect(await placeOf(page, 'weather')).toEqual({ x: 8, y: 0, w: 4, h: 2 });
  await expect(closeGaps(page)).toBeDisabled();

  const expected = [
    { widget: 'weather', x: 8, y: 0, w: 4, h: 2 },
    { widget: 'linker', x: 0, y: 0, w: 6, h: 2 },
  ];
  await expect.poll(() => pinnedOf(runner)).toEqual(expected);
  await page.getByRole('button', { name: 'Done' }).click();
  await page.reload();
  await expect(page.locator('.tile[data-widget="linker"]')).toBeVisible();
  expect(await placeOf(page, 'linker')).toEqual({ x: 0, y: 0, w: 6, h: 2 });
});

test("the page's own arrangement: Delete takes its tiles off and the tray puts one back, close gaps moves them up, the board stays", async ({ world, server }) => {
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
  await expect(closeGaps(page)).toBeDisabled();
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
  await closeGaps(page).click();
  expect(await placeOf(page, 'linker')).toEqual({ x: 0, y: 0, w: 6, h: 2 });
  await page.getByRole('button', { name: 'Done' }).click();
  const edit = await runner.waitForTrigger('board-edit', (t) => t.page?.pinned.length === 1);
  expect(edit.page?.pinned).toEqual([{ widget: 'linker', x: 0, y: 0, w: 6, h: 2 }]);
  // The board keeps its own arrangement.
  expect(pinnedOf(runner).find((e) => e.widget === 'linker')).toEqual({ widget: 'linker', x: 0, y: 2, w: 6, h: 2 });
});

test('close gaps in German, on a laptop: the button and Done both fit the head of the bar', async ({ world }) => {
  const { page, runner } = await world.user('gapde', { viewport: { width: 1024, height: 768 } });
  await runner.connect();
  await page.goto('/');
  const origin = new URL(page.url()).origin;
  // The first page saves the browser's language for the account; German after that.
  await expect.poll(async () => ((await (await page.request.get(`${origin}/api/me`)).json()) as { language: string | null }).language).not.toBeNull();
  expect((await page.request.fetch(`${origin}/api/me`, { method: 'PUT', headers: { origin }, data: { language: 'de' } })).status()).toBe(200);
  await page.goto('/?arrange=board');
  await expect(page.getByRole('region', { name: 'Board anordnen' })).toBeVisible();
  const button = closeGaps(page, 'Lücken schließen');
  await expect(button).toHaveAttribute('title', 'Es gibt keine Lücke zu schließen');
  await page.getByRole('button', { name: 'Fertig' }).click();
  for (const widget of ['echo', 'version']) await takeOff(page.locator(`.tile[data-widget="${widget}"]`));
  await chooseInMenu(page, 'Anordnen');
  await expect(button).toHaveAttribute('title', 'Schiebt jede Kachel so weit nach oben, wie es geht; Spalten und Größen bleiben, wie sie sind');
  for (const name of ['Lücken schließen', 'Fertig']) {
    const box = (await page.locator('.arrange-head').getByRole('button', { name, exact: true }).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(1024);
    expect(box.height).toBeLessThan(40);
  }
  await button.click();
  await expect(page.locator('.arrange-bar [aria-live]')).toHaveText('1 Kachel ist nach oben gerückt.');
  await expect.poll(() => pinnedOf(runner).find((e) => e.widget === 'linker')).toEqual({ widget: 'linker', x: 0, y: 0, w: 6, h: 2 });
});
