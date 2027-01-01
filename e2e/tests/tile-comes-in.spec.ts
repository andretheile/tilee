// What a person sees while a board loads: the look's own ground and its plain tiles, and no white of the browser's or
// words of a tile that has no data yet; then the tiles' pages, once they have drawn their data.

import type { Page } from '@playwright/test';
import { DEFAULT_THEME, themeBase } from '../../shell/src/shared/theme.ts';
import { boardFiles, expect, pinned, test, uniqueHandle } from '../support/server.ts';

/** The colours in the tile's frame as a person sees them, as `r,g,b`. */
async function coloursIn(page: Page): Promise<string[]> {
  const picture = await page.locator(`${pinned('echo')} iframe`).screenshot();
  return page.evaluate(async (base64) => {
    const picture = new Image();
    picture.src = `data:image/png;base64,${base64}`;
    await picture.decode();
    const pen = new OffscreenCanvas(picture.width, picture.height).getContext('2d')!;
    pen.drawImage(picture, 0, 0);
    // Without its edge, where the tile's round corners are.
    const { data } = pen.getImageData(16, 16, picture.width - 32, picture.height - 32);
    const seen = new Set<string>();
    for (let at = 0; at < data.length; at += 4) seen.add(data.slice(at, at + 3).join());
    return [...seen];
  }, picture.toString('base64'));
}

/** Stops the requests that match until what it returns is called. */
async function hold(page: Page, address: string | RegExp): Promise<() => void> {
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route(address, async (route) => {
    await held;
    await route.continue();
  });
  return release;
}

const DARK = { 'theme.json': JSON.stringify({ ...themeBase('day'), mode: 'dark' }) };

test('a tile is the plain tile of the look until its page has drawn its data', async ({ world }) => {
  const { page } = await world.user(uniqueHandle('comes-'), { files: () => ({ ...boardFiles(1), ...DARK }) });
  const [releasePage, releaseData] = [await hold(page, /\/w\//), await hold(page, '**/api/data/**')];
  await page.goto('/');
  const frame = page.locator(`${pinned('echo')} iframe`);
  await expect(frame).toBeAttached();
  const plain = await page.locator(pinned('echo')).evaluate((tile) => getComputedStyle(tile).backgroundColor.match(/\d+/g)!.slice(0, 3).join());
  // No page yet, then a page without its data. Before all of it is there its frame shows nothing: Safari lays white under a page in pieces.
  await expect.poll(() => coloursIn(page)).toEqual([plain]);
  await expect(frame).toHaveCSS('opacity', '0');
  releasePage();
  await expect(page.frameLocator(`${pinned('echo')} iframe`).locator('html[data-coming]')).toBeAttached();
  expect(await coloursIn(page)).toEqual([plain]);
  await expect(frame).toHaveAttribute('data-coming', 'data');
  await expect(frame).toHaveCSS('opacity', '1');
  releaseData();
  await expect(frame).not.toHaveAttribute('data-coming');
  await expect.poll(async () => (await coloursIn(page)).length).toBeGreaterThan(1);
});

test('a tile whose data does not come is shown as it is after a moment', async ({ world }) => {
  const { page } = await world.user(uniqueHandle('comes-late-'), { files: () => ({ ...boardFiles(1), ...DARK }) });
  await hold(page, '**/api/data/**');
  await page.goto('/');
  const tile = page.frameLocator(`${pinned('echo')} iframe`).locator('html');
  await expect(tile).toHaveAttribute('data-coming', '');
  await expect(tile).not.toHaveAttribute('data-coming');
  await expect(tile).toHaveCSS('opacity', '1');
  await expect(tile).toHaveCSS('color-scheme', 'dark');
});

test('what comes in place of a tile\'s page is shown, though it never says that it is there', async ({ world }) => {
  const { page } = await world.user(uniqueHandle('comes-not-'), { files: () => ({ ...boardFiles(1), ...DARK }) });
  await page.route(/\/w\//, (route) => route.fulfill({ status: 502, contentType: 'text/html', body: '<p>Not now</p>' }));
  await page.goto('/');
  await expect(page.frameLocator(`${pinned('echo')} iframe`).getByText('Not now')).toBeVisible();
  await expect(page.locator(`${pinned('echo')} iframe`)).toHaveCSS('opacity', '1');
});

test('a board that is always dark opens dark on a light system, before the page\'s code is there', async ({ world }) => {
  const { page } = await world.user(uniqueHandle('dark-'), { files: () => ({ ...boardFiles(1), 'theme.json': JSON.stringify({ ...DEFAULT_THEME, mode: 'dark' }) }) });
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  await expect(page.locator(pinned('echo'))).toBeVisible();
  const ground = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const dark = await ground();
  // The page's own code does not come, so only its first script has run.
  await page.route(/\/assets\/index-[^/]*\.js/, () => {});
  await page.reload({ waitUntil: 'commit' });
  await page.locator('#root').waitFor({ state: 'attached' });
  await expect.poll(ground).toBe(dark);
  await expect(page.locator('html')).toHaveAttribute('data-mode', 'dark');
  await expect(page.locator(pinned('echo'))).toHaveCount(0);
});

test('on a slow line the plain tiles stand still until the board is there', async ({ world }) => {
  const { page } = await world.user(uniqueHandle('slow-'), { files: () => ({ ...boardFiles(1), ...DARK }) });
  const outline = page.locator('.skeleton[data-shape="page"]');
  // What shows of the outline in each picture that the browser draws, from the first one until the board is there.
  await page.addInitScript(() => {
    const seen: number[] = [];
    Object.assign(window, { seen });
    const look = () => {
      if (document.querySelector('.tile')) return;
      const outline = document.querySelector('.skeleton');
      if (outline) seen.push(Number(getComputedStyle(outline).opacity));
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  const [releasePage, releaseBoard] = [await hold(page, /\/assets\/BoardApp-/), await hold(page, /\/assets\/SignedIn-/)];
  await page.goto('/');
  await expect(outline).toHaveCSS('opacity', '1');
  const before = await outline.elementHandle();
  releasePage();
  // The page's code draws an outline of its own in its place, which goes on where the first one was.
  await expect.poll(() => before!.evaluate((outline) => outline.isConnected)).toBe(false);
  await expect(outline).toHaveCSS('opacity', '1');
  await expect(outline.locator('.skeleton-card')).toHaveCount(6);
  await expect(outline.locator('.skeleton-bar, .skeleton-control')).toHaveCount(0);
  releaseBoard();
  await expect(page.locator(pinned('echo'))).toBeVisible();
  const seen = await page.evaluate(() => (window as unknown as { seen: number[] }).seen);
  expect(seen).toContain(1);
  expect(seen.slice(seen.indexOf(1)).filter((opacity) => opacity < 1)).toEqual([]);
});
