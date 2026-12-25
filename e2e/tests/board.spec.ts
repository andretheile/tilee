import fs from 'node:fs/promises';
import path from 'node:path';
import type { APIRequestContext, Page } from '@playwright/test';
import { resolveTheme } from '../../hub/src/shared/theme.ts';
import { validateTheme } from '../../hub/src/validate.ts';
import { expect, FIXTURE_WORKSPACE, test } from '../support/hub.ts';
import { noticeOf, openNotices } from '../support/menu.ts';
import { fromNow, SAYER_HTML } from '../support/sayer.ts';

const pinned = (name: string) => `[data-zone="pinned"][data-widget="${name}"]`;
const frame = (page: Page, name: string) => page.frameLocator(`${pinned(name)} iframe`);

async function putData(request: APIRequestContext, name: string, data: unknown): Promise<void> {
  const res = await request.put(`/api/data/${name}`, { data: JSON.stringify(data), headers: { 'Content-Type': 'application/json' } });
  expect(res.status(), await res.text()).toBe(200);
}

async function check(request: APIRequestContext) {
  return (await (await request.get('/api/check')).json()) as {
    ok: boolean;
    problems: { level: string; file: string; message: string }[];
    runtimeErrors: { widget: string; message: string; stack: string; at: string }[];
  };
}

/** Marks the page so a later check can prove it was not reloaded. */
async function markPage(page: Page): Promise<void> {
  await page.evaluate(() => ((window as unknown as { __marker: number }).__marker = 42));
}
async function expectSamePage(page: Page): Promise<void> {
  expect(await page.evaluate(() => (window as unknown as { __marker?: number }).__marker)).toBe(42);
}

// Tests share one hub per worker and run in file order; each one uses its own widgets.
test('a widget shows its data inside its frame', async ({ page, request }) => {
  await putData(request, 'echo', { text: 'hello from the hub' });
  await page.goto('/');
  await expect(page.locator('.board-title')).toHaveText('Test board');
  await expect(frame(page, 'echo').locator('#value')).toHaveText('hello from the hub');
  // The real SDK was injected and the frame is sandboxed with the hub's flags.
  const iframe = page.locator(`${pinned('echo')} iframe`);
  await expect(iframe).toHaveAttribute('sandbox', 'allow-scripts allow-forms');
  await expect(iframe).toHaveAttribute('referrerpolicy', 'no-referrer');
  // Agents, sign-in and chat exist in server mode only.
  await expect(page.getByRole('button', { name: 'Chat' })).toHaveCount(0);
  await expect(page.locator('.chat-panel')).toHaveCount(0);
});

test('PUT /api/data updates the tile without a reload', async ({ page, request }) => {
  await putData(request, 'echo', { text: 'first' });
  await page.goto('/');
  await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
  const value = frame(page, 'echo').locator('#value');
  await expect(value).toHaveText('first');
  const instance = await frame(page, 'echo').locator('#instance').textContent();
  await markPage(page);

  await putData(request, 'echo', { text: 'second' });
  await expect(value).toHaveText('second');
  await expectSamePage(page);
  // Same widget document too: the data arrived by message, not by reloading the frame.
  await expect(frame(page, 'echo').locator('#instance')).toHaveText(instance ?? '');
});

test('editing index.html on disk reloads that tile', async ({ page, hub }) => {
  await page.goto('/');
  await expect(frame(page, 'editable').locator('#version')).toHaveText('version 1');
  const echoInstance = await frame(page, 'echo').locator('#instance').textContent();
  await markPage(page);

  const file = path.join(hub.workspace, 'widgets/editable/index.html');
  await fs.writeFile(file, (await fs.readFile(file, 'utf8')).replace('version 1', 'version 2'));

  await expect(frame(page, 'editable').locator('#version')).toHaveText('version 2');
  await expectSamePage(page);
  // Only that tile reloaded.
  await expect(frame(page, 'echo').locator('#instance')).toHaveText(echoInstance ?? '');
});

test('board.setData inside a widget persists across a page reload', async ({ page, request }) => {
  await page.goto('/');
  const count = frame(page, 'counter').locator('#count');
  await expect(count).toHaveText(/^\d+$/);
  const start = Number(await count.textContent());

  await frame(page, 'counter').locator('#increment').click();
  await expect(frame(page, 'counter').locator('#status')).toHaveText(`saved ${start + 1}`);
  await frame(page, 'counter').locator('#increment').click();
  await expect(count).toHaveText(String(start + 2));

  const stored = await (await request.get('/api/data/counter')).json();
  expect(stored.data).toEqual({ count: start + 2 });

  await page.reload();
  await expect(frame(page, 'counter').locator('#count')).toHaveText(String(start + 2));
});

