// Pages end to end, with two or three users and fake runners: a page
// seen signed out and signed in, "on my page" switched on and off while a stranger looks, the page
// switched off, an arrangement of the page's own, and putting a widget from a page or from "Shared
// with me" on one's own board and taking it off again, without a reload, each after the step that
// says whose page it is, in English and German, with keys and on a phone.

import type { Page } from '@playwright/test';
import { de } from '../../shell/src/i18n/de.ts';
import { apiCall, boardFiles, expect, isSamePage, markPage, pinned, test, type World } from '../support/server.ts';
import { chooseInMenu, chooseToAdd, moreWays, openSetting, takenOff, takeOff, tileMenuEntry } from '../support/menu.ts';

/** The step before another account's widget goes on the board, as the page says it. */
const PAGE_SENTENCE = 'This tile comes from {name}, who may be able to see what you type into it. Only add it if you trust them.';
const catalog: Record<string, string> = de;
const say = (lang: 'en' | 'de', key: string, values: Record<string, string> = {}) =>
  (lang === 'de' ? (catalog[key] ?? `(no German for ${key})`) : key).replace(/\{(\w+)\}/g, (_, name: string) => values[name] ?? `{${name}}`);

/** Confirms the step before another account's widget comes onto the board. */
async function confirmPut(page: Page, button = 'Put on my board'): Promise<void> {
  const dialog = page.locator('dialog.place-dialog');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: button }).click();
  await expect(dialog).toHaveCount(0);
}

/** Alice's board, with her page on and her line of text. */
async function alicePage(world: World) {
  const alice = await world.user('alice', { name: 'Alice Example' });
  await alice.runner.putData('echo', { text: 'hello from the page' });
  await alice.runner.connect();
  return alice;
}

async function setPage(page: Page, url: string, settings: Record<string, unknown>): Promise<void> {
  const res = await page.request.fetch(`${url}/api/me/page`, { method: 'PUT', headers: { origin: url, 'content-type': 'application/json' }, data: JSON.stringify(settings) });
  expect(res.status()).toBe(200);
}

async function share(page: Page, url: string, widget: string, audience: { lists?: string[]; page?: boolean }): Promise<void> {
  const data = { lists: (audience.lists ?? []).map((id) => ({ id, access: 'view' })), instance: false, page: audience.page ?? false };
  const res = await page.request.fetch(`${url}/api/shares/${widget}`, { method: 'PUT', headers: { origin: url, 'content-type': 'application/json' }, data: JSON.stringify(data) });
  expect(res.status()).toBe(200);
}

const tile = (page: Page, widget: string) => page.locator(`.tile-page[data-widget="${widget}"]`);

