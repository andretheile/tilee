// The tear-off calendar, where it draws the page in another way than the other looks: the day as a
// leaf with the date, the week, the moon and the days left, three columns of the grid with the day's
// lines under it, and red for a tile with something due today.

import type { Locator, Page } from '@playwright/test';
import { resolveTheme, themeBase } from '../../shell/src/shared/theme.ts';
import { adjustLook, chooseInMenu, openSetting, readHint, useLook } from '../support/menu.ts';
import { fitsWidth } from '../support/page.ts';
import { apiCall, boardFiles, claudeReady, expect, frame, test, type World } from '../support/server.ts';

const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

const dueDay = () => new Date().toLocaleDateString('en-CA');
const until = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

function onLeaf(world: World, prefix: string, size: { width: number; height: number }) {
  const files = () => ({ ...boardFiles(1), 'theme.json': JSON.stringify({ ...themeBase('leaf'), mode: 'light' }) });
  return claudeReady(world, prefix, { viewport: size, touch: size === PHONE, files });
}

const today = (page: Page) => page.locator('section.today');
const leaf = (page: Page) => today(page).locator('.day-leaf');
const sheet = (page: Page) => leaf(page).locator('.day-leaf-sheet');
const cell = (page: Page, widget: string) => page.locator('.cell', { has: page.locator(`[data-zone="pinned"][data-widget="${widget}"]`) });
const box = async (part: Locator) => (await part.boundingBox())!;
const ink = (part: Locator) => part.evaluate((element) => getComputedStyle(element).color);

test('the leaf says the date, the week, the moon and the days left, once for a screen reader, and turns over at midnight', async ({ world }) => {
  const { page } = await onLeaf(world, 'leafday', DESK);
  await page.clock.install({ time: new Date(2026, 11, 26, 23, 57) });
  await page.reload();
  await expect(sheet(page)).toHaveText('December202626SaturdayWeek 525 days left');
  await expect(sheet(page)).toHaveAttribute('aria-hidden', 'true');
  await expect(leaf(page).locator('.sr-only')).toHaveText('Saturday, December 26, 2026. Week 52. Waning moon. 5 days left.');
  // The bar does not say the date again.
  await expect(page.locator('.board-bar .board-date')).toBeHidden();
  const black = await ink(sheet(page).locator('.day-leaf-day'));

  const board = await page.locator('.zone-pinned iframe').first().elementHandle();
  await page.clock.runFor(5 * 60_000);
  await expect(sheet(page)).toHaveText('December202627SundayWeek 14 days left');
  // A Sunday is red, as printed; the page and its tiles are the same ones.
  expect(await ink(sheet(page).locator('.day-leaf-day'))).not.toBe(black);
  expect(await board!.evaluate((element) => element.isConnected)).toBe(true);
});

test('the day takes three columns at the top left; Arrange and the wall are without it', async ({ world }) => {
  const { page } = await onLeaf(world, 'leafgrid', DESK);
  const [own, echo, grid] = await Promise.all([box(today(page)), box(cell(page, 'echo')), box(page.locator('.zone-pinned .grid'))]);
  expect(own.x).toBeCloseTo(grid.x, 0);
  expect(own.width).toBeCloseTo((grid.width - 11 * 32) / 4 + 2 * 32, 0);
  // The tile stored at the top left stands under it, its words where the day's are: a tile's own room begins before them.
  expect(echo.y).toBeGreaterThan(own.y + own.height);
  expect(echo.x + 16).toBeCloseTo(own.x, 0);
  // All of the leaf shows, and the lines under it.
  expect(await today(page).evaluate((part) => part.scrollHeight - part.clientHeight)).toBeLessThanOrEqual(1);

  await chooseInMenu(page, 'Arrange');
  await expect(today(page)).toHaveCount(0);
  expect(await readHint(page.locator('.arrange-bar'), 'Arranging the board')).toContain('In this look, today is the large tile at the top left.');
  await page.locator('.arrange-bar').getByRole('button', { name: 'Done' }).click();
  await expect(leaf(page)).toBeVisible();
  await page.goto('/?wall=1');
  await expect(cell(page, 'echo')).toBeVisible();
  await expect(leaf(page)).toHaveCount(0);
});

