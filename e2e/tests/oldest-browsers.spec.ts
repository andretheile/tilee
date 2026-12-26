// The page in the oldest browsers that it names (shell/index.html), as far as the test's new one can be made one: without
// what came after Safari 16.4 and Firefox 121. And what stands there when something of the page cannot be drawn after all.

import type { Page } from '@playwright/test';
import { expect, test } from '../support/server.ts';
import { openSetting, settingsWindow } from '../support/menu.ts';

/** Safari has popovers since 17, Firefox popovers and sentences since 125. */
const withoutTheNewest = (page: Page) =>
  page.addInitScript(() => {
    for (const name of ['popover', 'showPopover', 'hidePopover', 'togglePopover']) delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
    const { matches } = Element.prototype;
    const older = function (this: Element, selectors: string): boolean {
      if (selectors.includes(':popover-open')) throw new SyntaxError(`'${selectors}' is not a valid selector`);
      return matches.call(this, selectors);
    };
    Element.prototype.matches = older as typeof matches;
    delete (Intl as unknown as Record<string, unknown>).Segmenter;
  });

const explains = (page: Page) => settingsWindow(page).getByRole('button', { name: 'About “Your picture”' });

test('the gallery shows its cards, and a "?" says what it has to say', async ({ world }) => {
  const { page, runner } = await world.user('older', { viewport: { width: 1280, height: 900 } });
  await runner.connect();
  await withoutTheNewest(page);
  await page.goto('/gallery');
  await expect(page.locator('article.gallery-card .gallery-card-desc').first()).toHaveText(/\w/);
  await page.goto('/');
  await openSetting(page, 'Look');
  await explains(page).click();
  const hint = page.locator('.hint');
  await expect(hint).toContainText('PNG, JPEG or WebP');
  await expect(hint).toBeInViewport({ ratio: 1 });
  await explains(page).click();
  await expect(hint).toHaveCount(0);
});

test('a page that cannot be drawn says so, and how to go on', async ({ world }) => {
  const { page, runner } = await world.user('stops', { viewport: { width: 1280, height: 900 } });
  await runner.connect();
  await page.addInitScript(() => {
    HTMLElement.prototype.showPopover = () => {
      throw new Error('for the test');
    };
  });
  await page.goto('/');
  await openSetting(page, 'Look');
  await explains(page).click();
  const said = page.getByRole('alert');
  await expect(said).toContainText('Something went wrong');
  await expect(settingsWindow(page)).toHaveCount(0);
  await said.getByRole('button', { name: 'Reload' }).click();
  await expect(settingsWindow(page)).toBeVisible();
  await expect(said).toHaveCount(0);
});
