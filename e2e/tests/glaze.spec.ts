// The glazed look, where it draws the page in another way than the other looks: the day as the first
// tile of the grid, the pattern from the board's name or another one, yellow for a tile with something due today,
// Chat as a tile in the corner of a phone, and tones made of the accent.

import type { Locator, Page } from '@playwright/test';
import { themeBase } from '../../shell/src/shared/theme.ts';
import { adjustLook, chooseInMenu, openSetting, readHint } from '../support/menu.ts';
import { api, fitsWidth } from '../support/page.ts';
import { apiCall, boardFiles, claudeReady, expect, frame, test, type World } from '../support/server.ts';

const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
const GAP = 3;

const day = () => new Date().toLocaleDateString('en-CA');
const until = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

function onGlaze(world: World, prefix: string, size: { width: number; height: number }) {
  const files = () => ({ ...boardFiles(1), 'theme.json': JSON.stringify({ ...themeBase('glaze'), mode: 'light' }) });
  return claudeReady(world, prefix, { viewport: size, touch: size === PHONE, files });
}

const today = (page: Page) => page.locator('section.today');
const cell = (page: Page, widget: string) => page.locator('.cell', { has: page.locator(`[data-zone="pinned"][data-widget="${widget}"]`) });
const box = async (part: Locator) => (await part.boundingBox())!;
const ground = (part: Locator) => part.evaluate((element) => getComputedStyle(element).backgroundColor);

test('the day is the first tile of the grid: what it covers moves down, the stored places stay, and Arrange shows them and says so', async ({ world, server }) => {
  const { page } = await onGlaze(world, 'glazeday', DESK);
  await expect(today(page)).toBeVisible();
  // Six columns at the top left, a grout's width from the tile beside it; the tile stored there stands under it.
  const [own, echo, weather] = await Promise.all([box(today(page)), box(cell(page, 'echo')), box(cell(page, 'weather'))]);
  expect(own.x).toBe(0);
  expect(own.width).toBeCloseTo((DESK.width - GAP) / 2, 0);
  expect(echo.y).toBeCloseTo(own.y + own.height + GAP, 0);
  expect(weather.y).toBeCloseTo(own.y, 0);
  // It is the first thing after the bar for the keyboard and a screen reader, before every tile.
  expect(await today(page).evaluate((part) => part.parentElement!.firstElementChild === part && part.parentElement!.classList.contains('grid'))).toBe(true);

  await chooseInMenu(page, 'Arrange');
  await expect(today(page)).toHaveCount(0);
  expect(await readHint(page.locator('.arrange-bar'), 'Arranging the board')).toContain('In this look the day stands at the top left. What it covers moves down.');
  const [first, last] = await Promise.all([box(cell(page, 'echo')), box(cell(page, 'weather'))]);
  expect(first.y).toBeCloseTo(last.y, 0);
  await page.locator('.arrange-bar').getByRole('button', { name: 'Done' }).click();
  await expect(today(page)).toBeVisible();
  expect((await box(cell(page, 'echo'))).y).toBeCloseTo(echo.y, 0);
  const { body } = await api(page, server.url, 'GET', '/api/board');
  expect(body.board.pinned.map((entry: { y: number }) => entry.y)).toEqual([0, 0, 0, 2]);
});

test('the day keeps its height while someone looks, and takes what its words need when they ask for all of them', async ({ world, server }) => {
  const { page } = await onGlaze(world, 'glazerows', DESK);
  await expect(today(page)).toContainText('Nothing for today');
  const before = await box(today(page));
  for (const widget of ['echo', 'version', 'weather', 'linker']) {
    const lines = [1, 2, 3].map((n) => ({ text: `${widget} says number ${n}`, until: until(n + 1) }));
    expect(await apiCall(page, server, 'PUT', '/api/now-lines', { widget, lines })).toBe(200);
  }
  const all = today(page).getByRole('button', { name: 'Show all (12)' });
  await expect(all).toBeVisible();
  expect(await box(today(page))).toEqual(before);
  await expect(all).toBeInViewport();
  await all.click();
  await expect(today(page).getByRole('button', { name: 'Show less' })).toBeVisible();
  expect((await box(today(page))).height).toBeGreaterThan(before.height);
  const fits = () => today(page).evaluate((part) => part.scrollHeight - part.clientHeight);
  expect(await fits()).toBeLessThanOrEqual(1);
  await page.reload();
  await expect(all).toBeVisible();
  await expect.poll(fits).toBeLessThanOrEqual(1);
});

