// The operator's terms of use in a real browser:
// without a file no link, no box, and /terms says that this server has none; with one the link at the
// foot of every page, the board's included, and not in the account's menu, the text as written at /terms and /nutzungsbedingungen
// with markup shown as text; every way of making an account in the page (an invitation without mail,
// one with mail, an open sign-up) with one box, not ticked, refused without it and taken with it, in
// English and German, its link opening apart without losing what was typed; an account that never
// accepted them and a changed text waiting in the notices until "Accept", never while acting for a
// page account; and the administrators' list and notice; a text that changed while the form was
// open. With SHOTS_DIR set, screenshots of the box and of the notice. The hub's side (the setting,
// the refusals' order, what is kept, the start) is e2e/api/entry/terms.test.ts.

import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { de } from '../../shell/src/i18n/de.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { codeOf, newBrowserContext, nthMail, startMailHub, type MailHub } from '../support/mail.ts';
import { apiCall, createAccount, expect, PASSWORD, signIn, test, uniqueHandle } from '../support/server.ts';
import { noticeOf, openNotices } from '../support/menu.ts';
import { fitsWidth } from '../support/page.ts';

type Lang = 'en' | 'de';
const catalog: Record<string, string> = de;
/** A sentence of the page in `lang`, with its values, as the page shows it. */
function L(lang: Lang, key: string, values: Record<string, string | number> = {}): string {
  const text = lang === 'de' ? catalog[key] : key;
  if (text === undefined) throw new Error(`no German for ${JSON.stringify(key)}`);
  const [one, other = one] = text.split('|') as [string, string?];
  const form = 'n' in values && text.includes('|') ? (values.n === 1 ? one : other!) : text;
  return form.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name] ?? `{${name}}`));
}

const APP = 'Example';
/** Terms as an operator might write them, with markup a page must never run or draw. */
const TERMS_TEXT = ['# Terms of use of this test server', '', 'Each person answers for what they do here with their agent.', '', '<b>not bold</b> <script>window.termed = true</script>', ''].join('\n');
const BOX = 'I accept the {terms}.';
const REFUSED = 'Accept the terms of use to create your board.';
const CHANGED_SENTENCE = 'The terms of use changed while this page was open: read them again, then accept them.';

const SHOTS = process.env.SHOTS_DIR;
/** With SHOTS_DIR set, a screenshot to look at, light and dark. */
async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, `${name}-light.png`), animations: 'disabled', fullPage: true });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.screenshot({ path: path.join(SHOTS, `${name}-dark.png`), animations: 'disabled', fullPage: true });
  await page.emulateMedia({ colorScheme: 'light' });
}

let addresses = 0;
/** An address of its own for X-Forwarded-For, so that the limits per client address count one test's requests. */
const clientAddress = () => `198.21.${(++addresses >> 8) & 255}.${addresses & 255}`;

async function newContext(browser: Browser, server: ServerHub, lang: Lang, desktop = false): Promise<BrowserContext> {
  return browser.newContext({
    baseURL: server.url,
    locale: lang === 'de' ? 'de-DE' : 'en-GB',
    viewport: desktop ? { width: 1280, height: 860 } : { width: 390, height: 844 },
    extraHTTPHeaders: { 'x-forwarded-for': clientAddress() },
  });
}