test('a widget cannot reach the hub API or the shell page', async ({ page, request, hub }) => {
  await putData(request, 'probe', { hubUrl: hub.url });
  const healthCalls: string[] = [];
  page.on('request', (req) => {
    if (req.url().includes('/api/health')) healthCalls.push(req.url());
  });
  await page.goto('/');
  const probe = frame(page, 'probe');
  await expect(probe.locator('#parent')).toHaveText('threw SecurityError');
  await expect(probe.locator('#fetch')).toHaveText('blocked TypeError');
  await expect(probe.locator('#storage')).toHaveText('threw SecurityError');
  expect(healthCalls).toEqual([]);
});

test('a broken widget.json gives an error tile while the others render', async ({ page, request }) => {
  await putData(request, 'echo', { text: 'still fine' });
  await page.goto('/');
  const broken = page.locator(pinned('broken'));
  await expect(broken).toHaveAttribute('data-state', 'error');
  await expect(broken).toContainText("This tile can't be shown");
  await expect(broken).toContainText('title is required');
  await expect(broken.locator('iframe')).toHaveCount(0);
  await expect(frame(page, 'echo').locator('#value')).toHaveText('still fine');
  await expect(frame(page, 'counter').locator('#count')).toHaveText(/^\d+$/);
});

test('breaking and fixing a manifest while the page is open', async ({ page, hub }) => {
  await page.goto('/');
  const tile = page.locator(pinned('fragile'));
  await expect(frame(page, 'fragile').locator('#state')).toHaveText('fragile is fine');
  await markPage(page);

  const manifest = path.join(hub.workspace, 'widgets/fragile/widget.json');
  const original = await fs.readFile(manifest, 'utf8');
  await fs.writeFile(manifest, '{ "version": 1, "title": ');
  await expect(tile).toHaveAttribute('data-state', 'error');
  await expect(tile).toContainText('is not valid JSON');
  await expect(frame(page, 'echo').locator('#value')).not.toHaveText('waiting');

  await fs.writeFile(manifest, original);
  await expect(tile).toHaveAttribute('data-state', 'ok');
  await expect(frame(page, 'fragile').locator('#state')).toHaveText('fragile is fine');
  await expectSamePage(page);
});

test('a runtime error thrown by a widget shows up in GET /api/check', async ({ page, request }) => {
  await page.goto('/');
  await expect(page.locator(`${pinned('thrower')} .tile-mark`)).toBeVisible();
  await expect
    .poll(async () => (await check(request)).runtimeErrors.find((e) => e.widget === 'thrower')?.message)
    .toContain('thrower: deliberate failure');
  const report = await check(request);
  expect(report.ok).toBe(false);
});

test('runtime errors are dropped when the widget changes', async ({ page, request, hub }) => {
  await page.goto('/');
  await expect.poll(async () => (await check(request)).runtimeErrors.some((e) => e.widget === 'thrower')).toBe(true);
  const file = path.join(hub.workspace, 'widgets/thrower/index.html');
  await fs.writeFile(file, '<!doctype html><p id="fixed">fixed</p>');
  await expect(frame(page, 'thrower').locator('#fixed')).toHaveText('fixed');
  expect((await check(request)).runtimeErrors.filter((e) => e.widget === 'thrower')).toEqual([]);
});

test('a frame that navigates away is replaced by an error tile', async ({ page, request }) => {
  await putData(request, 'wanderer', null);
  await page.goto('/');
  await expect(frame(page, 'wanderer').locator('#state')).toHaveText('staying home');
  await putData(request, 'wanderer', { wander: true });
  const tile = page.locator(pinned('wanderer'));
  await expect(tile).toHaveAttribute('data-state', 'error');
  await expect(tile).toContainText('This tile stopped');
  await putData(request, 'wanderer', null);
  await tile.getByRole('button', { name: 'Reload' }).click();
  await expect(frame(page, 'wanderer').locator('#state')).toHaveText('staying home');
});

