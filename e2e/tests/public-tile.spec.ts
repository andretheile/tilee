// The page of a public link in its measures: the tile in the middle, as wide as an opened tile on a
// board and as high as what it draws, which it follows; a wide tile, one that fills its frame and one
// with more than the window holds; and a phone.

import type { Page } from '@playwright/test';
import { boardFiles, expect, test, type World } from '../support/server.ts';

const DESK = { width: 1440, height: 900 };

/** A tile of `rows` lines of 40 pixels, its `data.rows` if it has any. */
const lines = (body = '') => `<!doctype html><html><head><meta charset="utf-8"><title>Lines</title>
<style>body { margin: 0; padding: 10px; } p { height: 40px; margin: 0; background: color-mix(in srgb, var(--board-fg) 8%, transparent); }</style></head>
<body${body}><div id="rows"></div>
<script>board.onData((data) => { document.getElementById('rows').innerHTML = '<p>One line</p>'.repeat(data && data.rows ? data.rows : 3); });</script></body></html>`;
const manifest = (title: string, w: number) => JSON.stringify({ version: 1, title, size: { w, h: 3 } });

/** A person's board with three tiles, and the address of each one's public link. */
async function links(world: World, server: { url: string }, handle: string) {
  const owner = await world.user(handle, {
    files: () => ({
      ...boardFiles(1),
      'widgets/lines/index.html': lines(),
      'widgets/lines/widget.json': manifest('Lines', 3),
      'widgets/wide/index.html': lines(),
      'widgets/wide/widget.json': manifest('Wide', 12),
      'widgets/fill/index.html': lines(' class="t-fill"'),
      'widgets/fill/widget.json': manifest('Fill', 3),
    }),
  });
  const link = async (widget: string): Promise<string> => {
    const made = await owner.page.context().request.post(`${server.url}/api/shares/${widget}/public-link`, { data: {}, headers: { origin: server.url } });
    return /\/p\/[A-Za-z0-9_-]{43}/.exec(await made.text())![0];
  };
  return { owner, lines: await link('lines'), wide: await link('wide'), fill: await link('fill') };
}

const boxOf = async (page: Page, part: string) => (await page.locator(part).boundingBox())!;
const heightOf = async (page: Page) => Math.round((await boxOf(page, '.tile-public')).height);

test('a public tile stands in the middle, as wide as an opened tile and as high as what it draws, which it follows', async ({ world, server }) => {
  const at = await links(world, server, 'pubfit');
  const page = await world.anonymous();
  await page.setViewportSize(DESK);
  await page.goto(at.lines);
  const widget = page.frameLocator('.tile-public iframe');
  await expect(widget.locator('p')).toHaveCount(3);
  // Three lines and the padding above and below them, and the tile's own edge.
  await expect.poll(() => heightOf(page)).toBe(3 * 40 + 20 + 2);
  const tile = await boxOf(page, '.tile-public');
  expect(tile.width).toBe(760);
  expect(Math.round(tile.x)).toBe((DESK.width - 760) / 2);
  const head = await boxOf(page, '.public-head');
  expect([head.x, head.width]).toEqual([tile.x, tile.width]);

  // More lines make it higher; the frame inside keeps its size, so nothing in the tile is laid out anew by it.
  const frame = await boxOf(page, '.tile-public iframe');
  await at.owner.runner.putData('lines', { rows: 6 });
  await expect(widget.locator('p')).toHaveCount(6);
  await expect.poll(() => heightOf(page)).toBe(6 * 40 + 20 + 2);
  expect(await boxOf(page, '.tile-public iframe')).toEqual(frame);

  // More than the window holds: up to the page's foot, and the rest scrolls inside the tile.
  await at.owner.runner.putData('lines', { rows: 60 });
  await expect(widget.locator('p')).toHaveCount(60);
  await expect.poll(() => heightOf(page)).toBeGreaterThan(700);
  const [whole, foot] = await Promise.all([boxOf(page, '.tile-public'), boxOf(page, '.page-foot')]);
  expect(whole.y + whole.height).toBeLessThanOrEqual(foot.y);
  expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBe(DESK.height);
  await widget.locator('p').last().scrollIntoViewIfNeeded();
  await expect(widget.locator('p').last()).toBeInViewport();
  await page.context().close();
});

test('a wide tile keeps a board\'s width, one that fills its frame the whole height, and on a phone both edges are the screen\'s', async ({ world, server }) => {
  const at = await links(world, server, 'pubwide');
  const page = await world.anonymous();
  await page.setViewportSize(DESK);
  await page.goto(at.wide);
  await expect(page.frameLocator('.tile-public iframe').locator('p')).toHaveCount(3);
  await expect.poll(async () => (await boxOf(page, '.tile-public')).width).toBe(1280);

  await page.goto(at.fill);
  await expect(page.frameLocator('.tile-public iframe').locator('p')).toHaveCount(3);
  await page.waitForTimeout(600);
  expect(await heightOf(page)).toBeGreaterThan(700);
  expect((await boxOf(page, '.tile-public')).width).toBe(760);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(at.lines);
  await expect.poll(() => heightOf(page)).toBe(3 * 40 + 20 + 2);
  const tile = await boxOf(page, '.tile-public');
  expect(tile.x).toBeLessThanOrEqual(16);
  expect(tile.x + tile.width).toBeGreaterThanOrEqual(390 - 16);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
  await page.context().close();
});

test('a public tile that was asked for too often is there after "Try again", and goes on hearing what changes', async ({ world, server }) => {
  const at = await links(world, server, 'pubagain');
  const page = await world.anonymous();
  await page.route(/\/api\/public\/[^/]+$/, (route) => route.fulfill({ status: 429, json: { error: { code: 'too_many_requests', message: 'too many requests; try again in a minute' } } }));
  await page.goto(at.lines);
  await expect(page.getByRole('heading', { name: 'Too many requests' })).toBeVisible();
  await page.unrouteAll();
  await page.getByRole('button', { name: 'Try again' }).click();
  const widget = page.frameLocator('.tile-public iframe');
  await expect(widget.locator('p')).toHaveCount(3);
  await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
  await at.owner.runner.putData('lines', { rows: 5 });
  await expect(widget.locator('p')).toHaveCount(5);
  await page.context().close();
});
