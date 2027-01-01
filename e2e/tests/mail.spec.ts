// Mail and codes in the browser, against a hub that sends through the
// stand-in relay (support/mail.ts): an invitation with an address and its code; a wrong, an expired
// and a used code; sending again; signing in with the address; a forgotten password to the end;
// adding an address in the settings; mail being down; and the privacy notice. Each at phone
// width and with the keyboard alone, and the invitation once in German.

import type { Page } from '@playwright/test';
import { codeOf, newBrowserContext, nthMail, PRIVACY_TEXT, registered, startMailHub, type MailHub } from '../support/mail.ts';
import { expect, PASSWORD, test as base, uniqueHandle } from '../support/server.ts';
import { noticeOf, openNotices, openSetting, settingsEntry } from '../support/menu.ts';
import { G } from '../support/german.ts';
import { fitsWidth } from '../support/page.ts';

const test = base.extend<object, { mail: MailHub }>({
  mail: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const mail = await startMailHub();
      await use(mail);
      await mail.stop();
    },
    { scope: 'worker' },
  ],
});

let addresses = 0;
const fresh = (local: string) => `${local}${++addresses}-${Date.now() % 100000}@example.org`;

/** Types into the field that has the focus, and presses Enter: what a person with a keyboard does. */
async function typeAndEnter(page: Page, text: string): Promise<void> {
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
}

/** The invitation page, with its address typed and sent; the code it got. */
async function invitedWithCode(page: Page, mail: MailHub, address: string): Promise<string> {
  await page.goto(mail.server.admin('invite'));
  await expect(page.getByRole('heading', { name: "You're invited" })).toBeVisible();
  await expect(page.getByLabel('Your e-mail address')).toBeFocused();
  const before = mail.relay.to(address).length;
  await typeAndEnter(page, address);
  await expect(page.getByRole('heading', { name: 'Check your e-mail' })).toBeVisible();
  // Where to look when the mail is slow or filtered, from the first screen of the code on.
  await expect(page.getByTestId('code-mail-hint')).toHaveText('The mail can take a minute. If it is not there, look in your spam folder.');
  return codeOf(await nthMail(mail.relay, address, before + 1));
}

test('an invitation with an address: the address, the code, then name, handle and password, and the first visit', async ({ browser, mail }) => {
  const context = await newBrowserContext(browser, mail.server);
  try {
    const page = await context.newPage();
    const address = fresh('Anna.Berg');
    const handle = uniqueHandle('anna');
    await page.goto(mail.server.admin('invite'));
    await expect(page.getByRole('heading', { name: "You're invited" })).toBeVisible();
    await expect(page.getByText('Someone made room for you on Example. Start with your e-mail address: you’ll use it to sign in.')).toBeVisible();
    await expect(page.getByRole('link', { name: 'How we use your address' })).toBeVisible();
    await fitsWidth(page);
    await expect(page.getByLabel('Your e-mail address')).toBeFocused();
    await typeAndEnter(page, address);
    await expect(page.getByRole('heading', { name: 'Check your e-mail' })).toBeVisible();
    await expect(page.getByText(`We've sent an e-mail to ${address}. Enter the code from it.`)).toBeVisible();
    await expect(page.getByRole('button', { name: /^Send the code again in \d+ seconds?$/ })).toBeDisabled();
    await fitsWidth(page);
    const sent = await nthMail(mail.relay, address, 1);
    expect(sent.subject).toMatch(/^\d{4} \d{4} is your Example code$/);
    expect(sent.text).not.toMatch(/https?:/);
    // Typed as the mail shows it, with its space.
    await expect(page.getByLabel('Code from the e-mail')).toBeFocused();
    await typeAndEnter(page, `${codeOf(sent).slice(0, 4)} ${codeOf(sent).slice(4)}`);

    await expect(page.getByRole('heading', { name: 'Create your board' })).toBeVisible();
    await expect(page.getByText(`Your address ${address} is confirmed. Now choose how you appear and how you sign in.`)).toBeVisible();
    await expect(page.getByLabel('Your name')).toBeFocused();
    await page.keyboard.type('Anna Berg');
    await page.keyboard.press('Tab');
    await page.keyboard.type(handle);
    await expect(page.getByText(`@${handle} is free`)).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByLabel('Choose a password')).toBeFocused();
    await typeAndEnter(page, PASSWORD);

    // The account exists, signed in, with its first visit ahead.
    await expect(page).toHaveURL(`${mail.server.url}/welcome`);
    await fitsWidth(page);
    const me = await page.evaluate(async () => (await fetch('/api/me')).json());
    expect(me).toMatchObject({ user: { handle, name: 'Anna Berg' }, address: address.replace(/@.*$/, '@example.org'), onboarding: 'agent' });
  } finally {
    await context.close();
  }
});

