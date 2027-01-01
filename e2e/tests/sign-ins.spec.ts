// Sign-in through another service in the browser, against the stand-in provider of the hub's own
// tests (e2e/api/support/oidc-stand-in.ts), started here on 127.0.0.1; no test reaches a real provider. A
// sign-in added in Settings with the password signs in from the sign-in page; a "no" at the provider
// is said once and is gone after a reload; an open sign-up with a provider that proves the address
// makes an account without a password and without a code, which confirms through the provider where
// the password is asked again and keeps its last sign-in; an invitation accepted with a provider.
//
// With SIGN_INS_PICTURES naming a folder, the sign-in page, the settings entry and the sign-up step
// are pictured there at 1440 and 390 wide.

import path from 'node:path';
import type { Browser, Page } from '@playwright/test';
import { OidcStandIn } from '../api/support/oidc-stand-in.ts';
import { codeOf, newBrowserContext, nthMail, startMailHub, type MailHub } from '../support/mail.ts';
import { expect, PASSWORD, skipFirstVisit, test as base, uniqueHandle } from '../support/server.ts';

interface World {
  mail: MailHub;
  provider: OidcStandIn;
}

const test = base.extend<object, { sso: World }>({
  sso: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const provider = await OidcStandIn.start();
      const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' }, oidc: [{ ...provider.provider('example', 'Example ID'), mailProven: true }] });
      await use({ mail, provider });
      await mail.stop();
      await provider.close();
    },
    { scope: 'worker' },
  ],
});

// Each test goes through the provider and back, some twice, with mails.
test.describe.configure({ timeout: 90_000 });

const PICTURES = process.env.SIGN_INS_PICTURES;

/** The page at 1440 and 390 wide, light, into SIGN_INS_PICTURES; nothing without it. */
async function picture(page: Page, name: string): Promise<void> {
  if (!PICTURES) return;
  const size = page.viewportSize();
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(PICTURES, `${name}-${width}.png`), fullPage: true });
  }
  if (size) await page.setViewportSize(size);
}

async function newPage(browser: Browser, world: World): Promise<Page> {
  const context = await newBrowserContext(browser, world.mail.server, { viewport: { width: 1100, height: 900 }, colorScheme: 'light' });
  return context.newPage();
}

