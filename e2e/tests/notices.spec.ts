// The notices, the page's side: the bell as the bar's second button, its dot and its name in their
// three states, the panel's four groups in their order and an entry's parts, the empty panel, New
// entries seen after a moment in view (in another tab too, and across a reload), a dismissed entry,
// a problem put away until it happens again (the page's own too, on every device), Clear all, a button of each sort (one that leads elsewhere and closes the panel, one that acts in place, one
// that opens a dialog), the keyboard, the whole screen on a phone, and German. The hub's side is
// e2e/api/channels/bell.test.ts.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Browser, Locator, Page } from '@playwright/test';
import { FakeRunner, type AgentState, type Files } from '../support/fake-runner.ts';
import { G } from '../support/german.ts';
import { startServerHub, type ServerHub } from '../support/hub.ts';
import { noticeOf, openNotices, settingsWindow, workspaceOffline } from '../support/menu.ts';
import { sideways } from '../support/page.ts';
import { apiCall, boardFiles, claudeReady, createAccount, expect, signIn, test, uniqueHandle, type World } from '../support/server.ts';

const DAY = 24 * 60 * 60 * 1000;
const CLAUDE: AgentState = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription', expiresAt: null, detail: '' };
const OVER = { files: Math.round(8.4 * 1024 ** 3), database: 0, limit: 8 * 1024 ** 3, over: true };

const bell = (page: Page) => page.getByTestId('notices-button');
const groupsOf = (panel: Locator) => panel.locator('section.notices-group').evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.group));

/** The board, with a job on its echo tile. */
function files(): Files {
  return {
    ...boardFiles(1),
    'widgets/echo/widget.json': JSON.stringify({ version: 1, title: 'Echo', size: { w: 4, h: 2 }, jobs: { sync: { command: './sync.mjs', title: 'Sync the notes', limit: '30m' } } }),
  };
}

/** Someone else shares their tile Echo with everyone on this server: New for every account older than it. */
async function shareFromTheo(world: World, server: ServerHub): Promise<void> {
  const theo = await world.user('theo', { name: 'Theo Example' });
  await theo.runner.connect();
  await theo.page.goto('/');
  expect(await apiCall(theo.page, server, 'PUT', '/api/shares/echo', { lists: [], instance: 'view' })).toBe(200);
}

/** The colour `variable` stands for on the page, as a computed colour. */
const colourOf = (page: Page, variable: string) =>
  page.evaluate((name) => {
    const probe = document.createElement('span');
    probe.style.color = `var(${name})`;
    document.body.append(probe);
    const colour = getComputedStyle(probe).color;
    probe.remove();
    return colour;
  }, variable);

