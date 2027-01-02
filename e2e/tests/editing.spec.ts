// Sharing with edit rights end to end, with real browsers for the owner, two
// editors and a viewer: the owner chooses "Can tick and add" for a list, an editor's tile says so and its
// widget writes through the shell, everyone sees who changed it last (but never on a public link),
// a widget never learns who is looking, two editors writing at once do not undo each other, a
// write that keeps meeting newer data gives up after five tries, and a share reduced to view ends
// the right at once in a frame that is already open.

import fs from 'node:fs';
import path from 'node:path';
import type { Frame, FrameLocator, Locator, Page } from '@playwright/test';
import { TEMPLATE_WORKSPACE, type ServerHub } from '../support/hub.ts';
import { putToUse } from '../support/press.ts';
import { readHint, tileMenuEntry } from '../support/menu.ts';
import { apiCall, boardFiles, expect, pinned, test, type World } from '../support/server.ts';

const manifest = (title: string, size = { w: 4, h: 3 }) => JSON.stringify({ version: 1, title, size });

/** The template's todo widget, as every new workspace has it: it uses board.update, board.by and board.byMe. */
const TODO_HTML = fs.readFileSync(path.join(TEMPLATE_WORKSPACE, 'examples', 'todo', 'index.html'), 'utf8');

const STYLE = '<style>html,body{margin:0}body{padding:8px 12px;font:13px/1.4 var(--board-font);color:var(--board-fg)}</style>';

/**
 * A counter that changes its data with board.update, and shows who changed it last. Its readout keeps
 * a press for itself (data-no-open): the tests press there to act in the tile without opening it.
 */
const COUNTER_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body>
<p data-no-open>n: <span id="n">none</span> · by: <span id="by">nobody</span> · mine: <span id="mine">no</span> · read-only: <span id="ro">unknown</span></p>
<button id="inc" type="button">Add one</button>
<p id="result">idle</p>
<script>
  var plusOne = function (d) { return { n: ((d && d.n) || 0) + 1 }; };
  // count updates one after the other, as a person clicking quickly would.
  window.addInTurn = async function (count) {
    var results = [];
    for (var i = 0; i < count; i++) {
      try { await board.update(plusOne); results.push('ok'); } catch (e) { results.push(e.message); }
    }
    return results;
  };
  board.onData(function (d) {
    document.getElementById('n').textContent = d && d.n != null ? String(d.n) : 'none';
    document.getElementById('by').textContent = board.by ? board.by.name : 'nobody';
    document.getElementById('mine').textContent = board.byMe ? 'yes' : 'no';
    document.getElementById('ro').textContent = String(board.readOnly);
  });
  document.getElementById('inc').addEventListener('click', function () {
    board.update(plusOne).then(
      function () { document.getElementById('result').textContent = 'saved'; },
      function (e) { document.getElementById('result').textContent = 'refused: ' + e.message; }
    );
  });
</script>
</body></html>`;

/** Writes down every message the shell sends it, to prove what a widget can learn. */
const SPY_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body>
<pre id="log"></pre>
<script>
  var log = [];
  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    log.push(event.data);
    document.getElementById('log').textContent = JSON.stringify(log);
  });
  window.seen = function () { return JSON.stringify({ log: log, board: { by: board.by, byMe: board.byMe, readOnly: board.readOnly, keys: Object.keys(board) }, href: location.href, name: window.name, referrer: document.referrer }); };
</script>
</body></html>`;

function ownerFiles(): Record<string, string> {
  const files = boardFiles(1);
  return {
    ...files,
    'board.json': JSON.stringify({
      version: 1,
      title: 'Alice board',
      pinned: [
        { widget: 'todo', x: 0, y: 0, w: 4, h: 4 },
        { widget: 'counter', x: 4, y: 0, w: 4, h: 3 },
        { widget: 'spy', x: 8, y: 0, w: 4, h: 3 },
      ],
    }),
    'widgets/todo/index.html': TODO_HTML,
    'widgets/todo/widget.json': manifest('Shopping', { w: 4, h: 4 }),
    'widgets/counter/index.html': COUNTER_HTML,
    'widgets/counter/widget.json': manifest('Counter'),
    'widgets/spy/index.html': SPY_HTML,
    'widgets/spy/widget.json': manifest('Spy'),
  };
}

