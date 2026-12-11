// A tile that knows its people, in the browser: the owner's switch in the share dialog, only for a
// tile made for it and shared with a list; the step that asks each person, on a phone and with the
// keyboard, both answers, changed later in the settings; a tile's page given exactly the people who
// said yes and who is looking, by ids of that
// tile and never a handle; a mark only shortly after the person's own press or key while that
// tile's own frame has the keyboard: not a press on another tile followed by a resting
// pointer, not within 5 seconds of a press on the page unless inside the frame, not within a second
// of "Press to use" and at most three from then, not a second frame of the same tile, not none, at
// most one a second; the notice of what was marked in the person's name, and their marks in the
// settings; the owner clears; and a widget that does not use any of it receives what it received
// before.

import type { Locator, Page } from '@playwright/test';
import { putToUse } from '../support/press.ts';
import { apiCall, expect, pinned, test, type World } from '../support/server.ts';

const STYLE = '<style>html,body{margin:0;min-height:100vh}body{padding:6px 10px;font:12px/1.3 var(--board-font);color:var(--board-fg)}p{margin:2px 0}</style>';

/**
 * Shows what the board tells it (names, never ids, which are random), asks for marks on a press; when
 * its data says `auto`, by itself every 200 ms; when it says `grab`, it focuses itself as soon as the
 * pointer comes onto it and then asks every 300 ms, 14 times.
 */
const PROBE = `<!doctype html><html lang="en"><head><meta charset="utf-8">${STYLE}</head><body>
<p>init: <span id="init">-</span></p>
<p>people: <span id="people">-</span> ids: <span id="ids">-</span></p>
<p>me: <span id="me">-</span></p>
<p>marks: <span id="marks">-</span></p>
<p>result: <span id="result">-</span> auto: <span id="auto">-</span> set: <span id="set">0</span> first: <span id="first">0</span></p>
<button id="tick" type="button">Tick</button> <button id="untick" type="button">Untick</button> <button id="clear" type="button">Clear all</button>
<script>
  var $ = function (id) { return document.getElementById(id); };
  window.addEventListener('message', function (e) {
    if (e.data && e.data.type === 'board:init') $('init').textContent = Object.keys(e.data).sort().join(',');
  });
  function show() {
    var people = board.people;
    $('people').textContent = people === null ? 'null' : people.map(function (p) { return p.name + (p.owner ? '*' : ''); }).join(',');
    $('ids').textContent = people === null ? 'null' : people.map(function (p) { return p.id; }).join(',');
    $('me').textContent = board.me === null ? 'null' : board.me.name;
    var marks = board.marks;
    $('marks').textContent = marks === null ? 'null' : Object.keys(marks).sort().map(function (k) { return k + '=' + marks[k].map(function (m) { return m.by.name; }).join('+'); }).join(' ');
  }
  board.onPeople(show);
  board.onMarks(show);
  function done(p) { p.then(function () { $('result').textContent = 'ok'; }, function (e) { $('result').textContent = e.code || e.message; }); }
  $('tick').onclick = function () { done(board.setMark('dishes', { text: 'Dishes' })); };
  $('untick').onclick = function () { done(board.clearMark('dishes')); };
  $('clear').onclick = function () { done(board.clearMarks('dishes')); };
  var set = 0;
  function ask(key) {
    board.setMark(key, { asked: key }).then(function () {
      if (set === 0) $('first').textContent = String(Date.now());
      set += 1; $('set').textContent = String(set); $('auto').textContent = 'set';
    }, function (e) { $('auto').textContent = e.code; });
  }
  var auto = false, grab = false;
  board.onData(function (d) {
    if (d && d.auto && !auto) { auto = true; setInterval(function () { ask('auto'); }, 200); }
    if (d && d.grab) grab = true;
  });
  var grabbing = false;
  document.addEventListener('mousemove', function () {
    if (!grab || grabbing || !Array.isArray(board.people)) return;
    grabbing = true;
    window.focus();
    var i = 0;
    var timer = setInterval(function () { i += 1; if (i > 14) return clearInterval(timer); ask('k' + i); }, 300);
  });
</script>
</body></html>`;

