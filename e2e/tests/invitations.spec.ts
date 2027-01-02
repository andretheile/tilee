// Settings, Admin, New accounts, end to end: an administrator reads how new accounts come, makes a
// link, copies it, withdraws another, and sees the used one with its account, live, whose workspace
// Accounts follows; the workspace of a deleted account waits in Accounts until "Removed"; a person
// who is not an administrator sees no entry and gets nothing from the paths; the entry says when no
// place is left and when registration is closed; and the entry on a phone, in the dark and with the
// keyboard only. Each test has a hub of its own, with its own settings (ADMINS, MAX_WORKSPACES,
// REGISTRATION), as a server after a change of its settings and a restart.

import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test } from '../support/browser.ts';
import { FakeRunner } from '../support/fake-runner.ts';
import { startRestartableHub, startServerHub, type ServerHub } from '../support/hub.ts';
import { boardFiles, createAccount, expect, PASSWORD, signIn } from '../support/server.ts';
import { openHint, openSetting, readHint, settingsEntry } from '../support/menu.ts';

interface AdminHub {
  hub: ServerHub;
  page: Page;
  context: BrowserContext;
  stop(): Promise<void>;
}

/**
 * A hub whose administrator is "chief", an account with a workspace and no first visit ahead, signed in on a page.
 * `board`: files the workspace commits first; without them the board has none and shows the standard look.
 */
