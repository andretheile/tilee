// The bar's menu and the settings window. The menu holds the page's entries, Help and First steps, and
// the person's: "Settings", the way back when acting for a page account, "Sign out". "Settings" opens one window with
// a list of every entry on the left, under the headings Board, AI, Data, Sharing and Account, and
// the chosen entry on the right, several things together in some of them. What the list holds for an ordinary person, an administrator, a
// person acting for a page account and a board without pages; the search; the keys of the menu and
// of the window; the window's address and the browser's back; an entry that leads out of the
// window; the marks; a phone; German.

import type { Browser, BrowserContext, Page } from '@playwright/test';
import { de } from '../../shell/src/i18n/de.ts';
import { FakeRunner } from '../support/fake-runner.ts';
import { startServerHub } from '../support/hub.ts';
import { accountMenu, noticeOf, openHint, openNotices, openSetting, openSettings, settingsEntry, settingsList, settingsWindow } from '../support/menu.ts';
import { boardFiles, createAccount, expect, signIn, skipFirstVisit, test, uniqueHandle } from '../support/server.ts';

/** Every heading of the window's list with the names of its entries, in the list's order. */
async function structure(page: Page): Promise<Record<string, string[]>> {
  await openSettings(page);
  return settingsList(page).evaluate((nav) => {
    const held: Record<string, string[]> = {};
    for (const section of nav.querySelectorAll('section')) {
      const heading = section.querySelector('h3')?.textContent ?? '';
      held[heading] = [...section.querySelectorAll('.settings-entry-name')].map((name) => name.textContent ?? '');
    }
    return held;
  });
}

/** The names of the open menu's entries. */
async function menuNames(page: Page): Promise<string[]> {
  const menu = await accountMenu(page);
  return menu.getByRole('menuitem').allTextContents();
}

/** The entries the list shows, by name. */
function shown(page: Page): Promise<string[]> {
  return settingsList(page).locator('.settings-entry-name').allTextContents();
}

interface OwnHub {
  url: string;
  page: Page;
  runner: FakeRunner;
  stop: () => Promise<void>;
}

/** A hub of its own with one signed-in account `handle` whose workspace is connected. */
async function ownHub(browser: Browser, env: Record<string, string>, handle: string, name: string, options: Parameters<Browser['newContext']>[0] = {}): Promise<OwnHub> {
  const { hub, stop } = await startServerHub(env);
  const contexts: BrowserContext[] = [];
  await createAccount(hub, handle, name);
  skipFirstVisit(hub, handle);
  const runner = new FakeRunner(hub.url, hub.admin('workspace-token', handle));
  await runner.commit('Initial board', boardFiles(1));
  await runner.connect();
  const context = await browser.newContext({ baseURL: hub.url, ...options });
  contexts.push(context);
  await signIn(context, hub, handle);
  const page = await context.newPage();
  return {
    url: hub.url,
    page,
    runner,
    stop: async () => {
      await runner.disconnect();
      for (const c of contexts) await c.close();
      await stop();
    },
  };
}

const PERSON = {
  Board: ['Look', 'Board history'],
  AI: ['Your AI', 'Routines', 'Rules and instructions', 'Notifications'],
  Data: ['Keys and passwords', 'Database'],
  Sharing: ['Your page', 'Your lists'],
  Account: ['Your account', 'Signing in'],
  // What few boards need, folded.
  Advanced: ['Projects', 'Publishing', 'Connectors', 'Page accounts'],
};

