// The page in German and English, in the browser: the link at the
// foot of a page without a session and the choice in the settings change the page at once, without
// loading it again; the choice survives a reload and reaches a second browser of the same account;
// a new account gets the language of its invitation page; dates, numbers and plurals in both
// languages; the document's `lang`; and a walk through the main screens in German at phone and at
// desktop width, where no word of the page is cut off or sticks out of its button, tab or label.
//
// The German words come from the catalog itself (shell/src/i18n/de.ts), so that these tests go on
// passing when the owner corrects the German.

import type { Browser, BrowserContext, Page } from '@playwright/test';
import type { AgentState } from '../support/fake-runner.ts';
import { expect as localExpect, test as localTest } from '../support/hub.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { boardFiles, createAccount, expect, isSamePage, markPage, PASSWORD, signIn, test, uniqueHandle, type World } from '../support/server.ts';
import { boardHistory, chooseInMenu, moreWays, openSetting, openSettings, readHint, tileMenuEntry } from '../support/menu.ts';
import { G } from '../support/german.ts';

const agent: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

/** The account behind a page, as the hub has it. */
async function me(page: Page): Promise<{ user: { handle: string }; language: string | null }> {
  return page.evaluate(async () => (await fetch('/api/me', { headers: { Accept: 'application/json' } })).json());
}

/** A request of the page itself, with its session. */
async function api(page: Page, method: string, url: string, body?: unknown): Promise<{ status: number; body: any }> {
  return page.evaluate(
    async ({ method, url, body }) => {
      const res = await fetch(url, { method, headers: { Accept: 'application/json', 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: res.status, body: await res.json().catch(() => null) };
    },
    { method, url, body },
  );
}

/** A browser of its own for `handle`, signed in, in `locale`. */
async function signedIn(browser: Browser, server: ServerHub, handle: string, locale: string, options: Parameters<Browser['newContext']>[0] = {}): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ baseURL: server.url, locale, ...options });
  await signIn(context, server, handle);
  return { context, page: await context.newPage() };
}

