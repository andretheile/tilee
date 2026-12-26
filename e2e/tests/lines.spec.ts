// "One line each", where it draws the board in another way than the other looks: a list with one line a
// tile, in the order of the phone's column; what is due today open beside it; an opened tile in that
// place, with the list in reach; arranging, which orders the list on a desk too. No tile's page starts
// again for any of it.

import type { Locator, Page } from '@playwright/test';
import { hexToRgb, resolveTheme, themeBase } from '../../shell/src/shared/theme.ts';
import { adjustLook, chooseInMenu, openSetting, readHint, tileMenuEntry } from '../support/menu.ts';
import { fitsWidth } from '../support/page.ts';
import { apiCall, boardFiles, claudeReady, expect, frame, test, type World } from '../support/server.ts';

const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

const dueDay = () => new Date().toLocaleDateString('en-CA');
const until = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

/** A tile with a form of one line, and one that has none and is cut off there. */
const LINE = '<!doctype html><html lang="en"><head><meta charset="utf-8"><style>.list{height:150px}@media (max-height: 100px){.list{display:none}}</style></head><body><p id="line">12 things</p><div class="list t-panel">list</div></body></html>';
const TALL = `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body>${[1, 2, 3, 4, 5].map((n) => `<p>paragraph ${n}</p>`).join('')}</body></html>`;

function onLines(world: World, prefix: string, size: { width: number; height: number }) {
  const files = () => {
    const board = boardFiles(1);
    const manifest = (title: string) => JSON.stringify({ version: 1, title, size: { w: 4, h: 2 } });
    const { pinned } = JSON.parse(board['board.json']!) as { pinned: object[] };
    return {
      ...board,
      'theme.json': JSON.stringify({ ...themeBase('lines'), mode: 'light' }),
      'widgets/things/index.html': LINE,
      'widgets/things/widget.json': manifest('Things'),
      'widgets/tall/index.html': TALL,
      'widgets/tall/widget.json': manifest('Tall'),
      'board.json': JSON.stringify({ version: 1, title: 'Lines', pinned: [...pinned, { widget: 'things', x: 0, y: 4, w: 4, h: 2 }, { widget: 'tall', x: 4, y: 4, w: 4, h: 2 }] }),
    };
  };
  return claudeReady(world, prefix, { viewport: size, touch: size === PHONE, files });
}

const cell = (page: Page, widget: string) => page.locator('.cell', { has: page.locator(`[data-zone="pinned"][data-widget="${widget}"]`) });
const sheet = (page: Page) => page.locator('dialog.tile-sheet[open]');
const box = async (part: Locator) => (await part.boundingBox())!;
/** The tiles that stand open, and those that are a line, from the top. */
const shown = (page: Page, which: 'open' | 'lines') =>
  page.locator(`.grid[data-list] > .cell${which === 'open' ? ':not([data-line])' : '[data-line]'}`).evaluateAll((cells) =>
    cells
      .sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top)
      .map((one) => one.querySelector<HTMLElement>('.tile')!.dataset.widget),
  );
/** Sets a mark in a tile's page: gone when the page starts again. */
const mark = (page: Page, widget: string) => frame(page, widget).locator('body').evaluate((body) => void (body.dataset.mark = 'same'));
const isSame = (page: Page, widget: string) => expect(frame(page, widget).locator('body')).toHaveAttribute('data-mark', 'same');