test('the shell answers board:ready only once per frame', async ({ page }) => {
  await page.goto('/');
  const pinger = frame(page, 'pinger');
  await expect(pinger.locator('#done')).toHaveText('done');
  await expect(pinger.locator('#inits')).toHaveText('1');
});

test('pages opened on 127.0.0.1 are sent to PUBLIC_ORIGIN and widgets render there', async ({ page, request, hub }) => {
  await putData(request, 'echo', { text: 'canonical' });
  const loopback = hub.url.replace('//localhost:', '//127.0.0.1:');
  await page.goto(`${loopback}/widget/echo?from=loopback`);
  await expect(page).toHaveURL(`${hub.url}/widget/echo?from=loopback`);
  await expect(page.frameLocator('[data-zone="full"][data-widget="echo"] iframe').locator('#value')).toHaveText('canonical');
  // API calls on the other address still work.
  expect((await request.get(`${loopback}/api/health`)).status()).toBe(200);
});

test('Today shows placed entries with who placed them, hides those past their until, and is a low bar with nothing to say', async ({ page, request }) => {
  await page.goto('/');
  const today = page.locator('section.today');
  // Every board has it, as its first row; with nothing to say it is the bar alone.
  await expect(today.getByRole('heading', { name: 'Today' })).toBeVisible();
  await expect(today).toHaveAttribute('data-empty', '');
  await expect(today).toContainText('Nothing for today');
  // A request without the page's origin is the agent in the folder: the builder.
  const until = (ms: number) => new Date(Date.now() + ms).toISOString();
  const res = await request.put('/api/now', {
    data: { entries: [{ widget: 'echo', reason: 'Testing Today', until: until(3_600_000) }, { widget: 'counter', reason: 'Ends soon', until: until(5_000) }] },
  });
  expect(res.status(), await res.text()).toBe(200);
  await expect(today.locator('[data-now-line="echo"]')).toBeVisible();
  await expect(today).not.toHaveAttribute('data-empty');
  await expect(today.locator('.today-line-by')).toHaveText(['by the builder', 'by the builder']);
  await expect(today.locator('[data-now-line="counter"]')).toHaveCount(0, { timeout: 15_000 });
  await expect(today.locator('.today-line-text')).toHaveText(['Testing Today']);
  await expect(today.locator('.today-line-title')).toHaveText(['Echo']);
  // It is part of the page, not a tile: no menu, and it comes before the board's tiles.
  await expect(today.getByRole('button', { name: /More|menu/i })).toHaveCount(0);
  const [part, first] = await Promise.all([today.boundingBox(), page.locator(pinned('echo')).boundingBox()]);
  expect(part!.y + part!.height).toBeLessThanOrEqual(first!.y);
  await request.put('/api/now', { data: { entries: [] } });
  await expect(today).toHaveAttribute('data-empty', '');
});