test('a tile with something due today is yellow whole, its page with it, and white again once it is done', async ({ world, server }) => {
  const { page, runner } = await onGlaze(world, 'glazedue', DESK);
  await runner.putData('echo', { items: [{ id: 'rent', done: false }] });
  const tile = page.locator('[data-zone="pinned"][data-widget="echo"]');
  await expect(tile).toBeVisible();
  const white = await ground(tile);
  const lines = [{ text: 'Pay the rent', until: until(5), due: day(), done: { list: 'items', id: 'rent', set: { done: true } } }];
  expect(await apiCall(page, server, 'PUT', '/api/now-lines', { widget: 'echo', lines })).toBe(200);
  await expect(cell(page, 'echo')).toHaveAttribute('data-due', '');
  const yellow = await ground(tile);
  expect(yellow).not.toBe(white);
  await expect.poll(() => ground(frame(page, 'echo').locator('body'))).toBe(yellow);
  await expect(cell(page, 'version')).not.toHaveAttribute('data-due', '');

  await today(page).getByRole('checkbox', { name: /Pay the rent/ }).click();
  await expect(cell(page, 'echo')).not.toHaveAttribute('data-due', '');
  await expect.poll(() => ground(tile)).toBe(white);
  await expect.poll(() => ground(frame(page, 'echo').locator('body'))).toBe(white);
});

test('the pattern is the board\'s own: the same after a reload, in the bar and in the free places, and nothing a screen reader hears', async ({ world }) => {
  const { page } = await onGlaze(world, 'glazepattern', DESK);
  const drawn = () => page.locator('.board-bar .ornament').evaluate((part) => part.innerHTML);
  const first = await drawn();
  expect(await page.locator('.ornament').evaluateAll((parts) => parts.every((part) => part.getAttribute('aria-hidden') === 'true'))).toBe(true);
  // The right half of the row under the day is free.
  await expect(page.locator('.grid > .ornament').first()).toBeVisible();
  await page.reload();
  await expect(page.locator('.board-bar .ornament')).toBeVisible();
  expect(await drawn()).toBe(first);
});

test('the accent is the glaze, and the settings offer what the look leaves open', async ({ world, server }) => {
  const { page, runner } = await onGlaze(world, 'glazeset', DESK);
  const green = await ground(today(page));
  const dialog = await openSetting(page, 'Look');
  await expect(dialog.getByRole('radio', { name: /^Glazed tiles/ })).toBeChecked();
  const adjust = await adjustLook(dialog, 'Glazed tiles');
  await expect(adjust.getByRole('heading')).toHaveText(['Pattern', 'Colour of the glaze', 'Font']);
  expect(await readHint(adjust, 'Colour of the glaze')).toBe('It colours the day, the folders and the pattern.');
  await dialog.getByRole('radio', { name: 'Accent #2b59c3' }).click();
  await runner.waitForTrigger('board-edit', (t) => t.theme?.accent === '#2b59c3' && t.theme.style === 'glaze');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect.poll(() => ground(today(page))).not.toBe(green);
  // Another look has the day above its tiles again, and none of the pattern.
  await openSetting(page, 'Look');
  await dialog.getByRole('radio', { name: /^Calm:/ }).click();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('.ornament')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.style.getPropertyValue('--day'))).toBe('');
  const [own, echo] = await Promise.all([box(today(page)), box(cell(page, 'echo'))]);
  expect(own.width).toBeGreaterThan(DESK.width / 2 + 100);
  expect(own.y).toBeLessThan(echo.y);
  expect(await apiCall(page, server, 'GET', '/api/me')).toBe(200);
});

