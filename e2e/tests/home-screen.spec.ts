// Opened from an iPhone's home screen, the page begins right below the clock and scrolls through under it. iOS paints the
// clock's place in one plain colour instead when something fixed or sticky as wide as the screen has one at the point it
// looks at, 4 pixels down in the middle. Chromium cannot be such an app, so the tests answer the page's two questions about
// that with yes; what iOS then draws only an iPhone shows.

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

/** What stands at the point iOS looks at, fixed or sticky and as wide as the screen, with a colour of its own. */
const paintsTheClock = (page: Page) =>
  page.evaluate(() => {
    for (let at = document.elementFromPoint(innerWidth / 2, 4); at; at = at.parentElement) {
      const { position, backgroundColor } = getComputedStyle(at);
      if (/fixed|sticky/.test(position) && at.getBoundingClientRect().width >= innerWidth * 0.9 && backgroundColor !== 'rgba(0, 0, 0, 0)') return at.className;
    }
    return null;
  });

const topOf = async (page: Page, name: string) => (await page.getByRole('button', { name }).first().boundingBox())!.y;

for (const style of ['day', 'glaze', 'leaf', 'lines', 'terminal', 'contrast']) {
  test(`the board scrolls through under the clock in the look ${style}, and its buttons stand clear of it`, async ({ world }) => {
    const files = {
      ...boardFiles(1),
      'board.json': JSON.stringify({ version: 1, title: 'Tall board', pinned: [{ widget: 'echo', x: 0, y: 0, w: 4, h: 9 }, { widget: 'version', x: 4, y: 0, w: 4, h: 9 }] }),
      'theme.json': JSON.stringify({ version: 1, style, mode: 'light' }),
    };
    const { page } = await claudeReady(world, 'clock', { files: () => files, viewport: PHONE });
    await fromHomeScreen(page);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-style', style);
    expect(await topOf(page, 'Notifications')).toBeGreaterThanOrEqual(11);
    expect(await paintsTheClock(page)).toBeNull();
    // The tiles arrive a moment after the bar: until then there is nothing to scroll.
    await expect.poll(() => page.evaluate(() => (window.scrollTo(0, 120), window.scrollY))).toBeGreaterThan(60);
    expect(await paintsTheClock(page)).toBeNull();
  });
}

test('the plain chat has its bar clear of the clock', async ({ browser }, testInfo) => {
  const model = await ModelStandIn.start();
  const { hub, stop } = await startServerHub({ ADMINS: 'chief', ...model.env });
  await createAccount(hub, 'chief', 'Chief Admin');
  await serverWorld(browser, hub, async (world) => {
    const page = await world.page('chief', PHONE);
    await page.goto('/chat');
    expect(await topOf(page, 'Conversations')).toBeGreaterThanOrEqual(14);
    await page.getByRole('button', { name: 'Conversations' }).click();
    expect(await topOf(page, 'Close')).toBeGreaterThanOrEqual(14);
  }, testInfo);
  await stop();
  await model.close();
});