test('one line a tile at the left, what is due today open at the right, chosen when the page comes back and never while someone looks', async ({ world, server }) => {
  const { page } = await onLines(world, 'lineslist', DESK);
  // Nothing is due: the first two of the list stand open.
  await expect(cell(page, 'things')).toHaveAttribute('data-line', '');
  expect(await shown(page, 'open')).toEqual(['echo', 'version']);
  expect(await shown(page, 'lines')).toEqual(['weather', 'linker', 'things', 'tall']);
  const day = await box(page.locator('section.today'));
  for (const widget of ['weather', 'linker', 'things', 'tall']) {
    const line = await box(cell(page, widget));
    expect(line.x + line.width, widget).toBeLessThanOrEqual(720);
    expect(line.y, widget).toBeGreaterThanOrEqual(day.y + day.height - 1);
    expect(line.height, widget).toBeCloseTo(54, 0);
  }
  for (const widget of ['echo', 'version']) expect((await box(cell(page, widget))).x, widget).toBeGreaterThanOrEqual(720);

  for (const widget of ['echo', 'version', 'things']) await mark(page, widget);
  expect(await apiCall(page, server, 'PUT', '/api/now-lines', { widget: 'things', lines: [{ text: 'Count the things', until: until(5), due: dueDay() }] })).toBe(200);
  expect(await apiCall(page, server, 'PUT', '/api/now-lines', { widget: 'weather', lines: [{ text: 'Rain at one', until: until(5) }] })).toBe(200);
  // Today says both; the tiles stay where they are.
  await expect(page.locator('section.today .today-line-text')).toHaveText(['Count the things']);
  await expect(cell(page, 'weather')).toContainText('Rain at one');
  expect(await shown(page, 'open')).toEqual(['echo', 'version']);
  // The page out of sight and back.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(cell(page, 'things')).not.toHaveAttribute('data-line');
  expect(await shown(page, 'open')).toEqual(['things', 'weather']);
  expect(await shown(page, 'lines')).toEqual(['echo', 'version', 'linker', 'tall']);
  // The open tile says it itself now.
  await expect(page.locator('section.today .today-line-text')).toHaveCount(0);
  for (const widget of ['echo', 'version', 'things']) await isSame(page, widget);
});

test('a line shows the tile\'s own form of one line, or what it says in Today, or "Open"', async ({ world, server }) => {
  const { page } = await onLines(world, 'lineswords', DESK);
  const body = (widget: string) => cell(page, widget).locator('.tile-body');
  const words = (widget: string) => cell(page, widget).locator('.tile-line-words');
  await expect(body('things')).toHaveAttribute('data-line', 'drawn');
  await expect(body('things')).toHaveCSS('visibility', 'visible');
  await expect(words('things')).toBeHidden();
  // Its line stands in the middle of the board's.
  const [line, text] = await Promise.all([box(cell(page, 'things')), box(frame(page, 'things').locator('#line'))]);
  expect(Math.abs(line.y + line.height / 2 - (text.y + text.height / 2))).toBeLessThanOrEqual(2);

  await expect(body('tall')).toHaveAttribute('data-line', 'cut');
  await expect(body('tall')).toHaveCSS('visibility', 'hidden');
  await expect(words('tall')).toHaveText('Open');
  await expect(words('tall')).toBeVisible();
  expect(await apiCall(page, server, 'PUT', '/api/now-lines', { widget: 'tall', lines: [{ text: 'Five paragraphs to read', until: until(5) }] })).toBe(200);
  await expect(words('tall')).toHaveText('Five paragraphs to read');
});