/** A board that shows the owner's three widgets. */
function viewerFiles(owner: string): Record<string, string> {
  return {
    ...boardFiles(1),
    'board.json': JSON.stringify({
      version: 1,
      title: 'Viewer board',
      pinned: [
        { widget: `@${owner}/todo`, x: 0, y: 0, w: 4, h: 4 },
        { widget: `@${owner}/counter`, x: 4, y: 0, w: 4, h: 3 },
        { widget: `@${owner}/spy`, x: 8, y: 0, w: 4, h: 3 },
      ],
    }),
  };
}

const frameOf = (page: Page, widget: string) => page.frameLocator(`${pinned(widget)} iframe`);

/**
 * A tile opened by its title, as a person opens it to type into it (its field is the opened tile's),
 * and put to use there when it is another account's: its frame in the sheet.
 */
async function openTile(page: Page, widget: string, title: string): Promise<FrameLocator> {
  await page.locator(pinned(widget)).getByRole('button', { name: `Open ${title}`, exact: true }).click();
  const sheet = page.locator(`.tile-sheet [data-zone="full"][data-widget="${widget}"]`);
  if (widget.startsWith('@')) await putToUse(sheet);
  return sheet.frameLocator('iframe');
}

/** The Playwright frame behind a tile, to run code in the widget as its own script would. */
async function widgetFrame(page: Page, widget: string): Promise<Frame> {
  const src = await page.locator(`${pinned(widget)} iframe`).getAttribute('src');
  await expect.poll(() => page.frames().some((f) => f.url() === src)).toBe(true);
  return page.frames().find((f) => f.url() === src)!;
}

async function lists(page: Page): Promise<{ id: string; name: string }[]> {
  return ((await (await page.request.get('/api/lists')).json()) as { owned: { id: string; name: string }[] }).owned;
}

/**
 * Alice shares her three widgets: Family (Bob and Dave) may edit, Friends (Carol) may view. The
 * todo list is shared in the dialog, the way a person does it; the other two through the API.
 */
async function sharedWorld(world: World, server: ServerHub) {
  const alice = await world.user('alice', { name: 'Alice Example', files: ownerFiles });
  const others = { bob: 'Bob Example', dave: 'Dave Example', carol: 'Carol Example' } as const;
  const people = {} as Record<keyof typeof others, Awaited<ReturnType<World['user']>>>;
  for (const [key, name] of Object.entries(others) as [keyof typeof others, string][]) {
    people[key] = await world.user(key, { name, files: () => viewerFiles(alice.handle) });
  }
  for (const [list, members] of [
    ['Family', [people.bob.handle, people.dave.handle]],
    ['Friends', [people.carol.handle]],
  ] as const) {
    const id = ((await (await alice.page.request.post('/api/lists', { headers: { origin: server.url }, data: { name: list } })).json()) as { id: string }).id;
    for (const member of members) expect(await apiCall(alice.page, server, 'PUT', `/api/lists/${id}/members/${member}`)).toBe(200);
  }
  const ids = Object.fromEntries((await lists(alice.page)).map((l) => [l.name, l.id]));
  for (const widget of ['counter', 'spy']) {
    const body = { lists: [{ id: ids.Family, access: 'edit' }, { id: ids.Friends, access: 'view' }], instance: false };
    expect(await apiCall(alice.page, server, 'PUT', `/api/shares/${widget}`, body)).toBe(200);
  }
  return { alice, ...people, ids };
}

async function openShareDialog(page: Page, widget: string, title: string): Promise<Locator> {
  await (await tileMenuEntry(page.locator(pinned(widget)), 'Share')).click();
  const dialog = page.getByRole('dialog', { name: `Share “${title}”` });
  await expect(dialog).toBeVisible();
  return dialog;
}