test('the tiles say what is current in Today: one line per tile at rest, soonest end first, "Show all" and "Show less", hidden until the text changes', async ({ page, request, hub }) => {
  // Four tiles that say lines, put on the board for this test alone.
  const boardFile = path.join(hub.workspace, 'board.json');
  const original = await fs.readFile(boardFile, 'utf8');
  const sayers = ['say-a', 'say-b', 'say-c', 'say-d'];
  for (const name of sayers) {
    await fs.mkdir(path.join(hub.workspace, 'widgets', name), { recursive: true });
    await fs.writeFile(path.join(hub.workspace, 'widgets', name, 'index.html'), SAYER_HTML);
    await fs.writeFile(path.join(hub.workspace, 'widgets', name, 'widget.json'), JSON.stringify({ version: 1, title: `Sayer ${name.slice(4).toUpperCase()}` }));
  }
  const board = JSON.parse(original) as { pinned: object[] };
  board.pinned.push(...sayers.map((widget, i) => ({ widget, x: (i % 3) * 4, y: 8 + Math.floor(i / 3) * 2, w: 4, h: 2 })));
  try {
    await fs.writeFile(boardFile, JSON.stringify(board));
    await page.setViewportSize({ width: 1280, height: 800 });
    const hour = 3_600_000;
    await putData(request, 'say-a', { lines: [{ text: 'Ends last', until: fromNow(4 * hour) }, { text: 'Opens in a moment', from: fromNow(10_000), until: fromNow(5 * hour) }] });
    await putData(request, 'say-b', { lines: [{ text: 'Ends first', until: fromNow(hour) }, { text: 'Also from B', until: fromNow(1.5 * hour) }] });
    await putData(request, 'say-c', { lines: [{ text: 'Ends second', until: fromNow(2 * hour) }] });
    await putData(request, 'say-d', { lines: [{ text: 'Ends third', until: fromNow(3 * hour) }] });
    const placed = await request.put('/api/now', { data: { entries: [{ widget: 'echo', reason: 'Placed by hand', until: fromNow(hour) }] } });
    expect(placed.status(), await placed.text()).toBe(200);
    await page.goto('/');
    const today = page.locator('section.today');
    const texts = today.locator('.today-line-text');
    for (const name of sayers) await expect(frame(page, name).locator('#said')).toHaveText('said');
    // At rest one row of four on a desk 1280 wide: the placed entry first, then one line per tile, the soonest to end first.
    await expect(texts).toHaveText(['Placed by hand', 'Ends first', 'Ends second', 'Ends third']);
    await expect(today.locator('[data-now-said] .today-line-title')).toHaveText(['Sayer B', 'Sayer C', 'Sayer D']);
    const showAll = today.getByRole('button', { name: 'Show all (6)' });
    await showAll.click();
    await expect(texts).toHaveText(['Placed by hand', 'Ends first', 'Also from B', 'Ends second', 'Ends third', 'Ends last']);
    // A line whose window opens later shows then, without anyone opening its tile.
    await expect(texts).toHaveText(['Placed by hand', 'Ends first', 'Also from B', 'Ends second', 'Ends third', 'Ends last', 'Opens in a moment'], { timeout: 15_000 });
    await today.getByRole('button', { name: 'Show less' }).click();
    await expect(texts).toHaveText(['Placed by hand', 'Ends first', 'Ends second', 'Ends third']);
    // Three columns below 1100 px, two below 840, three one under the other on a phone.
    for (const [width, shown] of [[1000, 3], [800, 2], [390, 3]] as const) {
      await page.setViewportSize({ width, height: 800 });
      await expect(texts).toHaveCount(shown);
      await expect(today.getByRole('button', { name: 'Show all (7)' })).toBeVisible();
    }
    await page.setViewportSize({ width: 1280, height: 800 });
    // A press on a line opens its tile.
    await today.getByRole('button', { name: 'Open Sayer C: Ends second' }).click();
    await expect(page).toHaveURL(/\/widget\/say-c$/);
    await page.goBack();
    // Hidden, it stays away while the tile says the same, and comes back with another text.
    const line = today.locator('[data-now-said="say-c"]');
    await line.hover();
    await line.getByRole('button', { name: 'Hide this line of Sayer C' }).click();
    await expect(line).toHaveCount(0);
    await expect(texts).toHaveText(['Placed by hand', 'Ends first', 'Ends third', 'Ends last']);
    await page.reload();
    await expect(frame(page, 'say-c').locator('#said')).toHaveText('said');
    await expect(today.locator('[data-now-said="say-c"]')).toHaveCount(0);
    await putData(request, 'say-c', { lines: [{ text: 'Something else now', until: fromNow(2 * hour) }] });
    await expect(today.locator('[data-now-said="say-c"] .today-line-text')).toHaveText('Something else now');
    // Lines that are not lines are refused, with the reason, and change nothing.
    await putData(request, 'say-d', { lines: [{ text: 'x'.repeat(81), until: fromNow(hour) }] });
    await expect(frame(page, 'say-d').locator('#said')).toHaveText('refused: invalid_lines');
    await expect(today.locator('[data-now-said="say-d"] .today-line-text')).toHaveText('Ends third');
  } finally {
    await fs.writeFile(boardFile, original);
    for (const name of sayers) await fs.rm(path.join(hub.workspace, 'widgets', name), { recursive: true, force: true });
    await request.put('/api/now', { data: { entries: [] } });
  }
});