async function adminHub(browser: Browser, env: Record<string, string> = {}, options: Parameters<Browser['newContext']>[0] = {}, board?: Record<string, string>): Promise<AdminHub> {
  const { hub, stop } = await startServerHub({ ADMINS: 'chief', MAX_WORKSPACES: '3', ...env });
  const contexts: BrowserContext[] = [];
  const runners: FakeRunner[] = [];
  try {
    await createAccount(hub, 'chief', 'Chief Admin');
    const runner = new FakeRunner(hub.url, hub.admin('workspace-token', 'chief'));
    runners.push(runner);
    await runner.connect();
    if (board) await runner.commit('Initial board', board);
    const context = await browser.newContext({ baseURL: hub.url, ...options });
    contexts.push(context);
    await signIn(context, hub, 'chief');
    const page = await context.newPage();
    return {
      hub,
      page,
      context,
      stop: async () => {
        for (const r of runners) await r.disconnect();
        for (const c of contexts) await c.close();
        await stop();
      },
    };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function openNewAccounts(page: Page): Promise<ReturnType<Page['getByRole']>> {
  await page.goto('/');
  await openSetting(page, 'New accounts');
  const dialog = page.getByRole('dialog', { name: 'New accounts' });
  await expect(dialog.locator('nav.settings-nav').getByRole('link', { name: 'New accounts' })).toHaveAttribute('aria-current', 'page');
  return dialog;
}

test('copying works at a plain address at home, too, where the browser has no clipboard for the page', async ({ browser }) => {
  const admin = await adminHub(browser);
  const { hub, page, context } = admin;
  try {
    await context.grantPermissions(['clipboard-read'], { origin: hub.url });
    await page.addInitScript(() => {
      const { clipboard } = navigator;
      Object.assign(window, { isCopied: () => clipboard.readText() });
      Object.defineProperty(navigator, 'clipboard', { value: undefined });
    });
    const dialog = await openNewAccounts(page);
    await dialog.getByLabel('Who is it for?').fill('Anna');
    await dialog.getByRole('button', { name: 'Create invitation' }).click();
    const made = dialog.getByTestId('new-link');
    await made.getByRole('button', { name: 'Copy' }).click();
    await expect(made.getByRole('button', { name: 'Copied' })).toBeVisible();
    const copied = await page.evaluate(() => (window as unknown as { isCopied: () => Promise<string> }).isCopied());
    expect(copied).toBe(await made.getByLabel('The invitation’s link').inputValue());
    expect(await page.evaluate(() => String(window.getSelection()))).toBe('');
  } finally {
    await admin.stop();
  }
});

test('an administrator makes, copies and withdraws invitations, and follows the one that was used', async ({ browser }) => {
  const admin = await adminHub(browser);
  const { hub, page, context } = admin;
  try {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: hub.url });
    const dialog = await openNewAccounts(page);
    // How accounts come here, the places and the note wait behind the "?"; how many places are left shows once few are.
    const about = await openHint(dialog, 'New invitation');
    await expect(about).toContainText('Invitation only.');
    await expect(about.getByTestId('places-text')).toHaveText('1 person has a board, 0 invitations are waiting, 2 places are left');
    await expect(about).toContainText('Only you see this note.');
    await page.keyboard.press('Escape');
    await expect(dialog.getByText('2 of 3 left')).toHaveCount(0);
    // Whether new accounts get the builder: on, until an administrator says otherwise (no-builder.spec.ts switches it).
    await expect(dialog.getByRole('switch', { name: 'New accounts get the builder' })).toBeChecked();
    expect(await readHint(dialog, 'New accounts get the builder')).toBe('Off: new accounts only get the assistant. Existing ones don’t change.');

    // A link for Anna: shown once, with Copy.
    await dialog.getByLabel('Who is it for?').fill('Anna, climbing club');
    await dialog.getByRole('button', { name: 'Create invitation' }).click();
    const made = dialog.getByTestId('new-link');
    await expect(made).toContainText('Link for Anna, climbing club');
    const annaLink = await made.getByLabel('The invitation’s link').inputValue();
    expect(annaLink).toMatch(new RegExp(`^${hub.url}/invite/[A-Za-z0-9_-]{43}$`));
    await expect(made).toContainText(/It works once, until [^.]+\. Copy it now, because you’ll only see it this once\./);
    await made.getByRole('button', { name: 'Copy' }).click();
    await expect(made.getByRole('button', { name: 'Copied' })).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(annaLink);
    await expect(dialog.getByLabel('Who is it for?')).toHaveValue('');
    await expect(dialog.getByRole('list', { name: 'Waiting invitations' })).toContainText('Anna, climbing club');
    expect(await readHint(dialog, 'New invitation')).toContain('1 person has a board, 1 invitation is waiting, 1 place is left');

    // One for Ben takes the last place: the button is off, and the tab says why.
    await dialog.getByLabel('Who is it for?').fill('Ben');
    await dialog.getByRole('button', { name: 'Create invitation' }).click();
    await expect(dialog.getByTestId('new-link')).toContainText('Link for Ben');
    const benLink = await dialog.getByTestId('new-link').getByLabel('The invitation’s link').inputValue();
    await expect(dialog.getByRole('button', { name: 'Create invitation' })).toBeDisabled();
    await expect(dialog.getByTestId('invitations-full')).toHaveText(
      'All 3 places are taken. Withdraw a waiting invitation or delete an account.',
    );

    // Withdrawing Ben's asks first, then frees the place, and his link stops working at once.
    const ben = dialog.locator('.inv', { hasText: 'Ben' });
    await ben.getByRole('button', { name: 'Withdraw the invitation for Ben' }).click();
    await expect(ben).toContainText('Withdraw the invitation for Ben? The link will stop working.');
    await ben.getByRole('button', { name: 'Withdraw', exact: true }).click();
    await expect(dialog.getByRole('list', { name: 'Waiting invitations' })).not.toContainText('Ben');
    expect(await readHint(dialog, 'New invitation')).toContain('1 person has a board, 1 invitation is waiting, 1 place is left');
    await expect(dialog.getByRole('button', { name: 'Create invitation' })).toBeEnabled();
    await expect(dialog.locator('.inv-ended summary')).toHaveText('1 invitation was withdrawn or expired');
    const stranger = await browser.newContext({ baseURL: hub.url });
    try {
      const visitor = await stranger.newPage();
      await visitor.goto(benLink);
      await expect(visitor.getByRole('heading', { name: 'This invitation doesn’t work' })).toBeVisible();
      await expect(visitor.getByText('It may have been used already or expired. Ask for a new one.')).toBeVisible();

      // Anna uses hers; the open tab follows without a reload.
      // As it arrives from the page for devices at home (docker/own-authority/page.html) in a browser that tries https by itself.
      await visitor.goto(annaLink.replace('/invite/', '/#/invite/'));
      await visitor.waitForURL(annaLink);
      await visitor.getByLabel('Your name').fill('Anna Berg');
      await visitor.getByRole('textbox', { name: /^Your username/ }).fill('anna');
      await visitor.getByLabel('Password').fill(PASSWORD);
      await visitor.getByRole('button', { name: 'Create my board' }).click();
      await expect(visitor).toHaveURL(/\/welcome$/);
    } finally {
      await stranger.close();
    }
    const used = dialog.getByRole('list', { name: 'Used invitations' }).locator('.inv', { hasText: 'Anna Berg' });
    await expect(used).toContainText('Anna Berg');
    await expect(used).toContainText('@anna');
    await expect(used.locator('.inv-sub > span')).toHaveText(['“Anna, climbing club”', 'joined today']);
    expect(await readHint(dialog, 'New invitation')).toContain('2 people have a board, 0 invitations are waiting, 1 place is left');
    // Her workspace is no part of New accounts: Accounts follows it, in her row.
    await expect(used.getByTestId('workspace-chip')).toHaveCount(0);
    await openSetting(page, 'Accounts', { exact: true });
    const row = page.getByRole('dialog', { name: 'Accounts' }).locator('.account-row[data-handle="anna"]');
    await expect(row.getByTestId('workspace-chip')).toHaveText("Create this workspace on the server: scripts/add-workspace anna");
    // The administrator makes it with the script; its runner connects.
    const runner = new FakeRunner(hub.url, hub.admin('workspace-token', 'anna'));
    try {
      await runner.connect();
      await expect(row.getByTestId('workspace-chip')).toHaveCount(0);
      await expect(row).toContainText('no AI connected yet');
      await runner.reportAgents({ claude: { installed: true, version: '2', signedIn: true, method: 'subscription', expiresAt: null, detail: '' } });
      await expect(row).toContainText('@annaAI connected');
    } finally {
      await runner.disconnect();
    }
  } finally {
    await admin.stop();
  }
});

