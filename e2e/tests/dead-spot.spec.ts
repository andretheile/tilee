// A dead spot: the hub cannot be reached while the person ticks things off in a list. Every tick stays
// visible, the tile says that changes are waiting, and all of them are stored once the network is back,
// also when somebody else changed the list meanwhile, in one's own tile and in one shared to edit. A
// shared tile gets no write out of it that no press made. The page's clock is moved on, so that no test
// waits out the SDK's half a minute.

import fs from 'node:fs';
import path from 'node:path';
import type { FrameLocator, Page } from '@playwright/test';
import { renderStarter } from '../../gallery/render.mjs';
import type { EarlierContentsResponse } from '../../shell/src/shared/types.ts';
import { TEMPLATE_WORKSPACE, type ServerHub } from '../support/hub.ts';
import { putToUse } from '../support/press.ts';
import { apiCall, boardFiles, expect, pinned, test, type World } from '../support/server.ts';

const manifest = (title: string) => JSON.stringify({ version: 1, title, size: { w: 4, h: 4 } });
const TODO_HTML = fs.readFileSync(path.join(TEMPLATE_WORKSPACE, 'examples', 'todo', 'index.html'), 'utf8');

/** Adds one with each press through board.update, sets a value with board.setData, and writes by itself when told to. */
const COUNTER_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body>
<p data-no-open>n: <span id="n">none</span></p>
<button id="inc" type="button">Add one</button>
<button class="set" type="button">Set 10</button>
<button class="set" type="button">Set 20</button>
<p id="results"></p>
<script>
  var say = function (text) { document.getElementById('results').textContent += text + ';'; };
  var refused = function (e) { say(e.message); };
  var plusOne = function (d) { return { n: ((d && d.n) || 0) + 1 }; };
  window.addOne = function () { return board.update(plusOne).then(function () { say('saved'); }, refused); };
  board.onData(function (d) { document.getElementById('n').textContent = d ? String(d.n) : 'none'; });
  document.getElementById('inc').addEventListener('click', window.addOne);
  document.querySelectorAll('.set').forEach(function (b) {
    b.addEventListener('click', function () { board.setData({ n: Number(b.textContent.slice(4)) }).then(function () { say('set'); }, refused); });
  });