test('the owner lets a list edit; an editor changes the data through the widget, and everyone sees who did', async ({ world, server }) => {
  const { alice, bob, carol, ids } = await sharedWorld(world, server);
  const todoRef = `@${alice.handle}/todo`;

  // Alice shares the todo list in the dialog: Family can edit, Friends can view.
  await alice.page.goto('/');
  const dialog = await openShareDialog(alice.page, 'todo', 'Shopping');
  await dialog.getByRole('checkbox', { name: /Family/ }).check();
  const familyAccess = dialog.getByRole('combobox', { name: 'What Family may do' });
  await expect(familyAccess).toHaveValue('view');
  await familyAccess.selectOption('edit');
  await expect(familyAccess).toHaveValue('edit');
  await dialog.getByRole('checkbox', { name: /Friends/ }).check();
  await expect(dialog.getByRole('combobox', { name: 'What Friends may do' })).toHaveValue('view');
  await expect(dialog.getByTestId('share-edit-hint')).toContainText('with the name of who made them');
  // What that lets the tile know stands behind the "?" beside it.
  expect(await readHint(dialog, 'Can tick and add')).toContain('The tile gets this name too.');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  const audience = (await (await alice.page.request.get('/api/shares')).json()).widgets.todo;
  expect(audience.lists).toEqual([
    { id: ids.Family, name: 'Family', access: 'edit' },
    { id: ids.Friends, name: 'Friends', access: 'view' },
  ]);
  // Her badge says who can edit.
  const badge = alice.page.locator(`${pinned('todo')} .share-badge`);
  await expect(badge).toHaveAttribute('title', /^Shared with Family and Friends\. Family can tick and add\./);

  // Bob is on Family: his tile says he can edit, and the widget is not read-only for him.
  await bob.page.goto('/');
  const bobTile = bob.page.locator(pinned(todoRef));
  await expect(bobTile.locator('.tile-owner')).toHaveAttribute('title', /You can add and change things\./);
  await expect(bobTile).toHaveAttribute('data-access', 'edit');
  // Its field is in the opened tile: he opens it by its title, and puts it to use there, as another account's.
  const bobTodo = await openTile(bob.page, todoRef, 'Shopping');
  await bobTodo.getByLabel('New task').click();
  await bobTodo.getByLabel('New task').fill('Bread');
  await bobTodo.getByLabel('New task').press('Enter');
  await expect(bobTodo.locator('#list li .text')).toHaveText(['Bread']);

  // Alice sees it live on her tile's cover; its opened part says his name, and the widget's data who wrote it.
  const aliceTodo = frameOf(alice.page, 'todo');
  await expect(aliceTodo.locator('#first li .text')).toHaveText(['Bread']);
  await expect(aliceTodo.locator('#by')).toHaveText('Last changed by Bob Example');
  const stored = await (await alice.page.request.get('/api/data/todo')).json();
  expect(stored.by).toEqual({ id: bob.handle, name: 'Bob Example' });
  // His own change is not announced to him.
  await expect(bobTodo.locator('#by')).toBeHidden();

  // Carol is on Friends: she sees it, read-only, with nothing to edit.
  await carol.page.goto('/');
  const carolTile = carol.page.locator(pinned(todoRef));
  await expect(carolTile).toHaveAttribute('data-access', 'view');
  await expect(carolTile.locator('.tile-owner')).toHaveAttribute('title', /You can only look\./);
  const carolTodo = frameOf(carol.page, todoRef);
  await expect(carolTodo.locator('#first li .text')).toHaveText(['Bread']);
  await expect(carolTodo.getByLabel('New task')).toBeHidden();
  expect((await carol.page.request.fetch(`/api/shared/${alice.handle}/todo/data`, { method: 'PUT', headers: { origin: server.url }, data: { items: [] } })).status()).toBe(403);

  // Alice ticks it off in her own browser; Bob sees her name.
  await aliceTodo.getByRole('checkbox', { name: 'Bread' }).click();
  await expect(bobTodo.getByRole('checkbox', { name: 'Bread' })).toHaveAttribute('aria-checked', 'true');
  await expect(bobTodo.locator('#by')).toHaveText('Last changed by Alice Example');

  // "Shared with me" lets him edit there too.
  await bob.page.goto('/shared');
  const group = bob.page.getByRole('region', { name: 'Shared by Alice Example' });
  await expect(group.locator(`[data-widget="${todoRef}"] .tile-owner`)).toHaveAttribute('title', /You can add and change things\./);
  await expect(group.locator(`[data-widget="@${alice.handle}/counter"] .tile-owner`)).toHaveAttribute('title', /You can add and change things\./);
});