for (const [screen, size] of [['a desk', DESK], ['a phone', PHONE]] as const) {
  test(`the pattern is a choice, and so is none: on ${screen} the bar and the free places follow at once, and the tiles stay where they are`, async ({ world }) => {
    const { page, runner } = await onGlaze(world, size === DESK ? 'glazepick' : 'glazepickphone', size);
    const bar = page.locator('.board-bar');
    const inBar = bar.locator('> .ornament');
    const free = page.locator('.grid > .ornament');
    const drawn = () => inBar.evaluate((part) => part.innerHTML);
    await expect(inBar).toBeVisible();
    const own = await drawn();
    const [name, tile, pieces, high] = [await box(bar.locator('.topbar-heading')), await box(cell(page, 'weather')), await free.count(), (await box(bar)).height];

    const dialog = await openSetting(page, 'Look');
    const patterns = (await adjustLook(dialog, 'Glazed tiles')).getByRole('radiogroup', { name: 'Pattern' });
    await expect(patterns.getByRole('radio')).toHaveText(['From your board’s name', 'Arches', 'Leaves', 'Diamonds', 'Chequered', 'No pattern']);
    await expect(patterns.getByRole('radio', { name: 'From your board’s name' })).toBeChecked();
    await patterns.getByRole('radio', { name: 'Leaves' }).click();
    await runner.waitForTrigger('board-edit', (t) => t.theme?.pattern === 'leaves' && t.theme.style === 'glaze');
    await expect(patterns.getByRole('radio', { name: 'Leaves' })).toBeChecked();
    await expect.poll(drawn).not.toBe(own);

    await patterns.getByRole('radio', { name: 'No pattern' }).click();
    await runner.waitForTrigger('board-edit', (t) => t.theme?.pattern === 'none');
    await dialog.getByRole('button', { name: 'Close', exact: true }).click();
    // Nothing is drawn any more: the name takes the room in the bar, the free places are plain tiles, paler than one with something in it.
    for (const again of [false, true]) {
      if (again) await page.reload();
      await expect(cell(page, 'weather')).toBeVisible();
      await expect(inBar).toHaveCount(0);
      await expect(page.locator('.ornament svg')).toHaveCount(0);
      await expect(free).toHaveCount(pieces);
      if (pieces > 0) expect(await ground(free.first().locator('> *').first())).toBe(await ground(page.locator('body')));
      const now = await box(cell(page, 'weather'));
      if (size === DESK) {
        expect((await box(bar.locator('.topbar-heading'))).width).toBeGreaterThan(name.width * 2);
        expect(now).toEqual(tile);
      } else {
        // On a phone the pattern was a row of its own, which goes.
        expect((await box(bar)).height).toBeLessThan(high - 30);
        expect({ x: now.x, width: now.width, height: now.height }).toEqual({ x: tile.x, width: tile.width, height: tile.height });
      }
      await fitsWidth(page);
    }

    // The way back to the look as it is brings the board's own pattern with it.
    await openSetting(page, 'Look');
    await (await adjustLook(dialog, 'Glazed tiles')).getByRole('button', { name: 'Undo the adjustments' }).click();
    await runner.waitForTrigger('board-edit', (t) => t.theme?.style === 'glaze' && t.theme.pattern === undefined);
    await expect.poll(drawn).toBe(own);
  });
}

test('on a phone the day is as wide as the screen, Chat is a tile in the corner, and the last tile ends above it', async ({ world }) => {
  const { page } = await onGlaze(world, 'glazephone', PHONE);
  expect((await box(today(page))).width).toBe(PHONE.width);
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    await fitsWidth(page);
  }
  const chat = page.locator('.board-dock .chat-button');
  const corner = await box(chat);
  expect(corner.x + corner.width).toBeCloseTo(360, 0);
  expect(corner.y + corner.height).toBeCloseTo(844, 0);
  expect(corner.height).toBeGreaterThanOrEqual(44);
  for (const part of ['.notices-button', '.account-button']) {
    const own = await box(page.locator(`.board-bar ${part}`));
    expect(Math.min(own.width, own.height)).toBeGreaterThanOrEqual(44);
  }
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect.poll(async () => { const last = await box(cell(page, 'linker')); return last.y + last.height; }).toBeLessThanOrEqual(corner.y);
});
