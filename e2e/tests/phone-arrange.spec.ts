// Arranging on a phone held upright (390 pixels wide, a touch screen): Arrange is in the account menu
// and a tile's menu; each entry of the column moves up and down with buttons and a tile goes off the
// board; "Tiles not on the board" puts one back at the end of the column. The order is the phone's own,
// kept as `phone` on each entry of board.json: it survives a reload, and the wide board's places stay
// as they were. A folder's tiles have a column of their own. Nothing scrolls sideways, in German too.

import type { Page } from '@playwright/test';
import type { FakeRunner, PinnedEntry } from '../support/fake-runner.ts';
import { boardFiles, expect, test, type World } from '../support/server.ts';
import { chooseInMenu, tileMenuEntry } from '../support/menu.ts';
import { sideways } from '../support/page.ts';

const PHONE = { width: 390, height: 844 };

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

test('on a phone: Arrange moves tiles up and down in the column, takes one off and puts it back at the end; the order survives a reload and the wide board stays as it was', async ({ world }) => {
  const { page, runner } = await onPhone(world, 'pharr');
  expect(await column(page)).toEqual(['echo', 'version', 'weather', 'linker']);

  // In a tile's menu, and in the account menu, with what it does on a phone.
  const entry = await tileMenuEntry(page.locator('.tile[data-widget="weather"]'), 'Arrange');
  await expect(entry).toBeEnabled();
  await expect(entry).toHaveAttribute('title', 'Move tiles up and down, take them off and put them back');
  await page.keyboard.press('Escape');
  await chooseInMenu(page, 'Arrange');
  const bar = page.getByRole('region', { name: 'Arranging the board' });
  await expect(bar).toContainText('The arrows move a tile up or down.');
  // Nothing of the wide grid: no gaps to close, no layer to drag, no corner to resize.
  await expect(bar.getByRole('button', { name: 'Close gaps' })).toHaveCount(0);
  await expect(page.locator('.arrange-layer, .arrange-resize')).toHaveCount(0);

  // The first has no way up, the last none down; each button takes a finger.
  await expect(button(page, 'Move Echo up')).toHaveCount(0);
  await expect(button(page, 'Move Linker down')).toHaveCount(0);
  for (const name of ['Move Echo down', 'Move Version up', 'Take Weather off the board']) {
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

  // Off the board, and back from the tray: at the end of the column, and where the wide form puts it.
  await button(page, 'Take Weather off the board').click();
  expect(await column(page)).toEqual(['version', 'echo', 'linker']);
  const tray = page.getByLabel('Tiles not on the board');
  await tray.scrollIntoViewIfNeeded();
  await tray.getByRole('button', { name: 'Put Weather on the board' }).click();
  await expect(tray.getByText('Every tile is on the board.')).toBeVisible();
  expect(await column(page)).toEqual(['version', 'echo', 'linker', 'weather']);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await expect
    .poll(() => pinnedOf(runner).find((e) => e.widget === 'weather'))
    .toEqual({ widget: 'weather', x: 8, y: 0, w: 4, h: 2, phone: 3 });

  await button(page, 'Done').click();
  await expect(page.getByRole('region', { name: 'Arranging the board' })).toHaveCount(0);
  await expect(page.locator('.arrange-phone')).toHaveCount(0);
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

test('on a phone: a folder is one entry of the column to move, and in the open folder its tiles move, go off the board and come back at its end', async ({ world }) => {
  const { page, runner } = await onPhone(world, 'phfold', folderFiles);
  expect(await column(page)).toEqual(['folder:plan', 'weather', 'linker']);
  await chooseInMenu(page, 'Arrange');
  // A folder moves, and is not taken off here (its own menu dissolves it).
  await expect(page.getByRole('group', { name: 'Folder Plan' })).toBeVisible();
  await expect(button(page, 'Take Plan off the board')).toHaveCount(0);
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
  await expect(page.locator('.arrange-bar')).toContainText('Arranging the folder “Plan”.');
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

  // Off the board, then back into the folder from the tray: at the end of its column.
  await button(page, 'Take Version off the board').click();
  expect(await column(page)).toEqual(['echo']);
  await page.getByLabel('Tiles not on the board').getByRole('button', { name: 'Put Version on the board' }).click();
  expect(await column(page)).toEqual(['echo', 'version']);
  await expect.poll(() => pinnedOf(runner).find((e) => e.folder === 'plan')?.subTiles?.map((s) => [s.widget, s.phone])).toEqual([
    ['echo', 0],
    ['version', 1],
  ]);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await button(page, 'Done').click();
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
  await expect(bar).toContainText('Die Pfeile schieben eine Kachel nach oben oder unten.');
  await expect(bar.getByRole('button', { name: 'Lücken schließen' })).toHaveCount(0);
  await expect(button(page, 'Version nach oben schieben')).toHaveAttribute('title', 'Nach oben');
  await expect(button(page, 'Weather vom Board nehmen')).toBeVisible();
  await button(page, 'Echo nach unten schieben').click();
  expect(await column(page)).toEqual(['version', 'echo', 'weather', 'linker']);
  await expect(bar.locator('p[aria-live]')).toHaveText('Echo: Platz 2 von 4.');
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  await expect.poll(() => pinnedOf(runner).find((e) => e.widget === 'echo')?.phone).toBe(1);
  await button(page, 'Fertig').click();
});
