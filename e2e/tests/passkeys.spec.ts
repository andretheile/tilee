// Passkeys in the browser: the ceremonies with Chromium's virtual
// authenticator, through Playwright's CDP session: a passkey added in Settings with the password, a
// sign-in with it, a second device, a removal, a reset; the notice of a passkey that stopped working after a sign-in
// with the password; the page's words in German; and a server without passkeys, which offers none.

import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import type { BrowserContext, CDPSession, Page } from '@playwright/test';
import { de } from '../../shell/src/i18n/de.ts';
import { newBrowserContext, nthMail, registered, startMailHub, type MailHub } from '../support/mail.ts';
import { expect, PASSWORD, test as base, uniqueHandle } from '../support/server.ts';

const test = base.extend<object, { mail: MailHub }>({
  mail: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const mail = await startMailHub({ env: { PASSKEYS: 'on' } });
      await use(mail);
      await mail.stop();
    },
    { scope: 'worker' },
  ],
});

// Each test goes through several pages, mails and ceremonies.
test.describe.configure({ timeout: 120_000 });

const catalog: Record<string, string> = de;
const G = (key: string, values: Record<string, string | number> = {}) => {
  const german = catalog[key];
  if (german === undefined) throw new Error(`no German for ${JSON.stringify(key)}`);
  return german.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name]));
};

/** A device: a browser of its own with a platform authenticator that checks the person (user verification) and keeps passkeys. */
interface Device {
  context: BrowserContext;
  page: Page;
  cdp: CDPSession;
  authenticatorId: string;
  credentials(): Promise<{ credentialId: string; isResidentCredential: boolean; rpId?: string }[]>;
}

/**
 * Chromium's virtual authenticator answers the name field's autofill (conditional mediation) by itself,
 * where a person picks the passkey from the field's list: a device with `autofill` signs in as soon
 * as the sign-in page is open. The others have no autofill, so that the button is what signs in.
 */
async function device(browser: import('@playwright/test').Browser, mail: MailHub, options: Parameters<typeof newBrowserContext>[2] & { autofill?: boolean } = {}): Promise<Device> {
  const { autofill = false, ...contextOptions } = options;
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1100, height: 900 }, ...contextOptions });
  if (!autofill) {
    await context.addInitScript(() => {
      Object.defineProperty(PublicKeyCredential, 'isConditionalMediationAvailable', { value: async () => false });
    });
  }
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable', { enableUI: false });
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  return {
    context,
    page,
    cdp,
    authenticatorId,
    credentials: async () => (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials,
  };
}

async function signInWithPassword(page: Page, handle: string): Promise<void> {
  await page.goto('/');
  await page.getByLabel('E-mail address or handle').fill(handle);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('button', { name: `Account: ${handle}` })).toBeVisible();
}

async function addPasskey(page: Page, name: string): Promise<void> {
  await page.goto('/settings/passkeys');
  const settings = page.getByTestId('passkeys-settings');
  await expect(settings).toBeVisible();
  // Opened at its entry by the address, that entry has the focus.
  await expect(page.getByRole('dialog').locator('nav.settings-nav').getByRole('link', { name: 'Passkeys', exact: true })).toBeFocused();
  await settings.getByRole('button', { name: 'Add a passkey' }).click();
  await settings.getByLabel('Name of the passkey').fill(name);
  await settings.getByLabel('Your password').fill(PASSWORD);
  await settings.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(settings.getByText(`Added: ${name}. It signs you in on this board from now on.`)).toBeVisible();
  await expect(settings.getByTestId('passkey').filter({ hasText: name })).toBeVisible();
}

async function signOut(page: Page, heading = 'Sign in'): Promise<void> {
  await page.context().clearCookies();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: heading })).toBeVisible();
}

test('a passkey added in Settings with the password signs in from the sign-in page, and the person is mailed', async ({ browser, mail }) => {
  const handle = uniqueHandle('pia');
  const address = `${handle}@example.org`;
  await registered(mail, handle, address, { keepAddress: true });
  const one = await device(browser, mail);
  try {
    await signInWithPassword(one.page, handle);
    // The password is asked in that step: without it nothing is sent to the device.
    await one.page.goto('/settings/passkeys');
    const settings = one.page.getByTestId('passkeys-settings');
    await expect(settings.getByText('None yet.')).toBeVisible();
    await settings.getByRole('button', { name: 'Add a passkey' }).click();
    await expect(settings.getByLabel('Name of the passkey')).toHaveValue(/^Chrome on /);
    await settings.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(settings.getByRole('alert')).toHaveText('Enter your password: adding a passkey asks for it every time.');
    await settings.getByLabel('Your password').fill('not the password');
    await settings.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(settings.getByRole('alert')).toHaveText("That password isn't right.");
    expect(await one.credentials()).toHaveLength(0);
    await addPasskey(one.page, 'Work laptop');
    const [credential] = await one.credentials();
    expect(credential).toMatchObject({ isResidentCredential: true, rpId: 'localhost' });
    const told = await nthMail(mail.relay, address, 2);
    expect(told.subject).toBe('A passkey was added to your Example board');

    await signOut(one.page);
    // Offered, with the field's autofill, where the server has passkeys on.
    await expect(one.page.getByLabel('E-mail address or handle')).toHaveAttribute('autocomplete', 'username webauthn');
    await one.page.getByRole('button', { name: 'Sign in with a passkey' }).click();
    await expect(one.page.getByRole('button', { name: `Account: ${handle}` })).toBeVisible();
    // It was used: the list says when.
    await one.page.goto('/settings/passkeys');
    await expect(one.page.getByTestId('passkey').filter({ hasText: 'Work laptop' })).toContainText('Last used');
  } finally {
    await one.context.close();
  }
});