test('a handle that is taken or reserved is said at once; a wrong code says how many tries are left, and five end it', async ({ browser, mail }) => {
  const context = await newBrowserContext(browser, mail.server);
  try {
    const page = await context.newPage();
    const address = fresh('wrong');
    const code = await invitedWithCode(page, mail, address);
    const wrong = code === '00000000' ? '11111111' : '00000000';
    await typeAndEnter(page, wrong);
    await expect(page.getByRole('alert')).toHaveText("That code isn't right. You have 4 more tries.");
    for (const left of [3, 2, 1]) {
      await page.getByLabel('Code from the e-mail').fill('');
      await typeAndEnter(page, wrong);
      await expect(page.getByRole('alert')).toHaveText(left === 1 ? "That code isn't right. You have 1 more try." : `That code isn't right. You have ${left} more tries.`);
    }
    await page.getByLabel('Code from the e-mail').fill('');
    await typeAndEnter(page, wrong);
    await expect(page.getByRole('alert')).toHaveText('That code no longer works, because it was typed wrong too often. Ask for a new code.');
    // A new code, sent at once, works.
    const newCode = page.getByRole('button', { name: 'Send a new code' });
    await newCode.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText('We sent a new code.')).toBeVisible();
    const second = codeOf(await nthMail(mail.relay, address, 2));
    await page.getByLabel('Code from the e-mail').focus();
    await typeAndEnter(page, second);
    await expect(page.getByRole('heading', { name: 'Create your board' })).toBeVisible();
    // The handle check.
    await page.getByRole('textbox', { name: /^Your handle/ }).focus();
    await page.keyboard.type('help');
    await expect(page.getByText('@help is reserved. Try another one.')).toBeVisible();
    await page.getByRole('textbox', { name: /^Your handle/ }).fill('a');
    await expect(page.getByText('A handle needs at least 3 characters: lowercase letters, digits, - and _, starting with a letter or a digit.')).toBeVisible();
  } finally {
    await context.close();
  }
});

test('a handle is suggested from the name: the first name, the whole name where that is taken; what the person types stays', async ({ browser, mail }) => {
  const context = await newBrowserContext(browser, mail.server);
  try {
    const taken = uniqueHandle('berta');
    await registered(mail, taken, fresh('taken'));
    const page = await context.newPage();
    const address = fresh('berta');
    await typeAndEnter(page, await invitedWithCode(page, mail, address));
    const name = page.getByLabel('Your name');
    const handle = page.getByRole('textbox', { name: /^Your handle/ });
    await expect(handle).toHaveValue('');
    await name.fill(`${taken} Müller`);
    await expect(handle).toHaveValue(`${taken}-mueller`);
    await expect(page.getByText(`@${taken}-mueller is free`)).toBeVisible();
    await expect(page.getByText('is taken')).toHaveCount(0);
    // It follows the name until the person types one of their own, taken or not.
    await name.fill(`${taken} Meier`);
    await expect(handle).toHaveValue(`${taken}-meier`);
    await handle.fill(taken);
    await expect(page.getByText(`@${taken} is taken. Try another one.`)).toBeVisible();
    await name.fill('Berta Meier');
    await page.waitForTimeout(500);
    await expect(handle).toHaveValue(taken);
  } finally {
    await context.close();
  }
});