test('a tile with something due today has a red title, what is overdue is red in the day, and the tile keeps its ink', async ({ world, server }) => {
  const { page } = await onLeaf(world, 'leafdue', DESK);
  const title = (widget: string) => cell(page, widget).locator('.tile-title');
  const black = await ink(title('echo'));
  const words = await ink(frame(page, 'echo').locator('body'));
  expect(await apiCall(page, server, 'PUT', '/api/now-lines', { widget: 'echo', lines: [{ text: 'Pay the rent', until: until(5), due: dueDay() }] })).toBe(200);
  expect(await apiCall(page, server, 'PUT', '/api/now-lines', { widget: 'version', lines: [{ text: 'Overdue: call back', until: until(5), due: '2026-01-02' }] })).toBe(200);
  await expect(cell(page, 'echo')).toHaveAttribute('data-due', '');
  const red = await ink(title('echo'));
  expect(red).not.toBe(black);
  expect(await ink(title('version'))).toBe(black);
  const line = (text: string) => today(page).locator('.today-line-text', { hasText: text });
  expect(await ink(line('Overdue: call back'))).toBe(red);
  expect(await ink(line('Pay the rent'))).toBe(black);
  expect(await ink(frame(page, 'echo').locator('body'))).toBe(words);
});

test('the leaf stands beside the words where the day is as wide as the board, and lies on its side on a phone', async ({ world }) => {
  const { page } = await onLeaf(world, 'leafwide', DESK);
  await page.setViewportSize({ width: 900, height: 900 });
  await expect.poll(async () => (await box(leaf(page))).width).toBeLessThan(320);
  expect((await box(today(page).locator('.today-quiet'))).x).toBeGreaterThan(330);

  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await expect.poll(async () => { const own = await box(sheet(page)); return own.width / own.height; }).toBeGreaterThan(1.4);
    await fitsWidth(page);
    // The board's name and the buttons share a row.
    const [name, account] = await Promise.all([box(page.locator('.board-bar .board-title')), box(page.locator('.board-bar .account-button'))]);
    expect(name.y).toBeLessThan(account.y + account.height);
    expect(name.x + name.width).toBeLessThanOrEqual(account.x);
  }
});

test('an accent is the second colour of the print, on the page and in the tiles, in the place of the red', async ({ world, server }) => {
  const { page, runner } = await onLeaf(world, 'leafset', DESK);
  const dialog = await openSetting(page, 'Look');
  await expect(dialog.getByRole('radio', { name: /^Tear-off calendar/ })).toBeChecked();
  const adjust = await adjustLook(dialog, 'Tear-off calendar');
  await expect(adjust.getByRole('heading')).toHaveText(['Second colour of the print', 'Font']);
  const second = () => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--red').trim());
  const inTile = () => frame(page, 'echo').locator('html').evaluate((html) => getComputedStyle(html).getPropertyValue('--t-second').trim());
  expect(await second()).toBe(resolveTheme(themeBase('leaf'), false).danger);
  expect(await inTile()).toBe('');
  await adjust.getByRole('radio', { name: 'Accent #2b59c3' }).click();
  await runner.waitForTrigger('board-edit', (t) => t.theme?.style === 'leaf' && t.theme.accent === '#2b59c3');
  const { accent } = resolveTheme({ ...themeBase('leaf'), accent: '#2b59c3' }, false);
  await expect.poll(second).toBe(accent);
  await expect.poll(inTile).toBe(accent);
  await useLook(page, /^Calm:/);
  await runner.waitForTrigger('board-edit', (t) => t.theme?.style === 'day');
  await openSetting(page, 'Look');
  await expect((await adjustLook(dialog, 'Calm')).getByRole('radio', { name: "The look's own accent" })).toBeChecked();
  await expect(page.locator('.day-leaf')).toHaveCount(0);
  expect(await apiCall(page, server, 'GET', '/api/me')).toBe(200);
});