test('a page shows a stranger what is on it, and a list member more', async ({ world, server }) => {
  const alice = await alicePage(world);
  await setPage(alice.page, server.url, { enabled: true, about: 'Notes from the garden' });
  await share(alice.page, server.url, 'echo', { page: true });
  const bob = await world.user('bob', { name: 'Bob Example' });
  const list = await (await alice.page.request.post('/api/lists', { headers: { origin: server.url }, data: { name: 'Family' } })).json();
  expect((await alice.page.request.put(`/api/lists/${list.id}/members/${bob.handle}`, { headers: { origin: server.url } })).status()).toBe(200);
  await share(alice.page, server.url, 'version', { lists: [list.id] });

  // A browser that has never signed in.
  const stranger = await world.anonymous();
  const response = await stranger.goto(`/${alice.handle}`);
  expect(response?.headers()['x-robots-tag']).toBe('noindex, nofollow');
  await expect(stranger.locator('.page-name')).toContainText('Alice Example');
  await expect(stranger.locator('.page-handle')).toHaveText(`@${alice.handle}`);
  await expect(stranger.locator('.page-about-line')).toHaveText('Notes from the garden');
  await expect(stranger.locator('.page-made')).toHaveText('Made by someone on Tilee');
  await expect(tile(stranger, 'echo')).toBeVisible();
  await expect(stranger.frameLocator('.tile-page[data-widget="echo"] iframe').locator('#value')).toHaveText('hello from the page');
  await expect(stranger.locator('.tile-page')).toHaveCount(1);
  // Nothing of the board's own controls, and nothing else of the board.
  await expect(stranger.locator('.notices, .chat-button, .history-button, .today, .account-button')).toHaveCount(0);
  expect(await stranger.content()).not.toContain('Snapshot board');
  await expect(stranger.locator('.place-put')).toHaveCount(0);
  await expect(stranger.locator('.conn')).toHaveAttribute('data-connection', 'live');
  // Live, for a stranger too.
  await markPage(stranger);
  await alice.runner.putData('echo', { text: 'changed live' });
  await expect(stranger.frameLocator('.tile-page[data-widget="echo"] iframe').locator('#value')).toHaveText('changed live');

  // Bob, on Family, sees the list's widget too, and can put a widget on his own board.
  await bob.runner.connect();
  await bob.page.goto(`/${alice.handle}`);
  await expect(bob.page.locator('.tile-page')).toHaveCount(2);
  await expect(tile(bob.page, 'version')).toBeVisible();
  await expect(bob.page.frameLocator('.tile-page[data-widget="version"] iframe').locator('#version')).toHaveText('version 1');
  // The stranger still sees one.
  await expect(stranger.locator('.tile-page')).toHaveCount(1);
  expect(await isSamePage(stranger)).toBe(true);

  // At phone width the page stacks, and nothing scrolls sideways.
  await stranger.setViewportSize({ width: 390, height: 844 });
  expect(await stranger.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('"on my page" switched on and off reaches an open page at once, and so does switching the page off', async ({ world, server }) => {
  const alice = await alicePage(world);
  await setPage(alice.page, server.url, { enabled: true });
  const stranger = await world.anonymous();
  await stranger.goto(`/${alice.handle}`);
  await expect(stranger.getByText('Alice Example hasn’t put anything on this page yet.')).toBeVisible();
  await markPage(stranger);

  // Alice ticks "On my page" in the share dialog.
  await alice.page.goto('/');
  const echo = alice.page.locator(pinned('echo'));
  await (await tileMenuEntry(echo, 'Share')).click();
  const dialog = alice.page.getByRole('dialog', { name: 'Share “Echo”' });
  // The page is one of the ways that few need: closed at first.
  await expect(dialog.getByRole('checkbox', { name: /On my page/ })).toHaveCount(0);
  await moreWays(dialog);
  await expect(dialog.getByText(`Anyone who opens localhost:${new URL(server.url).port}/${alice.handle}`)).toBeVisible();
  await dialog.getByRole('checkbox', { name: /On my page/ }).check();
  await expect(alice.page.locator(`${pinned('echo')} .share-badge`)).toHaveAttribute('title', /everyone who opens your page/);
  await expect(tile(stranger, 'echo')).toBeVisible();
  await expect(stranger.frameLocator('.tile-page[data-widget="echo"] iframe').locator('#value')).toHaveText('hello from the page');

  // Off again: gone from the open page, without a reload.
  await dialog.getByRole('checkbox', { name: /On my page/ }).uncheck();
  await expect(tile(stranger, 'echo')).toHaveCount(0);
  await dialog.getByRole('checkbox', { name: /On my page/ }).check();
  await expect(tile(stranger, 'echo')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  // The page switched off in the settings: the open page says there is none, like an unknown handle.
  await openSetting(alice.page, 'Your page');
  const settings = alice.page.getByRole('dialog', { name: 'Your page' });
  await expect(settings.getByRole('switch', { name: 'Show my page' })).toBeChecked();
  await settings.getByRole('switch', { name: 'Show my page' }).uncheck();
  await expect(stranger.getByRole('heading', { name: 'There’s no page at this address' })).toBeVisible();
  expect(await isSamePage(stranger)).toBe(true);
  const unknown = await world.anonymous();
  await unknown.goto('/nobody-here');
  await expect(unknown.getByRole('heading', { name: 'There’s no page at this address' })).toBeVisible();
  await expect(unknown.locator('.status-text')).toHaveText(await stranger.locator('.status-text').innerText());
});

test('the page can have an arrangement of its own, and the owner looks at it as others do', async ({ world, server }) => {
  const alice = await alicePage(world);
  await setPage(alice.page, server.url, { enabled: true });
  await share(alice.page, server.url, 'echo', { page: true });
  await share(alice.page, server.url, 'version', { page: true });
  const stranger = await world.anonymous();
  await stranger.goto(`/${alice.handle}`);
  await expect(stranger.locator('.tile-page')).toHaveCount(2);
  const cellOf = (widget: string) => stranger.locator('.cell', { has: stranger.locator(`.tile-page[data-widget="${widget}"]`) });
  // The board's order: echo at column 1, version at column 5.
  await expect(cellOf('version')).toHaveAttribute('style', /--x: 5/);

  // Alice opens her page: "view as", and the way to arrange it.
  await alice.page.goto(`/${alice.handle}`);
  await expect(alice.page.getByRole('combobox', { name: 'View as' })).toHaveValue('public');
  await alice.page.getByRole('link', { name: 'Arrange' }).click();
  await expect(alice.page.getByRole('region', { name: 'Arranging the page' })).toBeVisible();
  // Linker and weather are not shared, so the page tray offers nothing of them; the grid shows the page's tiles.
  await expect(alice.page.locator('.arrange-layer')).toHaveCount(2);
  const version = alice.page.locator('.arrange-layer[data-widget="version"]');
  await version.focus();
  await alice.page.keyboard.press('ArrowDown');
  await alice.page.keyboard.press('ArrowDown');
  for (let i = 0; i < 4; i++) await alice.page.keyboard.press('ArrowLeft');
  await alice.page.getByRole('button', { name: 'Done' }).click();
  const edit = await alice.runner.waitForTrigger('board-edit', (t) => t.page !== undefined);
  expect(edit.page?.pinned.find((e) => e.widget === 'version')).toMatchObject({ x: 0, y: 2 });
  await expect.poll(() => alice.runner.head?.message).toBe('Rearrange the page');
  // The board itself did not move.
  expect(JSON.parse(alice.runner.head?.files['board.json'] ?? '{}').pinned).toEqual(JSON.parse(boardFiles(1)['board.json']!).pinned);
  // The stranger's open page follows: version now below echo.
  await expect(cellOf('version')).toHaveAttribute('style', /--x: 1;.*--y: 3/);

  // "Use the board's order" takes the page's own arrangement away.
  await chooseInMenu(alice.page, 'Arrange');
  await alice.page.getByRole('radio', { name: 'Page' }).check();
  await alice.page.getByRole('button', { name: 'Use the board’s order' }).click();
  await alice.runner.waitForTrigger('board-edit', (t) => t.page === null);
  await expect(cellOf('version')).toHaveAttribute('style', /--x: 5/);
});

test('a widget from a page or from "Shared with me" goes on the board and off again without a reload', async ({ world, server }) => {
  const alice = await alicePage(world);
  await setPage(alice.page, server.url, { enabled: true });
  await share(alice.page, server.url, 'echo', { page: true });
  const bob = await world.user('bob', { name: 'Bob Example' });
  // A list, not everyone: the hub of this worker is shared with other tests.
  const list = await (await alice.page.request.post('/api/lists', { headers: { origin: server.url }, data: { name: 'Neighbours' } })).json();
  expect((await alice.page.request.put(`/api/lists/${list.id}/members/${bob.handle}`, { headers: { origin: server.url } })).status()).toBe(200);
  await share(alice.page, server.url, 'version', { lists: [list.id] });
  await bob.runner.connect();
  const board = await world.page(bob.handle);
  await board.goto('/');
  await expect(board.locator('.conn')).toHaveAttribute('data-connection', 'live');
  await markPage(board);

  // From Alice's page.
  await bob.page.goto(`/${alice.handle}`);
  const put = tile(bob.page, 'echo').getByRole('button', { name: 'Put Echo on my board' });
  await put.click();
  await confirmPut(bob.page);
  await expect(tile(bob.page, 'echo').getByText('On your board')).toBeVisible();
  const ref = `@${alice.handle}/echo`;
  const edit = await bob.runner.waitForTrigger('board-edit', (t) => Boolean(t.layout?.pinned.some((e) => e.widget === ref)));
  // The first free spot, at the widget's own size.
  expect(edit.layout?.pinned.find((e) => e.widget === ref)).toEqual({ widget: ref, x: 6, y: 2, w: 4, h: 2 });
  // Bob's open board shows it without a reload, with Alice's name on it.
  const placed = board.locator(pinned(ref));
  await expect(placed).toHaveAttribute('data-state', 'ok');
  await expect(placed.locator('.tile-owner-name')).toHaveText('Alice Example');
  await expect(board.frameLocator(`${pinned(ref)} iframe`).locator('#value')).toHaveText('hello from the page');
  expect(await isSamePage(board)).toBe(true);
  // Taken off from the page again.
  await tile(bob.page, 'echo').getByRole('button', { name: 'Take Echo off your board' }).click();
  await expect(placed).toHaveCount(0);
  await expect(tile(bob.page, 'echo').getByRole('button', { name: 'Put Echo on my board' })).toBeVisible();

  // From "Shared with me".
  await chooseToAdd(board, 'shared');
  const group = board.getByRole('region', { name: 'Shared by Alice Example' });
  await group.getByRole('button', { name: 'Put Version on my board' }).click();
  await confirmPut(board);
  await expect(group.getByText('On your board')).toBeVisible();
  await board.locator('.back-link').click();
  await expect(board.locator(pinned(`@${alice.handle}/version`))).toHaveAttribute('data-state', 'ok');

  // Taken off in its menu; the list of the "+" is for the person's own tiles and says where this one is.
  await takeOff(board.locator(pinned(`@${alice.handle}/version`)));
  const off = await takenOff(board);
  await expect(off.getByRole('button', { name: /Version/ })).toHaveCount(0);
  await board.keyboard.press('Escape');
  await expect(off).toHaveCount(0);
  await chooseToAdd(board, 'shared');
  await group.getByRole('button', { name: 'Put Version on my board' }).click();
  await confirmPut(board);
  await board.locator('.back-link').click();
  await expect(board.locator(pinned(`@${alice.handle}/version`))).toBeVisible();
  expect(await isSamePage(board)).toBe(true);

  // A reference to something that is not shared is refused like one that does not exist.
  const unshared = await apiCall(board, server, 'PUT', '/api/layout', { pinned: [{ widget: `@${alice.handle}/linker`, x: 0, y: 0, w: 4, h: 2 }] });
  const missing = await apiCall(board, server, 'PUT', '/api/layout', { pinned: [{ widget: `@${alice.handle}/nothing`, x: 0, y: 0, w: 4, h: 2 }] });
  expect(unshared).toBe(400);
  expect(missing).toBe(400);
});

// The owner who opens the address of their own page while it is off
// sees that it is off, that nobody else can see it, how many widgets wait on it, and the way to the
// page settings. Everyone else gets the answer of an unknown handle, and learns nothing from the
// page: it asks only the visitor's own session, and only the owner's paths for the owner.

const OFF_SENTENCE = 'Only you can see it. For everyone else, there’s no page at this address.';

for (const lang of ['en', 'de'] as const) {
  test(`[${lang}] before another account's widget goes on the board, a step says who wrote its page and that a page can pass on what is put into it`, async ({ world, server }) => {
    const alice = await alicePage(world);
    await setPage(alice.page, server.url, { enabled: true });
    await share(alice.page, server.url, 'echo', { page: true });
    const bob = await world.user(`bob-${lang}-`, { name: 'Bob Example', viewport: { width: 390, height: 844 }, touch: true });
    expect(await apiCall(bob.page, server, 'PUT', '/api/me', { language: lang })).toBe(200);
    await bob.runner.connect();
    await bob.page.goto(`/${alice.handle}`);
    const put = tile(bob.page, 'echo').getByRole('button', { name: say(lang, 'Put {title} on my board', { title: 'Echo' }) });
    // With the keyboard: the step opens, says it, and Escape takes nothing.
    await put.focus();
    await bob.page.keyboard.press('Enter');
    const dialog = bob.page.locator('dialog.place-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('heading', { name: say(lang, 'Before you put “{title}” on your board', { title: 'Echo' }) })).toBeVisible();
    await expect(dialog.getByTestId('place-sentence')).toHaveText(say(lang, PAGE_SENTENCE, { name: 'Alice Example' }));
    // On a phone it fits, and nothing scrolls sideways.
    const box = await dialog.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= 390).toBe(true);
    expect(await bob.page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await bob.page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(put).toBeFocused();
    await bob.page.waitForTimeout(300);
    expect(bob.runner.received.filter((t) => t.type === 'board-edit')).toEqual([]);
    // Again, and put there with the keyboard.
    await bob.page.keyboard.press('Enter');
    const confirm = dialog.getByRole('button', { name: say(lang, 'Put on my board') });
    for (let i = 0; i < 6 && !(await confirm.evaluate((el) => el === document.activeElement)); i++) await bob.page.keyboard.press('Tab');
    await expect(confirm).toBeFocused();
    await bob.page.keyboard.press('Enter');
    await bob.runner.waitForTrigger('board-edit', (t) => Boolean(t.layout?.pinned.some((e) => e.widget === `@${alice.handle}/echo`)));
    await expect(tile(bob.page, 'echo').getByText(say(lang, 'On your board'))).toBeVisible();
  });
}

test('one\'s own page that is off: the owner is told so, with the widgets that wait and the way to switch it on', async ({ world, server }) => {
  const alice = await alicePage(world);
  await alice.page.goto(`/${alice.handle}`);
  const off = alice.page.getByTestId('own-page-off');
  await expect(off.getByRole('heading', { name: 'Your page is off' })).toBeVisible();
  await expect(off.locator('.status-text')).toHaveText([OFF_SENTENCE]);
  // Nothing marked "On my page" yet: no count.
  await expect(off.getByTestId('own-page-waiting')).toHaveCount(0);
  await expect(alice.page).toHaveTitle('Your page is off');
  await expect(alice.page.getByRole('heading', { name: 'There’s no page at this address' })).toHaveCount(0);

  // Two widgets marked while the page is off wait there, and the page says how many.
  await share(alice.page, server.url, 'echo', { page: true });
  await alice.page.reload();
  await expect(off.getByTestId('own-page-waiting')).toHaveText('1 tile is set to show on your page. It appears when you switch the page on.');
  await share(alice.page, server.url, 'version', { page: true });
  await alice.page.reload();
  await expect(off.getByTestId('own-page-waiting')).toHaveText('2 tiles are set to show on your page. They appear when you switch the page on.');

  // The button opens the page settings, where the page is switched on.
  await off.getByRole('link', { name: 'Open page settings' }).click();
  const settings = alice.page.getByRole('dialog', { name: 'Your page' });
  await expect(settings.getByRole('switch', { name: 'Show my page' })).not.toBeChecked();
  await settings.getByRole('switch', { name: 'Show my page' }).check();
  await expect(settings.getByRole('switch', { name: 'Show my page' })).toBeChecked();
  await alice.page.goto(`/${alice.handle}`);
  await expect(alice.page.locator('.page-name')).toContainText('Alice Example');
  await expect(tile(alice.page, 'echo')).toBeVisible();

  // Switched off elsewhere while she looks at it: the open page says so, without a reload.
  await markPage(alice.page);
  await setPage(alice.page, server.url, { enabled: false });
  await expect(alice.page.getByRole('heading', { name: 'Your page is off' })).toBeVisible();
  await expect(alice.page.getByTestId('own-page-waiting')).toHaveText('2 tiles are set to show on your page. They appear when you switch the page on.');
  expect(await isSamePage(alice.page)).toBe(true);
});

test('someone else\'s page that is off is no page, and the page asks nothing of the owner\'s for them', async ({ world, server }) => {
  const alice = await alicePage(world);
  await share(alice.page, server.url, 'echo', { page: true });
  const unknown = await world.anonymous();
  await unknown.goto('/nobody-here');
  await expect(unknown.getByRole('heading', { name: 'There’s no page at this address' })).toBeVisible();
  const unknownText = (await unknown.locator('.public-status').textContent()) ?? '';

  const bob = await world.user('bob', { name: 'Bob Example' });
  const stranger = await world.anonymous();
  for (const [who, page] of [['a signed-in user', bob.page], ['a visitor who is not signed in', stranger]] as const) {
    const asked: string[] = [];
    page.on('request', (request) => asked.push(new URL(request.url()).pathname));
    await page.goto(`/${alice.handle}`);
    await expect(page.getByRole('heading', { name: 'There’s no page at this address' }), who).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Your page is off' }), who).toHaveCount(0);
    await expect(page.locator('.public-status'), who).toHaveText(unknownText);
    await expect(page, who).toHaveTitle('No page here');
    // Its own session at most, and what every page is told of the server (its texts); nothing of the
    // owner's page settings or audiences.
    expect(asked.filter((p) => p.startsWith('/api/')).filter((p) => p !== `/api/pages/${alice.handle}` && p !== '/api/me' && p !== '/api/signin/options'), who).toEqual([]);
  }
  // The hub answers the owner as it answers everyone (the page, not the hub, tells her).
  for (const page of [alice.page, bob.page, stranger]) {
    const res = await page.request.get(`/api/pages/${alice.handle}`);
    expect(res.status()).toBe(404);
    expect(await res.json()).toEqual(await (await unknown.request.get('/api/pages/nobody-here')).json());
  }
});