test("the assistant's note stands first in Today, across the row, with nothing to open; it hides, and alone it is no low bar", async ({ page, request }) => {
  // A local board has no assistant's run to write one: the page gets it from GET /api/board, as the
  // hub gives it in server mode (hub/test/now.test.ts), and its hiding is answered here.
  const text = 'A calm day: one birthday, rain from 15:00';
  let note: object | null = { text, until: fromNow(3_600_000), by: 'routine', at: new Date().toISOString() };
  let removed = 0;
  await page.route('**/api/board*', async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...((await response.json()) as object), nowNote: note } });
  });
  await page.route('**/api/now-note', async (route) => {
    expect(route.request().method()).toBe('DELETE');
    removed += 1;
    note = null;
    await route.fulfill({ json: {} });
  });
  try {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');
    const today = page.locator('section.today');
    const shown = today.locator('[data-now-note]');
    // Only the note: Today says it, not "Nothing for today".
    await expect(shown.locator('.today-line-text')).toHaveText(text);
    await expect(shown.locator('.today-line-title')).toHaveText('From the assistant');
    await expect(today).not.toHaveAttribute('data-empty');
    await expect(today).not.toContainText('Nothing for today');
    // With a placed entry: the note first, across the row, and nothing to press but its hide.
    const placed = await request.put('/api/now', { data: { entries: [{ widget: 'echo', reason: 'Placed by hand', until: fromNow(3_600_000) }] } });
    expect(placed.status(), await placed.text()).toBe(200);
    await expect(today.locator('.today-line-text')).toHaveText([text, 'Placed by hand']);
    const [noteBox, entryBox] = await Promise.all([shown.boundingBox(), today.locator('[data-now-line="echo"]').boundingBox()]);
    expect(noteBox!.y + noteBox!.height).toBeLessThanOrEqual(entryBox!.y);
    expect(noteBox!.width).toBeGreaterThan(2 * entryBox!.width);
    await shown.hover();
    await expect(shown.getByRole('button')).toHaveCount(1);
    await shown.getByRole('button', { name: "Hide the assistant's note" }).click();
    await expect(shown).toHaveCount(0);
    // Told to the hub once "Undo" is over.
    await expect.poll(() => removed, { timeout: 12_000 }).toBe(1);
    await expect(today.locator('.today-line-text')).toHaveText(['Placed by hand']);
    await page.reload();
    await expect(today.locator('.today-line-text')).toHaveText(['Placed by hand']);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await request.put('/api/now', { data: { entries: [] } });
  }
});