test('the bell stands beside the + at rest; its dot and its name say nothing, that something waits or is new, or a problem', async ({ world, server }) => {
  const { page, runner } = await world.user('bel', { name: 'Ada Example', files });
  await runner.connect();
  await page.goto('/');
  await expect(bell(page)).toBeVisible();
  const controls = await page.locator('.board-bar .topbar-actions > :visible').evaluateAll((els) => els.map((e) => [...e.classList].join(' ')));
  expect(controls).toEqual(['add-tile', 'notices', 'account']);
  await expect(bell(page)).toHaveAccessibleName('Notifications');
  await expect(page.getByTestId('notices-dot')).toHaveCount(0);

  // Something New: the dot in the accent, no number.
  await shareFromTheo(world, server);
  await expect(bell(page)).toHaveAttribute('data-dot', 'waits', { timeout: 10_000 });
  await expect(bell(page)).toHaveAccessibleName('Notifications: something needs your answer');
  const dot = page.getByTestId('notices-dot');
  await expect(dot).toHaveText('');
  expect(await dot.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(await colourOf(page, '--board-accent'));

  // A problem: red, the look's colour for one.
  await runner.reportUsage(OVER);
  await expect(bell(page)).toHaveAttribute('data-dot', 'problem', { timeout: 10_000 });
  await expect(bell(page)).toHaveAccessibleName('Notifications: a problem');
  expect(await dot.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(await colourOf(page, '--board-danger'));
});

test('an account with nothing going on: the panel says so in one sentence', async ({ world }) => {
  const { page, runner } = await world.user('emp', { name: 'Ada Example' });
  await runner.connect();
  await page.goto('/');
  const panel = await openNotices(page);
  await expect(panel.getByRole('heading', { level: 2 })).toHaveText('Notifications');
  await expect(panel.getByTestId('notices-empty')).toHaveText('There’s nothing you need to do.');
  await expect(panel.locator('section.notices-group')).toHaveCount(0);
  await expect(panel.getByTestId('notices-clear')).toHaveCount(0);
});

test('New entries are read after a moment in view: the dot goes when the panel closes, in another tab too, and they stay read across a reload; one dismissed stays away', async ({ world, server }) => {
  const { page, runner, handle } = await world.user('see', { name: 'Ada Example' });
  await runner.connect();
  await page.goto('/');
  await shareFromTheo(world, server);
  const other = await world.page(handle);
  await other.goto('/');
  await expect(bell(page)).toHaveAttribute('data-dot', 'waits', { timeout: 10_000 });
  await expect(bell(other)).toHaveAttribute('data-dot', 'waits');

  const panel = await openNotices(page);
  expect(await groupsOf(panel)).toEqual(['new']);
  const share = noticeOf(panel, 'share');
  await expect(share).toHaveAttribute('data-unread', '');
  await expect(share.locator('.notice-title')).toHaveText('Unread: Theo Example shares “Echo” with you');
  await expect(share.locator('.notice-time')).toHaveAttribute('datetime', /^\d{4}-\d\d-\d\dT/);
  // While the panel is open it stays as it was.
  await page.waitForTimeout(1500);
  await expect(share).toHaveAttribute('data-unread', '');
  await page.keyboard.press('Escape');
  await expect(bell(page)).not.toHaveAttribute('data-dot', /.*/, { timeout: 10_000 });
  await expect(bell(other)).not.toHaveAttribute('data-dot', /.*/, { timeout: 10_000 });
  await page.reload();
  await expect(bell(page)).toHaveAccessibleName('Notifications');
  const again = noticeOf(await openNotices(page), 'share');
  await expect(again).not.toHaveAttribute('data-unread', '');
  await expect(again.locator('.notice-title')).toHaveText('Theo Example shares “Echo” with you');

  // Dismissed: gone, also after a reload.
  await again.getByRole('button', { name: 'Dismiss “Theo Example shares “Echo” with you”' }).click();
  await expect(again).toHaveCount(0);
  await expect(page.getByTestId('notices-empty')).toBeVisible();
  await page.reload();
  await expect(noticeOf(await openNotices(page), 'share')).toHaveCount(0);
});

test('every New entry and every problem can be put away, one by one or with Clear all; a problem shows again when it happens again, the page\'s own stay away on another device too; what waits stays', async ({ world, server }) => {
  const withBroken = (): Files => ({ ...files(), 'widgets/broken/widget.json': JSON.stringify({ version: 1, size: { w: 2, h: 2 } }), 'widgets/broken/index.html': '<p>broken</p>' });
  const { page, runner, handle } = await world.user('clr', { name: 'Ada Example', files: withBroken });
  await runner.connect();
  await runner.reportAgents({ claude: { ...CLAUDE, expiresAt: new Date(Date.now() + 2 * DAY).toISOString() } });
  await page.goto('/');
  await shareFromTheo(world, server);
  await runner.reportUsage(OVER);
  await expect(bell(page)).toHaveAttribute('data-dot', 'problem', { timeout: 10_000 });
  let panel = await openNotices(page);
  await expect.poll(() => groupsOf(panel), { timeout: 10_000 }).toEqual(['waiting', 'problems', 'new']);
  // What waits has no ×; every problem and every New entry has one.
  await expect(noticeOf(panel, 'signin').locator('.notice-dismiss')).toHaveCount(0);
  for (const entry of await panel.locator('section[data-group="problems"] .notice, section[data-group="new"] .notice').all()) await expect(entry.locator('.notice-dismiss')).toHaveCount(1);
  await expect(panel.getByRole('button', { name: 'Clear all' })).toBeVisible();

  // One problem of the hub's, put away: gone; it is "seen", not solved.
  await noticeOf(panel, 'storage-over').getByRole('button', { name: 'Dismiss “Your space is full”' }).click();
  await expect(noticeOf(panel, 'storage-over')).toHaveCount(0);
  // One of the page's own, put away: gone here, and on another device of the account.
  const own = noticeOf(panel, 'problem').first();
  const key = await own.getAttribute('data-key');
  expect(key).toMatch(/^page:problem:/);
  await own.locator('.notice-dismiss').click();
  await expect(panel.locator(`.notice[data-key="${key}"]`)).toHaveCount(0);
  const other = await world.page(handle);
  await other.goto('/');
  const otherPanel = await openNotices(other);
  await expect(noticeOf(otherPanel, 'signin')).toHaveCount(1);
  await expect(otherPanel.locator(`.notice[data-key="${key}"]`)).toHaveCount(0);
  await expect(noticeOf(otherPanel, 'storage-over')).toHaveCount(0);
  await other.close();

  // Over the allowance again: it shows again.
  await runner.reportUsage({ ...OVER, files: 0, over: false });
  await runner.reportUsage(OVER);
  await expect(noticeOf(panel, 'storage-over')).toHaveCount(1, { timeout: 10_000 });

  // Clear all: what can go goes in one press; what waits stays, and the dot says so.
  await panel.getByRole('button', { name: 'Clear all' }).click();
  await expect.poll(() => groupsOf(panel), { timeout: 10_000 }).toEqual(['waiting']);
  await expect(panel.getByTestId('notices-clear')).toHaveCount(0);
  await expect(bell(page)).toHaveAttribute('data-dot', 'waits');
  await page.reload();
  panel = await openNotices(page);
  await expect.poll(() => groupsOf(panel), { timeout: 10_000 }).toEqual(['waiting']);
});

test('a button that leads elsewhere closes the panel and shows the place; one that acts stays, and so does the panel', async ({ world, server }) => {
  const { page, runner } = await claudeReady(world, 'btn', { files });
  // Leads elsewhere: over the allowance, "Open Database".
  await runner.reportUsage(OVER);
  await expect(bell(page)).toHaveAttribute('data-dot', 'problem', { timeout: 10_000 });
  let panel = await openNotices(page);
  const over = noticeOf(panel, 'storage-over');
  await over.getByRole('button', { name: 'Open Database' }).click();
  await expect(panel).toHaveCount(0);
  await expect(settingsWindow(page)).toHaveAccessibleName('Database');
  await expect(settingsWindow(page).getByTestId('allowance')).toBeFocused();
  await page.keyboard.press('Escape');
  await runner.reportUsage({ ...OVER, files: 0, over: false });
  await expect(bell(page)).not.toHaveAttribute('data-dot', /.*/, { timeout: 10_000 });

  // Acts in place: a job that failed, "Start again"; the panel stays, and its dismiss puts the result away.
  const started = await page.request.fetch('/api/widgets/echo/jobs/sync/start', { method: 'POST', headers: { origin: server.url } });
  expect(started.status(), await started.text()).toBe(202);
  const first = await runner.waitForTrigger('job-start');
  await runner.jobEvent(first.id, { done: true, ok: false, message: 'The notes service answered 503.' });
  await expect(bell(page)).toHaveAttribute('data-dot', 'problem', { timeout: 10_000 });
  panel = await openNotices(page);
  const failed = noticeOf(panel, 'job-failed');
  await expect(failed.locator('.notice-title')).toHaveText('Sync the notes failed');
  await expect(failed.locator('.notice-sentence')).toHaveText('The notes service answered 503.');
  await expect(failed.getByRole('button')).toHaveText(['Start again', '']);
  await failed.getByRole('button', { name: 'Start again' }).click();
  const second = await runner.waitForTrigger('job-start', (t) => t.id !== first.id);
  expect(second).toMatchObject({ widget: 'echo', job: 'sync' });
  await expect(panel).toBeVisible();
  await runner.jobEvent(second.id, { done: true, ok: false, message: 'The notes service answered 503 again.' });
  await expect(failed.locator('.notice-sentence')).toHaveText('The notes service answered 503 again.', { timeout: 10_000 });
  await failed.getByRole('button', { name: 'Put the result of Sync the notes away' }).click();
  await expect(failed).toHaveCount(0);
  await expect(panel.getByTestId('notices-empty')).toBeVisible();
});

test('the keyboard: Enter opens the panel with the focus in it, Tab reaches every button, each is named, and Escape gives the focus back to the bell', async ({ world, server }) => {
  const { page, runner } = await world.user('key', { name: 'Ada Example' });
  await runner.connect();
  await runner.reportAgents({ claude: { ...CLAUDE, expiresAt: new Date(Date.now() + 2 * DAY).toISOString() } });
  await page.goto('/');
  await shareFromTheo(world, server);
  await expect(bell(page)).toHaveAttribute('data-dot', 'waits', { timeout: 10_000 });
  await bell(page).focus();
  await page.keyboard.press('Enter');
  const panel = page.getByRole('dialog', { name: 'Notifications' });
  await expect(panel).toBeFocused();
  await expect(bell(page)).toHaveAttribute('aria-expanded', 'true');
  expect(await groupsOf(panel)).toEqual(['waiting', 'new']);
  await expect(panel.getByRole('region', { name: 'Waiting for you' })).toBeVisible();
  await expect(panel.getByRole('region', { name: 'New' })).toBeVisible();
  await expect(panel.getByRole('listitem', { name: 'Your sign-in to Claude ends soon' })).toBeVisible();
  // Tab: Clear all at the head, the sign-in's button, then the share's "Show" and its dismiss.
  const reached: string[] = [];
  for (let i = 0; i < 4; i++) {
    await page.keyboard.press('Tab');
    reached.push(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || document.activeElement?.textContent || ''));
  }
  expect(reached).toEqual(['Clear all', 'Sign in again', 'Show', 'Dismiss “Theo Example shares “Echo” with you”']);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(bell(page)).toBeFocused();
  await expect(bell(page)).toHaveAttribute('aria-expanded', 'false');
  // A press outside closes it too.
  await bell(page).click();
  await expect(panel).toBeVisible();
  await page.locator('.board-date').click();
  await expect(panel).toHaveCount(0);
});

/** A board with trouble: no theme.json, a folder named after its cover tile Extra, whose file has a field no tile has, and a tile Owes whose widget.json is no JSON. */
function troubled(): Files {
  const base = boardFiles(1);
  const board = JSON.parse(base['board.json']!) as { pinned: unknown[] };
  board.pinned = [
    ...board.pinned,
    { folder: 'extra', cover: 'extra', x: 6, y: 2, w: 4, h: 2, subTiles: [{ widget: 'extra', x: 0, y: 0, w: 4, h: 2 }, { widget: 'owes', x: 4, y: 0, w: 4, h: 2 }] },
  ];
  const { 'theme.json': _theme, ...rest } = base;
  return {
    ...rest,
    'board.json': JSON.stringify(board),
    'widgets/extra/index.html': '<p>extra</p>',
    'widgets/extra/widget.json': JSON.stringify({ version: 1, title: 'Extra', size: { w: 4, h: 2 }, colour: 'blue' }),
    'widgets/owes/index.html': '<p>owes</p>',
    'widgets/owes/widget.json': '{ "version": 1, "title": "Owes" "size": { "w": 4, "h": 2 } }',
  };
}

test('problems in a person\'s words: a tile that cannot be shown with the one thing to do, the look and the board that could not be read, a tile whose folder has its name said once; no file and no parser\'s words', async ({ world, server }) => {
  const { page, runner } = await claudeReady(world, 'wrd', { files: troubled });
  await expect(bell(page)).toHaveAttribute('data-dot', 'problem', { timeout: 10_000 });
  let panel = await openNotices(page);
  const problems = panel.locator('section[data-group="problems"]');
  // The tile that cannot be shown, with its folder's name; one sentence, one thing to do.
  const broken = problems.locator('.notice').filter({ hasText: 'can’t be shown' });
  await expect(broken.locator('.notice-title')).toHaveText('The tile “owes (Extra)” can’t be shown');
  await expect(broken.locator('.notice-sentence')).toHaveText('One of its files is broken.');
  await expect(broken.locator('.notice-action')).toHaveText('Ask the builder to fix it');
  // The look: what the person sees, and where to choose one.
  const look = problems.locator('.notice').filter({ hasText: 'look couldn’t be read' });
  await expect(look.locator('.notice-title')).toHaveText('Your board’s look won’t load');
  await expect(look.locator('.notice-sentence')).toHaveText('It shows the standard look until you choose one in Settings, Look.');
  await expect(look.locator('.notice-action')).toHaveText('Choose a look');
  // The folder Extra takes its cover tile's name: the tile is named once.
  await expect(problems.locator('.notice-title').filter({ hasText: 'Extra' })).toHaveText(['Something is wrong in “Extra”', 'The tile “owes (Extra)” can’t be shown']);
  await expect(panel).not.toContainText('Extra (Extra)');
  await expect(panel).not.toContainText('widget.json');
  await expect(panel).not.toContainText('theme.json');
  await expect(panel).not.toContainText('JSON');

  // "Ask the builder to fix it": the builder's chat, the request in its input, nothing sent.
  await broken.getByRole('button', { name: 'Ask the builder to fix it' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByLabel('Message to the builder')).toHaveValue('The tile owes can’t be shown: one of its files is broken. Fix it so that the tile shows again.');

  // In German.
  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
  await page.goto('/');
  panel = await openNotices(page);
  await expect(panel.locator('.notice-title').filter({ hasText: 'owes' })).toHaveText(G('“{tile}” can’t be shown', { tile: 'owes (Extra)' }));
  await expect(panel.getByRole('button', { name: G('Ask the builder to fix it') })).toBeVisible();
  await expect(panel.getByText(G('You’ll see the standard look until you choose another one in {place}.', { place: 'Einstellungen, Look' }))).toBeVisible();
  expect(await apiCall(page, server, 'PUT', '/api/me', { language: 'en' })).toBe(200);

  // The board's own file broken: what the person sees, and the builder to fix it.
  await runner.edit({ ...troubled(), 'board.json': '{ "version": 1, "pinned": [' });
  await page.goto('/');
  panel = await openNotices(page);
  const board = panel.locator('.notice').filter({ hasText: 'Your board won’t open' });
  await expect(board.locator('.notice-sentence')).toHaveText('It can’t show any tiles until this is fixed.', { timeout: 10_000 });
  await expect(board.locator('.notice-action')).toHaveText('Ask the builder to fix it');
  await expect(panel).not.toContainText('board.json');
});

test('on a phone the panel is the whole screen with a way back, its entries as high as a finger, and nothing scrolls sideways', async ({ world, server }) => {
  const phone = { width: 390, height: 844 };
  const { page, runner } = await world.user('pho', { name: 'Ada Example', viewport: phone, touch: true });
  await runner.connect();
  await page.goto('/');
  await shareFromTheo(world, server);
  await runner.reportUsage(OVER);
  await expect(bell(page)).toHaveAttribute('data-dot', 'problem', { timeout: 10_000 });
  await expect(bell(page)).toBeInViewport();
  const panel = await openNotices(page);
  await expect.poll(async () => await panel.boundingBox()).toEqual({ x: 0, y: 0, width: phone.width, height: phone.height });
  for (const entry of await panel.locator('.notice').all()) expect((await entry.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  const dismiss = await noticeOf(panel, 'share').locator('.notice-dismiss').boundingBox();
  expect(dismiss!.width).toBeGreaterThanOrEqual(44);
  expect(dismiss!.height).toBeGreaterThanOrEqual(44);
  expect(await sideways(page)).toBeLessThanOrEqual(0);
  const back = panel.getByRole('button', { name: 'Back' });
  await expect(back).toBeVisible();
  await back.click();
  await expect(panel).toHaveCount(0);
  await expect(bell(page)).toBeFocused();
});

test.describe('with terms of use and an administrator', () => {
  let hub: ServerHub;
  let stop: () => Promise<void>;
  let dir: string;
  test.beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-e2e-notices-'));
    const file = path.join(dir, 'terms.md');
    fs.writeFileSync(file, '# Terms of use\n\nEach person answers for what they do here.\n');
    ({ hub, stop } = await startServerHub({ ADMINS: 'chief', TERMS_FILE: file }));
  });
  test.afterAll(async () => {
    await stop?.();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Plays an account that has not accepted the terms. */
  function unaccepted(handle: string): void {
    const db = new DatabaseSync(path.join(hub.dataDir, 'hub.sqlite'));
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      db.prepare('UPDATE users SET terms_hash = NULL, terms_accepted_at = NULL WHERE handle = ?').run(handle);
    } finally {
      db.close();
    }
  }

  /** Plays an account whose workspace runs on the person's own computer. */
  function ownComputer(handle: string): void {
    const db = new DatabaseSync(path.join(hub.dataDir, 'hub.sqlite'));
    try {
      db.exec('PRAGMA busy_timeout = 5000');
      db.prepare("UPDATE users SET workspace_mode = 'byo' WHERE handle = ?").run(handle);
    } finally {
      db.close();
    }
  }

  /** A signed-in page of `handle`, whose workspace is connected; in German with `de`. */
  async function board(browser: Browser, handle: string, lang: 'en' | 'de' = 'en'): Promise<{ page: Page; runner: FakeRunner }> {
    const runner = new FakeRunner(hub.url, hub.admin('workspace-token', handle));
    await runner.commit('Initial board', boardFiles(1));
    await runner.connect();
    const context = await browser.newContext({ baseURL: hub.url, viewport: { width: 1280, height: 860 }, locale: lang === 'de' ? 'de-DE' : 'en-GB' });
    await signIn(context, hub, handle);
    const page = await context.newPage();
    if (lang === 'de') expect(await apiCall(page, hub, 'PUT', '/api/me', { language: 'de' })).toBe(200);
    await page.goto('/');
    return { page, runner };
  }

  test('an administrator\'s panel holds the four groups in their order; the terms open in a dialog with "Accept"; the count of who has not accepted them lights no dot', async ({ browser }) => {
    await createAccount(hub, 'chief', 'Chief Admin', { terms: true });
    const late = uniqueHandle('late');
    await createAccount(hub, late, 'Lea Late', { terms: true });
    const { page, runner } = await board(browser, 'chief');
    try {
      // Only the count of who has not accepted the terms: it simply stays, and lights no dot.
      unaccepted(late);
      await page.reload();
      let panel = await openNotices(page);
      expect(await groupsOf(panel)).toEqual(['admin']);
      await expect(noticeOf(panel, 'admin-terms').locator('.notice-title')).toHaveText('1 person hasn’t accepted the terms of use');
      await page.keyboard.press('Escape');
      await expect(bell(page)).toHaveAccessibleName('Notifications');

      // All four: the terms wait, a problem, a New one, the administrator's.
      unaccepted('chief');
      await runner.reportUsage(OVER);
      const theo = uniqueHandle('theo');
      await createAccount(hub, theo, 'Theo Example', { terms: true });
      const other = await board(browser, theo);
      expect(await apiCall(other.page, hub, 'PUT', '/api/shares/echo', { lists: [], instance: 'view' })).toBe(200);
      await other.runner.disconnect();
      await page.reload();
      panel = await openNotices(page);
      await expect.poll(() => groupsOf(panel), { timeout: 10_000 }).toEqual(['waiting', 'problems', 'new', 'admin']);
      await expect(panel.getByRole('heading', { level: 3 })).toHaveText(['Waiting for you', 'Problems', 'New', 'For the administrator']);
      for (const entry of await panel.locator('.notice').all()) {
        await expect(entry.locator('.notice-title')).toHaveCount(1);
        expect(await entry.locator('.notice-action').count()).toBeLessThanOrEqual(1);
        expect(await entry.locator('.notice-sentence').count()).toBeLessThanOrEqual(1);
      }
      await expect(bell(page)).toHaveAccessibleName('Notifications: a problem');

      // The terms: "Read the terms" shows them with "Accept"; the panel closes, the dialog stays.
      const terms = noticeOf(panel, 'terms');
      await expect(terms.locator('.notice-title')).toHaveText('This server has terms of use');
      await terms.getByRole('button', { name: 'Read the terms' }).click();
      const dialog = page.getByTestId('terms-dialog');
      await expect(dialog).toBeVisible();
      await expect(dialog.locator('.terms-dialog-text')).toContainText('Each person answers for what they do here.');
      await dialog.getByTestId('terms-accept').click();
      await expect(dialog).toHaveCount(0);
      await expect(noticeOf(await openNotices(page), 'terms')).toHaveCount(0, { timeout: 10_000 });
    } finally {
      await page.context().close();
      await runner.disconnect();
    }
  });

  test('an offline workspace the server made is a red problem; one on the person\'s own computer is listed under Problems but lights no dot', async ({ browser }) => {
    const olga = uniqueHandle('olga');
    await createAccount(hub, olga, 'Olga Offline', { terms: true });
    const { page, runner } = await board(browser, olga);
    try {
      await runner.disconnect();
      await workspaceOffline(page, true);
      await page.reload();
      await expect(bell(page)).toHaveAttribute('data-dot', 'problem', { timeout: 10_000 });
      await expect(bell(page)).toHaveAccessibleName('Notifications: a problem');
      let entry = noticeOf(await openNotices(page), 'workspace-offline');
      await expect(entry.locator('.notice-dot')).toHaveAttribute('data-dot', 'problem');
      await page.keyboard.press('Escape');

      ownComputer(olga);
      await page.reload();
      await workspaceOffline(page, true);
      const panel = await openNotices(page);
      await expect(panel.getByRole('heading', { level: 3 })).toHaveText(['Problems']);
      entry = noticeOf(panel, 'workspace-offline');
      await expect(entry.locator('.notice-title')).toHaveText('Your AI is offline');
      await expect(entry.locator('.notice-sentence')).toHaveText('The board still works. Scripts, answers and restores wait until your AI is back.');
      await expect(entry.locator('.notice-dot')).not.toHaveAttribute('data-dot', /.*/);
      await page.keyboard.press('Escape');
      await expect(bell(page)).not.toHaveAttribute('data-dot', /.*/);
      await expect(bell(page)).toHaveAccessibleName('Notifications');
    } finally {
      await page.context().close();
    }
  });

  test('in German: the bell, the panel, its groups and an entry', async ({ browser }) => {
    const berta = uniqueHandle('berta');
    await createAccount(hub, berta, 'Berta Board', { terms: true });
    const { page, runner } = await board(browser, berta, 'de');
    try {
      await runner.reportUsage(OVER);
      await expect(bell(page)).toHaveAccessibleName(G('Notifications: a problem'), { timeout: 10_000 });
      await expect(bell(page)).toHaveAttribute('title', G('Notifications'));
      const panel = await openNotices(page);
      await expect(panel.getByRole('heading', { level: 2 })).toHaveText(G('Notifications'));
      await expect(panel.getByRole('heading', { level: 3 })).toHaveText([G('Problems')]);
      const over = noticeOf(panel, 'storage-over');
      await expect(over.locator('.notice-title')).toHaveText(G('Your space is full'));
      await expect(over.locator('.notice-sentence')).toHaveText(G('Jobs and scripts that write files wait until you free up some space.'));
      await expect(over.getByRole('button', { name: G('Open Database') })).toBeVisible();
      await expect(over.locator('.notice-dismiss')).toHaveAccessibleName(G('Dismiss “{title}”', { title: G('Your space is full') }));
      await expect(panel.getByTestId('notices-clear')).toHaveText(G('Clear all'));
    } finally {
      await page.context().close();
      await runner.disconnect();
    }
  });
});