test('an ordinary person: a short menu, and a window with every entry under its heading, the first one open', async ({ world }) => {
  const { page } = await world.user('menu-plain', { name: 'Ada Example' });
  await page.goto('/');
  await page.getByRole('button', { name: 'Account: Ada Example' }).click();
  expect(await menuNames(page)).toEqual(['Arrange', 'Help', 'First steps', 'Settings', 'Sign out']);
  expect(await structure(page)).toEqual(PERSON);
  const dialog = settingsWindow(page);
  await expect(page).toHaveURL(/\/settings$/);
  // A screen reader hears the list as "Settings, navigation" and which entry is the current one.
  await expect(page.getByRole('navigation', { name: 'Settings' })).toBeVisible();
  await expect(settingsList(page).getByRole('link', { name: 'Look' })).toHaveAttribute('aria-current', 'page');
  await expect(settingsList(page).locator('[aria-current]')).toHaveCount(1);
  // The right side: the entry's title.
  await expect(dialog).toHaveAccessibleName('Look');
  await expect(dialog.getByRole('heading', { level: 2, name: 'Look' })).toBeVisible();
  // The storage lines show under Data only near the limit.
  await expect(settingsList(page).getByTestId('storage')).toHaveCount(0);
  // Choosing another entry shows it on the right.
  await settingsList(page).getByRole('link', { name: 'Keys and passwords' }).click();
  await expect(dialog).toHaveAccessibleName('Keys and passwords');
  // What it is for is behind the "?" of its title; Escape closes what that opened, and not the window.
  await expect(await openHint(dialog, 'Keys and passwords')).not.toBeEmpty();
  await page.keyboard.press('Escape');
  await expect(page.locator('.hint')).toHaveCount(0);
  await expect(dialog).toBeVisible();
  await expect(settingsList(page).getByRole('link', { name: 'Keys and passwords' })).toHaveAttribute('aria-current', 'page');
  await expect(settingsList(page).getByRole('link', { name: 'Look' })).not.toHaveAttribute('aria-current', 'page');
  // Page accounts: the server's command is an administrator's; a person reads who gives a workspace.
  await openSetting(page, 'Page accounts');
  await expect(await openHint(dialog, 'New page account')).toHaveText('Its board has no AI of its own yet. Ask your administrator to set it up.');
  await expect(await openHint(dialog, 'Handle')).toHaveText('Its page is at the handle, as yours is. At least 3 characters: lowercase letters, digits, "-" and "_".');
  await page.keyboard.press('Escape');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
});

test('the list and the entry scroll, never the window around them, so its head stays', async ({ world }) => {
  const { page } = await world.user('menu-still', { viewport: { width: 1280, height: 600 } });
  await page.goto('/');
  for (const name of ['Look', 'Database']) {
    const dialog = await openSetting(page, name);
    await expect(dialog).toHaveAccessibleName(name);
    expect(await settingsList(page).evaluate((nav) => nav.scrollHeight - nav.clientHeight), 'the list is longer than its room').toBeGreaterThan(100);
    // As the browser scrolls whatever it can, to show what has the focus.
    expect(await dialog.evaluate((el) => [el, el.querySelector('.settings-shell')!].map((box) => {
      box.scrollTop = 500;
      return box.scrollTop;
    })), name).toEqual([0, 0]);
  }
});