test('an expired code, and a code used already in another tab', async ({ browser, mail }) => {
  const context = await newBrowserContext(browser, mail.server);
  try {
    const page = await context.newPage();
    const address = fresh('late');
    const code = await invitedWithCode(page, mail, address);
    // Ten minutes are not waited for here: the hub's answer after them (e2e/api/entry/codes.test.ts).
    await page.route('**/api/codes/current/verify', (route) =>
      route.fulfill({ status: 410, contentType: 'application/json', body: JSON.stringify({ error: { code: 'code_expired', message: 'the code has expired' }, reason: 'time' }) }),
    );
    await typeAndEnter(page, code);
    await expect(page.getByRole('alert')).toHaveText('That code has expired. Ask for a new one: it only takes a moment.');
    await page.unroute('**/api/codes/current/verify');
    await page.getByRole('button', { name: 'Send a new code' }).focus();
    await page.keyboard.press('Enter');
    const fresher = codeOf(await nthMail(mail.relay, address, 2));

    // A second tab of the same browser holds the same code.
    const other = await context.newPage();
    await other.goto(page.url());
    await expect(other.getByRole('heading', { name: 'Check your e-mail' })).toBeVisible();
    await page.getByLabel('Code from the e-mail').focus();
    await typeAndEnter(page, fresher);
    await expect(page.getByRole('heading', { name: 'Create your board' })).toBeVisible();
    await other.getByLabel('Code from the e-mail').focus();
    await typeAndEnter(other, fresher);
    await expect(other.getByRole('alert')).toHaveText('This code was used already.');
    // Loaded again, that tab goes on where the browser is.
    await other.reload();
    await expect(other.getByRole('heading', { name: 'Create your board' })).toBeVisible();
  } finally {
    await context.close();
  }
});

test('sending the code again: after 30 seconds, the same code', async ({ browser, mail }) => {
  test.setTimeout(75_000);
  const context = await newBrowserContext(browser, mail.server);
  try {
    const page = await context.newPage();
    const address = fresh('again');
    const code = await invitedWithCode(page, mail, address);
    const again = page.getByRole('button', { name: /^Send the code again/ });
    await expect(again).toHaveText(/^Send the code again in (29|30) seconds$/);
    await expect(again).toBeDisabled();
    await expect(again).toHaveText('Send the code again', { timeout: 35_000 });
    await again.focus();
    await page.keyboard.press('Enter');
    await expect(page.getByText('We sent the same code again.')).toBeVisible();
    expect(codeOf(await nthMail(mail.relay, address, 2))).toBe(code);
    // "Use a different address" goes back, with the address kept to correct it.
    await page.getByRole('button', { name: 'Use a different address' }).focus();
    await page.keyboard.press('Enter');
    await expect(page.getByLabel('Your e-mail address')).toHaveValue(address);
  } finally {
    await context.close();
  }
});

test('a browser that blocks all cookies is told so before an address is typed, and one that takes them is not', async ({ browser, mail }) => {
  const told = 'Your browser blocks all cookies, and signing in needs one. Allow cookies for this page, then load it again.';
  for (const takes of [false, true]) {
    const context = await newBrowserContext(browser, mail.server);
    try {
      if (!takes) await context.addInitScript(() => Object.defineProperty(Navigator.prototype, 'cookieEnabled', { get: () => false }));
      const page = await context.newPage();
      for (const [address, heading] of [
        [mail.server.admin('invite'), "You're invited"],
        ['/login', 'Sign in'],
      ] as const) {
        await page.goto(address);
        await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
        await expect(page.getByRole('alert')).toHaveText(takes ? [] : [told]);
        await fitsWidth(page);
      }
    } finally {
      await context.close();
    }
  }
});

test('on a computer whose clock is an hour slow the code can be sent again after 30 seconds too', async ({ browser, mail }) => {
  const context = await newBrowserContext(browser, mail.server);
  try {
    await context.addInitScript(() => {
      const now = Date.now;
      Date.now = () => now() - 60 * 60_000;
    });
    const page = await context.newPage();
    await invitedWithCode(page, mail, fresh('slow'));
    await expect(page.getByRole('button', { name: /^Send the code again/ })).toHaveText(/^Send the code again in (29|30) seconds$/);
  } finally {
    await context.close();
  }
});

