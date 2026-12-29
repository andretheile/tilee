// Opened from an iPhone's home screen: iOS blurs the page's first pixels, with the buttons in them, unless something
// fixed with one plain colour is at the point it looks at, 4 pixels down in the middle (.screen-edge in
// shell/src/parts/base.css). Chromium cannot be such an app, so the tests answer its two questions with yes; whether iOS
// then leaves the blur out only an iPhone shows.

import type { Page } from '@playwright/test';
import { ModelStandIn } from '../api/support/model-stand-in.ts';
import { startServerHub } from '../support/hub.ts';
import { boardFiles, claudeReady, createAccount, expect, serverWorld, test } from '../support/server.ts';

/** An iPhone of 393 by 852, less the 59 pixels of the clock's bar. */
const PHONE = { width: 393, height: 793 };

/** The page takes itself for an iPhone's app from the home screen. */
async function fromHomeScreen(page: Page): Promise<void> {
  await page.route('**/assets/*.css', async (route) => {
    const response = await route.fetch();
    const css = await response.text();
    await route.fulfill({ response, body: css.replace(/@supports ?\(-webkit-touch-callout: ?none\)/g, '@supports (display:block)').replace(/\(display-mode: ?standalone\)/g, '(min-width:0)') });
  });
}

/** What iOS finds at its point: how it is placed, how large it is, and whether its colour lets something through. */
const edge = (page: Page) =>
  page.evaluate(() => {
    const met = document.elementFromPoint(innerWidth / 2, 4)!;
    const { position, backgroundColor, backdropFilter } = getComputedStyle(met);
    const { width, height } = met.getBoundingClientRect();
    return { position, wide: width === innerWidth, high: height > 10, plain: /^rgb\(/.test(backgroundColor) && backdropFilter === 'none', color: backgroundColor };
  });
const PLAIN = { position: 'fixed', wide: true, high: true, plain: true };

const topOf = async (page: Page, name: string) => (await page.getByRole('button', { name }).first().boundingBox())!.y;

for (const style of ['day', 'glaze', 'leaf', 'lines', 'terminal', 'contrast']) {
  test(`the board has a plain upper edge in the look ${style}, and its buttons stand below it`, async ({ world }) => {
    const { page } = await claudeReady(world, 'edge', { files: () => ({ ...boardFiles(1), 'theme.json': JSON.stringify({ version: 1, style, mode: 'light' }) }), viewport: PHONE });
    // In a browser's tab there is none.
    await expect(page.locator('html')).toHaveAttribute('data-style', style);
    await expect(page.locator('.screen-edge')).toBeHidden();

    await fromHomeScreen(page);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-style', style);
    await expect(page.locator('.screen-edge')).toBeVisible();
    expect(await edge(page)).toMatchObject(PLAIN);
    expect(await topOf(page, 'Notifications')).toBeGreaterThanOrEqual(11);
    // Also where a tile is under it.
    await page.evaluate(() => window.scrollTo(0, 120));
    expect(await edge(page)).toMatchObject(PLAIN);
  });
}

test('the plain chat has it too, also over its open list, and its bar stands clear of the clock', async ({ browser }, testInfo) => {
  const model = await ModelStandIn.start();
  const { hub, stop } = await startServerHub({ ADMINS: 'chief', ...model.env });
  await createAccount(hub, 'chief', 'Chief Admin');
  await serverWorld(browser, hub, async (world) => {
    const page = await world.page('chief', PHONE);
    await page.goto('/chat');
    expect(await topOf(page, 'Conversations')).toBeGreaterThanOrEqual(14);

    await fromHomeScreen(page);
    await page.reload();
    await expect(page.getByRole('button', { name: 'Conversations' })).toBeVisible();
    const closed = await edge(page);
    expect(closed).toMatchObject(PLAIN);
    expect(closed.color).toBe(await page.locator('.talk').evaluate((el) => getComputedStyle(el).backgroundColor));
    expect(await topOf(page, 'Conversations')).toBeGreaterThanOrEqual(14);
    await page.getByRole('button', { name: 'Conversations' }).click();
    await expect(page.getByRole('navigation', { name: 'Conversations' })).toBeVisible();
    expect(await edge(page)).toMatchObject(PLAIN);
  }, testInfo);
  await stop();
  await model.close();
});
