// Accounts without the builder, end to end: an administrator switches a person's builder off in
// Settings, Admin, Accounts, and the person's open page follows without a reload: no Builder tab, the
// one sentence in the assistant's empty conversation, a message to the builder refused by the hub,
// the gallery without "Start from this" and without ideas; switched on again, the Builder tab is back
// with its history. The same in German, and on a phone. And "New accounts get the builder" switched
// off in New accounts: an account made afterwards starts without it (its empty board says so too),
// one made before keeps it.
//
// With SHOTS_DIR set, the tests also leave pictures there.

import path from 'node:path';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { DEFAULT_THEME } from '../../shell/src/shared/theme.ts';
import { firstStepsKey } from '../../shell/src/entry/first-visit/marks.ts';
import { FakeRunner, type AgentState, type Trigger } from '../support/fake-runner.ts';
import { closeOpened, openCard } from '../support/gallery.ts';
import { G } from '../support/german.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { addMenu, chooseToAdd, openSetting, tileMenu } from '../support/menu.ts';
import { api, openChat } from '../support/page.ts';
import { test } from '../support/browser.ts';
import { boardFiles, createAccount, expect, isSamePage, markPage, signIn } from '../support/server.ts';

const SHOTS = process.env.SHOTS_DIR;
const SENTENCE = 'An admin of this server has switched the builder off for your account. The assistant reads and changes your data and Today, and the gallery has tiles to take.';

async function shot(page: Page, name: string): Promise<void> {
  if (!SHOTS) return;
  // What moves in once has come to rest; a spinner turns for ever and is not waited for.
  await page.evaluate(() => Promise.all(document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations !== Infinity).map((a) => a.finished)));
  await page.screenshot({ path: path.join(SHOTS, `${name}.png`), animations: 'disabled' });
}

const CLAUDE: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };

interface NoBuilderHub {
  hub: ServerHub;
  /** The administrator's page, signed in. */
  admin: Page;
  /** A person with a workspace whose Claude Code answers every run, signed in on a page of their own. */
  person(handle: string, name: string, options?: Parameters<Browser['newContext']>[0], empty?: boolean): Promise<Page>;
  stop(): Promise<void>;
}

