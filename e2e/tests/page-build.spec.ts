// A page that stays open while the hub is updated. The hub is stopped and started again over another
// build of the page (a copy of the built page whose index.html differs); the open page hears the new
// build's id when its event stream connects again, shows a notice that asks for a reload, at its foot
// and in an open dialog, and "Reload" loads the new page. When its tab comes back into view it
// reloads by itself, unless a dialog is open, something typed waits unsent, or a tile's change waits.
// A part of the page that loads later (the board's code, after a sign-in) and is gone with the update
// says so, and "Try again" brings the new page.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../support/browser.ts';
import { FakeRunner } from '../support/fake-runner.ts';
import { ROOT, startRestartableHub } from '../support/hub.ts';
import { openSetting } from '../support/menu.ts';
import { boardFiles, isSamePage, markPage, PASSWORD, pinned, skipFirstVisit, WRITER_HTML } from '../support/server.ts';

const agent = { installed: true, version: '2.1.326', signedIn: true, method: 'subscription' as const, expiresAt: null, detail: '' };
const NOTICE = 'Tilee was updated. Reload this page to go on with the new version.';

let temp = '';
test.beforeAll(() => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-e2e-build-'));
});
test.afterAll(() => {
  fs.rmSync(temp, { recursive: true, force: true });
});

/** Another build of the page: the built one, with an index.html that differs. */
function anotherBuild(name: string): string {
  const dist = path.join(temp, name);
  fs.cpSync(path.join(ROOT, 'shell', 'dist'), dist, { recursive: true });
  const index = path.join(dist, 'index.html');
  fs.writeFileSync(index, fs.readFileSync(index, 'utf8').replace('</head>', `  <!-- ${name} -->\n  </head>`));
  return dist;
}

const ownBuild = (page: Page) => page.locator('meta[name="page-build"]').getAttribute('content');

/** The tab goes out of view and comes back, as when the person looks at another tab meanwhile. */
async function hideAndShow(page: Page): Promise<void> {
  await page.evaluate(() => {
    const set = (state: DocumentVisibilityState) => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
      document.dispatchEvent(new Event('visibilitychange'));
    };
    set('hidden');
    set('visible');
  });
}

/** A hub with one account, its board, a workspace with a signed-in agent, and a page open on the board. */
async function openBoard(browser: import('@playwright/test').Browser, files = boardFiles(1)) {
  const hub = await startRestartableHub();
  const code = hub.admin('invite').split('/').at(-1);
  const accept = await fetch(`${hub.url}/api/invites/${code}/accept`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: hub.url },
    body: JSON.stringify({ handle: 'vera', name: 'Vera Example', password: PASSWORD }),
  });
  expect(accept.status).toBe(201);
  skipFirstVisit(hub, 'vera');
  const runner = new FakeRunner(hub.direct, hub.admin('workspace-token', 'vera'));
  await runner.commit('Initial board', files);
  await runner.connect();
  await runner.reportAgents({ claude: agent });
  /** The workspace connects again, as its runner does after the hub's restart. */
  const connectWorkspace = async () => {
    await runner.disconnect();
    await runner.connect();
  };
  const context = await browser.newContext({ baseURL: hub.url });
  expect((await context.request.post('/api/session', { data: { login: 'vera', password: PASSWORD } })).status()).toBe(200);
  expect((await context.request.put('/api/agents/active', { headers: { origin: hub.url }, data: { agent: 'claude' } })).status()).toBe(200);
  const page = await context.newPage();
  await page.goto('/');
  await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
  const close = async () => {
    await runner.disconnect();
    await context.close();
    await hub.stop();
  };
  return { hub, page, connectWorkspace, close };
}

/** The hub is updated: stopped, and started again over `dist`. The page connects again by itself. */
async function update(hub: Awaited<ReturnType<typeof startRestartableHub>>, page: Page, dist: string): Promise<void> {
  await hub.kill();
  await hub.restart({ SHELL_DIST_DIR: dist });
  await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live', { timeout: 15_000 });
}

test('a page open while the hub is updated asks for a reload, also in an open dialog, and "Reload" loads the new page', async ({ browser }) => {
  test.setTimeout(60_000);
  const { hub, page, close } = await openBoard(browser);
  try {
    const before = await ownBuild(page);
    expect(before).toMatch(/^[A-Za-z0-9_-]{16}$/);
    // A page of the same build says nothing.
    await expect(page.getByTestId('page-outdated')).toHaveCount(0);

    // A dialog is open while the hub is updated.
    await page.getByRole('button', { name: 'Account: Vera Example' }).click();
    await openSetting(page, 'Routines');
    const dialog = page.getByRole('dialog', { name: 'Routines' });
    await expect(dialog).toBeVisible();
    await markPage(page);
    await update(hub, page, anotherBuild('build-two'));

    // The dialog shows the notice with its button; the page shows it at its foot.
    const inDialog = dialog.getByTestId('page-outdated');
    await expect(inDialog).toBeVisible();
    await expect(inDialog).toContainText(NOTICE);
    await expect(page.locator('.outdated-banner')).toContainText(NOTICE);
    // With a dialog open, the tab that comes back into view does not reload by itself.
    await hideAndShow(page);
    await page.waitForTimeout(500);
    expect(await isSamePage(page)).toBe(true);

    // It stays until the reload; "Reload" in the dialog loads the new page.
    await inDialog.getByRole('button', { name: 'Reload' }).click();
    await expect.poll(() => isSamePage(page).catch(() => false)).toBe(false);
    await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
    const after = await ownBuild(page);
    expect(after).toMatch(/^[A-Za-z0-9_-]{16}$/);
    expect(after).not.toBe(before);
    await expect(page.getByTestId('page-outdated')).toHaveCount(0);
  } finally {
    await close();
  }
});

