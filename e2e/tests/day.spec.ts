// The look a new board starts with ("day", Calm on the page), where it draws the page in another order
// than the other styles: the day's sentence is the headline, the chat stands in the top bar, and on a
// phone the chat's button steps aside while the page moves down.

import type { Page } from '@playwright/test';
import { DEFAULT_THEME } from '../../shell/src/shared/theme.ts';
import { openChat } from '../support/page.ts';
import { apiCall, boardFiles, claudeReady, expect, pinned, test, type World } from '../support/server.ts';

const HOUR = 3_600_000;
const until = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();

const DESK = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

function onDay(world: World, prefix: string, size: { width: number; height: number }) {
  const files = () => ({ ...boardFiles(1), 'theme.json': JSON.stringify(DEFAULT_THEME) });
  return claudeReady(world, prefix, { viewport: size, touch: size === PHONE, files });
}

/** The assistant writes its sentence in its runs only: here the board brings the one `say` was given last. */
async function sentence(page: Page) {
  let text: string | null = null;
  const at = new Date().toISOString();
  await page.route('**/api/board*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...((await response.json()) as object), nowNote: text && { text, until: until(3), by: 'routine', at } } });
  });
  return async (next: string | null) => {
    text = next;
    await page.reload();
    await expect(page.locator('section.today')).toBeVisible();
  };
}

const today = (page: Page) => page.locator('section.today');
const sizeOf = (page: Page, part: string) => page.locator(part).evaluate((element) => parseFloat(getComputedStyle(element).fontSize));

test('the assistant\'s sentence is the headline with the date in the bar; without one the date is the headline and stands once; a long one is read as a text', async ({ world, server }) => {
  const { page } = await onDay(world, 'dayhead', DESK);
  const say = await sentence(page);
  await say(null);
  const date = today(page).locator('.today-headline');
  await expect(date).toBeVisible();
  await expect(today(page)).toContainText('Nothing for today');
  await expect(page.locator('.board-date')).toBeHidden();
  const headline = await sizeOf(page, '.today-headline');
  expect(headline).toBeGreaterThan(24);

  await say('Rain at one. Ruth turns 30.');
  await expect(date).toHaveCount(0);
  await expect(page.locator('.board-date')).toBeVisible();
  await expect(today(page)).not.toContainText('Nothing for today');
  expect(await sizeOf(page, '[data-now-note] .today-line-text')).toBe(headline);
  // What the tiles say stands under it, smaller.
  expect(await apiCall(page, server, 'PUT', '/api/now-lines', { widget: 'echo', lines: [{ text: 'Passport: renew now', until: until(5) }] })).toBe(200);
  const line = today(page).locator('[data-now-said="echo"]');
  await expect(line).toBeVisible();
  const [noteBox, lineBox] = await Promise.all([today(page).locator('[data-now-note]').boundingBox(), line.boundingBox()]);
  expect(noteBox!.y + noteBox!.height).toBeLessThanOrEqual(lineBox!.y);
  expect(await sizeOf(page, '[data-now-said="echo"] .today-line-text')).toBeLessThan(headline);

  await say('It rains from one until the evening, so take the umbrella to the office, and Ruth turns 30: her present is still in the hall.');
  expect(await sizeOf(page, '[data-now-note] .today-line-text')).toBeLessThan(headline);
  // Put away, the date takes its place.
  await today(page).locator('[data-now-note]').hover();
  await today(page).getByRole('button', { name: "Hide the assistant's note" }).click();
  await expect(date).toBeVisible();
});

test('the chat opens from the top bar, wherever the page stands, and gives the focus back; an opened tile keeps the button at its foot', async ({ world }) => {
  const { page } = await onDay(world, 'daychat', DESK);
  const button = page.locator('.board-bar').getByRole('button', { name: /^Chat/ });
  await expect(button).toBeVisible();
  await expect(page.locator('.board-dock')).toHaveCount(0);
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await expect(button).toBeInViewport();
  await button.click();
  await expect(page.getByLabel('Message to the assistant')).toBeFocused();
  await expect(button).toHaveCount(0);
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await expect(button).toBeFocused();
  // By the keyboard as well.
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Message to the assistant')).toBeFocused();

  await page.goto('/widget/echo');
  await expect(page.locator('.tile-sheet .board-dock').getByRole('button', { name: /^Chat/ })).toBeVisible();

  // Where the bar scrolls away with the page, the button is at the foot of the screen.
  await page.goto('/');
  await expect(button).toBeVisible();
  await page.setViewportSize({ width: 700, height: 900 });
  await expect(page.locator('.board-dock').getByRole('button', { name: /^Chat/ })).toBeVisible();
  await expect(button).toHaveCount(0);
});

