// Server mode end to end: accounts, boards from uploaded snapshots,
// draft and published, history and restore, refresh, and isolation between users. A fake runner
// (support/fake-runner.ts) plays the workspace.

import { apiCall, boardFiles, createAccount, expect, frame, PASSWORD, pinned, test, uniqueHandle } from '../support/server.ts';
import { boardHistory, chooseInMenu, menuEntry, noticeOf, openNotices, openSetting, tileMenuEntry, workspaceOffline } from '../support/menu.ts';

test('an invite leads to an account, its first visit and a board served from an uploaded snapshot', async ({ page, server, world }) => {
  const handle = uniqueHandle('ann');
  const link = server.admin('invite');
  expect(link).toMatch(new RegExp(`^${server.url}/invite/[A-Za-z0-9_-]{43}$`));

  await page.goto(link);
  await expect(page.getByRole('heading', { name: "You're invited" })).toBeVisible();
  // A handle is suggested from the name; the person may type another.
  await page.getByLabel('Your name').fill('Ann Example');
  await expect(page.getByRole('textbox', { name: /^Your handle/ })).toHaveValue('ann');
  await page.getByRole('textbox', { name: /^Your handle/ }).fill(handle);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create my board' }).click();

  // The first visit: Ann goes on without an AI.
  await expect(page).toHaveURL(`${server.url}/welcome`);
  await page.getByRole('button', { name: "I don't have any of these" }).click();
  await page.getByRole('button', { name: 'Go to my board' }).click();
  await expect(page).toHaveURL(`${server.url}/`);
  await expect(page.getByRole('button', { name: 'Account: Ann Example' })).toBeVisible();
  // The workspace has not connected yet: the First steps card says so, and only the card; the chat
  // that nobody could answer stays closed, and the tiles can be chosen already.
  await expect(page.getByTestId('first-steps')).toContainText('Your workspace is being set up, which takes about a minute. You can choose already.');
  await expect(page.getByTestId('first-steps').getByRole('button', { name: 'Continue to the suggestions' })).toBeVisible();
  await expect(page.getByRole('complementary', { name: 'Chat' })).toHaveCount(0);
  await expect(page.getByTestId('workspace-wait')).toHaveCount(0);
  await workspaceOffline(page, false);

  // The runner uploads, and the open page follows without a reload.
  const runner = world.runner(handle);
  await runner.commit('Initial board', boardFiles(1));
  await runner.putData('echo', { text: 'hello from the runner' });
  await expect(page.locator('.board-title')).toHaveText('Snapshot board 1');
  await expect(frame(page, 'echo').locator('#value')).toHaveText('hello from the runner');
  await expect(frame(page, 'version').locator('#version')).toHaveText('version 1');
  // Widget frames come from the widget origin, with a signed address for this user and view.
  const src = await page.locator(`${pinned('echo')} iframe`).getAttribute('src');
  expect(src).toMatch(new RegExp(`^${server.widgetOrigin}/w/${handle}/echo/\\?v=draft&t=\\d+\\.[A-Za-z0-9_-]{43}&locale=en(-[A-Za-z0-9]+)*#view=cover$`));

  // The invite worked once.
  const again = await page.context().browser()!.newPage();
  await again.goto(link);
  await expect(again.getByRole('heading', { name: "This invitation doesn't work" })).toBeVisible();
  await again.close();
});