test('the link at the foot of a page without a session changes the page at once, and this browser keeps the choice', async ({ world, browser, server }) => {
  const page = await world.anonymous();
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.getByTestId('language-link')).toHaveText('Deutsch');
  await expect(page.getByTestId('language-link')).toHaveAttribute('lang', 'de');
  await markPage(page);

  await page.getByRole('button', { name: 'Deutsch' }).click();
  await expect(page.getByRole('heading', { name: G('Sign in') })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page.getByText(G('Handle'), { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: G('Sign in') })).toBeVisible();
  await expect(page.getByTestId('language-link')).toHaveText('English');
  await expect(page).toHaveTitle(G('Sign in'));
  expect(await isSamePage(page), 'the page was not loaded again').toBe(true);

  // A wrong password, in German: the page's own sentence for the hub's code.
  await page.locator('input[name="handle"]').fill('nobody');
  await page.locator('input[name="password"]').fill('not the password');
  await page.getByRole('button', { name: G('Sign in') }).click();
  await expect(page.getByRole('alert')).toHaveText(G("That handle and password don't match."));

  // The browser keeps it: after a reload, and on its invitation and new-password pages.
  await page.reload();
  await expect(page.getByRole('heading', { name: G('Sign in') })).toBeVisible();
  await page.goto('/invite/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
  await expect(page.getByRole('heading', { name: G("This invitation doesn't work") })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');

  // And back.
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.getByRole('heading', { name: "This invitation doesn't work" })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');

  // A German browser gets German without choosing; an English one with a German choice before, German.
  const german = await browser.newContext({ baseURL: server.url, locale: 'de-DE' });
  try {
    const first = await german.newPage();
    await first.goto('/');
    await expect(first.getByRole('heading', { name: G('Sign in') })).toBeVisible();
    await expect(first.locator('html')).toHaveAttribute('lang', 'de');
    await expect(first.getByTestId('language-link')).toHaveText('English');
  } finally {
    await german.close();
  }
});

test('the choice in the settings changes the page at once, is saved to the account, survives a reload and reaches a second browser', async ({ world, browser, server }) => {
  const { handle, runner, page } = await world.user('sprache', { name: 'Greta Beispiel' });
  await runner.connect();
  await page.goto('/');
  const account = page.getByRole('button', { name: 'Account: Greta Beispiel' });
  await expect(account).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  // The first page that learns the account's language saves the browser's.
  await expect.poll(async () => (await me(page)).language).toBe('en');

  await account.click();
  await openSetting(page, 'Language');
  const dialog = page.getByRole('dialog', { name: 'Language' });
  const choice = dialog.getByRole('radiogroup', { name: 'Language' });
  await expect(choice.getByRole('radio', { name: 'English' })).toBeChecked();
  await markPage(page);
  await choice.getByText('Deutsch').click();

  // At once, in the open dialog and behind it, without loading the page again.
  const german = page.getByRole('dialog', { name: G('Language') });
  await expect(german).toBeVisible();
  await expect(german.getByRole('radiogroup', { name: G('Language') }).getByRole('radio', { name: 'Deutsch' })).toBeChecked();
  await expect(german.locator('nav.settings-nav').getByRole('link', { name: G('Models and internet') })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  expect(await isSamePage(page), 'the page was not loaded again').toBe(true);
  await expect.poll(async () => (await me(page)).language).toBe('de');
  await german.getByRole('button', { name: G('Close') }).click();
  await expect(page.getByRole('button', { name: G('Account: {name}', { name: 'Greta Beispiel' }) })).toBeVisible();
  await expect(page.getByRole('button', { name: G('Chat') })).toBeVisible();

  // After a reload: the account's language, in an English browser.
  await page.reload();
  await expect(page.getByRole('button', { name: G('Account: {name}', { name: 'Greta Beispiel' }) })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');

  // A second browser of the same account, an English one that never chose: German too.
  const second = await signedIn(browser, server, handle, 'en-US');
  try {
    await second.page.goto('/');
    await expect(second.page.getByRole('button', { name: G('Account: {name}', { name: 'Greta Beispiel' }) })).toBeVisible();
    await expect(second.page.locator('html')).toHaveAttribute('lang', 'de');
    // Switched back there, it is English for the account, also in the first browser after a reload.
    await openSetting(second.page, G('Language'));
    await second.page.getByRole('radiogroup', { name: G('Language') }).getByText('English').click();
    await expect(second.page.getByRole('dialog', { name: 'Language' })).toBeVisible();
    await expect.poll(async () => (await me(second.page)).language).toBe('en');
  } finally {
    await second.context.close();
  }
  await page.reload();
  await expect(page.getByRole('button', { name: 'Account: Greta Beispiel' })).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
});

test("a language set while a new account's first page saves the browser's stays, and the page shows it", async ({ world, server }) => {
  const { runner, page } = await world.user('reihe', { name: 'Rita Reihe' });
  await runner.connect();
  // The order a busy machine can give: the page reads the account (no language yet), German is set,
  // and only then does the page's own save of the browser's English reach the hub.
  const read = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/me' && res.request().method() === 'GET');
  let release!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = false;
  await page.route('**/api/me', async (route) => {
    const body = route.request().postDataJSON() as { language?: string } | null;
    if (route.request().method() === 'PUT' && body?.language !== undefined && !held) {
      held = true;
      await released;
    }
    await route.continue();
  });
  const saved = page.waitForResponse((res) => new URL(res.url()).pathname === '/api/me' && res.request().method() === 'PUT' && res.request().postDataJSON()?.language !== undefined);
  await page.goto('/');
  expect(((await (await read).json()) as { language: string | null }).language).toBeNull();
  await expect.poll(() => held).toBe(true);
  const set = await page.request.fetch('/api/me', { method: 'PUT', headers: { origin: new URL(server.url).origin }, data: { language: 'de' } });
  expect(set.status()).toBe(200);
  release();
  await saved;
  // Whatever the page saved, the account and the page are German, without loading it again.
  expect((await me(page)).language).toBe('de');
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
  await expect(page.getByRole('button', { name: G('Account: {name}', { name: 'Rita Reihe' }) })).toBeVisible();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('lang', 'de');
});

test("a tile is in the page's language: its strings, its board.lang and board.locale and its title, and a switch loads it again", async ({ world }) => {
  // A tile that holds both languages: a strings block, and its title in each in widget.json.
  const page = `<!doctype html><html><head></head><body><p id="hi">{{t.hi}}</p><p id="said"></p>
<script>document.getElementById('said').textContent = [board.lang, board.locale, document.documentElement.lang, /*STRINGS*/{}.hi].join(' ');</script>
<script type="application/json" data-board-strings>{"en":{"hi":"Hello"},"de":{"hi":"Hallo"}}</script></body></html>`;
  const files = () => {
    const all = boardFiles(1);
    const board = JSON.parse(all['board.json']!) as { pinned: object[] };
    board.pinned.push({ widget: 'greeting', x: 0, y: 4, w: 4, h: 2 });
    return {
      ...all,
      'board.json': JSON.stringify(board),
      'widgets/greeting/index.html': page,
      'widgets/greeting/widget.json': JSON.stringify({ version: 1, title: 'Greeting', size: { w: 4, h: 2 }, de: { title: 'Gruß' } }),
    };
  };
  const { runner, page: tab } = await world.user('kachel', { name: 'Kim Kachel', files });
  await runner.connect();
  await tab.goto('/');
  const tile = tab.locator('[data-widget="greeting"]');
  const frame = tab.frameLocator('[data-widget="greeting"] iframe');
  await expect(frame.locator('#hi')).toHaveText('Hello');
  await expect(frame.locator('#said')).toHaveText('en en-US en Hello');
  await expect(tile.locator('.tile-title')).toHaveText('Greeting');

  await markPage(tab);
  await tab.getByRole('button', { name: 'Account: Kim Kachel' }).click();
  await openSetting(tab, 'Language');
  await tab.getByRole('dialog', { name: 'Language' }).getByRole('radiogroup', { name: 'Language' }).getByText('Deutsch').click();
  await tab.getByRole('dialog', { name: G('Language') }).getByRole('button', { name: G('Close') }).click();
  // The frame loaded again, in German; the page did not. An English browser has no German locale: the language alone.
  await expect(frame.locator('#hi')).toHaveText('Hallo');
  await expect(frame.locator('#said')).toHaveText('de de de Hallo');
  await expect(tile.locator('.tile-title')).toHaveText('Gruß');
  expect(await tab.locator('[data-widget="greeting"] iframe').getAttribute('src')).toMatch(/[?&]locale=de#view=cover$/);
  expect(await isSamePage(tab), 'the page was not loaded again').toBe(true);
});

test('a new account gets the language of its invitation page', async ({ browser, server }) => {
  const accept = async (locale: string, chooseGerman: boolean): Promise<string | null> => {
    const code = server.admin('invite').split('/').at(-1)!;
    const handle = uniqueHandle('neu');
    const context = await browser.newContext({ baseURL: server.url, locale });
    try {
      const page = await context.newPage();
      await page.goto(`/invite/${code}`);
      if (chooseGerman) {
        await expect(page.getByRole('heading', { name: "You're invited" })).toBeVisible();
        await page.getByRole('button', { name: 'Deutsch' }).click();
      }
      await expect(page.getByRole('heading', { name: G("You're invited") })).toBeVisible();
      await expect(page.locator('html')).toHaveAttribute('lang', 'de');
      await page.locator('input[name="name"]').fill('Neue Person');
      await page.locator('input[name="handle"]').fill(handle);
      await page.locator('input[name="password"]').fill(PASSWORD);
      await page.getByRole('button', { name: G('Create my board') }).click();
      await expect(page).toHaveURL(/\/welcome$/);
      await expect(page.locator('html')).toHaveAttribute('lang', 'de');
      return (await me(page)).language;
    } finally {
      await context.close();
    }
  };
  // A German browser, and an English one whose person chose German with the link.
  expect(await accept('de-DE', false)).toBe('de');
  expect(await accept('en-US', true)).toBe('de');

  // An English browser that did not choose: English.
  const code = server.admin('invite').split('/').at(-1)!;
  const context = await browser.newContext({ baseURL: server.url, locale: 'en-GB' });
  try {
    const page = await context.newPage();
    await page.goto(`/invite/${code}`);
    await page.locator('input[name="name"]').fill('New Person');
    await page.locator('input[name="handle"]').fill(uniqueHandle('new'));
    await page.locator('input[name="password"]').fill(PASSWORD);
    await page.getByRole('button', { name: 'Create my board' }).click();
    await expect(page).toHaveURL(/\/welcome$/);
    expect((await me(page)).language).toBe('en');
  } finally {
    await context.close();
  }
});

test('dates, numbers and plurals are in the language of the page', async ({ world }) => {
  const friend = await world.user('freund', { name: 'Friend One' });
  const other = await world.user('freundin', { name: 'Friend Two' });
  const { page } = await world.user('daten', { name: 'Dora Daten' });
  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Account: Dora Daten' })).toBeVisible();
  const one = (await api(page, 'POST', '/api/lists', { name: 'Family' })).body.id as string;
  const two = (await api(page, 'POST', '/api/lists', { name: 'Club' })).body.id as string;
  expect((await api(page, 'PUT', `/api/lists/${one}/members/${friend.handle}`)).status).toBe(200);
  for (const handle of [friend.handle, other.handle]) expect((await api(page, 'PUT', `/api/lists/${two}/members/${handle}`)).status).toBe(200);

  // The tiles' data near its limit, so that the settings say how much it takes: the hub's answer, changed on its way.
  await page.route('**/api/me/storage', async (route) => {
    const answer = (await (await route.fetch()).json()) as object;
    await route.fulfill({ json: { ...answer, used: Math.round(8.5 * 1024 * 1024), limit: 10 * 1024 * 1024 } });
  });
  const look = async (language: 'en' | 'de') => {
    await page.goto('/');
    // The account's language arrives with the page's first requests, and German then loads its catalog.
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    const date = (await page.locator('.board-date').textContent()) ?? '';
    await openSettings(page);
    await expect(page.getByTestId('storage')).toBeVisible();
    const storage = (await page.getByTestId('storage').textContent()) ?? '';
    await page.keyboard.press('Escape');
    await page.goto('/lists');
    await expect(page.locator('html')).toHaveAttribute('lang', language);
    const family = page.locator('.list-card').filter({ hasText: 'Family' });
    const club = page.locator('.list-card').filter({ hasText: 'Club' });
    await expect(family).toBeVisible();
    return { date, storage, family: (await family.textContent()) ?? '', club: (await club.textContent()) ?? '' };
  };

  const english = await look('en');
  expect(english.date).toMatch(/^(Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), (January|February|March|April|May|June|July|August|September|October|November|December) \d{1,2}$/);
  expect(english.storage).toMatch(/^Tile data: \d+\.\d MB of \d+ MB$/);
  expect(english.family).toContain('1 person');
  expect(english.club).toContain('2 people');

  expect((await api(page, 'PUT', '/api/me', { language: 'de' })).status).toBe(200);
  const german = await look('de');
  expect(german.date).toMatch(/^(Montag|Dienstag|Mittwoch|Donnerstag|Freitag|Samstag|Sonntag), \d{1,2}\. (Januar|Februar|März|April|Mai|Juni|Juli|August|September|Oktober|November|Dezember)$/);
  // "8,5 MB" of "10 MB": a decimal comma, in the catalog's sentence.
  const sizes = /(\d+,\d MB)\D+(\d+ MB)$/.exec(german.storage);
  expect(sizes, german.storage).not.toBeNull();
  expect(german.storage).toBe(G('Tile data: {used} of {limit}', { used: sizes![1]!, limit: sizes![2]! }));
  expect(german.family).toContain(G('{n} person|{n} people', { n: 1 }));
  expect(german.club).toContain(G('{n} person|{n} people', { n: 2 }));
  // A relative time: the list page of an English browser in German says when, in German.
  await page.goto('/');
  await expect(await boardHistory(page, G('Board history'))).toContainText(new RegExp(`${G('just now')}|vor \\d+ (Sekunden|Minuten?)`));
});

// --- the walk: the main screens in German, at two widths -----------------------------------------

/**
 * Words of the page that do not fit: a button, tab, menu item, label or heading whose text is cut
 * off by its own box or sticks out of it, and a page that scrolls sideways.
 */
async function cutOff(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const found: string[] = [];
    const describe = (el: Element) => `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).join('.')}` : ''} “${(el.textContent ?? '').trim().slice(0, 60)}”`;
    const selector = [
      'button', 'a.button', '[role="tab"]', '[role="menuitem"]', '[role="radio"]', '.segmented span', 'label', 'legend',
      'h1', 'h2', 'h3', 'th', 'summary', '.field-label', '.field-hint', '.chip', '.badge', '.settings-heading', '.dialog-lead',
    ].join(',');
    for (const el of document.querySelectorAll<HTMLElement>(selector)) {
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'contents') continue;
      // Not words of the page: what a person or an agent wrote (titles of widgets, names). Nor what is only read out.
      if (el.closest('.sr-only, .tile-title, .board-title, .menu-name, .chat-bubble, .widget-frame')) continue;
      if (!/[A-Za-zÄÖÜäöüß]/.test(el.textContent ?? '')) continue;
      const clips = style.overflowX !== 'visible' || style.textOverflow === 'ellipsis';
      if (clips && el.scrollWidth > el.clientWidth + 1) {
        found.push(`cut off: ${describe(el)} (${el.scrollWidth} > ${el.clientWidth})`);
        continue;
      }
      // A box that a parent cuts off: the parent hides what does not fit, and does not scroll to it.
      let parent = el.parentElement;
      while (parent && parent !== document.body) {
        const own = getComputedStyle(parent);
        if (own.overflowX === 'auto' || own.overflowX === 'scroll') break;
        if (own.overflowX === 'hidden' || own.overflowX === 'clip') {
          const outer = parent.getBoundingClientRect();
          if (box.right > outer.right + 2 || box.left < outer.left - 2) found.push(`cut off by ${parent.className || parent.tagName.toLowerCase()}: ${describe(el)}`);
          break;
        }
        parent = parent.parentElement;
      }
      // Text that leaves its box to the side.
      const range = document.createRange();
      range.selectNodeContents(el);
      // A count that sits at a button's corner (the bar's, where only icons show) is meant to overlap its edge.
      const corner = el.querySelector(':scope > .bar-count');
      if (corner && getComputedStyle(corner).position === 'absolute') range.setEndBefore(corner);
      // Words at the end that only a screen reader gets take no room.
      const spoken = el.querySelector(':scope > .sr-only:last-child');
      if (spoken) range.setEndBefore(spoken);
      const text = range.getBoundingClientRect();
      if (text.width > 0 && (text.right > box.right + 2 || text.left < box.left - 2)) found.push(`sticks out: ${describe(el)} (${Math.round(text.width)} in ${Math.round(box.width)})`);
    }
    const wide = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - window.innerWidth;
    if (wide > 1) found.push(`the page scrolls sideways by ${wide}px`);
    return found;
  });
}

async function expectFits(page: Page, screen: string): Promise<void> {
  await page.waitForTimeout(100);
  expect(await cutOff(page), `${screen}: words of the page that do not fit`).toEqual([]);
}

const WIDTHS = [
  { name: 'desktop', viewport: { width: 1280, height: 800 }, touch: false },
  { name: 'phone', viewport: { width: 390, height: 844 }, touch: true },
] as const;

async function walker(world: World, server: ServerHub, browser: Browser) {
  const handle = uniqueHandle('wanderung');
  await createAccount(server, handle, 'Wanda Wandersmann');
  const runner = world.runner(handle);
  await runner.commit('Initial board', boardFiles(1));
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  await runner.reportSecrets(true);
  // The working copy differs from the latest commit: the header shows that it is not published.
  await runner.edit(boardFiles(2));
  return { handle, runner, open: (width: (typeof WIDTHS)[number]) => signedIn(browser, server, handle, 'de-DE', { viewport: width.viewport, ...(width.touch ? { isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : {}) }) };
}

for (const width of WIDTHS) {
  test(`the main screens in German at ${width.name} width: no word of the page is cut off or sticks out`, async ({ world, server, browser }) => {
    test.setTimeout(120_000);
    const name = 'Wanda Wandersmann';
    const { handle, runner, open } = await walker(world, server, browser);
    const { context, page } = await open(width);
    try {
      const screens: string[] = [];
      const done = async (screen: string) => {
        await expectFits(page, screen);
        screens.push(screen);
      };

      // The board, with its header.
      await page.goto('/');
      await expect(page.getByRole('button', { name: G('Account: {name}', { name }) })).toBeVisible();
      await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
      await expect(page.locator('html')).toHaveAttribute('lang', 'de');
      await done('board');
      // The header between a phone and a wide screen, where its German buttons are tightest.
      if (width.name === 'desktop') {
        for (const between of [1024, 820, 600]) {
          await page.setViewportSize({ width: between, height: 800 });
          await expectFits(page, `board at ${between}`);
        }
        await page.setViewportSize(width.viewport);
      }

      // The published board, with its banner.
      await chooseInMenu(page, G('See it as others do'));
      await expect(page.getByRole('button', { name: G('Back to your draft') })).toBeVisible();
      await expectFits(page, 'published board');
      await page.getByRole('button', { name: G('Back to your draft') }).click();
      await expect(page.getByRole('button', { name: G('Back to your draft') })).toHaveCount(0);

      // The account menu.
      await page.getByRole('button', { name: G('Account: {name}', { name }) }).click();
      const menu = page.getByRole('menu', { name: G('Account') });
      await expect(menu).toBeVisible();
      await done('account-menu');

      // The settings, with its list and some entries.
      await openSetting(page, G('Look'));
      const settings = page.locator('dialog.settings-dialog');
      await expect(settings.getByRole('radiogroup', { name: G('Drawing') })).toBeVisible();
      await done('settings-look');
      for (const tab of ['Language', 'Sign out', 'Models and internet', 'Keys and passwords', 'Database', 'Page settings'] as const) {
        await openSetting(settings.page(), G(tab));
        await expect(settings).toHaveAccessibleName(G(tab));
        await done(`settings-${tab.toLowerCase().replace(/ /g, '-')}`);
      }
      await settings.getByRole('button', { name: G('Close') }).click();
      await expect(settings).toHaveCount(0);

      // The agents panel.
      await openSetting(page, G('Your AI'));
      const agents = page.getByRole('dialog', { name: G('Your AI') });
      await expect(agents).toBeVisible();
      await done('agents');
      await page.keyboard.press('Escape');
      await expect(agents).toHaveCount(0);

      // The routines.
      await openSetting(page, G('Routines'));
      const routines = page.getByRole('dialog', { name: G('Routines') });
      await expect(routines).toBeVisible();
      await done('routines');
      await routines.getByRole('button', { name: G('New routine') }).click();
      await expect(page.getByRole('dialog', { name: G('New routine') })).toBeVisible();
      await done('routine-form');
      // Escape; at a phone's width the first goes back to the settings' list.
      await page.keyboard.press('Escape');
      if (await page.locator('dialog[open]').count()) await page.keyboard.press('Escape');
      await expect(page.locator('dialog[open]')).toHaveCount(0);

      // The time zone and the page accounts.
      await openSetting(page, G('Time zone'));
      await expect(page.getByRole('dialog', { name: G('Time zone') })).toBeVisible();
      await done('time-zone');
      await page.keyboard.press('Escape');
      await openSetting(page, G('Page accounts'));
      await expect(page.getByRole('dialog', { name: G('Page accounts') })).toBeVisible();
      await done('page-accounts');
      // Escape; at a phone's width the first goes back to the settings' list.
      await page.keyboard.press('Escape');
      if (await page.locator('dialog[open]').count()) await page.keyboard.press('Escape');
      await expect(page.locator('dialog[open]')).toHaveCount(0);

      // The chat, both conversations.
      await page.getByRole('button', { name: G('Chat'), exact: true }).click();
      const chat = page.locator('#chat-panel');
      await expect(chat).toBeVisible();
      await done('chat');
      await chat.getByRole('button', { name: width.touch ? G('Back to the board') : G('Close the chat') }).click();
      await expect(chat).toHaveCount(0);

      // History.
      await boardHistory(page, G('Board history'));
      await done('history');
      // Escape; at a phone's width the first goes back to the settings' list.
      await page.keyboard.press('Escape');
      if (await page.locator('dialog[open]').count()) await page.keyboard.press('Escape');
      await expect(page.locator('dialog.settings-dialog')).toHaveCount(0);

      // Sharing a widget.
      // Share is an entry of the tile's menu, on every screen.
      await (await tileMenuEntry(page.locator('[data-zone="pinned"][data-widget="echo"]'), G('Share'), { exact: true })).click();
      const share = page.getByRole('dialog', { name: G('Share “{title}”', { title: 'Echo' }) });
      await expect(share).toBeVisible();
      await done('share');
      await moreWays(share);
      await done('share-more-ways');
      await share.getByRole('button', { name: G('Create public link') }).click();
      await expect(share.getByRole('button', { name: G('Create public link') })).toHaveCount(0);
      await done('share-public-link');
      const publicLink = (await api(page, 'GET', '/api/shares')).body;
      await page.keyboard.press('Escape');

      // Arranging, at desktop width only (phone-arrange.spec.ts arranges on a phone).
      if (width.name === 'desktop') {
        await chooseInMenu(page, G('Arrange'));
        await expect(page.locator('main[data-arranging]')).toBeVisible();
        await done('arrange');
        await page.keyboard.press('Escape');
      }

      // Lists and what is shared with me.
      await page.goto('/lists');
      await expect(page.getByRole('heading', { name: G('Your lists') })).toBeVisible();
      await done('lists');
      await page.goto('/shared');
      await expect(page.getByRole('heading', { name: G('Shared with me') })).toBeVisible();
      await done('shared');

      // The chat with the agent signed out: the state above the input, with its buttons.
      await runner.reportAgents({ claude: { ...agent, signedIn: false, method: null } });
      await page.goto('/');
      await page.getByRole('button', { name: G('Chat'), exact: true }).click();
      await expect(page.locator('#chat-panel')).toBeVisible();
      await expectFits(page, 'chat with the agent signed out');
      await page.locator('#chat-panel').getByRole('button', { name: width.touch ? G('Back to the board') : G('Close the chat') }).click();

      // The person's own page, with the bar that shows it as others see it.
      expect((await api(page, 'PUT', '/api/me/page', { enabled: true })).status).toBe(200);
      await page.goto(`/${handle}`);
      await expect(page.locator('html')).toHaveAttribute('lang', 'de');
      await expect(page.getByTestId('language-link')).toHaveCount(0);
      await expectFits(page, 'own page');

      // The first visit of a new account, in German.
      const newcomer = uniqueHandle('neuling');
      await createAccount(server, newcomer, 'Nele Neuling', { firstVisit: true });
      const fresh = await signedIn(context.browser()!, server, newcomer, 'de-DE', { viewport: width.viewport, ...(width.touch ? { isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : {}) });
      try {
        await fresh.page.goto('/');
        await expect(fresh.page).toHaveURL(/\/welcome$/);
        await expect(fresh.page.locator('#welcome-title')).toBeVisible();
        expect(await cutOff(fresh.page), 'welcome').toEqual([]);
        screens.push('welcome');
      } finally {
        await fresh.context.close();
      }

      // Pages without a session: signing in, an invitation.
      const stranger = await context.browser()!.newContext({ baseURL: server.url, locale: 'de-DE', viewport: width.viewport });
      try {
        const out = await stranger.newPage();
        await out.goto('/');
        await expect(out.getByRole('heading', { name: G('Sign in') })).toBeVisible();
        expect(await cutOff(out), 'sign in').toEqual([]);
        screens.push('sign-in');
        const url = JSON.stringify(publicLink).match(/https?:\/\/[^"]*\/p\/[A-Za-z0-9_-]+/)?.[0];
        expect(url, 'the public link').toBeTruthy();
        await out.goto(new URL(url!).pathname);
        await expect(out.locator('html')).toHaveAttribute('lang', 'de');
        await expect(out.getByTestId('language-link')).toHaveText('English');
        expect(await cutOff(out), 'public link').toEqual([]);
        screens.push('public-link');
        await out.goto(`/invite/${server.admin('invite').split('/').at(-1)}`);
        await expect(out.getByRole('heading', { name: G("You're invited") })).toBeVisible();
        expect(await cutOff(out), 'invitation').toEqual([]);
        screens.push('invitation');
      } finally {
        await stranger.close();
      }
    } finally {
      await context.close();
    }
  });
}

test('the New accounts entry of an administrator in German, at both widths', async ({ browser }) => {
  const { hub, stop } = await startServerHub({ ADMINS: 'chefin', MAX_WORKSPACES: '3' });
  try {
    await createAccount(hub, 'chefin', 'Chefin Beispiel');
    hub.admin('invite');
    for (const width of WIDTHS) {
      const { context, page } = await signedIn(browser, hub, 'chefin', 'de-DE', { viewport: width.viewport, ...(width.touch ? { isMobile: true, hasTouch: true, deviceScaleFactor: 3 } : {}) });
      try {
        await page.goto('/');
        await openSetting(page, G('New accounts'));
        const dialog = page.locator('dialog.settings-dialog');
        await expect(dialog).toHaveAccessibleName(G('New accounts'));
        // Plurals in a sentence of places: one person has a board, one invitation is waiting.
        const about = await readHint(dialog, G('New invitation'), G);
        expect(about).toContain(G('{n} person has a board|{n} people have a board', { n: 1 }));
        expect(about).toContain(G('{n} invitation is waiting|{n} invitations are waiting', { n: 1 }));
        expect(await cutOff(page), `invitations at ${width.name}`).toEqual([]);
      } finally {
        await context.close();
      }
    }
  } finally {
    await stop();
  }
});

// --- a local hub: no accounts, no settings; the link at the foot, kept in this browser -----------

localTest('a local board has the link at its foot; the choice is kept in this browser only', async ({ page }) => {
  await page.goto('/');
  await localExpect(page.locator('.topbar')).toBeVisible();
  await localExpect(page.locator('html')).toHaveAttribute('lang', 'en');
  await page.getByRole('button', { name: 'Deutsch' }).click();
  await localExpect(page.locator('html')).toHaveAttribute('lang', 'de');
  await localExpect(page.getByTestId('language-link')).toHaveText('English');
  await page.reload();
  await localExpect(page.locator('html')).toHaveAttribute('lang', 'de');
  // The hub keeps nothing: there is no account.
  const me = await page.evaluate(async () => (await fetch('/api/me')).json());
  localExpect(me.language).toBeNull();
});