function files(): Record<string, string> {
  return {
    'board.json': JSON.stringify({
      version: 1,
      title: 'Home',
      pinned: [
        { widget: 'chores', x: 0, y: 0, w: 6, h: 4 },
        { widget: 'plain', x: 6, y: 0, w: 6, h: 4 },
      ],
    }),
    'theme.json': JSON.stringify({ version: 1, mode: 'light' }),
    'widgets/chores/widget.json': JSON.stringify({ version: 1, title: 'Chores', size: { w: 6, h: 4 }, people: true }),
    'widgets/chores/index.html': PROBE,
    'widgets/plain/widget.json': JSON.stringify({ version: 1, title: 'Plain', size: { w: 6, h: 4 } }),
    'widgets/plain/index.html': PROBE,
  };
}

/** The same board with chores as the sub-tile of plain, shown as tabs, in the topic "House". */
function bundledFiles(): Record<string, string> {
  return {
    ...files(),
    'board.json': JSON.stringify({
      version: 1,
      title: 'Home',
      pinned: [{ widget: 'plain', x: 0, y: 0, w: 6, h: 4, subMode: 'tabs', groupTitle: 'House', subTiles: [{ widget: 'chores', x: 0, y: 0, w: 6, h: 4 }] }],
    }),
  };
}

const SHARED = (ref: string) => `[data-zone="shared"][data-widget="${ref}"]`;
/** The browser counts a press or key as the person's for 5 seconds; a frame let in meanwhile was not pressed into. */
const IDLE_MS = 5_500;
/** After a press on a frame's own "Press to use", one second. */
const IN_USE_MS = 1_000;

/** Alice's board, a list "Family" with Bob and Carol, chores and plain shared with it to edit. */
async function family(world: World, options: { alicePhone?: boolean; bobPhone?: boolean; files?: () => Record<string, string> } = {}) {
  const alice = await world.user('alice-', { name: 'Alice Owner', files: options.files ?? (() => files()), ...(options.alicePhone ? { viewport: { width: 390, height: 844 }, touch: true } : {}) });
  const bob = await world.user('bob-', { name: 'Bob Brother', ...(options.bobPhone ? { viewport: { width: 390, height: 844 }, touch: true } : {}) });
  const carol = await world.user('carol-', { name: 'Carol Cousin' });
  await alice.page.goto('/');
  const server = { url: new URL(alice.page.url()).origin } as Parameters<typeof apiCall>[1];
  const made = await alice.page.request.fetch('/api/lists', { method: 'POST', headers: { origin: server.url }, data: { name: 'Family' } });
  expect(made.status()).toBe(201);
  const list = ((await made.json()) as { id: string }).id;
  for (const member of [bob.handle, carol.handle]) expect(await apiCall(alice.page, server, 'PUT', `/api/lists/${list}/members/${member}`)).toBe(200);
  for (const widget of ['chores', 'plain']) expect(await apiCall(alice.page, server, 'PUT', `/api/shares/${widget}`, { lists: [{ id: list, access: 'edit' }], instance: false })).toBe(200);
  return { alice, bob, carol, server, list };
}

const sharedFrame = (page: Page, ref: string) => page.frameLocator(`${SHARED(ref)} iframe`);

/** Switched on by Alice, with Alice and Bob saying yes. */
async function switchedOn(world: World) {
  const all = await family(world);
  const { alice, bob, server, list } = all;
  expect(await apiCall(alice.page, server, 'PUT', '/api/shares/chores', { lists: [{ id: list, access: 'edit' }], instance: false, people: true })).toBe(200);
  for (const who of [alice, bob]) expect(await apiCall(who.page, server, 'PUT', `/api/people/${alice.handle}/chores/answer`, { answer: 'yes' })).toBe(200);
  return all;
}