test('two editors writing at once never undo each other', async ({ world, server }) => {
  const { alice, bob, dave } = await sharedWorld(world, server);
  const counterRef = `@${alice.handle}/counter`;
  const todoRef = `@${alice.handle}/todo`;
  const ids = Object.fromEntries((await lists(alice.page)).map((l) => [l.name, l.id]));
  expect(await apiCall(alice.page, server, 'PUT', '/api/shares/todo', { lists: [{ id: ids.Family, access: 'edit' }], instance: false })).toBe(200);
  await bob.page.goto('/');
  await dave.page.goto('/');
  await alice.page.goto('/');
  await expect(frameOf(bob.page, counterRef).locator('#ro')).toHaveText('false');
  await expect(frameOf(dave.page, counterRef).locator('#ro')).toHaveText('false');

  // Both press "Add one" at the same moment: one write meets the other's, tries again on it, and both count.
  const [bobFrame, daveFrame] = [await widgetFrame(bob.page, counterRef), await widgetFrame(dave.page, counterRef)];
  // A widget writes only right after the person acted on the page:
  // each first clicks into the widget, as a person would, and the scripted presses below follow at once.
  const actIn = async (page: Page) => {
    // Another account's widget: put to use with a press on its tile first.
    await putToUse(page.locator(pinned(counterRef)));
    await frameOf(page, counterRef).locator('#n').click();
  };
  await Promise.all([actIn(bob.page), actIn(dave.page)]);
  const pressAt = (frame: Frame) =>
    frame.evaluate(() => {
      document.getElementById('inc')!.click();
      return new Promise<string>((resolve) => {
        const result = document.getElementById('result')!;
        new MutationObserver(() => resolve(result.textContent ?? '')).observe(result, { childList: true, characterData: true, subtree: true });
      });
    });
  expect(await Promise.all([pressAt(bobFrame), pressAt(daveFrame)])).toEqual(['saved', 'saved']);
  expect((await (await alice.page.request.get('/api/data/counter')).json()).data).toEqual({ n: 2 });

  // Each adds one five times in a row, both at full speed. Under that much contention a change may
  // give up after five tries, but it then says so: no change is ever lost without a word.
  await Promise.all([actIn(bob.page), actIn(dave.page)]);
  const [fromBob, fromDave] = await Promise.all([
    bobFrame.evaluate(() => (window as unknown as { addInTurn: (n: number) => Promise<string[]> }).addInTurn(5)),
    daveFrame.evaluate(() => (window as unknown as { addInTurn: (n: number) => Promise<string[]> }).addInTurn(5)),
  ]);
  const results = [...fromBob, ...fromDave];
  for (const result of results) expect(['ok', 'board.update: the data kept changing while this change was saved; it was tried 5 times']).toContain(result);
  const stored = 2 + results.filter((r) => r === 'ok').length;
  expect(stored).toBeGreaterThanOrEqual(7);
  expect((await (await alice.page.request.get('/api/data/counter')).json()).data).toEqual({ n: stored });
  for (const page of [bob.page, dave.page]) await expect(frameOf(page, counterRef).locator('#n')).toHaveText(String(stored));
  await expect(frameOf(alice.page, 'counter').locator('#n')).toHaveText(String(stored));

  // The template's todo list: both open it, add an item at the same moment, and both items stay.
  const bobTodo = await openTile(bob.page, todoRef, 'Shopping');
  const daveTodo = await openTile(dave.page, todoRef, 'Shopping');
  await expect(bobTodo.getByLabel('New task')).toBeVisible();
  await expect(daveTodo.getByLabel('New task')).toBeVisible();
  await bobTodo.getByLabel('New task').click();
  await bobTodo.getByLabel('New task').fill('Milk');
  await daveTodo.getByLabel('New task').click();
  await daveTodo.getByLabel('New task').fill('Eggs');
  await Promise.all([bobTodo.getByLabel('New task').press('Enter'), daveTodo.getByLabel('New task').press('Enter')]);
  for (const todo of [bobTodo, daveTodo, frameOf(alice.page, 'todo')]) {
    await expect(todo.locator('#list li .text')).toHaveCount(2);
    expect((await todo.locator('#list li .text').allTextContents()).sort()).toEqual(['Eggs', 'Milk']);
  }
});