test('signing in with the address, and the sentence for a wrong one', async ({ browser, mail }) => {
  const handle = uniqueHandle('sina');
  const address = fresh('sina');
  const runner = await registered(mail, handle, address, { keepAddress: true });
  const context = await newBrowserContext(browser, mail.server);
  try {
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.getByLabel('E-mail address or handle')).toBeFocused();
    // The page's brand is this hub's APP_NAME, from the sign-in options.
    await expect(page.locator('.auth-brand-name')).toHaveText('Example');
    await page.keyboard.type(address.toUpperCase());
    await page.keyboard.press('Tab');
    await typeAndEnter(page, 'not the password');
    await expect(page.getByRole('alert')).toHaveText("That address or handle and that password don't match.");
    await page.getByLabel('Password').fill('');
    await page.getByLabel('Password').focus();
    await typeAndEnter(page, PASSWORD);
    await expect(page.getByRole('button', { name: `Account: ${handle}` })).toBeVisible();
    await fitsWidth(page);
  } finally {
    await context.close();
    await runner.disconnect();
  }
});

test('a forgotten password to the end: the address, the code, a new password, signed in, and the mail about it', async ({ browser, mail }) => {
  const handle = uniqueHandle('fred');
  const address = fresh('fred');
  const runner = await registered(mail, handle, address, { keepAddress: true });
  const context = await newBrowserContext(browser, mail.server);
  try {
    const page = await context.newPage();
    await page.goto('/');
    const forgot = page.getByRole('link', { name: 'Forgot your password?' });
    await forgot.focus();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(`${mail.server.url}/forgot`);
    await expect(page.getByRole('heading', { name: 'Forgot your password?' })).toBeVisible();
    await expect(page.getByText('Your account has no e-mail address? Ask the person who runs Example for a link to set a new password.')).toBeVisible();
    await fitsWidth(page);
    const before = mail.relay.to(address).length;
    await typeAndEnter(page, address);
    await expect(page.getByText(`If ${address} belongs to an account here, we've sent a code to it.`)).toBeVisible();
    await expect(page.getByTestId('code-mail-hint')).toHaveText('The mail can take a minute. If it is not there, look in your spam folder.');
    const sent = await nthMail(mail.relay, address, before + 1);
    expect(sent.text).toContain('here is the code to set a new password for your Example account:');
    await typeAndEnter(page, codeOf(sent));
    await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
    await expect(page.getByText(`for @${handle}. You'll be signed out on your other devices.`)).toBeVisible();
    await expect(page.getByLabel('New password')).toBeFocused();
    await typeAndEnter(page, 'a brand new password');
    await expect(page.getByRole('button', { name: `Account: ${handle}` })).toBeVisible();
    const changed = await nthMail(mail.relay, address, before + 2);
    expect(changed.subject).toBe('Your Example password was changed');
    // The old password no longer works; the new one does.
    const signIn = (password: string) => page.evaluate(async ([login, password]) => (await fetch('/api/session', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login, password }) })).status, [address, password] as const);
    expect(await signIn(PASSWORD)).toBe(401);
    expect(await signIn('a brand new password')).toBe(200);
  } finally {
    await context.close();
    await runner.disconnect();
  }
});

