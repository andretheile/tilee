// The board beside the open chat: in a wide window it gives the chat its room, so that no tile lies under it, and every tile
// stays at its place; in a narrower one the chat lies over the board, which keeps its width.

import type { Page } from '@playwright/test';
import { sideways } from '../support/page.ts';
import { boardFiles, expect, test, type World } from '../support/server.ts';

const chat = (page: Page) => page.getByRole('complementary', { name: 'Chat' });

async function open(world: World, style: string, width: number): Promise<Page> {
  const files = { ...boardFiles(1), 'theme.json': JSON.stringify({ version: 1, style }) };
  const { page } = await world.user('beside', { name: 'Ada Example', files: () => files, viewport: { width, height: 900 } });
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('data-style', style);
  await expect(page.locator('.grid > .cell').first()).toBeVisible();
  return page;
}

/** What stands on the grid, in the page's order: where, and how large. */
const standing = (page: Page) =>
  page.locator('.grid > *').evaluateAll((all) => all.map((el) => el.getBoundingClientRect()).map(({ left, right, top, height }) => ({ left: Math.round(left), right: Math.round(right), top: Math.round(top), height: Math.round(height) })));

async function openChat(page: Page): Promise<{ x: number }> {
  // Each look says something else on it.
  await page.locator('.chat-button').first().click();
  await expect(chat(page)).toBeVisible();
  await chat(page).evaluate((el) => Promise.all(el.getAnimations().map((animation) => animation.finished)));
  return (await chat(page).boundingBox())!;
}

for (const style of ['day', 'glaze', 'leaf', 'lines', 'terminal']) {
  test(`${style}: in a wide window every tile stands left of the chat, at its place, and has its width back when the chat closes`, async ({ world }) => {
    const page = await open(world, style, 1440);
    const before = await standing(page);
    const { x } = await openChat(page);
    await expect.poll(async () => Math.max(...(await standing(page)).map(({ right }) => right))).toBeLessThanOrEqual(Math.ceil(x));
    const beside = await standing(page);
    expect(beside.map(({ left }) => left)[0]).toBe(before[0]!.left);
    // In the same rows and as high as before, but for a day whose words need another row there.
    const day = (await page.locator('.today-open').count()) > 0;
    if (!day) expect(beside.map(({ top, height }) => [top, height])).toEqual(before.map(({ top, height }) => [top, height]));
    expect(await sideways(page)).toBeLessThanOrEqual(0);
    await chat(page).getByRole('button', { name: 'Close the chat' }).click();
    await expect.poll(() => standing(page)).toEqual(before);
  });
}

test('under 1160 pixels the chat lies over the board, which stays as wide as it is', async ({ world }) => {
  const page = await open(world, 'day', 1159);
  const before = await standing(page);
  const { x } = await openChat(page);
  expect(await standing(page)).toEqual(before);
  expect(Math.max(...before.map(({ right }) => right))).toBeGreaterThan(x);
  // From there on it makes room, and no tile is narrower than in the narrowest window with a grid.
  await page.setViewportSize({ width: 1160, height: 900 });
  await expect.poll(async () => Math.max(...(await standing(page)).map(({ right }) => right))).toBeLessThanOrEqual(x + 1);
  const narrowest = Math.min(...(await standing(page)).map(({ left, right }) => right - left));
  await chat(page).getByRole('button', { name: 'Close the chat' }).click();
  await page.setViewportSize({ width: 721, height: 900 });
  await expect.poll(async () => Math.min(...(await standing(page)).map(({ left, right }) => right - left))).toBeLessThanOrEqual(narrowest + 1);
});
