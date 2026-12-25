// The terminal look, where it draws the page in another way than the other looks: tiles as frames with
// the title in the line, Today as one of them, Chat as the prompt at the foot of the screen, its own
// fonts in the tiles, and the settings it brings itself.

import type { Page } from '@playwright/test';
import { themeBase } from '../../shell/src/shared/theme.ts';
import { openSetting, takeOff, tileMenu } from '../support/menu.ts';
import { openChat } from '../support/page.ts';
import { apiCall, boardFiles, claudeReady, expect, frame, pinned, test, type World } from '../support/server.ts';

const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

function onTerminal(world: World, prefix: string, size: { width: number; height: number }, title = 'Our home') {
  const files = () => {
    const board = boardFiles(1);
    return {
      ...board,
      'board.json': JSON.stringify({ ...JSON.parse(board['board.json']!), title }),
      'theme.json': JSON.stringify(themeBase('terminal')),
    };
  };
  return claudeReady(world, prefix, { viewport: size, touch: size === PHONE, files });
}

const box = async (page: Page, part: string) => (await page.locator(part).first().boundingBox())!;
const prompt = (page: Page) => page.locator('.board-dock .chat-button');

test('Chat is the prompt at the foot: it says what one can write, covers no tile, and gives its place to the open chat', async ({ world, server }) => {
  const { page } = await onTerminal(world, 'termchat', DESK);
  await expect(prompt(page)).toHaveText('Ask, or say what to change', { useInnerText: true });
  await expect(prompt(page)).toHaveAccessibleName('Chat: Ask, or say what to change');
  const line = await box(page, '.board-dock .chat-button');
  expect(line.width).toBeGreaterThan(DESK.width - 20);
  expect(line.y + line.height).toBeCloseTo(DESK.height, 0);
  // A board higher than the screen, at its end: the last tile stands above the line, not under it.
  await page.setViewportSize({ width: DESK.width, height: 420 });
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  const last = await box(page, '[data-zone="pinned"][data-widget="linker"]');
  expect(last.y + last.height).toBeLessThan((await box(page, '.board-dock .chat-button')).y);
  await expect(page.locator('.board-dock-wrap')).not.toHaveAttribute('data-aside', '');

  await prompt(page).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Message to the assistant')).toBeFocused();
  await expect(prompt(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await expect(prompt(page)).toBeFocused();

  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  await page.reload();
  await expect(prompt(page)).toHaveAccessibleName('Chat: Frag, oder sag, was sich ändern soll');
});

test('the prompt says how a request goes, in place of what one can write', async ({ world }) => {
  const waiting: (() => void)[] = [];
  const { page } = await claudeReady(world, 'termnews', {
    viewport: DESK,
    files: () => ({ ...boardFiles(1), 'theme.json': JSON.stringify(themeBase('terminal')) }),
    onRun: async (run, r) => {
      await new Promise<void>((resolve) => waiting.push(resolve));
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'It is Tuesday.', error: null, commit: null }]);
    },
  });
  await openChat(page);
  await page.getByLabel('Message to the assistant').fill('Which day is it?');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await expect(prompt(page)).toHaveAccessibleName('Chat: Working…');
  await expect.poll(() => waiting.length).toBe(1);
  waiting.shift()!();
  await expect(prompt(page)).toHaveAccessibleName('Chat: Answer ready');
  await openChat(page);
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await expect(prompt(page)).toHaveAccessibleName('Chat: Ask, or say what to change');
});