test('a page that is old reloads by itself when its tab comes back into view, unless something typed waits unsent', async ({ browser }) => {
  test.setTimeout(60_000);
  const { hub, page, connectWorkspace, close } = await openBoard(browser);
  try {
    // Something typed in the chat, not sent.
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    const input = page.getByLabel('Message to the assistant');
    await input.fill('Half a thought');
    await markPage(page);
    await update(hub, page, anotherBuild('build-three'));
    await connectWorkspace();
    await expect(input).toBeEnabled();
    await expect(page.locator('.outdated-banner')).toContainText(NOTICE);

    await hideAndShow(page);
    await page.waitForTimeout(500);
    expect(await isSamePage(page)).toBe(true);
    await expect(input).toHaveValue('Half a thought');

    // The chat closed with its text kept: still waiting.
    await page.getByRole('button', { name: 'Close the chat' }).click();
    await expect(input).toHaveCount(0);
    await hideAndShow(page);
    await page.waitForTimeout(500);
    expect(await isSamePage(page)).toBe(true);

    // Nothing waits any more: the next time the tab comes back, the page loads the new build.
    await page.getByRole('button', { name: 'Chat', exact: true }).click();
    await input.fill('');
    await hideAndShow(page);
    await expect.poll(() => isSamePage(page).catch(() => false)).toBe(false);
    await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
    await expect(page.getByTestId('page-outdated')).toHaveCount(0);
  } finally {
    await close();
  }
});

test('a page that is old does not reload by itself while a change of a tile waits for the hub', async ({ browser }) => {
  test.setTimeout(60_000);
  const { hub, page, close } = await openBoard(browser, {
    ...boardFiles(1),
    'board.json': JSON.stringify({ version: 1, title: 'Snapshot board 1', pinned: [{ widget: 'writer', x: 0, y: 0, w: 4, h: 3 }] }),
    'widgets/writer/index.html': WRITER_HTML,
    'widgets/writer/widget.json': JSON.stringify({ version: 1, title: 'Writer', size: { w: 4, h: 3 } }),
  });
  try {
    await markPage(page);
    await update(hub, page, anotherBuild('build-four'));
    await expect(page.locator('.outdated-banner')).toContainText(NOTICE);
    await page.route('**/api/data/**', (route) => route.abort());
    const tile = page.locator(pinned('writer'));
    await tile.locator('iframe').contentFrame().getByRole('button', { name: 'Write' }).click();
    await expect(tile.getByTestId('tile-changes-wait')).toBeVisible();
    await hideAndShow(page);
    await page.waitForTimeout(500);
    expect(await isSamePage(page)).toBe(true);

    // Once it is stored, the page may.
    await page.unrouteAll();
    await expect(tile.locator('iframe').contentFrame().locator('#value')).toHaveText('43', { timeout: 20_000 });
    await expect(tile.getByTestId('tile-changes-wait')).toHaveCount(0);
    await hideAndShow(page);
    await expect.poll(() => isSamePage(page).catch(() => false)).toBe(false);
  } finally {
    await close();
  }
});

test('somebody who signs in on a page from before an update, whose board\'s code is gone, is told and comes to the board with "Try again"', async ({ browser }) => {
  test.setTimeout(60_000);
  const { hub, page: signedIn, close } = await openBoard(browser);
  const context = await browser.newContext({ baseURL: hub.url });
  try {
    const page = await context.newPage();
    const asked: string[] = [];
    page.on('request', (request) => /\/assets\/SignedIn-/.test(request.url()) && asked.push(request.url()));
    await page.goto('/');
    const login = page.getByLabel(/handle/i).first();
    await expect(login).toBeVisible();
    // The sign-in page is there, and does without the board's code.
    await page.waitForTimeout(500);
    expect(asked).toEqual([]);

    await update(hub, signedIn, anotherBuild('build-five'));
    // The files of the build before are not there any more.
    await page.route('**/assets/SignedIn-*', (route) => route.fulfill({ status: 404, body: 'not found' }));
    await login.fill('vera');
    await page.locator('input[type="password"]').fill(PASSWORD);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByText("Can't load this page")).toBeVisible();
    await expect(page.locator('.outdated-banner')).toContainText(NOTICE);
    expect(asked.length).toBeGreaterThan(0);

    await page.unrouteAll();
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
    await expect(page.locator(pinned('echo'))).toBeVisible();
    await expect(page.getByTestId('page-outdated')).toHaveCount(0);
  } finally {
    await context.close();
    await close();
  }
});