test('the owner sees the draft, can look at the published board, and sees when both agree', async ({ world }) => {
  const { runner, page } = await world.user('dora');
  await page.goto('/');
  await expect(frame(page, 'version').locator('#version')).toHaveText('version 1');
  await expect(await menuEntry(page, 'View published')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // The agent saves a file: the draft changes, the latest commit does not; the account's menu offers the published board.
  await runner.edit(boardFiles(2));
  await expect(frame(page, 'version').locator('#version')).toHaveText('version 2');
  await expect(page.locator('.board-title')).toHaveText('Snapshot board 2');
  await chooseInMenu(page, 'View published');
  await expect(page.getByText('You are looking at the published board')).toBeVisible();
  await expect(frame(page, 'version').locator('#version')).toHaveText('version 1');
  await expect(page.locator('.board-title')).toHaveText('Snapshot board 1');
  expect(await page.locator(`${pinned('version')} iframe`).getAttribute('src')).toContain('?v=published&');

  await page.getByRole('button', { name: 'Back to your draft' }).click();
  await expect(frame(page, 'version').locator('#version')).toHaveText('version 2');

  // The agent commits: nothing is unpublished any more.
  await runner.commit('Show version 2', boardFiles(2));
  await expect.poll(async () => ((await (await page.request.get('/api/board')).json()) as { hasUnpublishedChanges: boolean }).hasUnpublishedChanges).toBe(false);
  await expect(await menuEntry(page, 'View published')).toHaveCount(0);
});

test('the history lists the commits, and a restore makes a new commit with the old state', async ({ world }) => {
  const { runner, page } = await world.user('hugo', { answerDelayMs: 700 });
  const hour = 3600_000;
  runner.commits = [];
  const first = await runner.commit('Initial board', boardFiles(1), new Date(Date.now() - 3 * 24 * hour).toISOString(), 'Board setup');
  await runner.commit('Add the version widget', boardFiles(2), new Date(Date.now() - 2 * hour).toISOString());
  await runner.commit('Show version 3', boardFiles(3));

  await page.goto('/');
  await expect(frame(page, 'version').locator('#version')).toHaveText('version 3');
  const panel = await boardHistory(page);
  await expect(panel.locator('.commit-message')).toHaveText(['Show version 3', 'Add the version widget', 'Initial board']);
  await expect(panel.locator('.commit-meta time')).toHaveText(['just now', '2 hours ago', '3 days ago']);
  await expect(panel.locator('[data-current] .badge')).toHaveText('Current');

  // Offline: restoring needs the workspace.
  await expect(panel.getByText(/Your workspace is offline/)).toBeVisible();
  const oldest = panel.locator(`[data-sha="${first.sha}"]`);
  await oldest.hover();
  await expect(oldest.getByRole('button', { name: 'Restore' })).toBeDisabled();

  await runner.connect();
  await expect(panel.getByText(/Your workspace is offline/)).toHaveCount(0);
  await workspaceOffline(page, false);

  await oldest.hover();
  await oldest.getByRole('button', { name: 'Restore' }).click();
  await expect(oldest.getByText('Restore the board to this version?')).toBeVisible();
  await oldest.getByRole('button', { name: 'Restore this version' }).click();
  await expect(oldest.getByText('Restoring…')).toBeVisible();

  // The runner restored: a new commit on top, history kept, the board back at version 1.
  await expect(panel.locator('[data-current] .commit-message')).toHaveText(/^Back to the version of \w+ \d+, \d+:\d\d [AP]M$/);
  await expect(panel.locator('[data-current] .commit-meta')).toContainText('· you');
  await expect(panel.locator('.commit')).toHaveCount(4);
  await expect(panel.getByText(/^Restored the version from/)).toBeVisible();
  await expect(frame(page, 'version').locator('#version')).toHaveText('version 1');
  expect(((await (await page.request.get('/api/board')).json()) as { hasUnpublishedChanges: boolean }).hasUnpublishedChanges).toBe(false);
  expect(runner.received).toEqual([{ id: expect.any(String), type: 'restore', sha: first.sha }]);
  expect(runner.answered).toEqual([{ id: runner.received[0]!.id, ok: true, message: '' }]);
});

test('a tile shows its refresh status, and the owner can refresh it', async ({ world }) => {
  const minute = 60_000;
  const { runner, page } = await world.user('rita', {
    answerDelayMs: 500,
    async onRefresh(widget, r) {
      const now = new Date().toISOString();
      await r.putData(widget, { temp: 21 });
      await r.uploadRefreshStatus({
        [widget]: { ok: true, lastRun: now, lastSuccess: now, nextRun: new Date(Date.now() + 15 * minute).toISOString(), message: '' },
      });
      return { ok: true };
    },
  });
  await runner.uploadRefreshStatus({
    weather: {
      ok: false,
      lastRun: new Date(Date.now() - 10 * minute).toISOString(),
      lastSuccess: new Date(Date.now() - 120 * minute).toISOString(),
      nextRun: new Date(Date.now() + 5 * minute).toISOString(),
      message: 'TypeError: fetch failed\n    at refresh.mjs:12:5',
    },
  });

  await page.goto('/');
  const tile = page.locator(pinned('weather'));
  await expect(tile.locator('.tile-refresh')).toHaveText('Refresh failed');
  // One strip in the page's words; the script's own words are in the tile's menu, under how current it is.
  await expect(tile.locator('.tile-refresh-error')).toHaveText('The last refresh failed.Details');
  await expect(tile).not.toContainText('TypeError');
  const words = page.getByRole('menu', { name: 'More for Weather' }).getByTestId('tile-note');
  await tile.getByRole('button', { name: 'More for Weather' }).click();
  await expect(words).toHaveText(['Refresh failed', 'TypeError: fetch failed\n    at refresh.mjs:12:5']);
  await page.keyboard.press('Escape');
  // Tiles without a refresh script show nothing of this.
  await expect(page.locator(`${pinned('echo')} .tile-refresh`)).toHaveCount(0);

  // Run now, from the tile's menu: not while the workspace is away.
  const button = await tileMenuEntry(tile, 'Run the refresh script now');
  await expect(button).toBeDisabled();
  await expect(button).toHaveAttribute('title', 'Your workspace is offline');
  await page.keyboard.press('Escape');
  await runner.connect();
  await expect(await tileMenuEntry(tile, 'Run the refresh script now')).toBeEnabled();
  await button.click();
  await expect(tile.locator('.tile-refresh')).toHaveText('Refreshing…');
  await expect(tile.locator('.tile-refresh')).toHaveText('Updated just now');
  await expect(tile.locator('.tile-refresh-error')).toHaveCount(0);
  await expect(frame(page, 'weather').locator('#temp')).toHaveText('21');
  expect(runner.received.map((t) => [t.type, t.widget])).toEqual([['refresh', 'weather']]);

  // The workspace goes away: the bell says so and the board keeps working.
  await runner.disconnect();
  await workspaceOffline(page, true);
  await expect(page.getByTestId('notices-button')).toHaveAttribute('data-dot', 'problem', { timeout: 10_000 });
  await expect(noticeOf(await openNotices(page), 'workspace-offline').locator('.notice-title')).toHaveText('Your workspace is offline');
  await expect(frame(page, 'weather').locator('#temp')).toHaveText('21');
});

test('signing in and out', async ({ page, server }) => {
  const handle = uniqueHandle('sam');
  await createAccount(server, handle, 'Sam Example');
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  // The page's brand is APP_NAME, here the default.
  await expect(page.locator('.auth-brand-name')).toHaveText('Tilee');
  // Nothing of the board is reachable before signing in.
  expect((await page.request.get('/api/board')).status()).toBe(401);

  await page.getByLabel('Handle').fill(handle);
  await page.getByLabel('Password').fill('not the password');
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('alert')).toHaveText("That handle and password don't match.");

  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('button', { name: 'Account: Sam Example' })).toBeVisible();
  const cookie = (await page.context().cookies()).find((c) => c.name === 'board_session');
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });

  await page.getByRole('button', { name: 'Account: Sam Example' }).click();
  await expect(page.getByRole('menu')).toContainText(`@${handle}`);
  await chooseInMenu(page, 'Sign out');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  expect((await page.context().cookies()).filter((c) => c.name === 'board_session')).toEqual([]);
  expect((await page.request.get('/api/board')).status()).toBe(401);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
});

