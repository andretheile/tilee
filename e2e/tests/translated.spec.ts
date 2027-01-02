// The page in a browser that translates it, as Chrome and Firefox offer to whoever reads neither English nor German. That
// changes the page below React's hands (support/translation.ts), which took the whole page down at the first press that
// changed a text: nobody could sign up. A person signs up on such a page, and what the page writes anew is there, whole
// and once.

import type { Page } from '@playwright/test';
import { codeOf, newBrowserContext, nthMail, startMailHub } from '../support/mail.ts';
import { expect, PASSWORD, test, uniqueHandle } from '../support/server.ts';
import { translates } from '../support/translation.ts';

/** All that the page says now. */
const words = (page: Page) => page.evaluate(() => (document.getElementById('root') as HTMLElement).innerText.replace(/\s+/g, ' '));

for (const browserName of ['chrome', 'firefox'] as const) {
  test(`a person whose browser translates the page as ${browserName} does signs up and has a board`, async ({ browser }) => {
    const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
    const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
    try {
      await context.addInitScript(translates, browserName);
      const page = await context.newPage();
      await page.goto('/signup');
      // Without an address the form says so, which goes again; then the button says something else while it works.
      await page.getByRole('button', { name: 'Send me a code' }).click();
      const address = `translated-${browserName}@example.org`;
      await page.getByLabel('Your e-mail address').fill(address);
      await page.getByRole('button', { name: 'Send me a code' }).click();
      const code = page.getByLabel('Code from the e-mail');
      await code.fill('00000000');
      await page.getByRole('button', { name: 'Continue' }).click();
      await expect(page.getByRole('alert')).toBeVisible();
      await code.fill(codeOf(await nthMail(mail.relay, address, 1)));
      await page.getByRole('button', { name: 'Continue' }).click();

      await page.getByLabel('Your name').fill('Tran Example');
      const handle = page.getByRole('textbox', { name: /^Your username/ });
      await handle.fill('admin');
      await expect(page.getByText('@admin is reserved')).toBeVisible();
      const own = uniqueHandle('tr');
      await handle.fill(own);
      await expect(page.getByText(`@${own} is free`)).toBeVisible();
      await expect(page.getByText('@admin is reserved')).toHaveCount(0);
      await page.getByLabel('Choose a password').fill(PASSWORD);
      await page.getByRole('button', { name: 'Create my board' }).click();
      await expect(page.getByRole('button', { name: 'Account: Tran Example' })).toBeVisible();
      await expect(page.getByText('This page had to stop')).toHaveCount(0);
    } finally {
      await context.close();
      await mail.stop();
    }
  });

  test(`what the page writes anew stands there once, translated as ${browserName} does`, async ({ browser }) => {
    const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
    const contexts = await Promise.all([0, 1].map(() => newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } })));
    try {
      await contexts[1]!.addInitScript(translates, browserName);
      const [plain, translated] = await Promise.all(contexts.map((context) => context.newPage()));
      for (const path of ['/', '/signup', '/help']) {
        for (const page of [plain!, translated!]) {
          await page.goto(path);
          await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
          // Every text of the page is another one then, and again another.
          for (let i = 0; i < 3; i++) {
            const is = await page.locator('html').getAttribute('lang');
            await page.getByTestId('language-link').click();
            await expect(page.locator('html')).toHaveAttribute('lang', is === 'de' ? 'en' : 'de');
            await page.waitForTimeout(150);
          }
        }
        await expect.poll(() => words(translated!), path).toBe(await words(plain!));
      }
    } finally {
      for (const context of contexts) await context.close();
      await mail.stop();
    }
  });
}