</script></body></html>`;

function ownerFiles(): Record<string, string> {
  return {
    ...boardFiles(1),
    'board.json': JSON.stringify({
      version: 1,
      title: 'Alice board',
      pinned: [
        { widget: 'todo', x: 0, y: 0, w: 4, h: 4 },
        { widget: 'counter', x: 4, y: 0, w: 4, h: 4 },
        { widget: 'shopping', x: 8, y: 0, w: 4, h: 4 },
      ],
    }),
    'widgets/todo/index.html': TODO_HTML,
    'widgets/todo/widget.json': manifest('Tasks'),
    'widgets/counter/index.html': COUNTER_HTML,
    'widgets/counter/widget.json': manifest('Counter'),
    'widgets/shopping/index.html': renderStarter('shopping', 'en'),
    'widgets/shopping/widget.json': manifest('Shopping'),
  };
}

const viewerFiles = (owner: string) => ({
  ...boardFiles(1),
  'board.json': JSON.stringify({
    version: 1,
    title: 'Bob board',
    pinned: [
      { widget: `@${owner}/todo`, x: 0, y: 0, w: 4, h: 4 },
      { widget: `@${owner}/counter`, x: 4, y: 0, w: 4, h: 4 },
    ],
  }),
});

const item = (text: string, done = false) => ({ id: text, text, done });
const LIST = { items: [item('Milk'), item('Bread'), item('Apples')] };
const frameOf = (page: Page, widget: string): FrameLocator => page.frameLocator(`${pinned(widget)} iframe`);
const WAITING = 'Your changes are waiting for the network. Keep this page open.';

type Stored = { items: { text: string; done: boolean }[] };
async function stored<T = Stored>(page: Page, widget: string): Promise<T> {
  return ((await (await page.request.get(`/api/data/${widget}`)).json()) as { data: T }).data;
}
const ticked = async (page: Page, widget: string) => (await stored(page, widget)).items.map((i) => `${i.done ? 'x' : '-'} ${i.text}`);

async function alone(world: World, server: ServerHub) {
  const alice = await world.user('alice', { name: 'Alice Example', files: ownerFiles });
  for (const widget of ['todo', 'shopping']) expect(await apiCall(alice.page, server, 'PUT', `/api/data/${widget}`, LIST)).toBe(200);
  return alice;
}

/** Alice shares her list and her counter with Bob, who may edit both. */
async function together(world: World, server: ServerHub) {
  const alice = await alone(world, server);
  const bob = await world.user('bob', { name: 'Bob Example', files: () => viewerFiles(alice.handle) });
  const id = ((await (await alice.page.request.post('/api/lists', { headers: { origin: server.url }, data: { name: 'Family' } })).json()) as { id: string }).id;
  expect(await apiCall(alice.page, server, 'PUT', `/api/lists/${id}/members/${bob.handle}`)).toBe(200);
  for (const widget of ['todo', 'counter']) {
    expect(await apiCall(alice.page, server, 'PUT', `/api/shares/${widget}`, { lists: [{ id, access: 'edit' }], instance: false })).toBe(200);
  }
  return { alice, bob, list: id };
}

/** The board with a clock that can be moved on, and its lists drawn. */
async function open(page: Page, ...lists: string[]): Promise<void> {
  await page.clock.install();
  await page.goto('/');
  await expect(page.locator('.conn')).toHaveAttribute('data-connection', 'live');
  for (const list of lists) await expect(frameOf(page, list).getByRole('checkbox', { name: 'Milk' })).toBeVisible();
}

/** The network is back: the page asks the hub again after a pause that has grown to seconds. */
async function online(page: Page): Promise<void> {
  await page.context().setOffline(false);
  await expect(async () => {
    await page.clock.fastForward(4000);
    await expect(page.locator('.reach-banner')).toHaveCount(0, { timeout: 500 });
  }).toPass();
}

for (const widget of ['shopping', 'todo']) {
  test(`two ticks in one's own ${widget} list without a network both stay and both arrive, on top of what somebody else added`, async ({ world, server }) => {
    const alice = await alone(world, server);
    const page = alice.page;
    await open(page, widget);
    const list = frameOf(page, widget);
    const line = page.locator(pinned(widget)).getByTestId('tile-changes-wait');
    await page.context().setOffline(true);
    await list.locator('#first').getByRole('checkbox', { name: 'Milk' }).click();
    await expect(page.locator('.reach-banner')).toBeVisible();
    await expect(list.locator('#first').getByRole('checkbox', { name: 'Milk' })).toHaveCount(0);
    await list.locator('#first').getByRole('checkbox', { name: 'Bread' }).click();
    // Longer than the SDK waits for an answer.
    await page.clock.fastForward(40_000);
    await expect(list.locator('#first').getByRole('checkbox')).toHaveCount(1);
    await expect(list.locator('#error')).toBeHidden();
    await expect(line).toHaveText(WAITING);

    // Meanwhile butter is added elsewhere.
    expect(await apiCall(page, server, 'PUT', `/api/data/${widget}`, { items: [...LIST.items, item('Butter')] })).toBe(200);
    await online(page);
    await expect.poll(() => ticked(page, widget)).toEqual(['x Milk', 'x Bread', '- Apples', '- Butter']);
    await expect(async () => {
      await page.clock.fastForward(1000);
      await expect(line).toHaveCount(0, { timeout: 300 });
    }).toPass();
    await expect(list.locator('#first').getByRole('checkbox')).toHaveCount(2);
    await expect(list.locator('#error')).toBeHidden();
  });
}