test('a tile opens beside the list; a press on another line opens that one in its place, Back and a press beside the lines close it', async ({ world }) => {
  const { page } = await onLines(world, 'linesopen', DESK);
  // Anywhere on the line.
  await cell(page, 'things').click({ position: { x: 500, y: 27 } });
  await expect(page).toHaveURL(/\/widget\/things$/);
  const own = await box(sheet(page));
  expect(own).toMatchObject({ x: 720, y: 0, width: 720, height: 900 });
  await expect(sheet(page).getByRole('heading', { name: 'Things' })).toBeVisible();
  await expect(cell(page, 'things')).toHaveAttribute('data-opened', '');
  await mark(page, 'linker');

  const other = await box(cell(page, 'linker'));
  await page.mouse.click(other.x + 300, other.y + 20);
  await expect(page).toHaveURL(/\/widget\/linker$/);
  await expect(sheet(page).getByRole('heading', { name: 'Linker' })).toBeVisible();
  await expect(cell(page, 'things')).not.toHaveAttribute('data-opened');
  await isSame(page, 'linker');
  // The same line again: it stays.
  await page.mouse.click(other.x + 300, other.y + 20);
  await expect(sheet(page).getByRole('heading', { name: 'Linker' })).toBeVisible();

  await page.goBack();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  await expect(cell(page, 'linker').locator('.tile-title-button')).toBeFocused();

  await cell(page, 'things').click();
  await expect(sheet(page)).toBeVisible();
  await page.mouse.click(300, 90);
  await expect(sheet(page)).toHaveCount(0);

  // By its address, and Escape.
  await page.goto('/widget/tall');
  await expect(sheet(page).getByRole('heading', { name: 'Tall' })).toBeVisible();
  expect((await box(sheet(page))).x).toBe(720);
  await page.keyboard.press('Escape');
  await expect(sheet(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
});

test('arranging orders the list on a desk too, and leaves the places of the other looks', async ({ world }) => {
  const { page, runner } = await onLines(world, 'linesorder', DESK);
  await mark(page, 'things');
  const before = JSON.parse(runner.head!.files['board.json']!) as { pinned: { widget: string; x: number; y: number; w: number; h: number }[] };
  await chooseInMenu(page, 'Arrange');
  expect(await readHint(page.locator('.arrange-bar'), 'Arranging the board')).toContain('The list and narrow screens such as a phone have this order; the places other looks show on a wide screen stay as they are.');
  await expect(page.locator('.arrange-bar').getByRole('button', { name: 'Close gaps' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Move Things up' }).click();
  await page.getByRole('button', { name: 'Move Things up' }).click();
  await page.locator('.arrange-bar').getByRole('button', { name: 'Done' }).click();
  const edit = await runner.waitForTrigger('board-edit', (t) => Boolean(t.layout));
  const place = ({ widget, x, y, w, h }: { widget?: string; x: number; y: number; w: number; h: number }) => ({ widget, x, y, w, h });
  expect(edit.layout!.pinned.map(place)).toEqual(before.pinned.map(place));
  await expect(cell(page, 'things')).toHaveAttribute('data-line', '');
  expect(await shown(page, 'lines')).toEqual(['things', 'weather', 'linker', 'tall']);
  await isSame(page, 'things');
});

test('on a phone the open tiles stand between the day and the lines; an opened tile is the whole screen and has the line\'s commands', async ({ world, server }) => {
  const { page } = await onLines(world, 'linesphone', PHONE);
  expect(await apiCall(page, server, 'PUT', '/api/now-lines', { widget: 'tall', lines: [{ text: 'Read it today', until: until(5), due: dueDay() }] })).toBe(200);
  await page.reload();
  await expect(cell(page, 'things')).toHaveAttribute('data-line', '');
  expect(await shown(page, 'open')).toEqual(['tall', 'echo']);
  const at = async (part: Locator) => (await box(part)).y;
  expect(await at(page.locator('section.today'))).toBeLessThan(await at(cell(page, 'tall')));
  expect(await at(cell(page, 'echo'))).toBeLessThan(await at(cell(page, 'version')));
  await fitsWidth(page);
  await cell(page, 'things').tap();
  await expect(sheet(page).getByRole('heading', { name: 'Things' })).toBeVisible();
  expect((await box(sheet(page))).width).toBe(390);
  await expect(await tileMenuEntry(sheet(page).locator('.tile'), 'Put into folder…')).toBeVisible();
});

test('the look has other pairs of two colours, which show at once in the page and in its lines, and no accent', async ({ world }) => {
  const { page, runner } = await onLines(world, 'linesset', DESK);
  const dialog = await openSetting(page, 'Look');
  await expect(dialog.getByRole('radio', { name: /^One line each/ })).toBeChecked();
  const adjust = await adjustLook(dialog, 'One line each');
  await expect(adjust.getByRole('heading')).toHaveText(['Version', 'Font']);
  await expect(adjust.getByRole('radiogroup', { name: 'Version' }).getByRole('radio')).toHaveText([/Pink and ink$/, /Mint and forest$/, /Butter and plum$/, /Sky and oxblood$/, /Stone and black$/]);
  await expect(dialog.getByRole('radio', { name: /^Accent / })).toHaveCount(0);
  await mark(page, 'things');
  await adjust.getByRole('radio', { name: 'Mint and forest' }).click();
  await runner.waitForTrigger('board-edit', (t) => t.theme?.style === 'lines' && t.theme.variant === 'mint');
  const mint = resolveTheme({ ...themeBase('lines'), variant: 'mint' }, false);
  await expect(page.locator('body')).toHaveCSS('color', `rgb(${hexToRgb(mint.fg).map((part) => Math.round(part * 255)).join(', ')})`);
  await expect.poll(() => frame(page, 'things').locator('html').evaluate((html) => getComputedStyle(html).getPropertyValue('--board-fg').trim())).toBe(mint.fg);
  await expect(page.locator('.grid[data-list]')).toBeVisible();
  await dialog.getByRole('radio', { name: /^Calm:/ }).click();
  await runner.waitForTrigger('board-edit', (t) => t.theme?.style === 'day');
  await expect(page.locator('.grid[data-list]')).toHaveCount(0);
  await isSame(page, 'things');
});
