// The mailbox (MAILBOXES): Settings, Mailbox, beside the secrets. Off, the page shows nothing of it.
// On, the vendor's own way comes first; with only Claude Code signed in the form waits behind
// "Connect here anyway". Connecting seals the user name and password for the runner's key: the fake
// runner (support/fake-runner.ts) opens them with node:crypto as the real runner does, and nothing the
// page sends or gets carries the password. Test says its answer in a sentence, a refused password
// asks for the sign-in anew, Remove asks first. German once.
//
// With SHOTS_DIR set, the tests also leave pictures there, at 1440 and 390 wide.

import path from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { firstStepsKey } from '../../shell/src/first-steps.ts';
import { FakeRunner, type AgentState, type FakeRunnerOptions } from '../support/fake-runner.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { openSetting, openSettings, settingsList, settingsWindow } from '../support/menu.ts';
import { boardFiles, createAccount, expect, signIn, test, uniqueHandle } from '../support/server.ts';

const SHOTS = process.env.SHOTS_DIR;

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  await settingsWindow(page).evaluate((dialog) => Promise.all(dialog.getAnimations({ subtree: true }).map((animation) => animation.finished)));
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}

const USER = 'ada.mailbox@example.org';
const PASSWORD = 'made-up-app-password-4f2a';

const agent = (signedIn: boolean): AgentState => ({ installed: true, version: '1.0.0', signedIn, method: signedIn ? 'subscription' : null, expiresAt: null, detail: '' });

test.describe('switched off', () => {
  test('the settings have no mailbox, and its address opens none', async ({ world }) => {
    const { page, runner } = await world.user('mbx-off', { name: 'Ada Example' });
    await runner.connect();
    await runner.reportSecrets();
    await runner.reportAgents({ codex: agent(true) });
    await page.goto('/');
    await openSettings(page);
    await expect(settingsList(page).getByRole('link', { name: 'Secrets' })).toBeVisible();
    await expect(settingsList(page).getByRole('link', { name: 'Mailbox' })).toHaveCount(0);
    expect((await page.request.get('/api/mailbox')).status()).toBe(404);
    await page.goto('/settings/mailbox');
    await expect(settingsWindow(page)).toBeVisible();
    await expect(page).toHaveURL(/\/settings$/);
    await expect(settingsWindow(page).getByRole('heading', { level: 2, name: 'Mailbox' })).toHaveCount(0);
  });
});