test('the switch is in the share dialog of a tile made for it, shared with a list, and the step stands before it on a phone', async ({ world }) => {
  const { alice, bob, server, list } = await family(world, { bobPhone: true });
  const ref = `@${alice.handle}/chores`;

  await alice.page.goto('/');
  await alice.page.locator(pinned('plain')).getByRole('button', { name: /Change who sees Plain/ }).click();
  await expect(alice.page.getByRole('dialog')).toBeVisible();
  await expect(alice.page.getByTestId('people-switch')).toHaveCount(0);
  await alice.page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();
  await alice.page.locator(pinned('chores')).getByRole('button', { name: /Change who sees Chores/ }).click();
  const toggle = alice.page.getByRole('checkbox', { name: /Let this tile know the people it is shared with/ });
  await expect(toggle).not.toBeChecked();
  await bob.page.goto('/shared');
  await expect(sharedFrame(bob.page, ref).locator('#people')).toHaveText('null');
  await expect(bob.page.getByTestId('people-step')).toHaveCount(0);

  await toggle.check();
  await expect(toggle).toBeChecked();
  await expect(alice.page.getByTestId('people-author')).toContainText('Your own builder wrote its page');
  await alice.page.getByRole('dialog').getByRole('button', { name: 'Done' }).click();

  // The owner is asked like the others, in the tile's place.
  await expect(alice.page.locator(pinned('chores')).getByTestId('people-step')).toBeVisible();
  await expect(alice.page.locator(pinned('chores')).getByTestId('people-step')).toContainText('“Alice Owner”');
  await expect(alice.page.locator(`${pinned('chores')} iframe`)).toHaveCount(0);
  await alice.page.locator(pinned('chores')).getByRole('button', { name: 'Show my name' }).click();
  await expect(alice.page.locator(pinned('chores')).getByTestId('people-step')).toHaveCount(0);
  const aliceFrame = alice.page.frameLocator(`${pinned('chores')} iframe`);
  await expect(aliceFrame.locator('#me')).toHaveText('Alice Owner');

  // Bob, on a phone: the step stands where the tile was, readable without hover, before any frame.
  await bob.page.reload();
  const step = bob.page.locator(SHARED(ref)).getByTestId('people-step');
  await expect(step).toBeVisible();
  await expect(step).toContainText('Alice Owner');
  await expect(step).toContainText('the other person it is shared with');
  await expect(step).toContainText('“Bob Brother”');
  await expect(step).toContainText('never your handle');
  await expect(bob.page.locator(`${SHARED(ref)} iframe`)).toHaveCount(0);
  for (const text of [/Show your name in/, /It would show your name to Alice Owner/]) {
    const line = step.getByText(text).first();
    await line.scrollIntoViewIfNeeded();
    await expect(line).toBeInViewport({ ratio: 1 });
    expect(await line.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
    expect(await line.evaluate((el) => getComputedStyle(el).visibility)).toBe('visible');
  }
  const yes = step.getByRole('button', { name: 'Show my name' });
  const no = step.getByRole('button', { name: 'Use it without my name' });
  for (const button of [yes, no]) expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(30);
  expect(await yes.getAttribute('class')).toBe(await no.getAttribute('class'));
  await yes.tap();
  await expect(bob.page.getByTestId('people-step')).toHaveCount(0);
  const bobFrame = sharedFrame(bob.page, ref);
  await expect(bobFrame.locator('#me')).toHaveText('Bob Brother');
  await expect(bobFrame.locator('#people')).toHaveText('Alice Owner*,Bob Brother');
  // Each by an id of this tile alone, never a handle.
  await expect(bobFrame.locator('#ids')).toHaveText(/^pp_[A-Za-z0-9_-]{16},pp_[A-Za-z0-9_-]{16}$/);
  await expect(bobFrame.locator('body')).not.toContainText(alice.handle);
  await expect(bobFrame.locator('body')).not.toContainText(bob.handle);
  // The plain tile, shared with the same list, gets the plain board:init, without its people.
  await expect(sharedFrame(bob.page, `@${alice.handle}/plain`).locator('#init')).toHaveText('by,byMe,data,name,readOnly,theme,type,updatedAt');
  await expect(sharedFrame(bob.page, `@${alice.handle}/plain`).locator('#people')).toHaveText('null');
  await expect(bobFrame.locator('#init')).toHaveText('by,byMe,data,name,people,readOnly,theme,type,updatedAt');

  expect(await apiCall(alice.page, server, 'PUT', '/api/shares/chores', { lists: [{ id: list, access: 'edit' }], instance: false, people: false })).toBe(200);
  await expect(bobFrame.locator('#people')).toHaveText('null', { timeout: 10_000 });
});

test('with the keyboard, "Use it without my name" leaves the person unnamed, and the settings change it later', async ({ world }) => {
  const { alice, bob, carol, server, list } = await family(world);
  const ref = `@${alice.handle}/chores`;
  expect(await apiCall(alice.page, server, 'PUT', '/api/shares/chores', { lists: [{ id: list, access: 'edit' }], instance: false, people: true })).toBe(200);
  expect(await apiCall(bob.page, server, 'PUT', `/api/people/${alice.handle}/chores/answer`, { answer: 'yes' })).toBe(200);

  await carol.page.goto('/shared');
  const step = carol.page.locator(SHARED(ref)).getByTestId('people-step');
  await expect(step).toBeVisible();
  const no = step.getByRole('button', { name: 'Use it without my name' });
  await step.getByRole('button', { name: 'Show my name' }).focus();
  await carol.page.keyboard.press('Tab');
  await expect(no).toBeFocused();
  await carol.page.keyboard.press('Enter');
  const frame = sharedFrame(carol.page, ref);
  await expect(frame.locator('#me')).toHaveText('null');
  await expect(frame.locator('#people')).toHaveText('Bob Brother');
  await putToUse(carol.page.locator(SHARED(ref)));
  await carol.page.waitForTimeout(IDLE_MS);
  await frame.locator('#tick').click();
  await expect(frame.locator('#result')).toHaveText('unnamed');

  await carol.page.goto('/settings/your-name-in-tiles');
  const row = carol.page.locator('.people-row[data-widget="chores"]');
  await expect(row).toHaveAttribute('data-answer', 'no');
  await expect(carol.page.getByText('stays there after a no')).toBeVisible();
  await row.getByRole('button', { name: 'Show my name' }).click();
  await expect(row).toHaveAttribute('data-answer', 'yes');
  await carol.page.goto('/shared');
  await expect(sharedFrame(carol.page, ref).locator('#me')).toHaveText('Carol Cousin');
});

test('a mark comes from a press in its own frame, one a second; the person is told outside the tile and clears it in the settings; the owner clears', async ({ world }) => {
  const { alice, bob, server } = await switchedOn(world);
  const ref = `@${alice.handle}/chores`;
  await bob.page.goto('/shared');
  const bobTile = bob.page.locator(SHARED(ref));
  const bobFrame = sharedFrame(bob.page, ref);
  await expect(bobFrame.locator('#me')).toHaveText('Bob Brother');
  // "Press to use", then a press of his own in it a second later: the frame came in with the cover's
  // press, whose wait is one second (not five from the frame coming in), so the mark is set; the page
  // says so outside the tile.
  await putToUse(bobTile);
  await bob.page.waitForTimeout(IN_USE_MS + 200);
  await bobFrame.locator('#tick').click();
  await expect(bobFrame.locator('#result')).toHaveText('ok');
  await expect(bobFrame.locator('#marks')).toHaveText('dishes=Bob Brother');
  await expect(bob.page.getByTestId('mark-notice')).toContainText('You marked 1 thing in “Chores”.');
  // A second change within the second: refused.
  await bobFrame.locator('#untick').click();
  await expect(bobFrame.locator('#result')).toHaveText('too_fast');
  // A message that names someone else: the board sets the presser's own.
  await bobFrame.locator('body').evaluate((body, owner) => {
    const button = document.createElement('button');
    button.id = 'forge';
    button.textContent = 'Forge';
    button.onclick = () => window.parent.postMessage({ type: 'board:mark', id: 'f1', key: 'forged', value: 'by alice', person: owner, by: { id: owner, name: 'Alice Owner' } }, '*');
    body.append(button);
  }, alice.handle);
  await bob.page.waitForTimeout(1_100);
  await bobFrame.locator('#forge').click();
  await alice.page.goto('/');
  const aliceFrame = alice.page.frameLocator(`${pinned('chores')} iframe`);
  await expect(aliceFrame.locator('#marks')).toHaveText('dishes=Bob Brother forged=Bob Brother');
  // Bob sees his marks in the settings and clears one there.
  await bob.page.goto('/settings/your-name-in-tiles');
  const marks = bob.page.locator('.people-row[data-widget="chores"]').getByTestId('own-marks');
  await expect(marks.locator('.people-mark')).toHaveCount(2);
  // The count above the marks is one line, with no empty room under it (a row's line grows only along a row).
  expect((await marks.locator('.secret-meta').boundingBox())!.height).toBeLessThan(40);
  await marks.locator('.people-mark[data-key="forged"]').getByRole('button', { name: /Clear your mark/ }).click();
  await expect(marks.locator('.people-mark')).toHaveCount(1);
  await expect(aliceFrame.locator('#marks')).toHaveText('dishes=Bob Brother');
  // The owner clears everyone's marks of a key, by a press of hers, and is told so.
  await alice.page.waitForTimeout(IDLE_MS);
  await aliceFrame.locator('#clear').click();
  await expect(aliceFrame.locator('#result')).toHaveText('ok');
  await expect(aliceFrame.locator('#marks')).toHaveText('');
  await expect(alice.page.getByTestId('mark-notice')).toContainText('You cleared everyone’s marks of 1 thing in “Chores”.');
  // On the board the notice stands above the dock, never on its buttons.
  const notice = await alice.page.getByTestId('mark-notice').boundingBox();
  const dock = await alice.page.locator('.board-dock').boundingBox();
  expect(notice!.y + notice!.height).toBeLessThanOrEqual(dock!.y);
  expect(await apiCall(alice.page, server, 'GET', `/api/people/${alice.handle}/chores`)).toBe(200);
});

test('a sub-tile that knows its people: the step in its tab, a mark by a press in its own frame, and the same tile in its topic', async ({ world }) => {
  const { alice, server, list } = await family(world, { files: bundledFiles });
  expect(await apiCall(alice.page, server, 'PUT', '/api/shares/chores', { lists: [{ id: list, access: 'edit' }], instance: false, people: true })).toBe(200);
  await alice.page.goto('/');
  const cell = alice.page.locator('.cell[data-bundled="tabs"]');
  await cell.getByRole('tab', { name: 'Chores' }).click();
  const step = cell.getByTestId('people-step');
  await expect(step).toBeVisible();
  await expect(step).toContainText('Show your name in “Chores”?');
  await step.getByRole('button', { name: 'Show my name' }).click();
  const frame = alice.page.frameLocator('.cell[data-bundled="tabs"] iframe');
  await expect(frame.locator('#me')).toHaveText('Alice Owner');
  await alice.page.waitForTimeout(IDLE_MS);
  await frame.locator('#tick').click();
  await expect(frame.locator('#result')).toHaveText('ok');
  await expect(frame.locator('#marks')).toHaveText('dishes=Alice Owner');
  // Its topic opened as a board of its own: the same tile, with its people and its mark.
  await cell.getByRole('button', { name: 'Open topic “House”', exact: true }).click();
  const inTopic = alice.page.frameLocator('.subboard-subs .tile[data-widget="chores"] iframe');
  await expect(inTopic.locator('#me')).toHaveText('Alice Owner');
  await expect(inTopic.locator('#marks')).toHaveText('dishes=Alice Owner');
});

/**
 * Both answers of a step stand inside its tile, of one size, and nothing lies over them; the step is not
 * scrolled to show them (the room above them scrolls, the step itself does not).
 */
async function answersInTile(page: Page, step: Locator) {
  await expect(step).toBeVisible();
  const tile = step.locator('xpath=ancestor::*[contains(concat(" ", normalize-space(@class), " "), " tile ")][1]');
  await tile.scrollIntoViewIfNeeded();
  const box = (await tile.boundingBox())!;
  const boxes = [];
  for (const name of ['Meinen Namen zeigen', 'Ohne meinen Namen nutzen']) {
    const button = step.getByRole('button', { name, exact: true });
    const b = (await button.boundingBox())!;
    expect(b.x, name).toBeGreaterThanOrEqual(box.x);
    expect(b.y, name).toBeGreaterThanOrEqual(box.y);
    expect(b.x + b.width, name).toBeLessThanOrEqual(box.x + box.width + 0.5);
    expect(b.y + b.height, name).toBeLessThanOrEqual(box.y + box.height + 0.5);
    const free = await button.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return at !== null && el.contains(at);
    });
    expect(free, `${name} is not covered`).toBe(true);
    boxes.push(b);
  }
  expect(Math.abs(boxes[0]!.width - boxes[1]!.width)).toBeLessThanOrEqual(1);
  expect(Math.abs(boxes[0]!.height - boxes[1]!.height)).toBeLessThanOrEqual(1);
  expect(await step.evaluate((el) => el.scrollTop)).toBe(0);
  // What they answer is each one's description, and its room scrolls to its last line.
  const yes = step.getByRole('button', { name: 'Meinen Namen zeigen', exact: true });
  const described = await yes.evaluate((el) => document.getElementById(el.getAttribute('aria-describedby') ?? '')?.textContent ?? '');
  expect(described).toContain('Dein Name in Kacheln');
  const later = step.locator('.people-step-later');
  await later.scrollIntoViewIfNeeded();
  await expect(later).toBeInViewport({ ratio: 1 });
}