async function noBuilderHub(browser: Browser): Promise<NoBuilderHub> {
  const { hub, stop } = await startServerHub({ ADMINS: 'chief', MAX_WORKSPACES: '30' });
  const contexts: BrowserContext[] = [];
  const runners: FakeRunner[] = [];
  const context = async (handle: string, options: Parameters<Browser['newContext']>[0] = {}) => {
    const made = await browser.newContext({ baseURL: hub.url, ...options });
    contexts.push(made);
    // The First steps card stays put away, as for a person who hid it.
    await made.addInitScript(({ key }) => window.localStorage.getItem(key) === null && window.localStorage.setItem(key, 'hidden'), { key: firstStepsKey(handle) });
    await signIn(made, hub, handle);
    return made.newPage();
  };
  try {
    await createAccount(hub, 'chief', 'Chief Admin');
    const admin = await context('chief', { viewport: { width: 1440, height: 900 } });
    return {
      hub,
      admin,
      async person(handle, name, options = {}, empty = false) {
        await createAccount(hub, handle, name);
        const runner = new FakeRunner(hub.url, hub.admin('workspace-token', handle), {
          onRun: async (run: Trigger & { run: string }, r: FakeRunner) => {
            const text = run.mode === 'builder' ? 'The version tile shows 2 now.' : 'Nothing is on your list today.';
            await r.runEvents(run.run, [{ type: 'end', ok: true, text, error: null, commit: null }]);
          },
        });
        runners.push(runner);
        hub.admin('separate-users', handle, 'on');
        await runner.connect();
        // The standard look.
        const theme = JSON.stringify(DEFAULT_THEME);
        await runner.commit('Initial board', empty ? { 'board.json': JSON.stringify({ version: 1, pinned: [] }), 'theme.json': theme } : { ...boardFiles(1), 'theme.json': theme });
        await runner.reportAgents({ claude: CLAUDE });
        await runner.reportSecrets(true);
        const page = await context(handle, options);
        expect((await api(page, hub.url, 'PUT', '/api/agents/active', { agent: 'claude' })).status).toBe(200);
        return page;
      },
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

/** The administrator switches `handle`'s builder in Settings, Admin, Accounts. */
async function switchBuilder(admin: Page, handle: string, on: boolean): Promise<void> {
  const dialog = admin.getByRole('dialog', { name: 'Accounts' });
  if (!(await dialog.isVisible())) {
    await admin.goto('/');
    await openSetting(admin, 'Accounts', { exact: true });
  }
  const row = dialog.locator(`.account-row[data-handle="${handle}"]`);
  const builder = row.getByRole('switch', { name: `Builder for @${handle}` });
  await expect(row).toBeVisible();
  if (!(await builder.isVisible())) await row.locator('.account-details > summary').click();
  await builder.click();
  if (on) await expect(builder).toBeChecked();
  else await expect(builder).not.toBeChecked();
}

test('switched off, the person works with the assistant only, without a reload; switched on again, the builder is back with its history', async ({ browser }) => {
  const world = await noBuilderHub(browser);
  try {
    const page = await world.person('ada', 'Ada Example', { viewport: { width: 1440, height: 900 } });
    await page.goto('/');
    // With the builder: a message, and its answer.
    let panel = await openChat(page);
    await panel.getByRole('tab', { name: 'Builder' }).click();
    const input = page.getByLabel('Message to the builder');
    await input.fill('Show version 2 on the board');
    await input.press('Enter');
    await expect(panel.getByText('The version tile shows 2 now.')).toBeVisible();
    await markPage(page);

    await switchBuilder(world.admin, 'ada', false);
    await shot(world.admin, 'builder-switch-accounts-1440');

    // The page follows by itself: no Builder tab, the assistant shows, with the one sentence.
    await expect(panel.getByRole('tab', { name: 'Builder' })).toHaveCount(0);
    await expect(panel.getByRole('tab', { name: 'Assistant' })).toHaveAttribute('aria-selected', 'true');
    await expect(panel.getByTestId('no-builder')).toHaveText(SENTENCE);
    await shot(page, 'no-builder-chat-1440');
    // The hub refuses a message to the builder; the history stays readable.
    const refused = await api(page, world.hub.url, 'POST', '/api/chat/messages', { text: 'Make another tile', conversation: 'builder' });
    expect([refused.status, refused.body.error.code]).toEqual([403, 'builder_off']);
    expect((await api(page, world.hub.url, 'GET', '/api/chat?conversation=builder')).status).toBe(200);
    // The assistant answers as before.
    await page.getByLabel('Message to the assistant').fill('What is on my list today?');
    await page.getByLabel('Message to the assistant').press('Enter');
    await expect(panel.getByText('Nothing is on your list today.')).toBeVisible();

    // Models and internet: no row for the builder.
    await openSetting(page, 'Models and internet');
    const models = page.getByRole('dialog', { name: 'Models and internet' });
    await expect(models.locator('.model-rows')).toBeVisible();
    await expect(models.locator('.model-rows')).not.toContainText('Builder');
    await models.getByRole('button', { name: 'Close', exact: true }).click();
    // Nor does the look's entry offer a look by the builder.
    await openSetting(page, 'Look');
    const look = page.getByRole('dialog', { name: 'Look' });
    await expect(look.getByRole('heading', { name: 'Choose a look' })).toBeVisible();
    await expect(look.getByRole('heading', { name: 'Your looks' })).toHaveCount(0);
    await look.getByRole('button', { name: 'Close', exact: true }).click();

    // The gallery, reached inside the page: a starter can be added, but not started from; no ideas.
    // Without a builder nothing can be described or changed in words: neither the "+" nor a tile's menu offers it.
    await expect((await addMenu(page)).getByRole('menuitem')).toHaveText(['Ready-made', 'Shared with me', 'Taken off the board']);
    await page.keyboard.press('Escape');
    await expect((await tileMenu(page.locator('.tile[data-widget="echo"]'))).getByRole('menuitem', { name: 'Change this tile…' })).toHaveCount(0);
    await page.keyboard.press('Escape');
    await chooseToAdd(page, 'gallery');
    const starter = page.locator('article.gallery-card[data-entry="st_weather"]');
    await expect(starter.getByRole('button', { name: 'Add to my board' })).toBeVisible();
    const opened = await openCard(starter);
    await expect(opened.locator('.gallery-facts')).toContainText('api.open-meteo.com');
    await expect(opened.getByRole('button', { name: 'Add to my board' })).toBeVisible();
    await expect(opened.getByRole('button', { name: 'Start from this' })).toHaveCount(0);
    await closeOpened(opened);
    await expect(page.locator('#gallery-ideas')).toHaveCount(0);
    await expect(page.getByRole('radio', { name: 'Ideas' })).toHaveCount(0);
    await page.getByRole('link', { name: /^Back to the board/ }).click();
    await expect(page).toHaveURL(/\/$/);

    // Switched on again: the tab comes back with its history, and the gallery's buttons with it.
    await switchBuilder(world.admin, 'ada', true);
    panel = page.getByRole('complementary', { name: 'Chat' });
    if (!(await panel.isVisible())) panel = await openChat(page);
    await panel.getByRole('tab', { name: 'Builder' }).click();
    await expect(panel.getByText('Show version 2 on the board')).toBeVisible();
    await expect(panel.getByText('The version tile shows 2 now.')).toBeVisible();
    expect(await isSamePage(page)).toBe(true);
  } finally {
    await world.stop();
  }
});

test('in German, and on a phone', async ({ browser }) => {
  const world = await noBuilderHub(browser);
  try {
    const german = await world.person('bea', 'Bea Beispiel', { viewport: { width: 1440, height: 900 }, locale: 'de-DE' });
    expect((await api(german, world.hub.url, 'PUT', '/api/me', { language: 'de' })).status).toBe(200);
    const phone = await world.person('cem', 'Cem Example', { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await switchBuilder(world.admin, 'bea', false);
    await switchBuilder(world.admin, 'cem', false);

    await german.goto('/');
    await german.getByRole('button', { name: G('Chat') }).click();
    const panel = german.getByRole('complementary', { name: G('Chat') });
    await expect(panel.getByRole('tab')).toHaveCount(1);
    await expect(panel.getByRole('tab', { name: G('Assistant') })).toHaveAttribute('aria-selected', 'true');
    await expect(panel.getByTestId('no-builder')).toHaveText(G(SENTENCE));
    await shot(german, 'no-builder-de-1440');

    await phone.goto('/');
    await phone.getByRole('button', { name: 'Chat' }).tap();
    const small = phone.getByRole('complementary', { name: 'Chat' });
    await expect(small.getByTestId('no-builder')).toHaveText(SENTENCE);
    await expect(small.getByRole('tab', { name: 'Builder' })).toHaveCount(0);
    const fits = await phone.evaluate(() => ({ scroll: document.documentElement.scrollWidth, width: window.innerWidth }));
    expect(fits.scroll).toBeLessThanOrEqual(fits.width);
    await shot(phone, 'no-builder-390');
  } finally {
    await world.stop();
  }
});

test('"New accounts get the builder" switched off: an account made afterwards starts without it, one made before keeps it', async ({ browser }) => {
  const world = await noBuilderHub(browser);
  try {
    const before = await world.person('dora', 'Dora Example');
    const { admin } = world;
    await admin.goto('/');
    await openSetting(admin, 'New accounts');
    const dialog = admin.getByRole('dialog', { name: 'New accounts' });
    const builder = dialog.getByRole('switch', { name: 'New accounts get the builder' });
    await expect(builder).toBeChecked();
    await builder.click();
    await expect(builder).not.toBeChecked();
    await shot(admin, 'builder-switch-new-accounts-1440');
    // Kept: the entry loaded again says so.
    await admin.reload();
    await expect(admin.getByRole('dialog', { name: 'New accounts' }).getByRole('switch', { name: 'New accounts get the builder' })).not.toBeChecked();

    const after = await world.person('emil', 'Emil Example', {}, true);
    await after.goto('/');
    // An empty board says it in the tiles' place.
    await expect(after.locator('main').getByTestId('no-builder')).toHaveText(SENTENCE);
    const panel = await openChat(after);
    await expect(panel.getByRole('tab', { name: 'Builder' })).toHaveCount(0);
    await expect(panel.getByTestId('no-builder')).toHaveText(SENTENCE);
    expect((await api(after, world.hub.url, 'GET', '/api/me')).body.noBuilder).toBe(true);

    await before.goto('/');
    await expect((await openChat(before)).getByRole('tab', { name: 'Builder' })).toBeVisible();
    expect((await api(before, world.hub.url, 'GET', '/api/me')).body).not.toHaveProperty('noBuilder');
    // In Accounts, the new one's switch is off, the earlier one's on.
    await admin.goto('/');
    await openSetting(admin, 'Accounts', { exact: true });
    const accounts = admin.getByRole('dialog', { name: 'Accounts' });
    for (const handle of ['emil', 'dora']) await accounts.locator(`.account-row[data-handle="${handle}"] .account-details > summary`).click();
    await expect(accounts.getByRole('switch', { name: 'Builder for @emil' })).not.toBeChecked();
    await expect(accounts.getByRole('switch', { name: 'Builder for @dora' })).toBeChecked();
  } finally {
    await world.stop();
  }
});
