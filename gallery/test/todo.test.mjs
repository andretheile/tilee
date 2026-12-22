// The to-do starter (the template's widget in two languages) with the real SDK: two people on one
// shared list keep both their changes, every change is a board.update, a failed save goes back,
// and a viewer cannot change anything.

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { renderStarter } from '../render.mjs';
import { closeBrowser, openBoard, until } from './harness.mjs';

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
    const html = renderStarter('todo', 'de');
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
    const html = renderStarter('todo', 'en');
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
    const html = renderStarter('todo', 'en');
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

describe('the todo starter fresh and emptied', () => {
  it('fresh it invites on its cover and stays open; used and emptied it says "Nothing to do" and is empty (both languages)', async (t) => {
    for (const [lang, locale, words] of [
      ['en', 'en-GB', { cover: 'No tasks yet Open it to add your first task.', opened: 'No tasks yet Add a task below.', emptied: 'Nothing to do', add: 'New task', del: 'Delete Milk' }],
      ['de', 'de-DE', { cover: 'Noch keine Aufgaben Öffne sie, um deine erste einzutragen.', opened: 'Noch keine Aufgaben Trag unten eine Aufgabe ein.', emptied: 'Nichts zu tun', add: 'Neue Aufgabe', del: 'Milk löschen' }],
    ]) {
      const html = renderStarter('todo', lang);
      const board = await openBoard({
        fresh: { html, widget: 'fresh', view: 'cover', width: 300, height: 300 },
        opened: { html, widget: 'fresh', width: 400, height: 400 },
        emptied: { html, widget: 'emptied', data: { items: [] }, view: 'cover', width: 300, height: 300 },
      }, { locale });
      if (!board) return t.skip('no Chromium');
      try {
        const shown = (name) => board.frame(name).evaluate(() => document.getElementById('empty').innerText.replace(/\s+/g, ' ').trim());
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