test('adding an address from the hint in the notices: the password, the code, confirmed; then changing it', async ({ browser, mail }) => {
  const handle = uniqueHandle('sam');
  const runner = await registered(mail, handle, fresh('was'));
  const context = await newBrowserContext(browser, mail.server);
  try {
    const page = await context.newPage();
    await page.goto('/');
    // "Handle" or "E-mail address or handle", as other accounts of this hub have addresses or not.
    await page.locator('input[name="handle"]').fill(handle);
    await page.getByLabel('Password').focus();
    await typeAndEnter(page, PASSWORD);
    const account = page.getByRole('button', { name: `Account: ${handle}` });
    await expect(account).toBeVisible();
    // The notices hold the hint; its button opens the entry. The menu's Settings carry no mark.
    const bell = page.getByTestId('notices-button');
    await expect(bell).toHaveAttribute('data-dot', /^(waits|problem)$/);
    await bell.focus();
    await page.keyboard.press('Enter');
    const hint = noticeOf(page.getByTestId('notices-panel'), 'address');
    await expect(hint.locator('.notice-title')).toHaveText('Add e-mail address');
    await expect(hint.locator('.notice-sentence')).toHaveText('So that you can set a new password yourself if you forget yours.');
    await hint.getByRole('button', { name: 'Add one' }).focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Signing in' });
    await expect(dialog).toBeVisible();
    const address = fresh('sam');
    await dialog.getByRole('textbox', { name: 'E-mail address' }).focus();
    await page.keyboard.type(address);
    await page.keyboard.press('Tab');
    await typeAndEnter(page, 'not the password');
    await expect(dialog.getByRole('alert')).toHaveText("That password isn't right.");
    await dialog.getByLabel('Your password').fill(PASSWORD);
    await dialog.getByLabel('Your password').focus();
    await page.keyboard.press('Enter');
    await expect(dialog.getByText(`We sent it to ${address}. It works for 10 minutes.`)).toBeVisible();
    await fitsWidth(page);
    const sent = await nthMail(mail.relay, address, 1);
    expect(sent.text).toContain('here is the code to confirm this address for your Example account:');
    await expect(dialog.getByLabel('Code from the e-mail')).toBeFocused();
    await expect(dialog.getByTestId('code-mail-hint')).toHaveText('The mail can take a minute. If it is not there, look in your spam folder.');
    await typeAndEnter(page, codeOf(sent));
    await expect(dialog.getByRole('status')).toHaveText('Confirmed. You can sign in with it, and get a new password by e-mail.');
    await dialog.getByRole('button', { name: 'Close', exact: true }).focus();
    await page.keyboard.press('Enter');
    await account.focus();
    await page.keyboard.press('Enter');
    await openSetting(page, 'E-mail address');
    await expect(dialog.getByRole('region', { name: 'E-mail address' })).toContainText(address);
    // Back to the list, as on a phone, and out.
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(noticeOf(await openNotices(page), 'address')).toHaveCount(0, { timeout: 10_000 });
    await page.keyboard.press('Escape');
    await account.focus();
    await page.keyboard.press('Enter');

    // Changing it: the earlier address is told, with the new one hidden.
    await (await settingsEntry(page, 'E-mail address')).focus();
    await page.keyboard.press('Enter');
    await dialog.getByRole('button', { name: 'Change', exact: true }).focus();
    await page.keyboard.press('Enter');
    const next = fresh('samuel');
    await page.keyboard.type(next);
    await page.keyboard.press('Tab');
    await typeAndEnter(page, PASSWORD);
    await dialog.getByLabel('Code from the e-mail').focus();
    await typeAndEnter(page, codeOf(await nthMail(mail.relay, next, 1)));
    await expect(dialog.getByRole('status')).toBeVisible();
    const told = await nthMail(mail.relay, address, 2);
    expect(told.subject).toBe('Your Example sign-in address was changed');
    expect(told.text).toContain(`was changed to s•••@example.org.`);
  } finally {
    await context.close();
    await runner.disconnect();
  }
});

test('the privacy notice: linked where an address is asked for, and shown at /privacy', async ({ browser, mail }) => {
  const context = await newBrowserContext(browser, mail.server);
  try {
    const page = await context.newPage();
    await page.goto('/forgot');
    const link = page.getByRole('link', { name: 'How we use your address' });
    await link.focus();
    const opened = context.waitForEvent('page');
    await page.keyboard.press('Enter');
    const notice = await opened;
    await expect(notice.getByRole('heading', { name: 'Privacy on this board' })).toBeVisible();
    await expect(notice.getByText('We keep your e-mail address to sign you in, and for nothing else.')).toBeVisible();
    expect(PRIVACY_TEXT).toContain('Privacy on this board');
    await fitsWidth(notice);
  } finally {
    await context.close();
  }
});