test('two ticks in a shared list, minutes before the network is back, both arrive; a write without a press never does', async ({ world, server }) => {
  const { alice, bob } = await together(world, server);
  const page = bob.page;
  await open(page, `@${alice.handle}/todo`);
  const list = frameOf(page, `@${alice.handle}/todo`);
  const counterTile = page.locator(pinned(`@${alice.handle}/counter`));
  const counter = frameOf(page, `@${alice.handle}/counter`);
  await expect(counter.locator('#n')).toHaveText('none');
  await page.context().setOffline(true);
  await putToUse(page.locator(pinned(`@${alice.handle}/todo`)));
  await list.locator('#first').getByRole('checkbox', { name: 'Milk' }).click();
  await expect(page.locator('.reach-banner')).toBeVisible();
  await list.locator('#first').getByRole('checkbox', { name: 'Bread' }).click();
  await putToUse(counterTile);
  await counter.getByRole('button', { name: 'Add one' }).click();
  await counter.getByRole('button', { name: 'Add one' }).click();
  await expect(counterTile.getByTestId('tile-changes-wait')).toHaveText(WAITING);
  // The person's last press is on the page, not in a tile (what a test runs in a page counts as a press).
  await page.locator('.board-title').click();
  await page.clock.fastForward(180_000);
  // The tile writes by itself, on top of what waits: refused at once, and what waits is not touched.
  const src = await page.locator(`${pinned(`@${alice.handle}/counter`)} iframe`).getAttribute('src');
  await page.frames().find((f) => f.url() === src)!.evaluate('void window.addOne()');
  await expect(counter.locator('#results')).toHaveText(/^The board did not save this change/);

  expect(await apiCall(alice.page, server, 'PUT', '/api/data/todo', { items: [...LIST.items, item('Butter')] })).toBe(200);
  expect(await apiCall(alice.page, server, 'PUT', '/api/data/counter', { n: 5 })).toBe(200);
  await online(page);
  await expect.poll(() => ticked(alice.page, 'todo')).toEqual(['x Milk', 'x Bread', '- Apples', '- Butter']);
  // The hub keeps what the list held before, as with any change, and by whom it was changed: by Bob.
  const kept = (await (await alice.page.request.get('/api/widgets/todo/contents')).json()) as EarlierContentsResponse;
  expect(kept.earlier[0]!.change).toMatchObject({ writer: { kind: 'person', own: false, by: { id: bob.handle } }, changes: { lists: [{ ticked: { count: 2 } }] } });
  // One for each press.
  await expect.poll(() => stored(alice.page, 'counter')).toEqual({ n: 7 });
  await expect(counter.locator('#results')).toHaveText(/;saved;saved;$/);
  // Nothing is left of those presses.
  await page.frames().find((f) => f.url() === src)!.evaluate('void window.addOne()');
  await expect(counter.locator('#results')).toHaveText(/;saved;saved;The board did not save this change/);
  expect(await stored(alice.page, 'counter')).toEqual({ n: 7 });
});

test('ticks made in the opened list arrive after it was closed, and of two values set the newest is stored', async ({ world, server }) => {
  const alice = await alone(world, server);
  const page = alice.page;
  await open(page, 'todo');
  await page.locator(pinned('todo')).getByRole('button', { name: 'Open Tasks', exact: true }).click();
  const sheet = page.locator('.tile-sheet');
  const list = sheet.frameLocator('iframe');
  await expect(list.getByRole('checkbox', { name: 'Milk' })).toBeVisible();
  await page.context().setOffline(true);
  await list.getByRole('checkbox', { name: 'Milk' }).click();
  await expect(sheet.getByTestId('tile-changes-wait')).toHaveText(WAITING);
  await list.getByRole('checkbox', { name: 'Apples' }).click();
  await sheet.getByRole('button', { name: 'Close Tasks' }).click();
  await expect(sheet).toBeHidden();
  // The tile on the board says it too.
  await expect(page.locator(pinned('todo')).getByTestId('tile-changes-wait')).toBeVisible();

  const counter = frameOf(page, 'counter');
  await counter.getByRole('button', { name: 'Set 10' }).click();
  await counter.getByRole('button', { name: 'Set 20' }).click();
  await page.clock.fastForward(40_000);
  expect(await apiCall(page, server, 'PUT', '/api/data/todo', { items: [...LIST.items, item('Butter')] })).toBe(200);
  await online(page);
  await expect.poll(() => ticked(page, 'todo')).toEqual(['x Milk', '- Bread', 'x Apples', '- Butter']);
  await expect.poll(() => stored(page, 'counter')).toEqual({ n: 20 });
  await expect(async () => {
    await page.clock.fastForward(1000);
    await expect(sheet).toHaveCount(0, { timeout: 300 });
  }).toPass();
});

