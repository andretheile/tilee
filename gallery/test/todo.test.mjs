// The to-do starter (the template's widget in two languages) with the real SDK: two people on one
// shared list keep both their changes, every change is a board.update, a failed save goes back,
// and a viewer cannot change anything. A task may have a day, set in the opened tile: then Today says it.

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { nowLinesOf } from '../../shell/src/rules/now-lines.ts';
import { closeBrowser, NOW, openBoard, pressed, starterPage, TODAY, until } from './harness.mjs';

after(closeBrowser);

const ANN = { id: 'u_ann', name: 'Ann' };
const BOB = { id: 'u_bob', name: 'Bob' };
const texts = (board, name) => board.frame(name).evaluate(() => [...document.querySelectorAll('#list li .text')].map((e) => e.textContent));
const stored = async (board) => ((await board.stored())?.items ?? []).map((i) => i.text + (i.done ? ' (done)' : '')).sort();

async function add(board, name, text, label) {
  const input = board.locator(name).getByRole('textbox', { name: label });
  await input.fill(text);
  await input.press('Enter');
}

describe('the to-do starter', () => {
  it('keeps both people\'s items when they add at the same moment (German page)', async (t) => {
    const html = starterPage('todo', 'de');
    const board = await openBoard({ ann: { html, user: ANN, width: 300, height: 400 }, bob: { html, user: BOB, width: 300, height: 400 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      await board.shell(() => window.fakeShell.hold(true));
      await add(board, 'ann', 'Milch', 'Neue Aufgabe');
      await add(board, 'bob', 'Brot', 'Neue Aufgabe');
      await until(async () => (await board.shell(() => window.fakeShell.queued())) === 2, { message: 'two writes on their way' });
      assert.deepEqual(await texts(board, 'ann'), ['Milch']);
      await board.shell(() => window.fakeShell.release());
      await until(async () => JSON.stringify(await stored(board)) === '["Brot","Milch"]', { message: 'both items stored' });
      await until(async () => (await texts(board, 'ann')).length === 2 && (await texts(board, 'bob')).length === 2, { message: 'both frames show both' });
      const log = await board.log();
      assert.equal(log.refused, 1, 'the second write was refused once and tried again on the newer list');
      assert.ok(log.writes.every((w) => w.hasBase), 'every write is a board.update');
      // Bob sees who changed the list last, in German.
      await until(async () => (await board.frame('bob').evaluate(() => document.getElementById('by').textContent)) === 'Zuletzt geändert von Ann' || (await board.frame('ann').evaluate(() => document.getElementById('by').textContent)) === 'Zuletzt geändert von Bob', { message: 'a "last changed by" line' });
      // Ticking and deleting at once: both survive.
      await board.shell(() => window.fakeShell.hold(true));
      await board.locator('ann').getByRole('checkbox', { name: 'Milch' }).click();
      await board.locator('bob').getByRole('button', { name: 'Brot löschen' }).click();
      await board.shell(() => window.fakeShell.release());
      await until(async () => JSON.stringify(await stored(board)) === '["Milch (done)"]', { message: 'tick and delete both stored' });
      await board.locator('bob').getByRole('button', { name: '1 erledigte entfernen' }).click();
      await until(async () => (await stored(board)).length === 0, { message: 'cleared' });
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('sends one person\'s quick taps one after another: each shows at once and is stored in its order at the first try', async (t) => {
    const html = starterPage('todo', 'en');
    const board = await openBoard({ ann: { html, user: ANN, width: 300, height: 400 } });
    if (!board) return t.skip('no Chromium');
    try {
      await board.shell(() => window.fakeShell.hold(true));
      await add(board, 'ann', 'Milk', 'New task');
      await add(board, 'ann', 'Eggs', 'New task');
      await board.locator('ann').getByRole('checkbox', { name: 'Milk' }).click();
      // All three show at once, and all three are with the board, each made of the one before it.
      assert.deepEqual(await texts(board, 'ann'), ['Milk', 'Eggs']);
      assert.equal(await board.locator('ann').getByRole('checkbox', { name: 'Milk' }).getAttribute('aria-checked'), 'true');
      await until(async () => (await board.shell(() => window.fakeShell.queued())) === 3, { message: 'all three writes on their way' });
      await board.shell(() => window.fakeShell.release());
      await until(async () => JSON.stringify(((await board.stored())?.items ?? []).map((i) => i.text + (i.done ? ' (done)' : ''))) === '["Milk (done)","Eggs"]', { message: 'all three stored, in their order' });
      assert.equal((await board.log()).refused, 0, 'none competed with another for the same version');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('goes back and says so when a save fails, and is read-only for a viewer (English page)', async (t) => {
    const html = starterPage('todo', 'en');
    const board = await openBoard({ ann: { html, user: ANN }, eve: { html, user: { id: 'u_eve', name: 'Eve' }, readOnly: true } });
    if (!board) return t.skip('no Chromium');
    try {
      await add(board, 'ann', 'Milk', 'New task');
      await until(async () => (await stored(board)).length === 1, { message: 'stored' });
      await board.shell(() => window.fakeShell.failNext('ann', 'disk full'));
      await add(board, 'ann', 'Eggs', 'New task');
      await until(async () => (await board.frame('ann').evaluate(() => document.getElementById('error').textContent)) === 'Could not save: disk full', { message: 'the error line' });
      await until(async () => JSON.stringify(await texts(board, 'ann')) === '["Milk"]', { message: 'back to what is stored' });
      await until(async () => JSON.stringify(await texts(board, 'eve')) === '["Milk"]', { message: 'the viewer sees it' });
      assert.equal(await board.locator('eve').getByRole('textbox', { name: 'New task' }).isVisible(), false);
      assert.equal(await board.locator('eve').getByRole('checkbox', { name: 'Milk' }).isDisabled(), true);
    } finally {
      await board.close();
    }
  });
});

describe('the to-do starter: a day for a task', () => {
  const ticked = (id) => ({ list: 'items', id, set: { done: true } });
  const items = [
    { id: 'a', text: 'Water the plants', done: false },
    { id: 'b', text: 'Pay the rent', done: false, due: TODAY },
    { id: 'c', text: 'Return the parcel', done: false, due: '2026-11-25' },
    { id: 'd', text: 'Old bill', done: true, due: '2026-11-01' },
    { id: 'e', text: 'Tax return', done: false, due: '2027-01-31' },
  ];
  const lastSaid = async (board) => (await board.log()).now.at(-1)?.lines;
  const due = (board, name, list) => board.frame(name).evaluate((ul) => [...document.querySelectorAll(`#${ul} li`)].map((li) => [li.querySelector('.text').firstChild.textContent, li.querySelector('.due')?.textContent ?? null, li.classList.contains('late')]), list);

  it('is said in Today when it is due and when it is overdue, with how the task is done; without a day a list says nothing', async (t) => {
    const html = starterPage('todo', 'en');
    // High enough for all four tasks in every look (GALLERY_LOOK).
    const board = await openBoard({ w: { html, data: { items }, view: 'cover', width: 270, height: 300 }, plain: { html, widget: 'plain', data: { items: items.slice(0, 1) }, view: 'cover', width: 270, height: 254 } });
    if (!board) return t.skip('no Chromium');
    try {
      const saidBy = async (name) => (await board.log()).now.filter((e) => e.frame === name).at(-1)?.lines;
      await until(async () => (await saidBy('w'))?.length > 0 && (await saidBy('plain')) !== undefined, { message: 'lines for Today' });
      const lines = await saidBy('w');
      assert.deepEqual(lines, [
        { text: 'Overdue: Return the parcel', from: '2026-11-25T23:00:00.000Z', until: '2026-12-26T23:00:00.000Z', due: '2026-11-25', done: ticked('c') },
        { text: 'Due today: Pay the rent', from: '2026-11-26T23:00:00.000Z', until: '2026-11-27T23:00:00.000Z', due: TODAY, done: ticked('b') },
        { text: 'Overdue: Pay the rent', from: '2026-11-27T23:00:00.000Z', until: '2026-12-26T23:00:00.000Z', due: TODAY, done: ticked('b') },
      ]);
      assert.deepEqual(nowLinesOf(lines, NOW.getTime()), { lines });
      assert.deepEqual(await saidBy('plain'), []);
      // What has its day within a week stands first, and the first of it leads.
      assert.deepEqual(await due(board, 'w', 'first'), [['Return the parcel', 'overdue since Wed 25 Nov', true], ['Pay the rent', 'due today', false], ['Water the plants', null, false], ['Tax return', 'due Sun 31 Jan', false]]);
      // A press on the board's tick: the task is done here too, and nothing else changed.
      const after = pressed({ items }, lines[0].done);
      assert.deepEqual(after, { items: items.map((i) => (i.id === 'c' ? { ...i, done: true } : i)) });
      await board.frame('w').evaluate((next) => board.setData(next), after);
      await until(async () => (await saidBy('w'))[0]?.text === 'Due today: Pay the rent', { message: 'its line gone' });
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('is set, changed and taken away in the opened tile with the keyboard; a task without a day is stored as it always was (German page)', async (t) => {
    const board = await openBoard({ ann: { html: starterPage('todo', 'de'), user: ANN, data: { items: [{ id: 'a', text: 'Miete zahlen', done: false }, { id: 'b', text: 'Blumen giessen', done: false }] }, width: 360, height: 500 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      const frame = board.locator('ann');
      const button = frame.getByRole('button', { name: 'Tag für Miete zahlen' });
      const sheet = frame.getByRole('form', { name: 'Miete zahlen' });
      const day = frame.getByLabel('Zu erledigen bis (optional)');
      const focused = () => board.frame('ann').evaluate(() => document.activeElement?.getAttribute('aria-label'));
      await button.focus();
      await button.press('Enter');
      await day.fill(TODAY);
      await day.press('Enter');
      await until(async () => (await board.stored()).items[0].due === TODAY, { message: 'the day stored' });
      assert.deepEqual((await board.stored()).items, [{ id: 'a', text: 'Miete zahlen', done: false, due: TODAY }, { id: 'b', text: 'Blumen giessen', done: false }]);
      assert.equal(await sheet.isVisible(), false);
      assert.equal(await focused(), 'Tag für Miete zahlen', 'the focus is back on the button');
      assert.deepEqual(await due(board, 'ann', 'list'), [['Miete zahlen', 'heute fällig', false], ['Blumen giessen', null, false]]);
      await until(async () => (await lastSaid(board))?.[0]?.text === 'Heute fällig: Miete zahlen', { message: 'said in Today' });
      // Escape changes nothing.
      await button.press('Enter');
      await day.fill('2026-12-24');
      await day.press('Escape');
      assert.equal(await sheet.isVisible(), false);
      assert.equal((await board.stored()).items[0].due, TODAY);
      // "No day" takes it away, and the task is as it was.
      await button.press('Enter');
      await frame.getByRole('button', { name: 'Kein Tag' }).press('Enter');
      await until(async () => !('due' in (await board.stored()).items[0]), { message: 'the day taken away' });
      assert.deepEqual((await board.stored()).items, [{ id: 'a', text: 'Miete zahlen', done: false }, { id: 'b', text: 'Blumen giessen', done: false }]);
      await until(async () => (await lastSaid(board))?.length === 0, { message: 'Today says nothing' });
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });
});

describe('the todo starter fresh and emptied', () => {
  it('fresh it invites on its cover and stays open; used and emptied it says "Nothing to do" and is empty (both languages)', async (t) => {
    for (const [lang, locale, words] of [
      ['en', 'en-GB', { cover: 'What must not be forgotten? Add a task', opened: 'What must not be forgotten? Add a task below.', emptied: 'Nothing to do Add a task', add: 'New task', del: 'Delete Milk' }],
      ['de', 'de-DE', { cover: 'Was darf nicht liegen bleiben? Aufgabe eintragen', opened: 'Was darf nicht liegen bleiben? Trag unten eine Aufgabe ein.', emptied: 'Nichts zu tun Aufgabe eintragen', add: 'Neue Aufgabe', del: 'Milk löschen' }],
    ]) {
      const html = starterPage('todo', lang);
      const board = await openBoard({
        fresh: { html, widget: 'fresh', view: 'cover', width: 300, height: 300 },
        opened: { html, widget: 'fresh', width: 400, height: 400 },
        emptied: { html, widget: 'emptied', data: { items: [] }, view: 'cover', width: 300, height: 300 },
      }, { locale });
      if (!board) return t.skip('no Chromium');
      try {
        const shown = (name) => board.frame(name).evaluate(() => [...document.querySelectorAll('#empty > :not(.t-blank)')].filter((e) => e.checkVisibility()).map((e) => e.innerText).join(' ').replace(/\s+/g, ' ').trim());
        const empty = async (name) => (await board.log()).empty.filter((e) => e.frame === name).at(-1)?.empty;
        await until(async () => (await empty('emptied')) === true, { message: 'the emptied tile says it is empty' });
        assert.equal(await empty('fresh'), false, 'a fresh tile is not empty: it invites');
        assert.equal(await shown('fresh'), words.cover);
        assert.equal(await shown('opened'), words.opened);
        assert.equal(await shown('emptied'), words.emptied);
        // Used and emptied: the person adds one and takes it out again.
        const input = board.locator('opened').getByRole('textbox', { name: words.add });
        await input.fill('Milk');
        await input.press('Enter');
        await until(async () => ((await board.stored('fresh'))?.items ?? []).length === 1, { message: 'stored' });
        await board.locator('opened').getByRole('button', { name: words.del }).click();
        await until(async () => (await empty('fresh')) === true && (await empty('opened')) === true, { message: 'emptied, it says so' });
        assert.equal(await shown('fresh'), words.emptied);
        assert.deepEqual(await board.problems(), []);
      } finally {
        await board.close();
      }
    }
  });
});