/** An account with a password and `address`, made through the paths of the open sign-up; the page signed in and on its board. */
async function passwordAccount(page: Page, world: World, handle: string, address: string): Promise<void> {
  await page.goto('/');
  const send = (method: string, url: string, body: unknown) =>
    page.evaluate(async ([method, url, body]) => (await fetch(url as string, { method: method as string, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status, [method, url, body] as const);
  expect(await send('POST', '/api/codes', { purpose: 'signup', address })).toBe(202);
  expect(await send('POST', '/api/codes/current/verify', { code: codeOf(await nthMail(world.mail.relay, address, 1)) })).toBe(200);
  expect(await send('POST', '/api/signup', { handle, name: handle, password: PASSWORD })).toBe(201);
  skipFirstVisit(world.mail.server, handle);
  await page.context().clearCookies();
}

/** An open sign-up through the provider, which proves `address`: name and handle only, then the board. */
async function signUpWithProvider(page: Page, world: World, handle: string, address: string): Promise<void> {
  world.provider.subject = `subject-of-${handle}`;
  world.provider.claims = (claims) => ({ ...claims, email: address, email_verified: true });
  try {
    await page.goto('/signup');
    await page.getByRole('button', { name: 'Continue with Example ID' }).click();
    await expect(page).toHaveURL(/\/signup\?with=example$/);
    await expect(page.getByTestId('signup-identity')).toHaveText(`You'll sign in with Example ID, as ${address}. No password needed.`);
  } finally {
    world.provider.claims = (claims) => claims;
  }
  await expect(page.getByLabel('Choose a password')).toHaveCount(0);
  await picture(page, 'sign-up-step');
  await page.getByLabel('Your name').fill(handle);
  await page.getByLabel('Your handle').fill(handle);
  await page.getByRole('button', { name: 'Create my board' }).click();
  await expect(page).not.toHaveURL(/signup/);
}

test('a sign-in added in Settings with the password signs in from the sign-in page', async ({ browser, sso }) => {
  const handle = uniqueHandle('ada');
  const address = `${handle}@example.org`;
  const page = await newPage(browser, sso);
  try {
    await passwordAccount(page, sso, handle, address);
    await page.goto('/login');
    await expect(page.getByRole('button', { name: 'Continue with Example ID' })).toBeVisible();
    await picture(page, 'sign-in-page');
    await page.getByLabel('E-mail address or handle').fill(handle);
    await page.getByLabel('Password').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('button', { name: `Account: ${handle}` })).toBeVisible();

    await page.goto('/settings/sign-ins');
    const settings = page.getByTestId('sign-ins-settings');
    await settings.getByRole('button', { name: 'Add a sign-in with Example ID' }).click();
    // The password is asked first, as adding a passkey asks.
    await settings.getByRole('button', { name: 'Continue with Example ID' }).click();
    await expect(settings.getByRole('alert')).toHaveText('Enter your password: adding a sign-in asks for it every time.');
    await settings.getByLabel('Your password').fill('not the password');
    await settings.getByRole('button', { name: 'Continue with Example ID' }).click();
    await expect(settings.getByRole('alert')).toHaveText("That password isn't right.");
    sso.provider.subject = `subject-of-${handle}`;
    await settings.getByLabel('Your password').fill(PASSWORD);
    await settings.getByRole('button', { name: 'Continue with Example ID' }).click();
    // Through the provider and back to the same entry.
    await expect(page).toHaveURL(/\/settings\/sign-ins$/);
    await expect(settings.getByText('Added: Example ID. You can sign in with it on this board from now on.')).toBeVisible();
    await expect(settings.getByTestId('sign-in').filter({ hasText: 'Example ID' })).toContainText('Not used yet');
    await picture(page, 'settings-sign-ins');
    expect((await nthMail(sso.mail.relay, address, 2)).subject).toContain('Example');

    await page.context().clearCookies();
    await page.goto('/login');
    await page.getByRole('button', { name: 'Continue with Example ID' }).click();
    await expect(page.getByRole('button', { name: `Account: ${handle}` })).toBeVisible();
    await page.goto('/settings/sign-ins');
    await expect(page.getByTestId('sign-in').filter({ hasText: 'Example ID' })).toContainText('Last used');
  } finally {
    await page.context().close();
  }
});

test('a "no" at the provider is said on the sign-in page once, and a reload does not say it again', async ({ browser, sso }) => {
  const page = await newPage(browser, sso);
  try {
    // The person says no at the provider.
    await page.route(`${sso.provider.issuer}/authorize**`, (route) => route.continue({ url: `${route.request().url()}&deny=1` }));
    await page.goto('/login');
    await page.getByRole('button', { name: 'Continue with Example ID' }).click();
    const said = page.getByTestId('signin-failure');
    await expect(said).toHaveText('The sign-in with the other service was cancelled there. Nothing changed.');
    await expect(page).toHaveURL(/\/$/);
    expect(new URL(page.url()).search).toBe('');
    // It is said in place of the front page, which is there again once it was said.
    await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
    await page.reload();
    await expect(page.getByRole('link', { name: 'Create a board' })).toBeVisible();
    await expect(said).toHaveCount(0);
  } finally {
    await page.context().close();
  }
});

test('an open sign-up with a provider that proves the address: no password, no code; it confirms where the password is asked again, and keeps its last sign-in', async ({ browser, sso }) => {
  const handle = uniqueHandle('bea');
  const address = `${handle}@example.org`;
  const page = await newPage(browser, sso);
  try {
    await signUpWithProvider(page, sso, handle, address);
    // No code was sent: the provider proved the address.
    expect(sso.mail.relay.to(address).filter((mail) => /^\d{4} \d{4} /.test(mail.subject))).toHaveLength(0);
    const me = await page.evaluate(async () => (await fetch('/api/me')).json());
    expect(me).toMatchObject({ user: { handle }, address, noPassword: true });
    skipFirstVisit(sso.mail.server, handle);

    // A new address asks for the password again: this account confirms through its provider instead.
    const next = `${handle}.new@example.org`;
    await page.goto('/settings/e-mail-address');
    await page.getByRole('button', { name: 'Change' }).click();
    await page.getByRole('textbox', { name: 'E-mail address' }).fill(next);
    await expect(page.getByLabel('Your password')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Send a code' })).toBeDisabled();
    await page.getByRole('button', { name: 'Confirm with Example ID' }).click();
    // Back at the same entry, with what was typed, and confirmed.
    await expect(page).toHaveURL(/\/settings\/e-mail-address$/);
    await expect(page.getByTestId('confirmed')).toHaveText('Confirmed with Example ID. Go on within five minutes.');
    await expect(page.getByRole('textbox', { name: 'E-mail address' })).toHaveValue(next);
    await page.getByRole('button', { name: 'Send a code' }).click();
    await expect(page.getByLabel('Code from the e-mail')).toBeVisible();
    await page.getByLabel('Code from the e-mail').fill(codeOf(await nthMail(sso.mail.relay, next, 1)));
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    // The address stands in the entry's line and, for a moment, in the sentence that says it changed.
    await expect(page.getByText(next).first()).toBeVisible();

    // Its one way in stays.
    await page.goto('/settings/sign-ins');
    const settings = page.getByTestId('sign-ins-settings');
    await picture(page, 'settings-sign-ins-no-password');
    const row = settings.getByTestId('sign-in').filter({ hasText: 'Example ID' });
    await row.getByRole('button', { name: 'Remove Example ID' }).click();
    await expect(row.getByText('Remove the sign-in with Example ID? It no longer signs you in.')).toBeVisible();
    await row.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(row.getByRole('alert')).toHaveText('This is the last way into your board, so it stays. Add another sign-in first.');
    await expect(settings.getByTestId('sign-in')).toHaveCount(1);

    // A first password is set right above it, confirmed the same way; the sign-in stays, and may go now.
    const password = page.getByRole('region', { name: 'Password', exact: true });
    await password.getByRole('button', { name: 'Set a password' }).click();
    await expect(password.getByLabel('Current password')).toHaveCount(0);
    await password.getByRole('button', { name: 'Confirm with Example ID' }).click();
    await expect(page).toHaveURL(/\/settings\/password$/);
    await expect(password.getByTestId('confirmed')).toBeVisible();
    await password.getByLabel('New password').fill('another horse battery staple');
    await password.getByRole('button', { name: 'Set the password' }).click();
    await expect(password.getByRole('status')).toHaveText('Your new password is set. Everywhere else you are signed out.');
    await expect(password.getByRole('button', { name: 'Change password' })).toBeVisible();
    await expect(row).toBeVisible();
    await row.getByRole('button', { name: 'Remove Example ID' }).click();
    await row.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(settings.getByTestId('sign-in')).toHaveCount(0);
  } finally {
    await page.context().close();
  }
});

test('an invitation accepted with a provider: its address and code, then name and handle, and no password', async ({ browser, sso }) => {
  const handle = uniqueHandle('cy');
  const address = `${handle}@example.org`;
  const code = sso.mail.server.admin('invite').split('/').at(-1)!;
  const page = await newPage(browser, sso);
  try {
    sso.provider.subject = `subject-of-${handle}`;
    await page.goto(`/invite/${code}`);
    await page.getByRole('button', { name: 'Continue with Example ID' }).click();
    await expect(page).toHaveURL(new RegExp(`/invite/${code}\\?with=example$`));
    // The provider proves no address here: the address and its code come first.
    await expect(page.getByTestId('signup-identity')).toHaveText("You'll sign in with Example ID. No password needed.");
    await page.getByLabel('Your e-mail address').fill(address);
    await page.getByRole('button', { name: 'Send me a code' }).click();
    await page.getByLabel('Code from the e-mail').fill(codeOf(await nthMail(sso.mail.relay, address, 1)));
    await page.getByRole('button', { name: 'Continue' }).click();
    await expect(page.getByTestId('signup-identity')).toBeVisible();
    await expect(page.getByLabel('Choose a password')).toHaveCount(0);
    await page.getByLabel('Your name').fill(handle);
    await page.getByLabel('Your handle').fill(handle);
    await page.getByRole('button', { name: 'Create my board' }).click();
    await expect(page).not.toHaveURL(/invite/);
    const me = await page.evaluate(async () => (await fetch('/api/me')).json());
    expect(me).toMatchObject({ user: { handle }, noPassword: true });
  } finally {
    await page.context().close();
  }
});