test('a reset link sets a new password', async ({ page, server }) => {
  const handle = uniqueHandle('rex');
  await createAccount(server, handle, 'Rex');
  const link = server.admin('reset-password', handle);
  await page.goto(link);
  await expect(page.getByRole('heading', { name: 'Set a new password' })).toBeVisible();
  await expect(page.getByText(`@${handle}`)).toBeVisible();
  await page.getByLabel('New password').fill('a much better password');
  await page.getByRole('button', { name: 'Set password and sign in' }).click();
  await expect(page.getByRole('button', { name: 'Account: Rex' })).toBeVisible();
  // From a client without the page's cookie: the old password is gone, the new one works.
  const signIn = (password: string) =>
    fetch(`${server.url}/api/session`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ login: handle, password }) });
  expect((await signIn(PASSWORD)).status).toBe(401);
  expect((await signIn('a much better password')).status).toBe(200);
  // The link worked once.
  await page.goto(link);
  await expect(page.getByRole('heading', { name: "This link doesn't work" })).toBeVisible();
});

test("a second user cannot read the first user's board, data or widget documents", async ({ world, server }) => {
  const alice = await world.user('alice');
  await alice.runner.putData('echo', { text: 'alice only' });
  await alice.page.goto('/');
  await expect(frame(alice.page, 'echo').locator('#value')).toHaveText('alice only');
  const aliceBoard = await (await alice.page.request.get('/api/board')).json();

  const bobHandle = uniqueHandle('bob');
  await createAccount(server, bobHandle);
  const bob = await world.page(bobHandle);
  await bob.goto('/');
  // His workspace has never connected.
  await expect(bob.getByTestId('workspace-wait')).toBeVisible();
  await expect(bob.locator('.board-title')).not.toHaveText(/Snapshot board/);

  // The API acts for the signed-in user only; nothing in the request can name another user.
  expect((await bob.request.get('/api/data/echo')).status()).toBe(404);
  expect((await bob.request.get(`/api/data/echo?user=${alice.handle}`)).status()).toBe(404);
  expect((await bob.request.get(`/api/board?user=${alice.handle}`)).ok()).toBe(true);
  expect((await (await bob.request.get(`/api/board?user=${alice.handle}`)).json()).user).toBe(bobHandle);

  // Bob's own board has a widget of the same name, with his own (empty) data.
  const bobRunner = world.runner(bobHandle);
  await bobRunner.commit('Initial board', boardFiles(1));
  await expect(frame(bob, 'echo').locator('#value')).toHaveText('no data');
  const bobBoard = await (await bob.request.get('/api/board')).json();

  // Alice's widget documents need a token made for them: none, or Bob's, is refused.
  const aliceEcho = new URL(aliceBoard.widgets.echo.url);
  const bobEcho = new URL(bobBoard.widgets.echo.url);
  const withToken = (t: string | null) => `${aliceEcho.origin}${aliceEcho.pathname}?v=draft${t === null ? '' : `&t=${t}`}`;
  for (const url of [withToken(null), withToken(bobEcho.searchParams.get('t'))]) {
    const res = await bob.request.get(url);
    expect(res.status(), url).toBe(403);
    expect(await res.text()).not.toContain('board.onData');
  }
  const opened = await bob.goto(withToken(bobEcho.searchParams.get('t')));
  expect(opened?.status()).toBe(403);
});