test('on a phone in German, both answers of the step stand in the tile, uncovered: in a tile, in a tab and in an opened topic', async ({ world }) => {
  for (const board of [files, bundledFiles]) {
    const { alice, server, list } = await family(world, { alicePhone: true, files: board });
    expect(await apiCall(alice.page, server, 'PUT', '/api/me', { language: 'de' })).toBe(200);
    expect(await apiCall(alice.page, server, 'PUT', '/api/shares/chores', { lists: [{ id: list, access: 'edit' }], instance: false, people: true })).toBe(200);
    await alice.page.goto('/');
    if (board === files) {
      await answersInTile(alice.page, alice.page.locator(pinned('chores')).getByTestId('people-step'));
      continue;
    }
    const cell = alice.page.locator('.cell[data-bundled="tabs"]');
    await cell.getByRole('tab', { name: 'Chores' }).click();
    await answersInTile(alice.page, cell.getByTestId('people-step'));
    await cell.getByRole('button', { name: 'Thema „House“ öffnen', exact: true }).click();
    await answersInTile(alice.page, alice.page.locator('.subboard-subs .tile[data-widget="chores"]').getByTestId('people-step'));
  }
});

test('after a press on the page, a press in the tile gives a mark 5 seconds after the press on the page, not 5 seconds after the frame came in', async ({ world }) => {
  const { alice } = await switchedOn(world);
  await alice.page.goto('/');
  const frame = alice.page.frameLocator(`${pinned('chores')} iframe`);
  await expect(frame.locator('#me')).toHaveText('Alice Owner');
  await alice.page.waitForTimeout(IDLE_MS);
  await alice.page.locator('h1.board-title').click();
  // Within 5 seconds of the press on the page: the frame came in while it counted, so no mark.
  await alice.page.waitForTimeout(2_500);
  await frame.locator('#tick').click();
  await expect(frame.locator('#result')).toHaveText('no_press');
  // Once that press has run out, the next tick is taken, though the frame came in less than 5 seconds ago.
  await alice.page.waitForTimeout(3_000);
  await frame.locator('#tick').click();
  await expect(frame.locator('#result')).toHaveText('ok');
  await expect(frame.locator('#marks')).toHaveText('dishes=Alice Owner');
});