test('the menu\'s keys: the first entry has the focus, arrows go round, Home and End, Enter opens, Escape closes', async ({ world }) => {
  const { page } = await world.user('menu-keys', { name: 'Ada Example' });
  await page.goto('/');
  const account = page.getByRole('button', { name: 'Account: Ada Example' });
  await account.focus();
  await page.keyboard.press('Enter');
  const menu = page.getByRole('menu', { name: 'Account' });
  const item = (name: string) => menu.getByRole('menuitem', { name, exact: true });
  // Arrange waits for the workspace, disabled with its reason: the keys pass over it.
  await expect(item('Arrange')).toBeDisabled();
  await expect(item('Arrange')).toHaveAttribute('title', 'Your AI is offline. You can arrange the board when it’s back');
  await expect(item('Help')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(item('First steps')).toBeFocused();
  await page.keyboard.press('End');
  await expect(item('Sign out')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(item('Help')).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(item('Sign out')).toBeFocused();
  await page.keyboard.press('Home');
  await expect(item('Help')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(account).toBeFocused();
  // Enter on Settings opens the window with the keyboard on the list's first entry.
  await page.keyboard.press('Enter');
  await page.keyboard.press('End');
  await page.keyboard.press('ArrowUp');
  await expect(item('Settings')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(settingsWindow(page)).toBeVisible();
  await expect(settingsList(page).getByRole('link', { name: 'Look' })).toBeFocused();
});

test('the window\'s keys: the list is one stop of Tab with arrows, Home and End; "/" goes to the search; Escape clears the search, then closes', async ({ world }) => {
  const { page } = await world.user('win-keys', { name: 'Ada Example' });
  await page.goto('/');
  await openSettings(page);
  const list = settingsList(page);
  const search = settingsWindow(page).getByRole('searchbox', { name: 'Search the settings' });
  await expect(list.getByRole('link', { name: 'Look' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(list.getByRole('link', { name: 'Board history' })).toBeFocused();
  await page.keyboard.press('End');
  await expect(list.getByRole('link', { name: 'Signing in' })).toBeFocused();
  await page.keyboard.press('Home');
  await expect(list.getByRole('link', { name: 'Look' })).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(list.getByRole('link', { name: 'Look' })).toBeFocused();
  // Only one entry is a stop of Tab: from the list, Shift+Tab is the search and Tab leaves the list.
  await expect(list.locator('a[tabindex="0"]')).toHaveCount(1);
  await page.keyboard.press('Shift+Tab');
  await expect(search).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(list.getByRole('link', { name: 'Look' })).toBeFocused();
  // Enter opens the entry and hands the keyboard to it.
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(settingsWindow(page)).toHaveAccessibleName('Rules and instructions');
  await expect(settingsWindow(page).locator('.settings-content')).toBeFocused();
  await expect(page).toHaveURL(/\/settings\/rules-and-instructions$/);
  // "/" goes to the search; Escape clears it first, and closes the window after that.
  await page.keyboard.press('/');
  await expect(search).toBeFocused();
  await page.keyboard.type('secret');
  await expect(shown(page)).resolves.toEqual(['Keys and passwords']);
  await page.keyboard.press('Escape');
  await expect(search).toHaveValue('');
  await expect(settingsWindow(page)).toBeVisible();
  expect((await shown(page)).length).toBeGreaterThan(8);
  await page.keyboard.press('Escape');
  await expect(settingsWindow(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
});

test('the search: every word must be found in a name, a lead or a key word; Enter opens the first; nothing found says so in one line', async ({ world, server }) => {
  const { page } = await world.user('win-search', { name: 'Ada Example' });
  await page.goto('/');
  const dialog = await openSettings(page);
  const search = dialog.getByRole('searchbox', { name: 'Search the settings' });
  // One word, from the key words of two entries.
  await search.fill('repository');
  await expect.poll(() => shown(page)).toEqual(['Projects', 'Publishing']);
  // Two words: both must be found.
  await search.fill('repository push');
  await expect.poll(() => shown(page)).toEqual(['Publishing']);
  // A project's settings are on its card: the word in either language finds Projects.
  await search.fill('project Einstellungen');
  await expect.poll(() => shown(page)).toEqual(['Projects']);
  // A word from a name, in another case; of something that stands in an entry, which the list names beside it.
  await search.fill('ZONE');
  await expect.poll(() => shown(page)).toEqual(['Time zone']);
  await expect(settingsList(page).getByRole('link')).toHaveAccessibleName('Time zone Your account');
  // Enter opens the first found.
  await search.fill('telegram');
  await expect.poll(() => shown(page)).toEqual(['Notifications']);
  await search.press('Enter');
  await expect(dialog).toHaveAccessibleName('Notifications');
  await expect(page).toHaveURL(/\/settings\/messages$/);
  // Nothing found.
  await search.fill('zebra');
  await expect(dialog.locator('.settings-none').getByRole('status')).toHaveText('No setting matches “zebra”.');
  await expect(settingsList(page).getByRole('link')).toHaveCount(0);
  await search.fill('');
  await expect(settingsList(page).getByRole('link', { name: 'Look' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  // German: the German names and key words, with or without the marks on the letters.
  expect((await page.request.put('/api/me', { headers: { origin: server.url, 'content-type': 'application/json' }, data: { language: 'de' } })).status()).toBe(200);
  await page.reload();
  const fenster = await openSettings(page);
  const suche = fenster.getByRole('searchbox', { name: de['Search the settings'] });
  await suche.fill('schlussel');
  await expect.poll(() => shown(page)).toEqual([de['Keys and passwords'], de.Publishing]);
  await suche.fill('Zeitzone');
  await expect.poll(() => shown(page)).toEqual([de['Time zone']]);
  await suche.fill('projekte einstellungen');
  await expect.poll(() => shown(page)).toEqual([de.Projects]);
  await suche.fill('zebra');
  await expect(fenster.locator('.settings-none').getByRole('status')).toHaveText(de['No setting matches “{text}”.'].replace('{text}', 'zebra'));
});

/**
 * Words people type for a setting, and the entry each must find (among others, when others have it
 * too). Whoever finds one that leads nowhere adds it here and to the entry's words (settings/entries.ts).
 */
const EVERYDAY: Record<'en' | 'de', Record<string, string[]>> = {
  en: {
    Look: ['dark mode', 'night', 'theme', 'design', 'wallpaper', 'background picture', 'photo', 'font size', 'bigger text', 'colour', 'color', 'slow', 'wall mode', 'tablet', 'kiosk'],
    'Arrange each morning': ['morning', 'summary', 'sort'],
    'Board history': ['history', 'undo', 'restore', 'backup', 'deleted tile', 'old version', 'go back'],
    'Your AI': ['AI', 'ChatGPT', 'Claude', 'Gemini', 'Copilot', 'Grok', 'subscription', 'agent sign-in', 'connect', 'usage'],
    Models: ['cost', 'price', 'model', 'faster'],
    Internet: ['internet', 'web'],
    Routines: ['reminder', 'schedule', 'every day', 'alarm'],
    'What must fit': ['rule', 'warn', 'conflict'],
    Notifications: ['notification', 'alert', 'reminder', 'push', 'Telegram', 'messages', 'email'],
    'Keys and passwords': ['key', 'password', 'API key', 'token', 'secret'],
    Database: ['storage'],
    Connectors: ['smart home', 'Raspberry'],
    'Your page': ['public', 'website', 'share'],
    'Your lists': ['share', 'family', 'friends', 'groups'],
    'Your name in tiles': ['privacy'],
    Language: ['language', 'German', 'Deutsch', 'translate'],
    'Time zone': ['clock', 'time'],
    Name: ['name', 'rename'],
    'Download your tiles': ['export', 'download', 'backup'],
    'Delete your account': ['delete my account', 'close account', 'privacy'],
    Password: ['password', 'change password'],
    'Signing in': ['sign in', 'security'],
    'Sign out': ['log out', 'logout', 'sign out', 'log off'],
  },
  de: {
    Look: ['Dunkelmodus', 'dunkel', 'Design', 'Aussehen', 'Hintergrundbild', 'Foto', 'Schriftgröße', 'grosser', 'Farbe', 'Wandmodus', 'Tablet'],
    'Board history': ['Verlauf', 'rückgängig', 'wiederherstellen', 'Sicherung', 'gelöschte Kachel', 'Version'],
    'Your AI': ['KI', 'ChatGPT', 'Abo', 'Anmeldung', 'verbinden'],
    Models: ['Kosten', 'Preis', 'Modell', 'schneller'],
    Internet: ['Internet'],
    Routines: ['Erinnerung', 'Zeitplan', 'täglich', 'Wecker'],
    'What must fit': ['Regel', 'warnen', 'Konflikt'],
    Notifications: ['Mitteilung', 'Benachrichtigung', 'Erinnerung', 'Nachrichten', 'Hinweis', 'E-Mail', 'Email'],
    'Keys and passwords': ['Passwort', 'Kennwort', 'Schlüssel', 'Secret', 'API'],
    Connectors: ['Connector', 'Smart Home'],
    'Your page': ['teilen', 'öffentlich', 'Website'],
    'Your lists': ['teilen', 'Familie', 'Freunde'],
    Language: ['Sprache', 'Englisch', 'English', 'language'],
    'Time zone': ['Uhrzeit'],
    Name: ['Name', 'umbenennen'],
    'Download your tiles': ['Export', 'Backup', 'herunterladen'],
    'Delete your account': ['Konto löschen', 'kündigen', 'Datenschutz'],
    Password: ['Passwort', 'Passwort ändern'],
    'Signing in': ['anmelden', 'Sicherheit'],
    'Sign out': ['abmelden', 'ausloggen', 'Logout'],
  },
};

test('the search finds the words people use, in both languages; a sentence finds what fits it best, and "log out" leads to Sign out', async ({ world, server }) => {
  const { page } = await world.user('win-words', { name: 'Ada Example' });
  await page.goto('/');
  for (const lang of ['en', 'de'] as const) {
    if (lang === 'de') {
      expect((await page.request.put('/api/me', { headers: { origin: server.url, 'content-type': 'application/json' }, data: { language: 'de' } })).status()).toBe(200);
      await page.reload();
    }
    const name = (entry: string) => (lang === 'de' ? (de as Record<string, string>)[entry]! : entry);
    const search = (await openSettings(page)).getByRole('searchbox');
    const missed: string[] = [];
    for (const [entry, words] of Object.entries(EVERYDAY[lang]))
      for (const word of words) {
        await search.fill(word);
        if (!(await shown(page)).includes(name(entry))) missed.push(`${lang}: "${word}" finds [${(await shown(page)).join(', ')}], not ${name(entry)}`);
      }
    expect(missed).toEqual([]);
  }
  // No entry has every word of a sentence: the one with the most of them is shown.
  await page.request.put('/api/me', { headers: { origin: server.url, 'content-type': 'application/json' }, data: { language: 'en' } });
  await page.reload();
  const dialog = await openSettings(page);
  const search = dialog.getByRole('searchbox');
  await search.fill('how do I change the background picture');
  await expect.poll(() => shown(page)).toEqual(['Look']);
  // The account signs out from its own button: Enter in the search only leads to it.
  await search.fill('log out');
  await expect.poll(() => shown(page)).toEqual(['Sign out']);
  await search.press('Enter');
  await expect(dialog).toHaveAccessibleName('Your account');
  await expect(dialog.locator('[data-part="sign-out"]')).toBeFocused();
  await expect(page).toHaveURL(/\/settings\/sign-out$/);
  await dialog.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
  await expect(page).toHaveURL(/\/$/);
});

test('the address: each entry has its own, choosing one replaces it, back closes the window; an address opens the window at its entry', async ({ world }) => {
  const { page } = await world.user('win-address', { name: 'Ada Example' });
  await page.goto('/');
  await openSettings(page);
  await expect(page).toHaveURL(/\/settings$/);
  await settingsList(page).getByRole('link', { name: 'Database' }).click();
  await expect(page).toHaveURL(/\/settings\/database$/);
  await (await settingsEntry(page, 'Publishing')).click();
  await expect(page).toHaveURL(/\/settings\/publishing$/);
  // Back once: the window is closed, and the board is where it was.
  await page.goBack();
  await expect(settingsWindow(page)).toHaveCount(0);
  await expect(page).toHaveURL(/\/$/);
  await page.goForward();
  await expect(settingsWindow(page)).toBeVisible();
  // An address of its own, typed or followed.
  await page.goto('/settings/routines');
  await expect(settingsWindow(page)).toHaveAccessibleName('Routines');
  await expect(settingsList(page).getByRole('link', { name: 'Routines' })).toHaveAttribute('aria-current', 'page');
  // Closed after an address: the board, without a step back out of it.
  await settingsWindow(page).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('.account-button')).toBeVisible();
});

test('an entry that leads out of the window carries the mark, closes the window and opens its page', async ({ world }) => {
  const { page, handle } = await world.user('win-leave', { name: 'Ada Example' });
  await page.goto('/');
  await openSettings(page);
  const lists = settingsList(page).getByRole('link', { name: /^Your lists/ });
  await expect(lists).toHaveAccessibleName('Your lists Leaves the settings');
  await expect(lists.locator('.settings-entry-leaves')).toBeVisible();
  await expect(settingsList(page).getByRole('link', { name: /^Look/ }).locator('.settings-entry-leaves')).toHaveCount(0);
  await lists.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Your lists' })).toBeVisible();
  await expect(page).toHaveURL(/\/lists$/);
  await expect(settingsWindow(page)).toHaveCount(0);
  // The page's own settings lead to the page, from a button that says so.
  await page.goto('/');
  const dialog = await openSetting(page, 'Your page');
  await expect(dialog).toHaveAccessibleName('Your page');
  await dialog.getByRole('switch', { name: 'Show my page' }).click({ force: true });
  await dialog.getByRole('button', { name: 'Open your page' }).click();
  await expect(page).toHaveURL(new RegExp(`/${handle}$`));
  await expect(settingsWindow(page)).toHaveCount(0);
});

test('over the allowance, the notices say so and lead to Database; the menu and the list carry no mark', async ({ world }) => {
  const { page, runner } = await world.user('menu-over', { name: 'Ada Example' });
  await runner.connect();
  await page.goto('/');
  await expect(page.getByTestId('notices-button')).not.toHaveAttribute('data-dot', 'problem');

  await runner.reportUsage({ files: Math.round(7.6 * 1024 ** 3), database: Math.round(0.7 * 1024 ** 3), limit: 8 * 1024 ** 3, over: true });
  await expect(page.getByTestId('notices-button')).toHaveAttribute('data-dot', 'problem', { timeout: 10_000 });
  const menu = await accountMenu(page);
  await expect(menu.getByRole('menuitem', { name: /^Settings/ })).toHaveAccessibleName('Settings');
  await page.keyboard.press('Escape');
  const over = noticeOf(await openNotices(page), 'storage-over');
  await expect(over.locator('.notice-title')).toHaveText('Your space is full');
  await over.getByRole('button', { name: 'Open Database' }).click();
  await expect(settingsWindow(page)).toHaveAccessibleName('Database');
  await expect(settingsWindow(page).getByTestId('allowance')).toBeFocused();
  await expect(settingsList(page).getByRole('link', { name: /^Database/ })).toHaveAccessibleName('Database');
  await expect(settingsList(page).getByTestId('workspace-usage')).toHaveAttribute('data-over', '');
});

test('an administrator with passkeys and a workspace of their own on offer: every entry, each opening with its name as the title', async ({ browser }) => {
  const own = await ownHub(browser, { ADMINS: 'chief', PASSKEYS: 'on', WORKSPACE_MODE: 'hybrid' }, 'chief', 'Chief Admin');
  try {
    const { page } = own;
    await page.goto('/');
    await page.getByRole('button', { name: 'Account: Chief Admin' }).waitFor();
    expect(await structure(page)).toEqual({
      ...PERSON,
      // The administrator's entries, under a heading of their own at the end.
      Admin: ['Server AI', 'Accounts', 'New accounts'],
    });
    const dialog = settingsWindow(page);
    for (const name of (await shown(page)).filter((name) => name !== 'Your lists')) {
      await openSetting(page, new RegExp(`^${name}`));
      await expect(dialog, name).toHaveAccessibleName(name);
      await expect(dialog.getByRole('heading', { level: 2, name }), name).toBeVisible();
      await expect(settingsList(page).locator('[aria-current="page"] .settings-entry-name'), name).toHaveText(name);
    }
    // What stands in an entry with others, each under its own name.
    const parts = () => dialog.locator('.settings-part-name').allTextContents();
    await openSetting(page, 'Your AI');
    await expect.poll(parts).toEqual(['Models', 'Internet', 'Where your AI runs']);
    await openSetting(page, 'Your account');
    await expect.poll(parts).toEqual(['Name', 'Language', 'Time zone', 'Download your tiles', 'Sign out', 'Delete your account']);
    await openSetting(page, 'Signing in');
    await expect.poll(parts).toEqual(['Password', 'Passkeys']);
    // Page accounts: the administrator reads the server's command.
    await openSetting(page, 'Page accounts');
    await expect(await openHint(dialog, 'New page account')).toContainText('Its board has no AI of its own yet. Ask your administrator to set it up.');
  } finally {
    await own.stop();
  }
});

test('acting for a page account: "Back to your own board" before "Sign out" and no first steps; its page, the download only, no passkeys', async ({ browser }) => {
  const own = await ownHub(browser, { PASSKEYS: 'on' }, 'pia', 'Pia Example');
  try {
    const { page, url } = own;
    const handle = uniqueHandle('club');
    const headers = { origin: url, 'content-type': 'application/json' };
    expect((await page.request.post('/api/page-accounts', { headers, data: { handle, name: 'Chess Club' } })).status()).toBe(201);
    expect((await page.request.post('/api/session/act-as', { headers, data: { handle } })).status()).toBe(200);
    await page.goto('/');
    await page.getByRole('button', { name: /Account: Chess Club, a page account/ }).click();
    expect(await menuNames(page)).toEqual(['Arrange', 'Help', 'Settings', 'Back to your own board', 'Sign out']);
    expect(await structure(page)).toEqual({
      ...PERSON,
      Sharing: ['Its page', 'Your lists'],
      // Nobody signs in to it.
      Account: ['Your account'],
      // A connector is a person's own: none while acting for a page account.
      Advanced: ['Projects', 'Publishing', 'Page accounts'],
    });
    await settingsList(page).getByRole('link', { name: 'Your account' }).click();
    await expect(settingsWindow(page).locator('.settings-part-name')).toHaveText(['Name', 'Language', 'Time zone', 'Download your tiles', 'Sign out']);
    await expect(page).toHaveURL(/\/settings\/account$/);
  } finally {
    await own.stop();
  }
});

test('a board without pages: Sharing has no page', async ({ browser }) => {
  const own = await ownHub(browser, { PAGES: 'off' }, 'nils', 'Nils Example');
  try {
    await own.page.goto('/');
    await own.page.getByRole('button', { name: 'Account: Nils Example' }).waitFor();
    const held = await structure(own.page);
    expect(held.Sharing).toEqual(['Your lists']);
    expect(Object.keys(held)).toEqual(Object.keys(PERSON));
  } finally {
    await own.stop();
  }
});

test('an account without a workspace has every entry of a person, and its agent entries say what is missing', async ({ browser }) => {
  const { hub, stop } = await startServerHub({});
  const context = await browser.newContext({ baseURL: hub.url });
  try {
    await createAccount(hub, 'wanda', 'Wanda Example');
    skipFirstVisit(hub, 'wanda');
    await signIn(context, hub, 'wanda');
    const page = await context.newPage();
    await page.goto('/');
    await page.getByRole('button', { name: 'Account: Wanda Example' }).waitFor();
    expect(await structure(page)).toEqual(PERSON);
    await settingsList(page).getByRole('link', { name: 'Your AI' }).click();
    await expect(settingsWindow(page)).toHaveAccessibleName('Your AI');
    await expect(settingsWindow(page).locator('.settings-content')).not.toBeEmpty();
  } finally {
    await context.close();
    await stop();
  }
});

test('on a phone (390×844): the menu fits; the window shows the list, then the entry with a way back; Escape goes back to the list, then closes', async ({ world }) => {
  const { page } = await world.user('menu-phone', { name: 'Ada Example', viewport: { width: 390, height: 844 }, touch: true });
  await page.goto('/');
  const menu = await accountMenu(page);
  const box = (await menu.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390);
  for (const row of await menu.getByRole('menuitem').all()) expect((await row.boundingBox())!.height, (await row.textContent()) ?? '').toBeGreaterThanOrEqual(44);
  await menu.getByRole('menuitem', { name: 'Settings' }).click();
  const dialog = settingsWindow(page);
  // The list, the whole screen; no entry is current yet.
  await expect(dialog).toHaveAttribute('data-view', 'list');
  await expect(dialog).toHaveAccessibleName('Settings');
  await expect(page).toHaveURL(/\/settings$/);
  await expect.poll(async () => (await dialog.boundingBox())!.width).toBe(390);
  for (const entry of await settingsList(page).getByRole('link').all()) expect((await entry.boundingBox())!.height, (await entry.textContent()) ?? '').toBeGreaterThanOrEqual(44);
  // An entry: its title and a way back; the list is hidden.
  await settingsList(page).getByRole('link', { name: 'Keys and passwords' }).click();
  await expect(dialog).toHaveAttribute('data-view', 'entry');
  await expect(dialog).toHaveAccessibleName('Keys and passwords');
  await expect(settingsList(page)).toBeHidden();
  await dialog.getByRole('button', { name: 'Back to the settings' }).click();
  await expect(dialog).toHaveAttribute('data-view', 'list');
  await expect(settingsList(page).getByRole('link', { name: 'Keys and passwords' })).toBeFocused();
  // Escape: from an entry back to the list, and from the list out.
  await settingsList(page).getByRole('link', { name: 'Database' }).click();
  await expect(dialog).toHaveAccessibleName('Database');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveAttribute('data-view', 'list');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('in German: the menu, the headings and the entries in the account\'s language', async ({ world, server }) => {
  const { page } = await world.user('menu-de', { name: 'Greta Beispiel' });
  expect((await page.request.put('/api/me', { headers: { origin: server.url, 'content-type': 'application/json' }, data: { language: 'de' } })).status()).toBe(200);
  await page.goto('/');
  await page.getByRole('button', { name: de['Account: {name}'].replace('{name}', 'Greta Beispiel') }).click();
  expect(await menuNames(page)).toEqual([de.Arrange, de.Help, de['First steps'], de.Settings, de['Sign out']]);
  const held = await structure(page);
  expect(Object.keys(held)).toEqual(['Board', 'KI', 'Daten', 'Teilen', 'Konto', 'Erweitert']);
  expect(held.KI).toEqual(['Deine KI', 'Routinen', 'Regeln und Anweisungen', 'Mitteilungen']);
  expect(held.Konto).toEqual(['Dein Konto', 'Anmelden']);
  await expect(page.getByRole('navigation', { name: de.Settings })).toBeVisible();
  // What stands on the page of the lists; a search finds it, and leads there.
  await settingsWindow(page).getByRole('searchbox').fill('Dein Name in');
  await settingsList(page).getByRole('link', { name: 'Dein Name in Kacheln' }).click();
  await expect(page).toHaveURL(/\/lists#your-name-in-tiles$/);
  await expect(page.getByRole('heading', { name: 'Dein Name in Kacheln' })).toBeInViewport();
});
