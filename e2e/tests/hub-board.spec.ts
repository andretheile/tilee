// A board that lives on the hub, in the browser: an account opened on a hub
// that is open to anyone gets its board at once, empty, edited by the hub itself. Removing a tile from the
// tray of arrange mode, its history without a workspace, and "Bring back"; what the
// Workspace tab says while a hand-over waits and after it ended.

import type { BrowserContext } from '@playwright/test';
import { codeOf, newBrowserContext, nthMail, startMailHub, type MailHub } from '../support/mail.ts';
import { expect, PASSWORD, test as base, uniqueHandle } from '../support/server.ts';
import { boardHistory, takenOff, takeOff } from '../support/menu.ts';

const test = base.extend<object, { mail: MailHub }>({
  mail: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      const mail = await startMailHub({ env: { REGISTRATION: 'open', WORKSPACE_MODE: 'byo' } });
      await use(mail);
      await mail.stop();
    },
    { scope: 'worker' },
  ],
});

/** An account opened with a mail address on a hub open to anyone, signed in in `context`. */
async function opened(context: BrowserContext, mail: MailHub, handle: string): Promise<void> {
  const address = `${handle}@example.org`;
  const send = async (path: string, data: unknown) => {
    const res = await context.request.post(`${mail.server.url}${path}`, { data, headers: { origin: mail.server.url } });
    return { status: res.status(), body: await res.json().catch(() => null) };
  };
  expect((await send('/api/codes', { purpose: 'signup', address, language: 'en' })).status).toBe(202);
  const code = codeOf(await nthMail(mail.relay, address, 1));
  expect((await send('/api/codes/current/verify', { code })).status).toBe(200);
  for (let attempt = 0; ; attempt++) {
    const made = await send('/api/signup', { handle, name: handle, password: PASSWORD, language: 'en' });
    if (made.status === 201) break;
    // At most two passwords are hashed at once: wait for a turn.
    if (made.status !== 429 || attempt > 20) throw new Error(`could not open ${handle}: ${made.status} ${JSON.stringify(made.body)}`);
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
}

/** The person takes the gallery's to-do list onto their board, as the gallery's "Add to my board" does: its tile, no data. */
async function takeTodo(context: BrowserContext, mail: MailHub): Promise<void> {
  const url = mail.server.url;
  const entry = (await (await context.request.get(`${url}/api/library/st_todo?lang=en`)).json()) as { version: number };
  const taken = await context.request.post(`${url}/api/library/st_todo/take?lang=en`, { data: { version: entry.version, place: true }, headers: { origin: url } });
  expect(taken.status()).toBe(202);
}

test('a tile is removed from a board on the hub, and brought back from its history', async ({ browser, mail }) => {
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  const handle = uniqueHandle('hb');
  await opened(context, mail, handle);
  const page = await context.newPage();
  // The first board, there at once and without a workspace: empty, until the person takes a tile.
  const first = (await (await context.request.get(`${mail.server.url}/api/board`)).json()) as { widgets: Record<string, unknown>; board: { pinned: unknown[] } };
  expect(first.widgets).toEqual({});
  expect(first.board.pinned).toEqual([]);
  await takeTodo(context, mail);
  await page.goto('/');
  await expect(page.locator('.tile[data-widget="todo"] iframe')).toBeVisible();

  // Off the board first, then removed from the list of those that are off, which asks.
  // (For three seconds after a take the hub keeps its tile on the board: the page may not have shown it yet.)
  await page.waitForTimeout(3100);
  await takeOff(page.locator('.tile[data-widget="todo"]'));
  const list = await takenOff(page);
  await expect(list.getByRole('button', { name: /^Put back: / })).toBeVisible();
  await list.getByRole('button', { name: /^Remove / }).click();
  await expect(list.getByText(/for good\? Its data is kept for 7 days/)).toBeVisible();
  await list.getByRole('group').getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(list.getByText('Every tile is on the board.')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(list).toHaveCount(0);

  // The history without a workspace: the hub's own states, and "Bring back" is on.
  const panel = await boardHistory(page);
  // Newest first: the removal; the empty first board last, before the take (the arrangement may have gone before the removal, or with Done after it, changing nothing).
  await expect(panel.locator('.commit-message').first()).toHaveText('Remove widgets/todo/');
  await expect(panel.locator('.commit-message').last()).toHaveText('Initial board');
  await expect(panel.getByText(/You can restore once it is back/)).toHaveCount(0);
  const row = panel.locator('.removed-widget[data-widget="todo"]');
  await expect(row.getByRole('button', { name: /^Bring back/ })).toBeEnabled();
  await row.getByRole('button', { name: /^Bring back/ }).click();
  await expect(panel.getByText(/is back on your board\./)).toBeVisible();
  await expect(panel.locator('[data-current] .commit-message')).toHaveText(/^“.+” back to the version of \w+ \d+,( \d{4},)? \d+:\d\d [AP]M$/);
  await expect(page.locator('.tile[data-widget="todo"] iframe')).toBeVisible();
  await context.close();
});

test('a tile that needs a workspace says so on a board on the hub, and the Workspace tab says when a hand-over waits', async ({ browser, mail }) => {
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  const handle = uniqueHandle('hn');
  await opened(context, mail, handle);
  await takeTodo(context, mail);
  const url = mail.server.url;
  const post = async (method: 'POST' | 'DELETE', path: string, data: unknown) => context.request.fetch(`${url}${path}`, { method, data, headers: { origin: url } });
  // A workspace of one's own takes the board over and puts a tile with a refresh script on it; then
  // the person disconnects it for good.
  const made = await post('POST', '/api/me/workspace/token', { password: PASSWORD });
  expect(made.status()).toBe(201);
  const token = ((await made.json()) as { token: string }).token;
  const runner = { authorization: `Bearer ${token}` };
  const page = await context.newPage();
  await page.goto('/settings/workspace');
  await expect(page.getByTestId('workspace-handover')).toBeVisible();
  const handed = ((await (await context.request.get(`${url}/api/workspace/handover`, { headers: runner })).json()) as { handover: { id: string; files: Record<string, string> } }).handover;
  const board = JSON.parse(handed.files['board.json']!) as { pinned: unknown[] };
  const files = {
    ...handed.files,
    'board.json': JSON.stringify({ ...board, pinned: [...board.pinned, { widget: 'weather', x: 0, y: 8, w: 4, h: 3 }] }),
    'widgets/weather/index.html': '<!doctype html><p>weather</p>',
    'widgets/weather/widget.json': JSON.stringify({ version: 1, title: 'Weather', refresh: { command: './refresh.mjs', every: '1h' } }),
  };
  // First the hand-over as it came (its commit), then the workspace's own next commit.
  for (const [kind, data] of [['published', handed.files], ['draft', files], ['published', files]] as const) {
    const res = await context.request.put(`${url}/api/workspace/snapshot/${kind}`, { headers: { ...runner, 'x-board-handover': handed.id }, data: { commit: 'abc1234', files: data } });
    expect(res.status(), kind).toBe(200);
  }
  expect((await post('DELETE', '/api/me/workspace/token', { password: PASSWORD })).status()).toBe(200);
  await page.goto('/');
  const tile = page.locator('.tile[data-widget="weather"]');
  await expect(tile.getByRole('note')).toHaveText('This tile needs an AI of your own to stay current. It shows what it last had.');
  await expect(page.locator('.tile[data-widget="todo"] .tile-needs-workspace')).toHaveCount(0);
  await context.close();
});

test('the Workspace tab says why a hand-over waits, and what the workspace did not take, with its download', async ({ browser, mail }) => {
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  const handle = uniqueHandle('hw');
  await opened(context, mail, handle);
  await takeTodo(context, mail);
  const url = mail.server.url;
  const made = await context.request.fetch(`${url}/api/me/workspace/token`, { method: 'POST', data: { password: PASSWORD }, headers: { origin: url } });
  expect(made.status()).toBe(201);
  const runner = { authorization: `Bearer ${((await made.json()) as { token: string }).token}` };
  const page = await context.newPage();
  await page.goto('/settings/workspace');
  await expect(page.getByTestId('workspace-handover')).toBeVisible();
  // Opened at its entry by the address, that entry has the focus.
  await expect(page.getByRole('dialog').locator('nav.settings-nav').getByRole('link', { name: 'Where your AI runs', exact: true })).toBeFocused();
  const handed = ((await (await context.request.get(`${url}/api/workspace/handover`, { headers: runner })).json()) as { handover: { id: string; files: Record<string, string> } }).handover;
  const upload = (files: Record<string, string>, notTaken?: { path: string; reason: string }[]) =>
    context.request.put(`${url}/api/workspace/snapshot/published`, { headers: { ...runner, 'x-board-handover': handed.id }, data: { commit: 'abc1234', files, ...(notTaken ? { notTaken } : {}) } });
  // A published view without the to-do list's page, that does not say why.
  const without = { ...handed.files };
  delete without['widgets/todo/index.html'];
  const refused = await upload(without);
  expect(refused.status()).toBe(409);
  const waits = page.getByTestId('workspace-handover-waits');
  await expect(waits).toContainText('widgets/todo/index.html');
  await expect(waits).toContainText('it is missing on your computer');
  await expect(waits).toContainText('after 2 more tries');
  // The same, saying why: the hand-over ends, and what was not taken is kept, with its download.
  expect((await upload(without, [{ path: 'widgets/todo/index.html', reason: 'the workspace cannot publish it: a test' }])).status()).toBe(200);
  await expect(page.getByTestId('workspace-handover')).toHaveCount(0);
  const left = page.getByTestId('workspace-handover-left');
  await expect(left).toContainText('did not take these files');
  await expect(left).toContainText('widgets/todo/index.html: the workspace cannot publish it: a test');
  const href = await page.getByTestId('workspace-handover-left-download').getAttribute('href');
  const kept = (await (await context.request.get(`${url}${href}`)).json()) as { files: { path: string; text: string }[] };
  expect(kept.files[0]!.text).toBe(handed.files['widgets/todo/index.html']);
  await context.close();
});

test('on a board on the hub, a gallery card with a script says it needs a workspace before the press, and leads to the way to one', async ({ browser, mail }) => {
  const context = await newBrowserContext(browser, mail.server, { viewport: { width: 1280, height: 900 } });
  try {
    await opened(context, mail, uniqueHandle('hg'));
    const page = await context.newPage();
    await page.goto('/gallery');
    const weather = page.locator('article.gallery-card[data-entry="st_weather"]');
    await expect(weather.getByTestId('gallery-needs-workspace')).toHaveText('Needs your AI');
    await expect(weather.getByRole('button', { name: 'Add to my board' })).toHaveCount(0);
    await expect(weather.getByRole('button', { name: 'Start from this' })).toHaveCount(0);
    // A starter without a script is taken as before.
    const todo = page.locator('article.gallery-card[data-entry="st_todo"]');
    await expect(todo.getByTestId('gallery-needs-workspace')).toHaveCount(0);
    await expect(todo.getByRole('button', { name: 'Add to my board' })).toBeVisible();
    await weather.getByRole('button', { name: 'Connect your AI first' }).click();
    await expect(page).toHaveURL(/\/settings\/workspace$/);
    const settings = page.getByRole('dialog', { name: 'Where your AI runs' });
    await expect(settings.getByText('Your board and its ready-made tiles work without an AI. To use one, choose where it runs.')).toBeVisible();
  } finally {
    await context.close();
  }
});