test('a click on a link in a widget opens a new tab; a script without a click cannot', async ({ world }) => {
  const { handle, runner, page } = await world.user('lena');
  const context = page.context();
  await context.route('https://example.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Example</title><p>external</p>' }),
  );
  await page.goto('/');
  const linker = frame(page, 'linker');
  await expect(linker.locator('#out')).toBeVisible();

  const popup = context.waitForEvent('page');
  await linker.locator('#out').click();
  const tab = await popup;
  await tab.waitForURL('https://example.com/from-widget');
  expect(await tab.evaluate(() => window.opener)).toBeNull();
  expect(await tab.evaluate(() => document.referrer)).toBe('');
  await tab.close();
  // The board and the widget stayed where they were.
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator(pinned('linker'))).toHaveAttribute('data-state', 'ok');

  // A link inside the widget's own document still scrolls, and opens nothing.
  await linker.locator('#inside').click();
  await page.waitForTimeout(300);
  expect(context.pages()).toHaveLength(1);
  await expect(page.locator(pinned('linker'))).toHaveAttribute('data-state', 'ok');

  // On a fresh page nobody has clicked: the widget tries by message and by a scripted click.
  await runner.putData('linker', { auto: true });
  const fresh = await world.page(handle);
  await fresh.context().route('https://example.com/**', (route) => route.fulfill({ status: 200, body: 'external' }));
  let opened = 0;
  fresh.context().on('page', () => (opened += 1));
  await fresh.goto('/');
  await expect(frame(fresh, 'linker').locator('#sent')).toHaveText('sent');
  await fresh.waitForTimeout(1500);
  expect(opened).toBe(0);
  expect(fresh.context().pages()).toHaveLength(1);
  await expect(fresh.locator(pinned('linker'))).toHaveAttribute('data-state', 'ok');
});