test('a hub that is only slow is not "waiting"; a network that swallows everything is', async ({ world, server }) => {
  const alice = await alone(world, server);
  const page = alice.page;
  await open(page, 'todo');
  const counter = frameOf(page, 'counter');
  const line = page.locator(pinned('counter')).getByTestId('tile-changes-wait');
  // Slow: the write has no answer, the hub answers everything else.
  await page.route('**/api/data/counter**', () => {});
  const asked = page.waitForRequest('**/api/data/counter**');
  await counter.getByRole('button', { name: 'Add one' }).click();
  await asked;
  for (let i = 0; i < 4; i++) {
    // Asked every few seconds, the hub says that it is there.
    const there = page.waitForResponse('**/api/health');
    await page.clock.fastForward(8000);
    await there;
  }
  await expect(counter.locator('#results')).toHaveText('board.update: the board did not answer;');
  await expect(line).toHaveCount(0);

  // Nothing is answered any more, and nothing fails either.
  const todo = frameOf(page, 'todo');
  await page.route('**/api/**', () => {});
  await todo.getByRole('checkbox', { name: 'Milk' }).click();
  await expect(async () => {
    await page.clock.fastForward(2000);
    await expect(page.locator(pinned('todo')).getByTestId('tile-changes-wait')).toHaveText(WAITING, { timeout: 300 });
  }).toPass();
  await todo.getByRole('checkbox', { name: 'Bread' }).click();
  // In steps, as time goes by: the page's word that the write waits is there long before the half minute is over.
  for (let i = 0; i < 5; i++) {
    await page.clock.fastForward(8000);
    await expect(todo.locator('#error')).toBeHidden();
  }
  await page.unrouteAll();
  await online(page);
  await expect.poll(() => ticked(page, 'todo')).toEqual(['x Milk', 'x Bread', '- Apples']);
});

test('a share withdrawn while changes wait: the person is told', async ({ world, server }) => {
  const { alice, bob, list } = await together(world, server);
  await open(bob.page, `@${alice.handle}/todo`);
  const tile = bob.page.locator(pinned(`@${alice.handle}/todo`));
  await bob.page.context().setOffline(true);
  await putToUse(tile);
  await frameOf(bob.page, `@${alice.handle}/todo`).locator('#first').getByRole('checkbox', { name: 'Milk' }).click();
  await expect(tile.getByTestId('tile-changes-wait')).toBeVisible();
  expect(await apiCall(alice.page, server, 'DELETE', `/api/lists/${list}/members/${bob.handle}`)).toBe(200);
  await online(bob.page);
  await expect(bob.page.locator('.edit-notice')).toHaveText('Your last changes in “Tasks” were not saved. The tile is no longer shared with you.');
  expect(await ticked(alice.page, 'todo')).toEqual(['- Milk', '- Bread', '- Apples']);
});