test('a change that keeps meeting newer data gives up after five tries and says so', async ({ world, server }) => {
  const { alice, bob } = await sharedWorld(world, server);
  const counterRef = `@${alice.handle}/counter`;
  await bob.page.goto('/');
  await expect(frameOf(bob.page, counterRef).locator('#ro')).toHaveText('false');
  // Every write meets a newer version, as if someone else were always a moment faster.
  let writes = 0;
  const bases: string[] = [];
  await bob.page.route(`**/api/shared/${alice.handle}/counter/data**`, async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    writes += 1;
    bases.push(new URL(route.request().url()).searchParams.get('base') ?? '(none)');
    await route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({ error: { code: 'changed', message: 'changed' }, data: { n: 100 * writes }, updatedAt: new Date(Date.now() + writes * 1000).toISOString(), by: null }),
    });
  });
  await putToUse(bob.page.locator(pinned(counterRef)));
  await frameOf(bob.page, counterRef).getByRole('button', { name: 'Add one' }).click();
  await expect(frameOf(bob.page, counterRef).locator('#result')).toHaveText(
    'refused: board.update: the data kept changing while this change was saved; it was tried 5 times',
  );
  expect(writes).toBe(5);
  // The first try is based on nothing stored; each next one on the version it was refused with.
  expect(bases[0]).toBe('');
  expect(new Set(bases).size).toBe(5);
  // Nothing was written, and the hub still has nothing.
  expect((await (await alice.page.request.get('/api/data/counter')).json()).data).toBeNull();
});