test('the invitation in German, with the German mail', async ({ browser, mail }) => {
  const context = await newBrowserContext(browser, mail.server, { locale: 'de-DE' });
  try {
    const page = await context.newPage();
    const address = fresh('lena');
    const handle = uniqueHandle('lena');
    await page.goto(mail.server.admin('invite'));
    await expect(page.getByRole('heading', { name: G("You're invited") })).toBeVisible();
    await expect(page.getByText(G('Someone made room for you on {app}. Start with your e-mail address: you’ll use it to sign in.', { app: 'Example' }))).toBeVisible();
    await expect(page.getByRole('link', { name: G('How we use your address') })).toBeVisible();
    await typeAndEnter(page, address);
    await expect(page.getByRole('heading', { name: G('Check your e-mail') })).toBeVisible();
    await expect(page.getByLabel(G('Code from the e-mail'))).toBeFocused();
    await expect(page.getByTestId('code-mail-hint')).toHaveText(G('The mail can take a minute. If it is not there, look in your spam folder.'));
    await fitsWidth(page);
    const sent = await nthMail(mail.relay, address, 1);
    expect(sent.subject).toMatch(/^\d{4} \d{4} ist dein Code für Example$/);
    expect(sent.text).toContain('Gib ihn auf der Seite ein, auf der du ihn angefordert hast. Er gilt 10 Minuten.');
    await typeAndEnter(page, '00000000' === codeOf(sent) ? '11111111' : '00000000');
    await expect(page.getByRole('alert')).toHaveText(G("That code isn't right. You have {n} more try.|That code isn't right. You have {n} more tries.", { n: 4 }));
    await page.getByLabel(G('Code from the e-mail')).fill('');
    await typeAndEnter(page, codeOf(sent));
    await expect(page.getByRole('heading', { name: G('Create your board') })).toBeVisible();
    await page.keyboard.type('Lena');
    await page.keyboard.press('Tab');
    await page.keyboard.type(handle);
    await expect(page.getByText(G('{handle} is free', { handle: `@${handle}` }))).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByLabel(G('Choose a password'))).toBeFocused();
    await typeAndEnter(page, PASSWORD);
    await expect(page).toHaveURL(`${mail.server.url}/welcome`);
    const me = await page.evaluate(async () => (await fetch('/api/me')).json());
    expect(me).toMatchObject({ user: { handle }, language: 'de' });
  } finally {
    await context.close();
  }
});

test.describe('mail being down', () => {
  test('every request for a code gets the same sentence; a hub without a notice links none', async ({ browser }) => {
    const down = await startMailHub({ privacy: null });
    try {
      // The relay refuses the hub's login: the first code's try fails before its message, the check
      // that follows fails too, and mail counts as down (a refused message would take nothing down).
      down.relay.fail('auth');
      for (let i = 0; i < 1; i++) {
        const res = await fetch(`${down.server.url}/api/codes`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: down.server.url, 'x-forwarded-for': `198.20.0.${i + 1}` },
          body: JSON.stringify({ purpose: 'signup', invite: down.server.admin('invite').split('/').at(-1), address: `down${i}@example.org` }),
        });
        expect(res.status).toBe(202);
      }
      await expect.poll(() => down.server.output().includes('mail.down until='), { timeout: 10_000 }).toBe(true);
      const context = await newBrowserContext(browser, down.server);
      try {
        const page = await context.newPage();
        await page.goto(down.server.admin('invite'));
        await expect(page.getByRole('heading', { name: "You're invited" })).toBeVisible();
        await expect(page.getByRole('link', { name: 'How we use your address' })).toHaveCount(0);
        await typeAndEnter(page, 'someone@example.org');
        await expect(page.getByRole('alert')).toHaveText("We can't send e-mails right now. Please try again in a few minutes.");
        await page.goto('/forgot');
        await expect(page.getByLabel('Your e-mail address')).toBeFocused();
        await typeAndEnter(page, 'someone@example.org');
        await expect(page.getByRole('alert')).toHaveText("We can't send e-mails right now. Please try again in a few minutes.");
        await fitsWidth(page);
      } finally {
        await context.close();
      }
      // The log names no address that was typed.
      for (const address of ['down0@example.org', 'down1@example.org', 'someone@example.org']) expect(down.server.output()).not.toContain(address);
    } finally {
      await down.stop();
    }
  });
});