test('a tile opens as a sheet over the board, and its address opens the same sheet', async ({ page, request }) => {
  await putData(request, 'echo', { text: 'full view' });
  await page.goto('/');
  await page.locator(pinned('echo')).getByRole('button', { name: 'Open Echo', exact: true }).click();
  await expect(page).toHaveURL(/\/widget\/echo$/);
  const sheet = page.getByRole('dialog', { name: 'Echo' });
  await expect(page.frameLocator('[data-zone="full"][data-widget="echo"] iframe').locator('#value')).toHaveText('full view');
  await sheet.getByRole('button', { name: 'Close Echo' }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(sheet).toHaveCount(0);
  // Direct load of the route (the hub falls back to the shell): the board, the sheet over it.
  await page.goto('/widget/echo');
  await expect(page.frameLocator('[data-zone="full"][data-widget="echo"] iframe').locator('#value')).toHaveText('full view');
  await expect(page.locator(pinned('echo'))).toBeAttached();
});

test('the notices list the problems in the tiles\' files, and the bell shows a problem', async ({ page }) => {
  await page.goto('/');
  const bell = page.getByTestId('notices-button');
  await expect(bell).toHaveAttribute('data-dot', 'problem');
  await expect(bell).toHaveAccessibleName('Notifications: a problem');
  const panel = await openNotices(page);
  // A tile that cannot be shown, in a person's words: no file, no parser's words.
  const problem = noticeOf(panel, 'problem').filter({ hasText: 'The tile “broken” can’t be shown' });
  await expect(problem.locator('.notice-title')).toHaveText('The tile “broken” can’t be shown');
  await expect(problem.locator('.notice-sentence')).toHaveText('A file of it is broken.');
  await expect(panel).not.toContainText('widget.json');
  // Without accounts the hub keeps nothing put away: the problem goes when the file is right.
  await expect(problem.locator('.notice-dismiss')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(bell).toBeFocused();
});

test('theme tokens reach the shell and the widgets, in light and dark', async ({ page }) => {
  // The fixture's theme.json names atelier: its travertine page colour; its danger colour is
  // atelier's, kept at AA.
  const fixture = validateTheme(JSON.parse(await fs.readFile(path.join(FIXTURE_WORKSPACE, 'theme.json'), 'utf8')), []);
  expect(fixture.style).toBe('atelier');
  for (const [scheme, bg, danger] of [
    ['light', '#eeebe4', resolveTheme(fixture, false).danger],
    ['dark', '#141311', resolveTheme(fixture, true).danger],
  ] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto('/');
    await expect(frame(page, 'echo').locator('#value')).not.toHaveText('waiting');
    const shellBg = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--board-bg').trim());
    expect(shellBg).toBe(bg);
    const echo = page.frames().find((f) => f.url().includes('/w/local/echo/'));
    expect(echo).toBeDefined();
    const vars = await echo!.evaluate(() => {
      const style = getComputedStyle(document.documentElement);
      return { bg: style.getPropertyValue('--board-bg').trim(), danger: style.getPropertyValue('--board-danger').trim(), scheme: style.colorScheme };
    });
    expect(vars).toEqual({ bg, danger, scheme });
  }
});

test('narrow screens stack the tiles in y, then x order', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto('/');
  await expect(frame(page, 'echo').locator('#value')).not.toHaveText('waiting');
  const order = ['echo', 'counter', 'editable', 'probe', 'broken', 'thrower', 'fragile', 'wanderer', 'pinger'];
  // All positions in one go: the tiles take the height of their content (fit.ts) a little after the
  // page is there, so boxes read one after another may come from before and after a change.
  const boxes = await page.evaluate((selectors) => selectors.map((selector) => {
    const { x, y } = document.querySelector(selector)!.getBoundingClientRect();
    return { x, y };
  }), order.map(pinned));
  for (let i = 1; i < boxes.length; i++) {
    expect(boxes[i]!.x).toBe(boxes[0]!.x);
    expect(boxes[i]!.y).toBeGreaterThan(boxes[i - 1]!.y);
  }
});

test('the hub serves the widget with its security headers', async ({ request, hub }) => {
  const res = await request.get(`${hub.widgetOrigin}/w/local/echo/`);
  expect(res.status()).toBe(200);
  expect(res.headers()['content-security-policy']).toContain(`frame-ancestors ${hub.url}`);
  // Not no-store: the browser that asked may keep it and
  // asks again before every use, by the name of its version; no shared cache keeps it.
  expect(res.headers()['cache-control']).toBe('private, no-cache');
  expect(res.headers()['vary']).toBe('Accept-Encoding');
  const etag = res.headers()['etag'];
  expect(etag).toMatch(/^"[0-9a-f]{24}(-(zstd|br|gzip))?"$/);
  const again = await request.get(`${hub.widgetOrigin}/w/local/echo/`, { headers: { 'if-none-match': etag! } });
  expect(again.status()).toBe(304);
  const html = await res.text();
  expect(html.indexOf('data-board-sdk')).toBeLessThan(html.indexOf('Math.random'));
  expect(html).not.toContain('__BOARD_SDK_CONFIG__');
});

test('local mode shows no account interface, and account links show the board', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('.board-title')).toHaveText('Test board');
  await expect(frame(page, 'echo').locator('#value')).not.toHaveText('waiting');
  await expect(page.locator('.account-button, .history-button, .ws-offline, .tile-refresh')).toHaveCount(0);
  // Without a person, the bar's menu behind a "…": the help only, no places of a server, no person.
  await page.locator('.board-bar').getByRole('button', { name: 'More', exact: true }).click();
  const menu = page.getByRole('menu', { name: 'More' });
  await expect(menu.getByRole('menuitem')).toHaveText(['Help']);
  await expect(menu.getByRole('menuitem', { name: 'Help' })).toHaveAttribute('href', '/help');
  await page.keyboard.press('Escape');
  await expect(page.locator('.board-bar').getByRole('button', { name: 'More', exact: true })).toBeFocused();
  // Sharing exists in server mode only.
  await expect(page.locator('.share-badge, .tile-action[aria-label^="Share"]')).toHaveCount(0);
  for (const path of ['/invite/abc', '/reset/abc', '/shared', '/lists']) {
    await page.goto(path);
    await expect(page.locator('.board-title')).toHaveText('Test board');
    await expect(page.locator('.auth-card')).toHaveCount(0);
  }
  expect((await page.request.get('/api/me')).ok()).toBe(true);
  expect((await page.request.post('/api/session', { data: {} })).status()).toBe(404);
});