test('a widget learns who changed its data, never who is looking, and a public link names nobody', async ({ world, server }) => {
  const { alice, bob, carol } = await sharedWorld(world, server);
  const spyRef = `@${alice.handle}/spy`;
  const counterRef = `@${alice.handle}/counter`;
  // Bob changes both; Carol, who may only view, looks.
  await bob.page.goto('/');
  await putToUse(bob.page.locator(pinned(counterRef)));
  await frameOf(bob.page, counterRef).getByRole('button', { name: 'Add one' }).click();
  await expect(frameOf(bob.page, counterRef).locator('#result')).toHaveText('saved');
  await expect(frameOf(bob.page, counterRef).locator('#mine')).toHaveText('yes');
  expect((await (await bob.page.request.fetch(`/api/shared/${alice.handle}/spy/data`, { method: 'PUT', headers: { origin: server.url }, data: { x: 1 } })).json()).by.id).toBe(bob.handle);

  await carol.page.goto('/');
  await expect(frameOf(carol.page, counterRef).locator('#n')).toHaveText('1');
  await expect(frameOf(carol.page, counterRef).locator('#by')).toHaveText('Bob Example');
  await expect(frameOf(carol.page, counterRef).locator('#mine')).toHaveText('no');
  await expect(frameOf(carol.page, counterRef).locator('#ro')).toHaveText('true');
  await expect(frameOf(carol.page, spyRef).locator('#log')).toContainText('board:init');
  const carolSeen = await (await widgetFrame(carol.page, spyRef)).evaluate(() => (window as unknown as { seen: () => string }).seen());
  // The widget knows Bob changed it; nothing it was given, its address included, names Carol.
  expect(carolSeen).toContain(bob.handle);
  expect(carolSeen).not.toContain(carol.handle);
  expect(carolSeen).not.toContain('Carol');
  expect(JSON.parse(carolSeen).board).toMatchObject({ by: { id: bob.handle, name: 'Bob Example' }, byMe: false, readOnly: true });
  // A frame that tries to write anyway is refused, by the shell and by the hub.
  const carolSpy = await widgetFrame(carol.page, spyRef);
  const refused = await carolSpy.evaluate(
    () =>
      new Promise<string>((resolve) => {
        window.addEventListener('message', (e) => {
          if (e.data && e.data.type === 'board:set-data-result' && e.data.id === 'raw') resolve(JSON.stringify(e.data));
        });
        window.parent.postMessage({ type: 'board:set-data', id: 'raw', data: { planted: true }, base: null }, '*');
      }),
  );
  expect(JSON.parse(refused)).toMatchObject({ ok: false, error: 'This widget is read-only here.' });

  // Alice changes the spy's data herself. Bob's widget was told his name only for the change he made
  // (byMe), and now that Alice made the last one, it is told hers and that it was not his.
  await alice.page.goto('/');
  expect(await apiCall(alice.page, server, 'PUT', '/api/data/spy', { from: 'alice' })).toBe(200);
  await expect(frameOf(bob.page, spyRef).locator('#log')).toContainText('"from":"alice"');
  const bobSeen = JSON.parse(await (await widgetFrame(bob.page, spyRef)).evaluate(() => (window as unknown as { seen: () => string }).seen())) as {
    log: { by?: { id: string } | null; byMe?: boolean }[];
    board: unknown;
    href: string;
  };
  for (const message of bobSeen.log) {
    const text = JSON.stringify(message);
    if (text.includes(bob.handle)) expect(message).toMatchObject({ by: { id: bob.handle }, byMe: true });
  }
  expect(bobSeen.href).not.toContain(bob.handle);
  expect(bobSeen.board).toMatchObject({ by: { id: alice.handle, name: 'Alice Example' }, byMe: false, readOnly: false });

  // A public link: the counter as anyone sees it, with nobody named, live.
  const link = (await (await alice.page.request.post('/api/shares/counter/public-link', { headers: { origin: server.url } })).json()).url as string;
  const stranger = await world.anonymous();
  await stranger.goto(link);
  const widget = stranger.frameLocator('.tile-public iframe');
  await expect(widget.locator('#n')).toHaveText('1');
  await expect(widget.locator('#by')).toHaveText('nobody');
  await expect(widget.locator('#ro')).toHaveText('true');
  await putToUse(bob.page.locator(pinned(counterRef)));
  await frameOf(bob.page, counterRef).getByRole('button', { name: 'Add one' }).click();
  await expect(widget.locator('#n')).toHaveText('2');
  await expect(widget.locator('#by')).toHaveText('nobody');
  const token = link.split('/').at(-1);
  const pub = await (await stranger.request.get(`/api/public/${token}`)).text();
  expect(pub).not.toContain(bob.handle);
  expect(JSON.parse(pub).by).toBeNull();
});