test.describe('switched on', () => {
  let hub: ServerHub;
  let stop: () => Promise<void>;
  const contexts: BrowserContext[] = [];
  const runners: FakeRunner[] = [];

  test.beforeAll(async () => {
    ({ hub, stop } = await startServerHub({ MAILBOXES: 'on' }));
  });
  test.afterEach(async () => {
    for (const runner of runners.splice(0)) await runner.disconnect();
    for (const context of contexts.splice(0)) await context.close();
  });
  test.afterAll(async () => {
    await stop();
  });

  /** A person whose workspace runs with separate users, is online, and has these agents signed in. */
  async function person(browser: Browser, agents: Record<string, AgentState>, options: { locale?: string; width?: number; runner?: FakeRunnerOptions } = {}) {
    const handle = uniqueHandle('mbx');
    await createAccount(hub, handle, 'Ada Example');
    hub.admin('separate-users', handle, 'on');
    const runner = new FakeRunner(hub.url, hub.admin('workspace-token', handle), options.runner);
    runners.push(runner);
    await runner.commit('Initial board', boardFiles(1));
    await runner.connect();
    await runner.reportSecrets();
    await runner.reportAgents(agents);
    const context = await browser.newContext({ baseURL: hub.url, locale: options.locale ?? 'en-GB', viewport: { width: options.width ?? 1440, height: 1000 } });
    contexts.push(context);
    await context.addInitScript(({ key }) => window.localStorage.setItem(key, 'hidden'), { key: firstStepsKey(handle) });
    await signIn(context, hub, handle);
    const page = await context.newPage();
    return { page, runner };
  }

  test('with only Claude Code signed in, its own way stands first and the form waits behind "Connect here anyway"', async ({ browser }) => {
    const { page } = await person(browser, { claude: agent(true), codex: agent(false) });
    await page.goto('/');
    const dialog = await openSetting(page, 'Mailbox');
    await expect(dialog.getByRole('heading', { level: 2, name: 'Mailbox' })).toBeVisible();
    await expect(page).toHaveURL(/\/settings\/mailbox$/);
    // Under the heading the secrets are under.
    await expect(dialog.locator('.settings-group', { has: page.getByRole('link', { name: 'Secrets' }) }).getByRole('link', { name: 'Mailbox' })).toBeVisible();
    const body = dialog.locator('.mailbox-settings');
    const vendor = body.locator('.mailbox-vendor');
    await expect(vendor).toHaveCount(1);
    await expect(vendor).toHaveText(/^Claude Code brings your mail and calendar from your Claude account\. That is the better way: connect them at claude\.ai, allow the tools that read, and leave sending and deleting on ‘ask’\./);
    const link = vendor.getByRole('link', { name: 'Connectors at claude.ai' });
    await expect(link).toHaveAttribute('href', 'https://claude.ai/settings/connectors');
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', /noopener/);
    // The vendor's line is the first thing in the entry; the form is folded.
    await expect(body.locator(':scope > *').first()).toHaveAttribute('data-testid', 'mailbox-vendors');
    await expect(body.getByLabel('App password')).toHaveCount(0);
    await expect(body).toContainText('Your assistant reads it in its chat and in routines, while its internet is “Off” or “Search” (Settings, Models and internet).');
    await expect(body.locator('.mailbox-calendar')).toHaveText('For your calendar, put the Calendar tile from the gallery on your board.');
    await shot(page, 'mailbox-claude-folded-1440');
    await body.getByRole('button', { name: 'Connect here anyway' }).click();
    await expect(body.getByLabel('App password')).toBeVisible();
    await expect(body.getByRole('button', { name: 'Connect here anyway' })).toHaveCount(0);
  });

  test('connecting seals the sign-in for the runner; Test says its answer, a refused password asks for it anew, Remove asks first', async ({ browser }) => {
    let testAnswer: ReturnType<NonNullable<FakeRunnerOptions['onMailTest']>> | null = null;
    const { page, runner } = await person(browser, { claude: agent(true), codex: agent(true) }, { runner: { onMailTest: () => testAnswer ?? { ok: true, message: 'imap.gmail.com took the sign-in, and the inbox can be read.', messageSaid: { code: 'mail.test_ok', values: { server: 'imap.gmail.com' } } } } });
    const sent: string[] = [];
    const answers: string[] = [];
    page.on('request', (request) => sent.push(`${request.method()} ${request.url()} ${request.postData() ?? ''}`));
    page.on('response', (response) => {
      if (/text\/event-stream/.test(response.headers()['content-type'] ?? '')) return;
      void response.text().then((text) => answers.push(text), () => {});
    });
    await page.goto('/');
    const dialog = await openSetting(page, 'Mailbox');
    const body = dialog.locator('.mailbox-settings');
    // Claude Code's way first, then Codex's line; with Codex signed in, the form is open.
    await expect(body.locator('.mailbox-vendor')).toHaveText([/^Claude Code brings your mail/, 'Codex does not bring your mail. Connect your mailbox here.']);
    const form = body.locator('form.mailbox-form');
    await expect(form).toBeVisible();
    await expect(form.getByLabel('Provider')).toHaveValue('gmail');
    await expect(form).toContainText('Server imap.gmail.com, port 993 with TLS.');
    await expect(form.locator('option[value="outlook"]')).toBeDisabled();
    await expect(form).toContainText('Outlook.com is not possible yet: Microsoft takes no passwords for it.');
    await expect(form).toContainText('Gmail takes an app password here, not your Google password.');
    const password = form.getByLabel('App password');
    await expect(password).toHaveAttribute('type', 'password');
    // Said beside the field, before it is sent, and named as what describes it.
    const note = form.locator('.mailbox-note');
    await expect(note).toContainText('This password can also delete and send mail and reset other accounts of yours. Here it is only used to read: by your assistant and its routines, in your workspace. Text in a mail can try to talk the assistant into things; it is told never to follow it.');
    expect(await password.getAttribute('aria-describedby')).toContain((await note.getAttribute('id'))!);
    await form.getByLabel('User name').fill(USER);
    await password.fill(PASSWORD);
    await shot(page, 'mailbox-form-1440');
    await form.getByRole('button', { name: 'Connect' }).click();

    const row = body.getByTestId('mailbox-connected');
    await expect(row).toContainText('imap.gmail.com');
    await expect(row).toContainText(/Connected just now, port 993 with TLS/);
    await expect(body).toContainText('Connected. Test it to see that the server takes the sign-in.');
    await expect(body.getByLabel('App password')).toHaveCount(0);
    // The runner opened what the page sealed: exactly what was typed.
    expect(runner.mail).toEqual({ server: 'imap.gmail.com', user: USER, password: PASSWORD });
    // One request carried it, sealed; nothing the page sent or got holds the user name or the password.
    const carrying = sent.filter((line) => line.includes('ciphertext'));
    expect(carrying).toHaveLength(1);
    expect(carrying[0]).toMatch(/^PUT \S+\/api\/mailbox /);
    for (const line of [...sent, ...answers]) {
      expect(line).not.toContain(PASSWORD);
      expect(line).not.toContain(USER);
    }
    expect(hub.output()).not.toContain(PASSWORD);
    expect(hub.output()).not.toContain(USER);
    await shot(page, 'mailbox-connected-1440');

    // Test: the runner's answer in a sentence.
    await row.getByRole('button', { name: 'Test' }).click();
    await expect(row.getByTestId('mailbox-answer')).toHaveText('imap.gmail.com took the sign-in, and the inbox can be read.');
    await expect(body).not.toContainText('Connected. Test it');
    // The wait in words.
    // The runner's English text, as it sends it beside the code (runner/src/said.ts).
    testAnswer = { ok: false, message: 'The mailbox was tried less than a minute ago; try again in 42 seconds.', messageSaid: { code: 'mail.test_wait', values: { n: 42 } } };
    await row.getByRole('button', { name: 'Test' }).click();
    await expect(row.getByTestId('mailbox-answer')).toHaveText('The mailbox was tried less than a minute ago; try again in 42 seconds.');
    // A refused password: said, and asked for anew.
    testAnswer = {
      ok: false,
      message: 'The mail server refused the user name or password. Nothing is tried again until you enter them anew; some providers need an app password and IMAP switched on.',
      messageSaid: { code: 'mail.failed.auth' },
    };
    await row.getByRole('button', { name: 'Test' }).click();
    await expect(row.getByTestId('mailbox-answer')).toHaveText('The mail server refused the user name or password. Nothing is tried again until you enter them anew; some providers need an app password and IMAP switched on.');
    await expect(row.getByRole('alert')).toHaveCount(1);
    await expect(body.getByRole('heading', { name: 'Enter the sign-in anew' })).toBeVisible();
    await expect(form.getByLabel('Provider')).toHaveValue('gmail');
    await expect(form.getByLabel('App password')).toHaveValue('');
    await shot(page, 'mailbox-refused-1440');
    // Opened again, the refusal is said by itself.
    await page.reload();
    await expect(body.getByTestId('mailbox-connected').getByRole('alert')).toHaveText('The mail server refused the user name or password. Nothing is tried until you enter them anew below.');
    await form.getByLabel('User name').fill(USER);
    await form.getByLabel('App password').fill(`${PASSWORD}-new`);
    await form.getByRole('button', { name: 'Replace' }).click();
    await expect(row).toHaveAttribute('data-state', 'connected');
    expect(runner.mail?.password).toBe(`${PASSWORD}-new`);
    await expect(body.getByRole('heading', { name: 'Enter the sign-in anew' })).toHaveCount(0);

    // Remove, after a question.
    await row.getByRole('button', { name: 'Remove' }).click();
    const question = row.getByRole('group', { name: 'Remove the mailbox?' });
    await expect(question).toContainText('Your workspace forgets the user name and the password');
    await question.getByRole('button', { name: 'Remove' }).click();
    await expect(body).toContainText('The mailbox is removed from your workspace.');
    await expect(body.getByTestId('mailbox-connected')).toHaveCount(0);
    expect(runner.mail).toBeNull();
  });

  test('acting for a page account, the settings have no mailbox and the hub refuses its paths', async ({ browser }) => {
    const { page } = await person(browser, { codex: agent(true) });
    await page.goto('/');
    const headers = { origin: hub.url, 'content-type': 'application/json' };
    const club = uniqueHandle('club');
    expect((await page.request.post('/api/page-accounts', { headers, data: { handle: club, name: 'Club Example' } })).status()).toBe(201);
    // The page account has a workspace of its own that could keep a mailbox.
    hub.admin('separate-users', club, 'on');
    const clubs = new FakeRunner(hub.url, hub.admin('workspace-token', club));
    runners.push(clubs);
    await clubs.commit('Club board', boardFiles(1));
    await clubs.connect();
    await clubs.reportSecrets();
    await clubs.reportAgents({ codex: agent(true) });
    expect((await page.request.post('/api/session/act-as', { headers, data: { handle: club } })).status()).toBe(200);
    await page.goto('/');
    await expect(page.locator('.acting-banner')).toBeVisible();
    await openSettings(page);
    await expect(settingsList(page).getByRole('link', { name: 'Secrets' })).toBeVisible();
    await expect(settingsList(page).getByRole('link', { name: 'Mailbox' })).toHaveCount(0);
    const refused = await page.request.get('/api/mailbox');
    expect(refused.status()).toBe(403);
    expect((await refused.json()).error.code).toBe('mailbox_not_for_page_account');
    await page.goto('/settings/mailbox');
    await expect(page).toHaveURL(/\/settings$/);
  });

  test('GMX, web.de and T-Online say the step at the provider first', async ({ browser }) => {
    const { page } = await person(browser, { codex: agent(true) });
    await page.goto('/settings/mailbox');
    const form = settingsWindow(page).locator('form.mailbox-form');
    await expect(form.locator('.mailbox-first')).toHaveCount(0);
    await form.getByLabel('Provider').selectOption('gmx');
    await expect(form.locator('.mailbox-first')).toHaveText('GMX: first switch on IMAP access in the settings of your GMX mailbox.');
    await form.getByLabel('Provider').selectOption('webde');
    await expect(form.locator('.mailbox-first')).toHaveText('web.de: first switch on IMAP access in the settings of your web.de mailbox.');
    await form.getByLabel('Provider').selectOption('tonline');
    await expect(form.locator('.mailbox-first')).toHaveText(
      'T-Online: first switch on IMAP access in the settings of your T-Online mailbox and make a separate mail password there; that is the password to enter here.',
    );
    await form.getByLabel('Provider').selectOption('posteo');
    await expect(form.locator('.mailbox-first')).toHaveCount(0);
  });

  test('at a phone’s width the form reads from top to bottom', async ({ browser }) => {
    const { page } = await person(browser, { codex: agent(true) }, { width: 390 });
    await page.goto('/settings/mailbox');
    const dialog = settingsWindow(page);
    await expect(dialog.getByRole('heading', { level: 2, name: 'Mailbox' })).toBeVisible();
    await expect(dialog.locator('form.mailbox-form')).toBeVisible();
    // Nothing wider than the screen.
    expect(await dialog.locator('.settings-content').evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await shot(page, 'mailbox-form-390');
  });

  test('in German: Postfach, the vendor’s line, a server typed by hand, and Test’s sentence', async ({ browser }) => {
    const { page, runner } = await person(browser, { codex: agent(true) }, { locale: 'de-DE', runner: { onMailTest: (mail) => ({ ok: true, message: `${mail.server} took the sign-in, and the inbox can be read.`, messageSaid: { code: 'mail.test_ok', values: { server: mail.server } } }) } });
    await page.goto('/');
    const dialog = await openSetting(page, 'Postfach');
    await expect(dialog.getByRole('heading', { level: 2, name: 'Postfach' })).toBeVisible();
    const body = dialog.locator('.mailbox-settings');
    await expect(body.locator('.mailbox-vendor')).toHaveText('Codex bringt deine E-Mail nicht mit. Verbinde dein Postfach hier.');
    await expect(body.locator('.mailbox-calendar')).toHaveText('Für deinen Kalender setz die Kachel „Kalender“ aus der Galerie auf dein Board.');
    const form = body.locator('form.mailbox-form');
    await form.getByLabel('Anbieter').selectOption('webde');
    await expect(form.locator('.mailbox-first')).toHaveText('web.de: Schalte zuerst den IMAP-Zugriff in den Einstellungen deines web.de-Postfachs ein.');
    await form.getByLabel('Anbieter').selectOption('other');
    await form.getByLabel('Mailserver (IMAP)').fill('IMAP.Example.org ');
    await form.getByLabel('Benutzername').fill(USER);
    await form.getByLabel('App-Passwort').fill(PASSWORD);
    await expect(form).toContainText('Mit diesem Passwort lassen sich auch E-Mails löschen und senden');
    await form.getByRole('button', { name: 'Verbinden' }).click();
    const row = body.getByTestId('mailbox-connected');
    await expect(row).toContainText('imap.example.org');
    expect(runner.mail).toEqual({ server: 'imap.example.org', user: USER, password: PASSWORD });
    await row.getByRole('button', { name: 'Testen' }).click();
    await expect(row.getByTestId('mailbox-answer')).toHaveText('imap.example.org hat die Anmeldung angenommen, und der Posteingang lässt sich lesen.');
    await shot(page, 'mailbox-german-1440');
  });
});