test("the name field's autofill: where the browser offers the device's passkey there, choosing it signs in", async ({ browser, mail }) => {
  const handle = uniqueHandle('al');
  await registered(mail, handle, `${handle}@example.org`, { keepAddress: true });
  const one = await device(browser, mail, { autofill: true });
  try {
    await signInWithPassword(one.page, handle);
    await addPasskey(one.page, 'Phone');
    await one.page.context().clearCookies();
    const asked = one.page.waitForRequest((request) => request.url().endsWith('/api/signin/passkey/options'));
    const answered = one.page.waitForResponse((response) => response.url().endsWith('/api/signin/passkey'));
    await one.page.goto('/');
    await asked;
    // The virtual authenticator picks its passkey from the field's list as a person would; nothing is
    // clicked (the field says "username webauthn", which the first test sees before it signs in).
    expect((await answered).status()).toBe(200);
    await expect(one.page.getByRole('button', { name: `Account: ${handle}` })).toBeVisible();
  } finally {
    await one.context.close();
  }
});

test('a second device, a removal after asking, and a reset that ends every passkey', async ({ browser, mail }) => {
  const handle = uniqueHandle('ole');
  const address = `${handle}@example.org`;
  await registered(mail, handle, address, { keepAddress: true });
  const one = await device(browser, mail);
  const two = await device(browser, mail);
  try {
    await signInWithPassword(one.page, handle);
    await addPasskey(one.page, 'Laptop');
    await signInWithPassword(two.page, handle);
    await addPasskey(two.page, 'Phone');
    await expect(two.page.getByTestId('passkey')).toHaveCount(2);
    // Each device signs in with its own.
    for (const each of [one, two]) {
      await signOut(each.page);
      await each.page.getByRole('button', { name: 'Sign in with a passkey' }).click();
      await expect(each.page.getByRole('button', { name: `Account: ${handle}` })).toBeVisible();
    }

    // Removed from the first device, after asking; the second device's passkey then signs nobody in.
    await one.page.goto('/settings/passkeys');
    const phone = one.page.getByTestId('passkey').filter({ hasText: 'Phone' });
    await phone.getByRole('button', { name: 'Remove Phone' }).click();
    await expect(phone.getByText('Remove the passkey Phone? It no longer signs you in. Your password stays.')).toBeVisible();
    await phone.getByRole('button', { name: 'Keep it' }).click();
    await expect(one.page.getByTestId('passkey')).toHaveCount(2);
    await phone.getByRole('button', { name: 'Remove Phone' }).click();
    await phone.getByRole('button', { name: 'Remove', exact: true }).click();
    await expect(one.page.getByTestId('passkey')).toHaveCount(1);
    await signOut(two.page);
    await two.page.getByRole('button', { name: 'Sign in with a passkey' }).click();
    await expect(two.page.getByRole('alert')).toHaveText("That passkey didn't sign you in. Try again, or sign in with your password.");
    expect((await nthMail(mail.relay, address, 4)).subject).toBe('A passkey was removed from your Example board');

    // Renamed.
    await one.page.getByTestId('passkey').filter({ hasText: 'Laptop' }).getByRole('button', { name: 'Rename Laptop' }).click();
    // While it is being renamed, its name is the field's value.
    await one.page.getByLabel('Name of the passkey').fill('Old laptop');
    await one.page.getByRole('button', { name: 'Save the name' }).click();
    await expect(one.page.getByTestId('passkey').filter({ hasText: 'Old laptop' })).toBeVisible();

    // A reset by the administrator's link ends the passkeys with the sessions.
    const link = mail.server.admin('reset-password', handle);
    await two.page.goto(link);
    await two.page.getByLabel('New password').fill('a much better password');
    await two.page.getByRole('button', { name: 'Set password and sign in' }).click();
    await expect(two.page.getByRole('button', { name: `Account: ${handle}` })).toBeVisible();
    expect((await nthMail(mail.relay, address, 5)).subject).toBe('Your Example password was set anew');
    await signOut(one.page);
    await one.page.getByRole('button', { name: 'Sign in with a passkey' }).click();
    await expect(one.page.getByRole('alert')).toHaveText("That passkey didn't sign you in. Try again, or sign in with your password.");
    await two.page.goto('/settings/passkeys');
    await expect(two.page.getByTestId('passkeys-settings').getByText('None yet.')).toBeVisible();
  } finally {
    await one.context.close();
    await two.context.close();
  }
});