test('while the chat is closed, its button in the bar says how a request goes, and the bar stays one row', async ({ world }) => {
  const waiting: (() => void)[] = [];
  const files = () => ({ ...boardFiles(1), 'theme.json': JSON.stringify(DEFAULT_THEME) });
  const { page } = await claudeReady(world, 'daywords', {
    viewport: { width: 1024, height: 768 },
    files,
    onRun: async (run, r) => {
      await new Promise<void>((resolve) => waiting.push(resolve));
      await r.runEvents(run.run, [{ type: 'end', ok: true, text: 'It is Tuesday.', error: null, commit: null }]);
    },
  });
  const button = page.locator('.board-bar').getByRole('button', { name: /^Chat/ });
  await openChat(page);
  await page.getByLabel('Message to the assistant').fill('Which day is it?');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Close the chat' }).click();
  await expect(button).toHaveText(/Working…/);
  await expect.poll(() => waiting.length).toBe(1);
  waiting.shift()!();
  await expect(button).toHaveText(/Answer ready/);
  const [own, account] = await Promise.all([button.boundingBox(), page.locator('.account-button').boundingBox()]);
  expect(Math.abs(own!.y + own!.height / 2 - (account!.y + account!.height / 2))).toBeLessThan(2);
  expect(own!.x + own!.width).toBeLessThanOrEqual(account!.x);
  await button.click();
  await expect(page.getByRole('complementary', { name: 'Chat' })).toContainText('It is Tuesday.');
});

test('on a phone the chat steps aside while the page moves down, and is back with the first move up, for the keyboard and at the end', async ({ world }) => {
  const { page } = await onDay(world, 'dayphone', PHONE);
  const wrap = page.locator('.board-dock-wrap');
  const button = wrap.getByRole('button', { name: /^Chat/ });
  // Faded out it takes no press either.
  const faded = () => wrap.locator('.board-dock').evaluate((dock) => getComputedStyle(dock).opacity === '0' && getComputedStyle(dock).pointerEvents === 'none');
  await expect.poll(faded).toBe(false);
  // A board higher than some screens, as people have them.
  await page.addStyleTag({ content: '.page { min-height: 3000px }' });
  const by = (y: number) => page.evaluate((distance) => window.scrollBy(0, distance), y);
  await by(300);
  await expect(wrap).toHaveAttribute('data-aside', '');
  await expect.poll(faded).toBe(true);
  await by(-60);
  await expect.poll(faded).toBe(false);
  await by(100);
  await expect.poll(faded).toBe(true);
  await button.focus();
  await expect.poll(faded).toBe(false);
  await button.blur();
  await expect.poll(faded).toBe(true);
  await by(100_000);
  await expect.poll(faded).toBe(false);
  await openChat(page);
});

test('on a phone a tile above that finds its height only now moves the page, and that is no scroll up: the chat stays aside', async ({ world }) => {
  const files = () => ({ ...boardFiles(1), 'theme.json': JSON.stringify(DEFAULT_THEME) });
  const { page, runner } = await world.user('daygrow', { name: 'Ada Example', viewport: PHONE, touch: true, files });
  await runner.connect();
  // The first tile's page is held back: until it says how high it is, the tile has its full height.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(/\/w\/[^/]+\/echo\//, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto('/', { waitUntil: 'commit' });
  const wrap = page.locator('.board-dock-wrap');
  await wrap.waitFor();
  const height = () => page.locator(pinned('echo')).evaluate((tile) => Math.round(tile.getBoundingClientRect().height));
  const full = await height();
  await page.evaluate(() => {
    document.querySelector<HTMLElement>('.page')!.style.minHeight = '3000px';
    window.scrollBy(0, 500);
  });
  await expect(wrap).toHaveAttribute('data-aside', '');
  release();
  await expect.poll(height).toBeLessThan(full);
  // What is on the screen stays where it is: the page has moved up by what the tile lost.
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(500 - (full - (await height())));
  await expect(wrap).toHaveAttribute('data-aside', '');
  // The person's own scroll up brings it, as ever.
  await page.evaluate(() => window.scrollBy(0, -60));
  await expect(wrap).not.toHaveAttribute('data-aside');
});

test('on a phone the day is only read at rest: what puts a line away comes with "Show all", as large as a finger', async ({ world, server }) => {
  const { page } = await onDay(world, 'dayrest', PHONE);
  for (const widget of ['echo', 'version', 'linker']) {
    const lines = [1, 2].map((n) => ({ text: `${widget} says ${n}`, until: until(n + 1) }));
    expect(await apiCall(page, server, 'PUT', '/api/now-lines', { widget, lines })).toBe(200);
  }
  const lines = today(page).locator('.today-line');
  const all = today(page).getByRole('button', { name: 'Show all (6)' });
  await expect(all).toBeVisible();
  expect(await lines.count()).toBeLessThan(6);
  const away = today(page).getByRole('button', { name: /^(Hide this line of|More for)/ });
  await expect(away.filter({ visible: true })).toHaveCount(0);
  expect((await all.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await all.tap();
  await expect(lines).toHaveCount(6);
  await expect(away.first()).toBeVisible();
  const box = (await away.first().boundingBox())!;
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
});
