// A browser too old for the page (shell/index.html): its own code never runs there, so the document
// itself says it, in both languages, by its style alone. The test's browser is new: for it to pass for an old one,
// the style's question is turned into one that no browser answers with yes, and the script is kept away.

import type { Page } from '@playwright/test';
import { expect, test } from '../support/server.ts';

const EN = 'This browser is too old for Tilee.';
const DE = 'Dieser Browser ist zu alt für Tilee.';

/** The page's script never arrives, as on a very slow connection. */
const withoutScript = (page: Page) => page.route('**/assets/*.js', () => {});

/** The document as a browser without color-mix reads it. */
async function asOldBrowser(page: Page): Promise<void> {
  await page.route('/', async (route) => {
    const response = await route.fetch();
    const html = await response.text();
    const old = html.replace(/@supports \(color: ?color-mix\([^)]*\)\)/, '@supports (color: no-such-colour)');
    expect(old).not.toBe(html);
    await route.fulfill({ response, body: old });
  });
}

test('a browser too old for the page says so in both languages after a few seconds, and what is needed', async ({ world }) => {
  const page = await world.anonymous();
  await asOldBrowser(page);
  await withoutScript(page);
  await page.goto('/', { waitUntil: 'commit' });
  const sentence = page.locator('.too-old');
  await expect(sentence).toBeAttached();
  // Not at once: the page may still start.
  await expect(sentence).toBeHidden();
  await expect(page.getByText(EN)).toBeVisible({ timeout: 10_000 });
  await expect(page.getByText(DE)).toBeVisible();
  await expect(sentence).toContainText('Safari 16.4, Chrome 111, Firefox 121');
});

test('a browser that is new enough never shows it, however long the script takes, and the page takes it away', async ({ world }) => {
  const page = await world.anonymous();
  await withoutScript(page);
  await page.goto('/', { waitUntil: 'commit' });
  const sentence = page.locator('.too-old');
  await expect(sentence).toBeAttached();
  await page.waitForTimeout(6_500);
  await expect(sentence).toBeHidden();

  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(sentence).toHaveCount(0);
});