test('a new password signs the user out of a board left open elsewhere, without endless retries', async ({ page, world, server }) => {
  const { handle, page: device } = await world.user('nina');
  await device.goto('/');
  await expect(device.locator('.conn')).toHaveAttribute('data-connection', 'live');
  await expect(frame(device, 'version').locator('#version')).toHaveText('version 1');
  const streamRequests: string[] = [];
  device.on('request', (req) => {
    if (new URL(req.url()).pathname === '/api/events') streamRequests.push(req.url());
  });

  // On another device, the user sets a new password from a reset link.
  await page.goto(server.admin('reset-password', handle));
  await page.getByLabel('New password').fill('another good password');
  await page.getByRole('button', { name: 'Set password and sign in' }).click();
  await expect(page.getByRole('button', { name: `Account: ${handle}` })).toBeVisible();

  // The open board loses its stream, its reconnect is refused, and it asks to sign in.
  await expect(device.getByRole('heading', { name: 'Sign in' })).toBeVisible({ timeout: 10_000 });
  const attempts = streamRequests.length;
  await device.waitForTimeout(4000);
  expect(streamRequests.length).toBe(attempts);
  await expect(device.getByRole('heading', { name: 'Sign in' })).toBeVisible();

  // The new password works there; the device that set it stayed signed in.
  await device.getByLabel('Handle').fill(handle);
  await device.getByLabel('Password').fill('another good password');
  await device.getByRole('button', { name: 'Sign in' }).click();
  await expect(frame(device, 'version').locator('#version')).toHaveText('version 1');
  await expect(device.locator('.conn')).toHaveAttribute('data-connection', 'live');
  await expect(page.getByRole('button', { name: `Account: ${handle}` })).toBeVisible();
});

// After its event stream was down, the page loads again what an event would have loaded meanwhile:
// here the page settings and the models' internet levels, each open in a page of its own.
test('views open while the event stream was down show what changed meanwhile once it is back', async ({ world, server }) => {
  const { page, runner } = await world.user('rsy');
  await runner.connect();
  const context = page.context();
  // The pages keep their event streams, so that the test can drop a live one as a lost network would.
  await context.addInitScript(() => {
    const Native = window.EventSource;
    const streams: EventSource[] = [];
    (window as unknown as { dropEvents: () => void }).dropEvents = () => {
      for (const stream of streams.splice(0)) {
        stream.close();
        stream.dispatchEvent(new Event('error'));
      }
    };
    window.EventSource = class extends Native {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        streams.push(this);
      }
    };
  });
  let cut = false;
  await context.route('**/api/events', (route) => (cut ? route.abort('internetdisconnected') : route.continue()));

  await page.goto('/');
  await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
  await openSetting(page, 'Page settings');
  const show = page.getByRole('dialog', { name: 'Page settings' }).getByRole('checkbox', { name: 'Show my page' });
  await expect(show).not.toBeChecked();
  const other = await context.newPage();
  await other.goto('/');
  await expect(other.locator('.conn')).toHaveAttribute('data-connection', 'live');
  await openSetting(other, 'Look');
  await openSetting(other, 'Models and internet');
  const assistant = other.locator('dialog.settings-dialog').getByTestId('internet-settings').getByRole('radiogroup', { name: 'Internet for Assistant' });
  await expect(assistant.getByRole('radio', { name: /^Search\s*default/ })).toBeChecked();

  // Both streams drop, and while they are down the page is switched on and the assistant's internet off.
  cut = true;
  for (const p of [page, other]) {
    await p.evaluate(() => (window as unknown as { dropEvents: () => void }).dropEvents());
    await expect(p.locator('.conn')).not.toHaveAttribute('data-connection', 'live');
  }
  expect(await apiCall(page, server, 'PUT', '/api/me/page', { enabled: true })).toBe(200);
  expect(await apiCall(page, server, 'PUT', '/api/agents/models', { internet: { assistant: 'off' } })).toBe(200);
  await expect(show).not.toBeChecked();

  // The streams come back: both views show what changed.
  cut = false;
  for (const p of [page, other]) await expect(p.locator('.conn')).toHaveAttribute('data-connection', 'live', { timeout: 15_000 });
  await expect(show).toBeChecked();
  await expect(assistant.getByRole('radio', { name: /^Off/ })).toBeChecked();
});