test('the workspace of a deleted account that no provisioner removed waits in Accounts under its own heading, with its command, until "Removed"', async ({ browser }) => {
  const admin = await adminHub(browser);
  const { hub, page, context } = admin;
  const dora = await browser.newContext({ baseURL: hub.url });
  try {
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: hub.url });
    // Dora's workspace was made by hand (no provisioner here): its runner was heard from.
    await createAccount(hub, 'dora', 'Dora Example');
    const doraRunner = new FakeRunner(hub.url, hub.admin('workspace-token', 'dora'));
    await doraRunner.connect();
    await signIn(dora, hub, 'dora');
    const doraPage = await dora.newPage();
    const gone = await doraPage.request.delete('/api/me', { headers: { origin: hub.url, 'content-type': 'application/json' }, data: { password: PASSWORD, handle: 'dora' } });
    expect(gone.status()).toBe(202);
    await doraRunner.disconnect();

    // Her invitation stays in New accounts, its account deleted.
    const newAccounts = await openNewAccounts(page);
    await expect(newAccounts.getByRole('list', { name: 'Used invitations' })).toContainText('Account deleted');
    await expect(newAccounts.getByTestId('workspace-removals')).toHaveCount(0);
    await openSetting(page, 'Accounts', { exact: true });
    const dialog = page.getByRole('dialog', { name: 'Accounts' });
    const removals = dialog.getByTestId('workspace-removals');
    await expect(removals.getByRole('heading', { name: 'Workspaces to remove' })).toBeVisible();
    const entry = removals.locator('.inv[data-handle="dora"]');
    await expect(entry).toContainText('@dora');
    await expect(entry).toContainText('No provisioner removed it.');
    await expect(entry.getByLabel('The command that removes the workspace of @dora')).toHaveValue('scripts/remove-workspace dora --delete-volumes --no-dump');
    await entry.getByRole('button', { name: 'Copy' }).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('scripts/remove-workspace dora --delete-volumes --no-dump');
    // "Removed" asks first; "Not yet" keeps the entry.
    await entry.getByRole('button', { name: 'The workspace of @dora is removed' }).click();
    await expect(entry).toContainText('Is the workspace of @dora really removed? The entry disappears for good.');
    await entry.getByRole('button', { name: 'Not yet' }).click();
    await expect(entry).toBeVisible();
    // A provisioner that is gone still lists it in its last
    // report: the refusal names its machine and that report, and the admin command that forgets it.
    const reportedAt = new Date(Date.now() - 60 * 60_000).toISOString();
    const db = new DatabaseSync(path.join(hub.dataDir, 'hub.sqlite'));
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      db.prepare("INSERT INTO provisioners (machine, token_hash, created_at, inventory, reported_at) VALUES ('oldbox', ?, ?, ?, ?)").run(
        'a'.repeat(64),
        reportedAt,
        JSON.stringify({ workspaces: [{ handle: 'dora', state: 'stopped' }] }),
        reportedAt,
      );
    } finally {
      db.close();
    }
    await entry.getByRole('button', { name: 'The workspace of @dora is removed' }).click();
    await entry.getByRole('button', { name: 'Removed', exact: true }).click();
    const alert = dialog.getByRole('alert');
    await expect(alert).toContainText('The provisioner on oldbox still lists this workspace (last report:');
    await expect(alert).toContainText('run forget-inventory oldbox on the server. Then choose Removed again.');
    await expect(entry).toBeVisible();
    hub.admin('forget-inventory', 'oldbox');
    await entry.getByRole('button', { name: 'The workspace of @dora is removed' }).click();
    await entry.getByRole('button', { name: 'Removed', exact: true }).click();
    await expect(removals).toHaveCount(0);
    expect((await (await page.request.get('/api/admin/accounts')).json()).removals).toEqual([]);
  } finally {
    await dora.close();
    await admin.stop();
  }
});