test('after a sign-in with the password, the page says why a passkey no longer works', async ({ browser, mail }) => {
  const handle = uniqueHandle('mo');
  await registered(mail, handle, `${handle}@example.org`, { keepAddress: true });
  const one = await device(browser, mail);
  try {
    await signInWithPassword(one.page, handle);
    await addPasskey(one.page, 'Old phone');
    // As if the server had moved from old.example, where the passkey was made.
    const db = new DatabaseSync(path.join(mail.server.dataDir, 'hub.sqlite'));
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      db.prepare("UPDATE passkeys SET rp_id = 'old.example' WHERE user_id = ?").run(handle);
    } finally {
      db.close();
    }
    await signOut(one.page);
    await one.page.getByLabel('E-mail address or handle').fill(handle);
    await one.page.getByLabel('Password').fill(PASSWORD);
    await one.page.getByRole('button', { name: 'Sign in', exact: true }).click();
    const notice = one.page.getByTestId('passkey-notice');
    await expect(notice.getByRole('heading', { name: 'A passkey of yours no longer works here' })).toBeVisible();
    await expect(notice).toContainText('Old phone');
    await expect(notice).toContainText('Made for old.example: it no longer signs in, since this board is at localhost now.');
    await notice.getByRole('button', { name: 'Open Passkeys' }).click();
    await expect(one.page.getByTestId('passkey').filter({ hasText: 'Old phone' })).toContainText('Made for old.example');
  } finally {
    await one.context.close();
  }
});

test('in German: the sign-in page offers passkeys, and what went wrong is said in German', async ({ browser, mail }) => {
  const handle = uniqueHandle('de');
  await registered(mail, handle, `${handle}@example.org`, { keepAddress: true });
  const one = await device(browser, mail, { locale: 'de-DE' });
  try {
    await one.page.goto('/');
    await expect(one.page.getByRole('button', { name: G('Sign in with a passkey') })).toBeVisible();
    await one.page.getByLabel(G('E-mail address or handle')).fill(handle);
    await one.page.getByLabel(G('Password')).fill(PASSWORD);
    await one.page.getByRole('button', { name: G('Sign in'), exact: true }).click();
    await expect(one.page.getByRole('button', { name: new RegExp(handle) })).toBeVisible();
    // Signed in, the page speaks the account's language: the account chooses German.
    expect(await one.page.evaluate(async () => (await fetch('/api/me', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ language: 'de' }) })).status)).toBe(200);
    await one.page.goto('/settings/passkeys');
    const settings = one.page.getByTestId('passkeys-settings');
    await settings.getByRole('button', { name: G('Add a passkey') }).click();
    await settings.getByLabel(G('Your password')).fill('falsch');
    await settings.getByRole('button', { name: G('Add'), exact: true }).click();
    await expect(settings.getByRole('alert')).toHaveText(G("That password isn't right."));
    await settings.getByLabel(G('Your password')).fill(PASSWORD);
    await settings.getByRole('button', { name: G('Add'), exact: true }).click();
    await expect(settings.getByTestId('passkey')).toHaveCount(1);
    // The administrator removes it; the device still holds it, and the hub's answer is said in German.
    mail.server.admin('remove-passkeys', handle);
    await signOut(one.page, G('Sign in'));
    await one.page.getByRole('button', { name: G('Sign in with a passkey') }).click();
    await expect(one.page.getByRole('alert')).toHaveText(G("That passkey didn't sign you in. Try again, or sign in with your password."));
  } finally {
    await one.context.close();
  }
});

test('a server without passkeys offers none: no button, no autofill, no challenge asked for', async ({ page, server }) => {
  const asked: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/api/signin/passkey')) asked.push(request.url());
  });
  await page.goto(server.url);
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible();
  await expect(page.getByLabel(/^(Handle|E-mail address or handle)$/)).toHaveAttribute('autocomplete', 'username');
  await expect(page.getByTestId('passkey-sign-in')).toHaveCount(0);
  expect(asked).toEqual([]);
});

test('/settings/passkeys opens the settings at Look where passkeys are off, and no Passkeys entry is there', async ({ world }) => {
  const { page } = await world.user('nopk');
  await page.goto('/settings/passkeys');
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('heading', { name: 'Look', level: 2 })).toBeVisible();
  await expect(dialog.locator('nav.settings-nav').getByRole('link', { name: 'Passkeys' })).toHaveCount(0);
  await expect(page.getByTestId('passkeys-settings')).toHaveCount(0);
});