test('what waits is never sent for another account, and the person is told', async ({ world, server }) => {
  const alice = await alone(world, server);
  const eve = await world.user('eve', { name: 'Eve Example', files: ownerFiles });
  expect(await apiCall(eve.page, server, 'PUT', '/api/data/todo', LIST)).toBe(200);
  const page = alice.page;
  await open(page, 'todo');
  await page.context().setOffline(true);
  await frameOf(page, 'todo').getByRole('checkbox', { name: 'Milk' }).click();
  await expect(page.locator(pinned('todo')).getByTestId('tile-changes-wait')).toBeVisible();
  // In another tab of this browser somebody else signed in.
  const aliceCookies = await page.context().cookies();
  await page.context().clearCookies();
  await page.context().addCookies(await eve.page.context().cookies());
  await online(page);
  await expect(page.locator('.edit-notice')).toContainText('this browser was signed out before they could be sent');
  await expect(page.getByRole('button', { name: 'Account: Eve Example' })).toBeVisible();
  expect(await ticked(eve.page, 'todo')).toEqual(['- Milk', '- Bread', '- Apples']);

  // And with nobody signed in any more, the sign-in page says it.
  await page.context().clearCookies();
  await page.context().addCookies(aliceCookies);
  await page.reload();
  await expect(frameOf(page, 'todo').getByRole('checkbox', { name: 'Milk' })).toBeVisible();
  expect(await ticked(page, 'todo')).toEqual(['- Milk', '- Bread', '- Apples']);
  await page.context().setOffline(true);
  await frameOf(page, 'todo').getByRole('checkbox', { name: 'Milk' }).click();
  await expect(page.locator(pinned('todo')).getByTestId('tile-changes-wait')).toBeVisible();
  await page.context().clearCookies();
  await online(page);
  await expect(page.getByTestId('changes-lost')).toContainText('this browser was signed out before they could be sent');
});

test('signing out sends first what waits', async ({ world, server }) => {
  const alice = await alone(world, server);
  const page = alice.page;
  await open(page, 'todo');
  await page.context().setOffline(true);
  await frameOf(page, 'todo').getByRole('checkbox', { name: 'Milk' }).click();
  await expect(page.locator(pinned('todo')).getByTestId('tile-changes-wait')).toBeVisible();
  await page.getByRole('button', { name: 'Account: Alice Example' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  // It says why nothing happens yet.
  await expect(page.getByText('Your last changes still wait for the network. This goes on by itself as soon as they are saved.')).toBeVisible();
  await online(page);
  await expect(async () => {
    await page.clock.fastForward(1000);
    await expect(page.getByLabel('Handle')).toBeVisible({ timeout: 300 });
  }).toPass();
  await expect(page.getByTestId('changes-lost')).toHaveCount(0);
  const again = await world.page(alice.handle);
  expect(await ticked(again, 'todo')).toEqual(['x Milk', '- Bread', '- Apples']);
});

test('a list that its last tick leaves empty is not collapsed while the tick waits, so that the line under its bar is seen', async ({ world, server }) => {
  const { alice, bob } = await together(world, server);
  for (const [page, widget] of [[alice.page, 'counter'], [bob.page, `@${alice.handle}/counter`]] as const) {
    await open(page);
    const tile = page.locator(pinned(widget));
    const frame = frameOf(page, widget);
    await expect(frame.locator('#n')).toBeVisible();
    await page.context().setOffline(true);
    if (page === bob.page) await putToUse(tile);
    await frame.locator('#inc').click();
    await expect(tile.getByTestId('tile-changes-wait')).toBeVisible();
    // Its page says that it has nothing to show any more.
    await frame.locator('body').evaluate((body) => body.classList.add('is-empty'));
    await page.clock.fastForward(1000);
    await page.waitForTimeout(300);
    await expect(tile.getByTestId('tile-changes-wait')).toBeVisible();
    await online(page);
    // Stored: it is an empty tile like any other.
    await expect(async () => {
      await page.clock.fastForward(1000);
      await expect(tile).toHaveAttribute('data-collapsed', '', { timeout: 300 });
    }).toPass();
  }
});