test('a person who is not an administrator sees no entry and gets nothing from the paths', async ({ browser }) => {
  const admin = await adminHub(browser);
  const { hub } = admin;
  const context = await browser.newContext({ baseURL: hub.url });
  try {
    await createAccount(hub, 'pat', 'Pat Example');
    await signIn(context, hub, 'pat');
    const page = await context.newPage();
    await page.goto('/');
    await expect(await settingsEntry(page, 'Look')).toBeVisible();
    await expect(await settingsEntry(page, 'New accounts')).toHaveCount(0);
    await openSetting(page, 'Look');
    await expect(page.locator('nav.settings-nav').getByRole('link', { name: 'Look' })).toBeVisible();
    await expect(page.locator('nav.settings-nav').getByRole('link', { name: 'New accounts' })).toHaveCount(0);
    expect(await (await page.request.get('/api/me')).json()).toMatchObject({ admin: false });

    const calls: [string, string][] = [
      ['GET', '/api/admin/new-accounts'],
      ['POST', '/api/admin/invitations'],
      ['DELETE', '/api/admin/invitations/iv_AAAAAAAAAAAA'],
      ['POST', '/api/admin/workspaces/chief/retry'],
      ['DELETE', '/api/admin/workspace-removals/chief'],
    ];
    for (const [method, path] of calls) {
      const res = await page.request.fetch(path, { method, headers: { origin: hub.url, 'content-type': 'application/json' }, data: method === 'GET' ? undefined : '{}' });
      expect(res.status(), `${method} ${path}`).toBe(403);
      expect((await res.json()).error.code).toBe('not_admin');
      // Nor with a workspace token, the administrator's own included.
      const byToken = await fetch(`${hub.url}${path}`, { method, headers: { authorization: `Bearer ${hub.admin('workspace-token', 'chief')}`, 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
      expect(byToken.status, `${method} ${path}`).toBe(403);
      expect(((await byToken.json()) as { error: { code: string } }).error.code).toBe('token_not_allowed');
    }
    // Nothing was made: no invitation is open.
    const list = await admin.page.request.get('/api/admin/new-accounts');
    expect((await list.json()).invitations.filter((i: { state: string }) => i.state === 'open')).toEqual([]);
  } finally {
    await context.close();
    await admin.stop();
  }
});

test('with every place taken, and with registration closed, the entry says so', async ({ browser }) => {
  const full = await adminHub(browser, { MAX_WORKSPACES: '2' });
  try {
    full.hub.admin('invite', '--note', 'Made on the server');
    const dialog = await openNewAccounts(full.page);
    expect(await readHint(dialog, 'New invitation')).toContain('1 person has a board, 1 invitation is waiting, 0 places are left');
    await expect(dialog.getByRole('button', { name: 'Create invitation' })).toBeDisabled();
    await expect(dialog.getByTestId('invitations-full')).toContainText('All 2 places are taken.');
    await expect(dialog.getByRole('list', { name: 'Waiting invitations' })).toContainText('Made on the server');
  } finally {
    await full.stop();
  }
  // Switched off: the administrator's account was made before, and the hub started again with
  // REGISTRATION=closed.
  const hub = await startRestartableHub({ ADMINS: 'chief', MAX_WORKSPACES: '3' });
  const context = await browser.newContext({ baseURL: hub.url });
  try {
    await createAccount(hub, 'chief', 'Chief Admin');
    const before = hub.admin('invite', '--note', 'Made before');
    await hub.kill();
    await hub.restart({ REGISTRATION: 'closed' });
    await signIn(context, hub, 'chief');
    const page = await context.newPage();
    const dialog = await openNewAccounts(page);
    await expect(dialog.getByTestId('invitations-closed')).toHaveText(
      'Nobody can create an account right now, not even with an invitation.',
    );
    await expect(dialog.getByRole('button', { name: 'Create invitation' })).toHaveCount(0);
    // The open one stays listed and can be withdrawn; its link cannot be used meanwhile.
    await expect(dialog.getByRole('list', { name: 'Waiting invitations' })).toContainText('Made before');
    const visitor = await context.browser()!.newPage();
    await visitor.goto(before);
    await visitor.getByLabel('Your name').fill('Late Comer');
    await visitor.getByRole('textbox', { name: /^Your username/ }).fill('late');
    await visitor.getByLabel('Password').fill(PASSWORD);
    await visitor.getByRole('button', { name: 'Create my board' }).click();
    await expect(visitor.getByRole('alert')).toHaveText('This server isn’t taking new accounts right now. Ask the person who sent you the link.');
    await visitor.close();
    const row = dialog.locator('.inv', { hasText: 'Made before' });
    await row.getByRole('button', { name: 'Withdraw the invitation for Made before' }).click();
    await row.getByRole('button', { name: 'Withdraw', exact: true }).click();
    await expect(dialog.getByRole('list', { name: 'Waiting invitations' })).toHaveCount(0);
  } finally {
    await context.close();
    await hub.stop();
  }
});

test('the New accounts entry on a phone, in the dark, with the keyboard only', async ({ browser }) => {
  // A board that names atelier in automatic light or dark: dark on this dark system.
  const admin = await adminHub(browser, {}, { viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true, colorScheme: 'dark' }, boardFiles(1));
  const { page } = admin;
  try {
    await page.goto('/');
    // The account menu, with the keyboard.
    await page.getByRole('button', { name: 'Account: Chief Admin' }).focus();
    await page.keyboard.press('Enter');
    // Down to Settings, which opens the window with the keyboard on its list; down the list to New accounts.
    for (let i = 0; i < 10 && !(await page.evaluate(() => document.activeElement?.textContent?.startsWith('Settings'))); i++) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    for (let i = 0; i < 30 && !(await page.evaluate(() => document.activeElement?.textContent === 'New accounts')); i++) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'New accounts' });
    await expect(dialog.getByPlaceholder(/^For example/)).toBeVisible();
    for (let i = 0; i < 30 && !(await page.evaluate(() => (document.activeElement as HTMLInputElement | null)?.placeholder?.startsWith('For example'))); i++) await page.keyboard.press('Tab');
    await page.keyboard.type('Cleo from the choir');
    await page.keyboard.press('Enter');
    const made = dialog.getByTestId('new-link');
    await expect(made).toContainText('Link for Cleo from the choir');
    const fits = await page.evaluate(() => {
      const dialogBox = document.querySelector('dialog[open]')!;
      const wide = [...dialogBox.querySelectorAll('*')].filter((el) => el.getBoundingClientRect().right > window.innerWidth + 0.5);
      return { scroll: document.documentElement.scrollWidth, width: window.innerWidth, wide: wide.map((el) => el.className) };
    });
    expect(fits.scroll).toBeLessThanOrEqual(fits.width);
    expect(fits.wide).toEqual([]);
    // Dark: the dialog is dark.
    const background = await dialog.evaluate((el) => (getComputedStyle(el).backgroundColor.match(/\d+/g) ?? []).slice(0, 3).reduce((sum, v) => sum + Number(v), 0));
    expect(background).toBeLessThan(200);

    // Withdrawing with the keyboard: the question takes the focus, at the button that keeps it, and the one before it withdraws.
    const row = dialog.locator('.inv', { hasText: 'Cleo from the choir' });
    await row.getByRole('button', { name: 'Withdraw the invitation for Cleo from the choir' }).focus();
    await page.keyboard.press('Enter');
    await expect(row.getByRole('button', { name: 'Keep it' })).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(row.getByRole('button', { name: 'Withdraw', exact: true })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(dialog.getByRole('list', { name: 'Waiting invitations' })).toHaveCount(0);
    await expect(dialog.locator('.inv-ended summary')).toHaveText('1 invitation was withdrawn or expired');
  } finally {
    await admin.stop();
  }
});