/** A terms file in a folder of its own. */
function termsFile(): { file: string; remove: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-e2e-terms-'));
  const file = path.join(dir, 'terms.md');
  fs.writeFileSync(file, TERMS_TEXT);
  return { file, remove: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

/** Plays what the hub keeps of an account: none accepted (null), or a text other than the server's. */
function acceptance(server: ServerHub, handle: string, hash: string | null): void {
  const db = new DatabaseSync(path.join(server.dataDir, 'hub.sqlite'));
  try {
    db.exec('PRAGMA busy_timeout = 5000');
    db.prepare('UPDATE users SET terms_hash = ?, terms_accepted_at = ? WHERE handle = ?').run(hash, hash ? '2026-01-01T00:00:00.000Z' : null, handle);
  } finally {
    db.close();
  }
}

/**
 * The box of the terms on a form whose other fields are filled: not ticked; refused without it, with the
 * page's sentence, and nothing made; its link opens the terms apart and the form keeps what was typed;
 * then ticked and sent.
 */
async function acceptOnForm(page: Page, lang: Lang, filled: { label: string; value: string }, submit: string, shotName?: string): Promise<void> {
  const box = page.getByRole('checkbox', { name: L(lang, BOX, { terms: L(lang, 'terms of use') }) });
  await expect(box).toBeVisible();
  await expect(box).not.toBeChecked();
  await page.getByRole('button', { name: L(lang, submit) }).click();
  await expect(page.locator('.form-error')).toHaveText(L(lang, REFUSED));
  expect(new URL(page.url()).pathname).not.toBe('/');
  if (shotName) await shot(page, shotName);
  // The words are the link, and it opens apart from the page, which keeps what was typed.
  const link = page.getByTestId('terms-box-link');
  await expect(link).toHaveText(L(lang, 'terms of use'));
  await expect(link).toHaveAttribute('href', '/terms');
  await expect(link).toHaveAttribute('target', '_blank');
  const opened = page.context().waitForEvent('page');
  await link.click();
  const apart = await opened;
  await expect(apart.getByTestId('notice-text').getByRole('heading', { name: 'Terms of use of this test server' })).toBeVisible();
  expect(new URL(apart.url()).pathname).toBe('/terms');
  await apart.close();
  await expect(page.getByLabel(L(lang, filled.label))).toHaveValue(filled.value);
  await expect(box).not.toBeChecked();
  // Ticked, the sentence goes, and the account is made.
  await box.check();
  await expect(page.locator('.form-error')).toHaveCount(0);
  await page.getByRole('button', { name: L(lang, submit) }).click();
}

test('without a file: no link, no box, and /terms says that this server has none', async ({ browser, server }) => {
  const context = await newContext(browser, server, 'en');
  try {
    const page = await context.newPage();
    for (const to of ['/', new URL(server.admin('invite')).pathname, '/imprint']) {
      await page.goto(to);
      await expect(page.getByTestId('help-mark').filter({ visible: true }), to).toBeVisible();
      await expect(page.getByTestId('foot-terms'), to).toHaveCount(0);
    }
    await page.goto(server.admin('invite'));
    await expect(page.getByRole('heading', { name: "You're invited" })).toBeVisible();
    await expect(page.getByRole('checkbox')).toHaveCount(0);
    for (const to of ['/terms', '/nutzungsbedingungen']) {
      await page.goto(to);
      await expect(page.getByRole('heading', { level: 1, name: 'Terms of use' })).toBeVisible();
      await expect(page.getByTestId('notice-none')).toHaveText('This server has no terms of use.');
    }
    expect((await page.request.get('/api/terms')).status()).toBe(404);
  } finally {
    await context.close();
  }
});

test.describe('a server with terms of use, whose invitations ask for no address', () => {
  let hub: { server: ServerHub; stop: () => Promise<void> };
  let terms: ReturnType<typeof termsFile>;
  test.beforeAll(async () => {
    terms = termsFile();
    const started = await startServerHub({ APP_NAME: APP, TERMS_FILE: terms.file, WORKSPACE_MODE: 'byo', ADMINS: 'boss' });
    hub = { server: started.hub, stop: started.stop };
  });
  test.afterAll(async () => {
    await hub?.stop();
    terms?.remove();
  });

  test('the link at the foot of every page, the board included; the text as written, at both addresses', async ({ browser }) => {
    const { server } = hub;
    const host = new URL(server.url).host;
    for (const lang of ['en', 'de'] as const) {
      const context = await newContext(browser, server, lang);
      try {
        const page = await context.newPage();
        for (const to of ['/', '/signup', '/help', '/terms', new URL(server.admin('invite')).pathname]) {
          await page.goto(to);
          const link = page.locator('footer.page-foot').getByTestId('foot-terms');
          await expect(link, to).toHaveText(L(lang, 'Terms of use'));
          await expect(link, to).toHaveAttribute('href', '/terms');
        }
        await page.goto(lang === 'de' ? '/nutzungsbedingungen' : '/terms');
        await expect(page.getByRole('heading', { level: 1, name: L(lang, 'Terms of use') })).toBeVisible();
        await expect(page.getByText(L(lang, 'The terms of use of {app} at {host}.', { app: APP, host }))).toBeVisible();
        const text = page.getByTestId('notice-text');
        await expect(text.getByRole('heading', { name: 'Terms of use of this test server' })).toBeVisible();
        // Markup in the file is text: shown, never drawn and never run.
        await expect(text).toContainText('<b>not bold</b> <script>window.termed = true</script>');
        await expect(text.locator('b, script')).toHaveCount(0);
        expect(await page.evaluate(() => (window as { termed?: boolean }).termed)).toBeUndefined();
      } finally {
        await context.close();
      }
    }
    // On the board, in its foot, and not in the account's menu.
    const handle = uniqueHandle('menu');
    await createAccount(server, handle, 'Mona Menu', { terms: true });
    const context = await newContext(browser, server, 'en', true);
    try {
      await signIn(context, server, handle);
      const page = await context.newPage();
      await page.goto('/');
      const link = page.locator('footer.page-foot').getByTestId('foot-terms');
      await expect(link).toHaveText('Terms of use');
      await expect(link).toHaveAttribute('href', '/terms');
      await page.getByRole('button', { name: 'Account: Mona Menu' }).click();
      const menu = page.getByRole('menu', { name: 'Account' });
      await expect(menu.getByRole('menuitem', { name: 'Help' })).toBeVisible();
      await expect(menu.getByRole('menuitem', { name: 'Terms of use' })).toHaveCount(0);
    } finally {
      await context.close();
    }
  });

  for (const lang of ['en', 'de'] as const) {
    test(`the invitation asks for the acceptance, in ${lang === 'en' ? 'English' : 'German'}`, async ({ browser }) => {
      const { server } = hub;
      const context = await newContext(browser, server, lang);
      try {
        const page = await context.newPage();
        await page.goto(server.admin('invite'));
        await expect(page.getByRole('heading', { name: L(lang, "You're invited") })).toBeVisible();
        const handle = uniqueHandle(`inv${lang}`);
        await page.getByLabel(L(lang, 'Your name')).fill('Ida Invited');
        await page.locator('input[name="handle"]').fill(handle);
        await page.locator('input[name="password"]').fill(PASSWORD);
        await fitsWidth(page);
        await shot(page, `invitation-${lang}-phone`);
        await acceptOnForm(page, lang, { label: 'Your name', value: 'Ida Invited' }, 'Create my board', `invitation-${lang}-refused`);
        await expect(page).toHaveURL(/\/(welcome)?$/);
        const me = await page.evaluate(async () => (await fetch('/api/me')).json());
        expect(me).toMatchObject({ user: { handle } });
        // Accepted with the account: nothing to tell.
        expect(me).not.toHaveProperty('terms');
      } finally {
        await context.close();
      }
    });
  }

  test('a text that changed while the form was open: the sentence, the box to tick again, nothing typed lost; then the text the hub has is kept', async ({ browser }) => {
    const { server } = hub;
    const context = await newContext(browser, server, 'en');
    try {
      const page = await context.newPage();
      // The page loads the text as it was before the operator changed the file: its hash is not the hub's
      // now. Every later load is the hub's own.
      let loads = 0;
      await page.route('**/api/terms', (route) => (loads++ === 0 ? route.fulfill({ json: { text: '# Terms of use, as they were\n', hash: 'a'.repeat(64) } }) : route.continue()));
      await page.goto(server.admin('invite'));
      await expect(page.getByRole('heading', { name: "You're invited" })).toBeVisible();
      const handle = uniqueHandle('changed');
      await page.getByLabel('Your name').fill('Chris Changed');
      await page.locator('input[name="handle"]').fill(handle);
      await page.locator('input[name="password"]').fill(PASSWORD);
      const box = page.getByRole('checkbox', { name: L('en', BOX, { terms: 'terms of use' }) });
      await box.check();
      await page.getByRole('button', { name: 'Create my board' }).click();
      // Refused: the sentence, the box to be ticked again for the text there is now, and everything typed kept.
      await expect(page.locator('.form-error')).toHaveText(CHANGED_SENTENCE);
      await expect(box).not.toBeChecked();
      expect(new URL(page.url()).pathname).not.toBe('/');
      await expect(page.getByLabel('Your name')).toHaveValue('Chris Changed');
      await expect(page.locator('input[name="handle"]')).toHaveValue(handle);
      await expect(page.locator('input[name="password"]')).toHaveValue(PASSWORD);
      await shot(page, 'invitation-terms-changed');
      // Ticked again, the sentence goes; sent, the account is made, and the text kept is the hub's.
      await box.check();
      await expect(page.locator('.form-error')).toHaveCount(0);
      await page.getByRole('button', { name: 'Create my board' }).click();
      await expect(page).toHaveURL(/\/(welcome)?$/);
      const db = new DatabaseSync(path.join(server.dataDir, 'hub.sqlite'), { readOnly: true });
      try {
        const kept = db.prepare('SELECT terms_hash FROM users WHERE handle = ?').get(handle) as { terms_hash: string | null };
        expect(kept.terms_hash).toBe(createHash('sha256').update(TERMS_TEXT).digest('hex'));
      } finally {
        db.close();
      }
    } finally {
      await context.close();
    }
  });

  test('an account that never accepted the terms and a changed text wait in the notices until accepted, never for a page account; the administrators\' list and their notice', async ({ browser }) => {
    const { server } = hub;
    const olga = uniqueHandle('olga');
    await createAccount(server, olga, 'Olga Owner', { terms: true });
    await createAccount(server, 'boss', 'Bea Boss', { terms: true });
    // Olga's account is older than the terms.
    acceptance(server, olga, null);
    const context = await newContext(browser, server, 'en', true);
    try {
      await signIn(context, server, olga);
      // A new board is empty: Olga took the gallery's to-do list.
      const todo = (await (await context.request.get(`${server.url}/api/library/st_todo?lang=en`)).json()) as { version: number };
      expect((await context.request.post(`${server.url}/api/library/st_todo/take?lang=en`, { data: { version: todo.version, place: true }, headers: { origin: server.url } })).status()).toBe(202);
      const page = await context.newPage();
      await page.goto('/');
      // Nothing of the board waits for it; the bell says that one thing waits.
      await expect(page.locator('.tile[data-widget="todo"] iframe')).toBeVisible();
      await expect(page.getByTestId('notices-button')).toHaveAccessibleName('Notifications: 1 thing needs your answer');
      const panel = await openNotices(page);
      const notice = noticeOf(panel, 'terms');
      await expect(notice.locator('.notice-title')).toHaveText('This server has terms of use');
      await expect(notice.locator('.notice-dismiss')).toHaveCount(0);
      await shot(page, 'board-notice-desktop');
      // "Read the terms": the text, as written, with "Accept".
      await notice.getByRole('button', { name: 'Read the terms' }).click();
      const dialog = page.getByTestId('terms-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('.terms-dialog-text')).toContainText('Each person answers for what they do here with their agent.');
      await expect(dialog.locator('.terms-dialog-text')).toContainText('<b>not bold</b> <script>window.termed = true</script>');
      expect(await page.evaluate(() => (window as { termed?: boolean }).termed)).toBeUndefined();
      await page.setViewportSize({ width: 390, height: 844 });
      await fitsWidth(page);
      await shot(page, 'board-notice-phone');
      await page.setViewportSize({ width: 1280, height: 860 });

      // The administrators' list names her, and not the administrator, who accepted; the administrator's notices count her.
      const admin = await newContext(browser, server, 'en', true);
      try {
        await signIn(admin, server, 'boss');
        const boss = await admin.newPage();
        await boss.goto('/');
        const told = noticeOf(await openNotices(boss), 'admin-terms');
        await expect(told.locator('.notice-title')).toHaveText(/^\d+ (person hasn’t|people haven’t) accepted the terms of use$/);
        // Its button opens Accounts, where the list is, under every account.
        await told.getByRole('button', { name: 'Open Accounts' }).click();
        const list = boss.getByRole('dialog', { name: 'Accounts' }).getByTestId('terms-missing');
        await expect(list.getByRole('heading', { name: 'Terms of use' })).toBeVisible();
        await expect(list.getByText(`@${olga}`)).toBeVisible();
        await expect(list.getByText('@boss')).toHaveCount(0);

        // "Accept": kept, the entry goes, and stays gone.
        await dialog.getByTestId('terms-accept').click();
        await expect(dialog).toHaveCount(0);
        await page.reload();
        await expect(page.locator('.tile[data-widget="todo"] iframe')).toBeVisible();
        await expect(noticeOf(await openNotices(page), 'terms')).toHaveCount(0);
        await page.keyboard.press('Escape');
        // The list follows without a reload.
        await expect(list.getByText(`@${olga}`)).toHaveCount(0);
      } finally {
        await admin.close();
      }

      // The operator changes the text: it waits again, as changed.
      acceptance(server, olga, '0'.repeat(64));
      await page.reload();
      await expect(noticeOf(await openNotices(page), 'terms').locator('.notice-title')).toHaveText('The terms of use of this server have changed');
      await page.keyboard.press('Escape');

      // Acting for a page account: no entry, the page account accepts nothing; back on her own board it is there.
      expect(await apiCall(page, server, 'POST', '/api/page-accounts', { handle: `${olga}club`, name: 'Olga Club' })).toBe(201);
      expect(await apiCall(page, server, 'POST', '/api/session/act-as', { handle: `${olga}club` })).toBe(200);
      await page.reload();
      await expect(page.locator('.acting-banner')).toBeVisible();
      await expect(noticeOf(await openNotices(page), 'terms')).toHaveCount(0);
      await page.keyboard.press('Escape');
      expect(await apiCall(page, server, 'DELETE', '/api/session/act-as')).toBe(200);
      await page.reload();
      await expect(noticeOf(await openNotices(page), 'terms')).toHaveCount(1);
    } finally {
      await context.close();
    }

    // In German.
    const berta = uniqueHandle('berta');
    await createAccount(server, berta, 'Berta Board', { terms: true });
    acceptance(server, berta, null);
    const german = await newContext(browser, server, 'de', true);
    try {
      await signIn(german, server, berta);
      const page = await german.newPage();
      await page.goto('/');
      const notice = noticeOf(await openNotices(page), 'terms');
      await expect(notice.locator('.notice-title')).toHaveText(L('de', 'This server has terms of use'));
      await shot(page, 'board-notice-de');
      await notice.getByRole('button', { name: L('de', 'Read the terms') }).click();
      await page.getByTestId('terms-accept').click();
      await expect(page.getByTestId('terms-dialog')).toHaveCount(0);
      await expect(noticeOf(await openNotices(page), 'terms')).toHaveCount(0, { timeout: 10_000 });
    } finally {
      await german.close();
    }
  });
});

test.describe('a server with terms of use and mail, open to anyone', () => {
  let mail: MailHub;
  let terms: ReturnType<typeof termsFile>;
  test.beforeAll(async () => {
    terms = termsFile();
    mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo', TERMS_FILE: terms.file } });
  });
  test.afterAll(async () => {
    await mail?.stop();
    terms?.remove();
  });

  /** The page after the address and its code: the form of name, handle and password. */
  async function proven(page: Page, lang: Lang, address: string, invite: boolean): Promise<void> {
    await page.goto(invite ? mail.server.admin('invite') : '/signup');
    await expect(page.getByRole('heading', { name: L(lang, invite ? "You're invited" : 'Create your board') })).toBeVisible();
    const before = mail.relay.to(address).length;
    await page.getByLabel(L(lang, 'Your e-mail address')).fill(address);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { name: L(lang, 'Check your e-mail') })).toBeVisible();
    const code = codeOf(await nthMail(mail.relay, address, before + 1));
    await page.getByLabel(L(lang, 'Code from the e-mail')).fill(code);
    await page.keyboard.press('Enter');
    await expect(page.locator('input[name="password"]')).toBeVisible();
  }

  for (const [lang, invite] of [
    ['en', false],
    ['de', false],
    ['en', true],
  ] as const) {
    test(`${invite ? 'an invitation with mail' : 'an open sign-up'} asks for the acceptance, in ${lang === 'en' ? 'English' : 'German'}`, async ({ browser }) => {
      const context = await newBrowserContext(browser, mail.server, { locale: lang === 'de' ? 'de-DE' : 'en-GB' });
      try {
        const page = await context.newPage();
        const handle = uniqueHandle(`su${lang}`);
        await proven(page, lang, `${handle}@example.org`, invite);
        await page.getByLabel(L(lang, 'Your name')).fill('Sara Signup');
        await page.locator('input[name="handle"]').fill(handle);
        await page.locator('input[name="password"]').fill(PASSWORD);
        await fitsWidth(page);
        const name = `${invite ? 'invitation-mail' : 'signup'}-${lang}`;
        await shot(page, `${name}-phone`);
        if (!invite && lang === 'en') {
          await page.setViewportSize({ width: 1280, height: 860 });
          await shot(page, `${name}-desktop`);
          await page.setViewportSize({ width: 390, height: 844 });
        }
        await acceptOnForm(page, lang, { label: 'Your name', value: 'Sara Signup' }, 'Create my board', `${name}-refused`);
        await expect(page).toHaveURL(/\/(welcome)?$/);
        const me = await page.evaluate(async () => (await fetch('/api/me')).json());
        expect(me).toMatchObject({ user: { handle, name: 'Sara Signup' } });
        expect(me).not.toHaveProperty('terms');
      } finally {
        await context.close();
      }
    });
  }
});