test('a share reduced to view, or a member removed, ends the right at once in an open frame', async ({ world, server }) => {
  const { alice, bob, ids } = await sharedWorld(world, server);
  const counterRef = `@${alice.handle}/counter`;
  await bob.page.goto('/');
  const tile = bob.page.locator(pinned(counterRef));
  await expect(tile.locator('.tile-owner')).toHaveAttribute('title', /You can add and change things\./);
  await putToUse(tile);
  await frameOf(bob.page, counterRef).getByRole('button', { name: 'Add one' }).click();
  await expect(frameOf(bob.page, counterRef).locator('#result')).toHaveText('saved');

  // Alice makes Family view-only: Bob's open tile follows without a reload.
  await alice.page.goto('/');
  const dialog = await openShareDialog(alice.page, 'counter', 'Counter');
  await dialog.getByRole('combobox', { name: 'What Family may do' }).selectOption('view');
  await expect(dialog.getByRole('combobox', { name: 'What Family may do' })).toHaveValue('view');
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(alice.page.locator(`${pinned('counter')} .share-badge`)).not.toHaveAttribute('title', /can tick and add/);
  await expect(tile.locator('.tile-owner')).toHaveAttribute('title', /You can only look\./);
  await expect(tile).toHaveAttribute('data-access', 'view');
  await expect(frameOf(bob.page, counterRef).locator('#ro')).toHaveText('true');
  await putToUse(tile);
  await frameOf(bob.page, counterRef).getByRole('button', { name: 'Add one' }).click();
  await expect(frameOf(bob.page, counterRef).locator('#result')).toHaveText('refused: board.update: this widget is read-only here');
  expect((await (await alice.page.request.get('/api/data/counter')).json()).data).toEqual({ n: 1 });

  // Edit again, then Bob is taken off the list: the tile says it is no longer shared.
  expect(await apiCall(alice.page, server, 'PUT', '/api/shares/counter', { lists: [{ id: ids.Family, access: 'edit' }], instance: false })).toBe(200);
  await expect(tile.locator('.tile-owner')).toHaveAttribute('title', /You can add and change things\./);
  expect(await apiCall(alice.page, server, 'DELETE', `/api/lists/${ids.Family}/members/${bob.handle}`)).toBe(200);
  await expect(tile).toHaveAttribute('data-state', 'not-shared');
  expect((await bob.page.request.fetch(`/api/shared/${alice.handle}/counter/data`, { method: 'PUT', headers: { origin: server.url }, data: { n: 99 } })).status()).toBe(404);
});

test('a shared widget put on one\'s own board is editable there, and the access shows at phone width', async ({ world, server }) => {
  const phone = { width: 390, height: 844 };
  const alice = await world.user('alice', { name: 'Alice Example', files: ownerFiles });
  const bob = await world.user('bob', { name: 'Bob Example', viewport: phone });
  const id = ((await (await alice.page.request.post('/api/lists', { headers: { origin: server.url }, data: { name: 'Family' } })).json()) as { id: string }).id;
  expect(await apiCall(alice.page, server, 'PUT', `/api/lists/${id}/members/${bob.handle}`)).toBe(200);
  expect(await apiCall(alice.page, server, 'PUT', '/api/shares/counter', { lists: [{ id, access: 'edit' }], instance: false })).toBe(200);
  // Bob's runner writes the layout when he presses "Put on my board".
  await bob.runner.connect();
  await bob.page.goto('/shared');
  const group = bob.page.getByRole('region', { name: 'Shared by Alice Example' });
  await group.getByRole('button', { name: 'Put Counter on my board' }).click();
  // The step that says whose page it is, first.
  await bob.page.locator('dialog.place-dialog').getByRole('button', { name: 'Put on my board' }).click();
  await expect(group.getByText('On your board')).toBeVisible();
  await bob.page.goto('/');
  const ref = `@${alice.handle}/counter`;
  const tile = bob.page.locator(`[data-widget="${ref}"]`).first();
  await expect(tile.locator('.tile-owner')).toHaveAttribute('title', /You can add and change things\./);
  await putToUse(tile);
  await bob.page.frameLocator(`[data-widget="${ref}"] iframe`).first().getByRole('button', { name: 'Add one' }).click();
  await expect.poll(async () => (await (await alice.page.request.get('/api/data/counter')).json()).data).toEqual({ n: 1 });
  expect(await bob.page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(phone.width);
});
