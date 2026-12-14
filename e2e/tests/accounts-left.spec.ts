// How many accounts are left, in the browser, on a hub open to anyone with
// MAX_ACCOUNTS 3: the sign-in page under "Create a board", and the first screen of the sign-up, with
// many, one and none left, in English and in German, at a phone's width. With none left
// neither "Create a board" nor a field for an address, also on /signup opened directly, and a sign-up
// refused for lack of room says the same sentence. A page that is open shows the new number at its
// next look, going from the one page to the other, without a reload. With ACCOUNTS_LEFT_SHOWN=off, or
// with 20 or more left, the pages say no number; servers of invited people are mail.spec.ts's and
// server.spec.ts's.

import type { Browser } from '@playwright/test';
import { codeOf, newBrowserContext, nthMail, startMailHub, type MailHub } from '../support/mail.ts';
import { expect, PASSWORD, test, uniqueHandle } from '../support/server.ts';
import { G } from '../support/german.ts';
import { fitsWidth } from '../support/page.ts';

const LEFT = '{n} board is left on this server.|{n} boards are left on this server.';
const NONE = 'No board is left on this server right now.';
const START = 'Start with your e-mail address to create your board on {app}.';

/** An account opened by open sign-up, in a browser of its own that is closed again: it takes a place. */
async function opened(browser: Browser, mail: MailHub, handle: string): Promise<void> {
  const context = await newBrowserContext(browser, mail.server);
  try {
    const address = `${handle}@example.org`;
    const send = async (path: string, data: unknown) => {
      const res = await context.request.post(`${mail.server.url}${path}`, { data, headers: { origin: mail.server.url } });
      return { status: res.status(), body: await res.json().catch(() => null) };
    };
    expect((await send('/api/codes', { purpose: 'signup', address, language: 'en' })).status).toBe(202);
    const code = codeOf(await nthMail(mail.relay, address, 1));
    expect((await send('/api/codes/current/verify', { code })).status).toBe(200);
    for (let attempt = 0; ; attempt++) {
      const made = await send('/api/signup', { handle, name: handle, password: PASSWORD, language: 'en' });
      if (made.status === 201) break;
      // At most two passwords are hashed at once: wait for a turn.
      if (made.status !== 429 || attempt > 20) throw new Error(`could not open ${handle}: ${made.status} ${JSON.stringify(made.body)}`);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  } finally {
    await context.close();
  }
}

test('the sign-in page and the sign-up say how many boards are left, with many, one and none, in English and in German', async ({ browser }) => {
  const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo', MAX_ACCOUNTS: '3' } });
  const english = await newBrowserContext(browser, mail.server);
  const german = await newBrowserContext(browser, mail.server, { locale: 'de-DE' });
  try {
    // Many: under "Create a board", and on the sign-up's first screen beside its field.
    const en = await english.newPage();
    await en.goto('/');
    await expect(en.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(en.getByRole('link', { name: 'Create a board' })).toBeVisible();
    await expect(en.getByTestId('accounts-left')).toHaveText('3 boards are left on this server.');
    await fitsWidth(en);
    const dePage = await german.newPage();
    await dePage.goto('/');
    await expect(dePage.getByRole('link', { name: G('Create a board') })).toBeVisible();
    await expect(dePage.getByTestId('accounts-left')).toHaveText(G(LEFT, { n: 3 }));
    await fitsWidth(dePage);
    await en.getByRole('link', { name: 'Create a board' }).click();
    await expect(en.getByRole('heading', { name: 'Create your board' })).toBeVisible();
    await expect(en.locator('.auth-lead')).toHaveText(`Start with your e-mail address to create your board on Example. 3 boards are left on this server.`);
    await expect(en.getByLabel('Your e-mail address')).toBeVisible();
    await fitsWidth(en);

    // One: the open sign-in page sees it when it is gone back to, without a reload.
    await opened(browser, mail, uniqueHandle('al'));
    await opened(browser, mail, uniqueHandle('al'));
    await en.getByRole('link', { name: 'Back to sign in' }).click();
    await expect(en.getByTestId('accounts-left')).toHaveText('1 board is left on this server.');
    await expect(en.getByRole('link', { name: 'Create a board' })).toBeVisible();
    await dePage.reload();
    await expect(dePage.getByTestId('accounts-left')).toHaveText(G(LEFT, { n: 1 }));
    await dePage.getByRole('link', { name: G('Create a board') }).click();
    await expect(dePage.getByRole('heading', { name: G('Create your board') })).toBeVisible();
    await expect(dePage.locator('.auth-lead')).toHaveText(`${G(START, { app: 'Example' })} ${G(LEFT, { n: 1 })}`);
    await fitsWidth(dePage);
    const late = await english.newPage();
    await late.goto('/signup');
    await expect(late.getByTestId('accounts-left')).toHaveText('1 board is left on this server.');

    // None: the last place is taken while these pages are open.
    await opened(browser, mail, uniqueHandle('al'));
    // A sign-up refused for lack of room says the page's sentence, in either language.
    await late.getByLabel('Your e-mail address').fill('late@example.org');
    await late.getByRole('button', { name: 'Send me a code' }).click();
    await expect(late.getByRole('alert')).toHaveText(NONE);
    await dePage.getByLabel(G('Your e-mail address')).fill('spaet@example.org');
    await dePage.getByRole('button', { name: G('Send me a code') }).click();
    await expect(dePage.getByRole('alert')).toHaveText(G(NONE));
    // The sign-up's first screen at its next look: no field for an address.
    await en.getByRole('link', { name: 'Create a board' }).click();
    await expect(en.getByRole('heading', { name: 'Create your board' })).toBeVisible();
    await expect(en.getByTestId('accounts-left')).toHaveText(NONE);
    await expect(en.getByLabel('Your e-mail address')).toHaveCount(0);
    // The sign-in page: no "Create a board".
    await en.getByRole('link', { name: 'Back to sign in' }).click();
    await expect(en.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await expect(en.getByTestId('accounts-left')).toHaveText(NONE);
    await expect(en.getByRole('link', { name: 'Create a board' })).toHaveCount(0);
    await fitsWidth(en);
    // /signup opened directly.
    await en.goto('/signup');
    await expect(en.getByTestId('accounts-left')).toHaveText(NONE);
    await expect(en.getByLabel('Your e-mail address')).toHaveCount(0);
    await expect(en.getByRole('link', { name: 'Back to sign in' })).toBeVisible();
    // And in German.
    await dePage.goto('/');
    await expect(dePage.getByTestId('accounts-left')).toHaveText(G(NONE));
    await expect(dePage.getByRole('link', { name: G('Create a board') })).toHaveCount(0);
    await fitsWidth(dePage);
    await dePage.goto('/signup');
    await expect(dePage.getByRole('heading', { name: G('Create your board') })).toBeVisible();
    await expect(dePage.getByTestId('accounts-left')).toHaveText(G(NONE));
    await expect(dePage.getByLabel(G('Your e-mail address'))).toHaveCount(0);
  } finally {
    await english.close();
    await german.close();
    await mail.stop();
  }
});

test('with ACCOUNTS_LEFT_SHOWN=off the pages of an open server say no number', async ({ browser }) => {
  const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo', MAX_ACCOUNTS: '3', ACCOUNTS_LEFT_SHOWN: 'off' } });
  const context = await newBrowserContext(browser, mail.server);
  try {
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Create a board' })).toBeVisible();
    await expect(page.getByTestId('accounts-left')).toHaveCount(0);
    await page.getByRole('link', { name: 'Create a board' }).click();
    await expect(page.getByLabel('Your e-mail address')).toBeVisible();
    await expect(page.locator('.auth-lead')).toHaveText('Start with your e-mail address to create your board on Example.');
    await expect(page.getByTestId('accounts-left')).toHaveCount(0);
  } finally {
    await context.close();
    await mail.stop();
  }
});

test('with 20 or more boards left the pages say no number; with 19 they do', async ({ browser }) => {
  const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo', MAX_ACCOUNTS: '20' } });
  const context = await newBrowserContext(browser, mail.server);
  try {
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Create a board' })).toBeVisible();
    await expect(page.getByTestId('accounts-left')).toHaveCount(0);
    await page.getByRole('link', { name: 'Create a board' }).click();
    await expect(page.locator('.auth-lead')).toHaveText('Start with your e-mail address to create your board on Example.');
    await expect(page.getByTestId('accounts-left')).toHaveCount(0);

    await opened(browser, mail, uniqueHandle('nineteen'));
    await page.goto('/');
    await expect(page.getByTestId('accounts-left')).toHaveText('19 boards are left on this server.');
  } finally {
    await context.close();
    await mail.stop();
  }
});