test('a tile\'s title stands in the line of its frame, Today is a frame with its name, and the tiles have the look\'s font', async ({ world }) => {
  const { page } = await onTerminal(world, 'termframe', DESK);
  await expect(page.locator('section.today').getByRole('heading', { name: 'Today' })).toBeVisible();
  await expect(page.locator('.board-date')).toBeVisible();
  // The line of the frame runs at the height of the title's middle.
  const { line, title } = await page.locator('[data-zone="pinned"][data-widget="echo"]').evaluate((tile) => {
    const name = tile.querySelector('.tile-title')!.getBoundingClientRect();
    const top = tile.getBoundingClientRect().top + tile.clientTop + parseFloat(getComputedStyle(tile, '::before').top);
    return { line: top, title: name.top + name.height / 2 };
  });
  expect(Math.abs(line - title)).toBeLessThanOrEqual(2);
  const gap = async () => {
    const [left, right] = await Promise.all([box(page, '[data-zone="pinned"][data-widget="echo"]'), box(page, '[data-zone="pinned"][data-widget="version"]')]);
    return Math.round(right.x - left.x - left.width);
  };
  expect(await gap()).toBe(14);

  const fonts = () => frame(page, 'echo').locator('html').evaluate(() => [...new Set([...document.fonts].filter((font) => font.status === 'loaded').map((font) => font.family.replaceAll('"', '')))].sort());
  await expect.poll(fonts).toEqual(['Iosevka Tilee', 'Tilee Blocks']);
  // Another look needs none of them, and has the space between the tiles that is its own.
  const dialog = await openSetting(page, 'Look');
  await dialog.getByRole('radio', { name: /^Calm:/ }).click();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-style', 'day');
  await expect.poll(gap).toBe(16);
});

test('the settings offer the terminal other inks and the spacing it had left alone, and give the person\'s own back with another style', async ({ world }) => {
  const mine = { ...themeBase('contrast'), palette: 'sage' as const, font: 'serif' as const, density: 'compact' as const };
  const { page, runner } = await claudeReady(world, 'termset', { viewport: DESK, files: () => ({ ...boardFiles(1), 'theme.json': JSON.stringify({ ...mine, style: 'terminal' }) }) });
  await expect(page.locator('html')).toHaveAttribute('data-style', 'terminal');
  const dialog = await openSetting(page, 'Look');
  await expect(dialog.getByRole('radio', { name: /^Terminal/ })).toBeChecked();
  const adjust = dialog.getByRole('region', { name: 'Adjust “Terminal”' });
  await expect(adjust.getByRole('heading')).toHaveText(['Adjust “Terminal”', 'Variant', 'Accent']);
  await expect(dialog.getByRole('radiogroup', { name: 'Colour plate' })).toHaveCount(0);
  // The accent and the size of the text are the person's here too; what the file holds of the rest stays.
  await dialog.getByRole('radio', { name: 'Accent #d9468f' }).click();
  const trigger = await runner.waitForTrigger('board-edit', (t) => t.theme?.accent === '#d9468f');
  expect(trigger.theme).toMatchObject({ style: 'terminal', palette: 'sage', font: 'serif', density: 'compact' });
  // An ink brings its own accent, like every variant.
  await adjust.getByRole('radio', { name: 'Amber' }).click();
  const amber = await runner.waitForTrigger('board-edit', (t) => t.theme?.variant === 'amber');
  expect(amber.theme).not.toHaveProperty('accent');
  await expect(page.locator('html')).toHaveAttribute('data-variant', 'amber');
  await expect(prompt(page)).toBeVisible();
});

test('on a phone the board\'s name, the date, the notices and the account share one bar, and the prompt stays while the page moves', async ({ world }) => {
  const { page } = await onTerminal(world, 'termphone', PHONE, 'The home of the Example family by the lake');
  const bar = await box(page, '.board-bar');
  expect(bar.height).toBeLessThanOrEqual(49);
  for (const part of ['.board-date', '.notices-button', '.account-button']) {
    const own = await box(page, `.board-bar ${part}`);
    expect(own.y).toBeGreaterThanOrEqual(bar.y - 1);
    expect(own.y + own.height).toBeLessThanOrEqual(bar.y + bar.height + 1);
    if (part !== '.board-date') expect(Math.min(own.width, own.height)).toBeGreaterThanOrEqual(44);
  }
  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  const line = await box(page, '.board-dock .chat-button');
  expect(line.height).toBeGreaterThanOrEqual(44);
  await page.addStyleTag({ content: '.page { min-height: 3000px }' });
  await page.evaluate(() => window.scrollBy(0, 300));
  await page.waitForTimeout(400);
  await expect(prompt(page)).toBeInViewport();
  await expect(page.locator('.board-dock')).toHaveCSS('opacity', '1');
  expect((await box(page, '.board-dock .chat-button')).y).toBeCloseTo(line.y, 0);
  await prompt(page).tap();
  await expect(page.getByRole('complementary', { name: 'Chat' })).toBeVisible();
});