test('no stream of marks from a press elsewhere and a resting pointer, none within a second of "Press to use" and at most three from then, none from a second frame of the same tile', async ({ world }) => {
  const { alice, bob, server } = await switchedOn(world);
  expect(await apiCall(alice.page, server, 'PUT', '/api/data/chores', { grab: true })).toBe(200);
  // Alice: a press on another tile's button, then the pointer onto chores, which focuses itself and asks 14 times.
  await alice.page.goto('/');
  const chores = alice.page.frameLocator(`${pinned('chores')} iframe`);
  await expect(chores.locator('#me')).toHaveText('Alice Owner');
  await alice.page.frameLocator(`${pinned('plain')} iframe`).locator('#tick').click();
  await alice.page.locator(`${pinned('chores')} iframe`).hover();
  await expect(chores.locator('#auto')).not.toHaveText('-', { timeout: 6_000 });
  await alice.page.waitForTimeout(5_000);
  await expect(chores.locator('#set')).toHaveText('0');
  // Bob: only the press that puts the tile to use; the tile focuses itself as the pointer comes back
  // and asks every 300 ms. None within a second of that press; from
  // then at most three, the cap of a frame, while that press counts, and the notice tells Bob.
  await bob.page.goto('/shared');
  const ref = `@${alice.handle}/chores`;
  const tile = bob.page.locator(SHARED(ref));
  const frame = sharedFrame(bob.page, ref);
  await expect(frame.locator('#me')).toHaveText('Bob Brother');
  await bob.page.evaluate(() => {
    document.addEventListener(
      'click',
      (event) => {
        if (event.target instanceof Element && event.target.closest('.frame-cover')) (window as unknown as { coverAt: number }).coverAt = Date.now();
      },
      true,
    );
  });
  await putToUse(tile);
  await bob.page.mouse.move(5, 5);
  await tile.locator('iframe').hover();
  await expect(frame.locator('#auto')).not.toHaveText('-', { timeout: 6_000 });
  await bob.page.waitForTimeout(5_000);
  const set = Number(await frame.locator('#set').textContent());
  expect(set).toBeLessThanOrEqual(3);
  if (set > 0) {
    const coverAt = await bob.page.evaluate(() => (window as unknown as { coverAt: number }).coverAt);
    expect(Number(await frame.locator('#first').textContent()) - coverAt).toBeGreaterThanOrEqual(IN_USE_MS - 50);
    await expect(bob.page.getByTestId('mark-notice')).toContainText('“Chores”');
  }

  // Chores twice on Alice's board, in Now and pinned; both ask by themselves every 200 ms.
  expect(await apiCall(alice.page, server, 'PUT', '/api/data/chores', { auto: true })).toBe(200);
  expect(await apiCall(alice.page, server, 'PUT', '/api/now', { entries: [{ widget: 'chores', reason: 'twice', until: new Date(Date.now() + 3_600_000).toISOString() }] })).toBe(200);
  await alice.page.goto('/');
  const nowFrame = alice.page.frameLocator('[data-zone="now"][data-widget="chores"] iframe');
  await expect(nowFrame.locator('#auto')).toHaveText('no_press');
  await expect(chores.locator('#auto')).toHaveText('no_press');
  // A press of hers in the Now frame, after a quiet moment: that frame's next ask is taken; the pinned one's are not.
  await alice.page.waitForTimeout(IDLE_MS);
  await nowFrame.locator('#people').click();
  await expect(nowFrame.locator('#set')).not.toHaveText('0', { timeout: 5_000 });
  await alice.page.waitForTimeout(1_000);
  await expect(chores.locator('#set')).toHaveText('0');
});