test('on a small phone with the largest text the status line holds the date and a folder\'s name whole, and the line with "Undo" stands above the prompt', async ({ world, server }) => {
  const files = () => ({
    ...boardFiles(1),
    'board.json': JSON.stringify({
      version: 1,
      title: 'Zuhause',
      pinned: [
        { widget: 'echo', x: 0, y: 0, w: 4, h: 2 },
        { folder: 'plan', groupTitle: 'Familie', x: 4, y: 0, w: 4, h: 2, subTiles: [{ widget: 'version', x: 0, y: 0, w: 4, h: 2 }] },
        { widget: 'weather', x: 0, y: 2, w: 4, h: 2 },
      ],
    }),
    'theme.json': JSON.stringify({ ...themeBase('terminal'), fontSize: 'xlarge' }),
  });
  const { page } = await claudeReady(world, 'termsmall', { viewport: { width: 360, height: 640 }, touch: true, files });
  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  // The longest day there is.
  await page.clock.setFixedTime(new Date('2026-09-24T10:00:00'));
  await page.goto('/');
  const cut = (part: string) => page.locator(`.board-bar ${part}`).evaluate((el) => el.scrollWidth - el.clientWidth);
  await expect(page.locator('.board-date')).toHaveText('Donnerstag, 24. September');
  await page.evaluate(() => document.fonts.ready);
  expect(await cut('.board-date')).toBeLessThanOrEqual(0);
  // Until the look's own font has come, the wider one of the device stands in: whole then too.
  await page.route('**/*.woff2', (route) => route.abort());
  await page.reload();
  await expect(page.locator('.board-date')).toHaveText('Donnerstag, 24. September');
  expect(await page.evaluate(() => [...document.fonts].some((font) => font.status === 'loaded'))).toBe(false);
  expect(await cut('.board-date')).toBeLessThanOrEqual(0);
  await page.unroute('**/*.woff2');
  await page.reload();
  const bar = await box(page, '.board-bar');
  for (const part of ['.add-tile-button', '.notices-button', '.account-button']) {
    const own = await box(page, `.board-bar ${part}`);
    expect(Math.min(own.width, own.height), part).toBeGreaterThanOrEqual(44);
    expect(own.y + own.height, part).toBeLessThanOrEqual(bar.y + bar.height + 1);
  }

  await takeOff(page.locator(pinned('echo')));
  const notice = await box(page, '.taken-off-notice');
  expect(notice.y + notice.height).toBeLessThan((await box(page, '.board-dock .chat-button')).y);
  await page.locator('.taken-off-notice').getByRole('button').tap();
  await expect(page.locator(pinned('echo'))).toBeVisible();

  await page.goto('/folder/plan');
  await expect(page.locator('.board-bar .board-title')).toHaveText('Familie');
  expect(await cut('.board-title')).toBeLessThanOrEqual(0);
  for (const part of ['.folder-back', '.tile-menu-button']) {
    const own = await box(page, `.board-bar ${part}`);
    expect(Math.min(own.width, own.height), part).toBeGreaterThanOrEqual(43.9);
    expect(own.y + own.height, part).toBeLessThanOrEqual(bar.y + bar.height + 1);
  }
  await expect(await tileMenu(page.locator('.board-bar'))).toBeInViewport({ ratio: 1 });
  await page.keyboard.press('Escape');
  await page.locator('.board-bar .folder-back').tap();
  await expect(page).toHaveURL(/\/$/);
});
