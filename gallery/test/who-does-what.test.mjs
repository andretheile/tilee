// The "Shared to-dos" starter with the real SDK: where the tile knows its
// people, a to-do is for one of them (by the tile's id for them, never a handle) or for anyone; each
// person ticks with a mark of their own that holds the to-do's text as they saw it, and that counts
// only while the text is still the same; an unnamed person cannot tick; the owner, named or not,
// clears what is done and the marks of to-dos that are gone; an item without an id gets one with the
// next change, never from its place. Where it does not know them (a page, a preview), it is a plain
// shared to-do list that names nobody.

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { closeBrowser, openBoard, starterManifest, starterPage, until } from './harness.mjs';

after(closeBrowser);

// As a tile is told them: an id of that tile alone, and the name each person chose.
const ANN = { id: 'pp_annAAAAAAAAAAAAAA', name: 'Ann', owner: true };
const BOB = { id: 'pp_bobBBBBBBBBBBBBBB', name: 'Bob' };
const DATA = {
  items: [
    { id: 'w1', text: 'Take the bins out', for: BOB.id, done: false },
    { id: 'w2', text: 'Water the plants', for: null, done: false },
    { id: 'w3', text: 'Clean the bathroom', for: 'pp_goneGGGGGGGGGGGGG', done: false },
  ],
};
const meta = (board, name) => board.frame(name).evaluate(() => [...document.querySelectorAll('#list li')].map((li) => `${li.querySelector('.text').textContent}|${li.querySelector('.meta')?.textContent ?? ''}`));
const marks = (board) => board.shell(() => window.fakeShell.marks('starter'));

describe('the "Shared to-dos" starter', () => {
  it('says in its widget.json that it is made to know its people, and only that', () => {
    const manifest = starterManifest('who-does-what');
    assert.equal(manifest.people, true);
    assert.deepEqual(Object.keys(manifest).sort(), ['dataVersion', 'de', 'description', 'en', 'from', 'people', 'size', 'title', 'version']);
  });

  it('with its people: each ticks their own with the text they saw, the others see whose it is, an unnamed person cannot tick', async (t) => {
    const html = starterPage('who-does-what', 'en');
    const list = [ANN, BOB];
    const board = await openBoard({
      ann: { html, data: DATA, user: { id: 'ann', name: 'Ann' }, people: { list, me: ANN.id, owner: true }, width: 420, height: 420 },
      bob: { html, data: DATA, user: { id: 'bob', name: 'Bob' }, people: { list, me: BOB.id }, width: 420, height: 420 },
      // Carol said no: she sees the names of those who said yes, and cannot tick.
      carol: { html, data: DATA, user: { id: 'carol', name: 'Carol' }, people: { list, me: null }, width: 420, height: 420 },
    });
    if (!board) return t.skip('no Chromium');
    try {
      assert.deepEqual(await meta(board, 'bob'), ['Take the bins out|for you', 'Water the plants|', 'Clean the bathroom|for someone not named here']);
      assert.deepEqual(await meta(board, 'ann'), ['Take the bins out|for Bob', 'Water the plants|', 'Clean the bathroom|for someone not named here']);
      await board.locator('bob').getByRole('checkbox', { name: 'Take the bins out: I did it' }).click();
      await until(async () => (await meta(board, 'ann'))[0] === 'Take the bins out|for Bob, done by Bob', { message: 'Ann sees Bob’s tick' });
      // The mark holds what Bob saw; the data says nothing of who did it.
      assert.deepEqual((await marks(board)).w1.map((m) => [m.by.name, m.value]), [['Bob', { text: 'Take the bins out' }]]);
      assert.deepEqual(await board.stored(), DATA);
      assert.equal(await board.locator('carol').getByRole('checkbox', { name: 'Water the plants: I did it' }).isDisabled(), true);
      assert.match(await board.frame('carol').evaluate(() => document.getElementById('hint').textContent), /does not show your name/);
      // Someone rewrites what w1 is: Bob's tick no longer counts for it, and says so.
      await board.shell(() => window.fakeShell.change('starter', { items: [{ id: 'w1', text: 'Pay the rent for everyone', for: 'pp_bobBBBBBBBBBBBBBB', done: false }] }, null));
      await until(async () => (await meta(board, 'carol'))[0] === 'Pay the rent for everyone|for Bob, Bob ticked an earlier wording', { message: 'an earlier wording' });
      assert.equal(await board.locator('bob').getByRole('checkbox', { name: 'Pay the rent for everyone: I did it' }).getAttribute('aria-checked'), 'false');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('the owner clears what is done and the marks of to-dos that are gone, named or not; someone else\'s delete leaves them for that', async (t) => {
    const html = starterPage('who-does-what', 'en');
    const list = [BOB];
    const board = await openBoard({
      // Ann, the owner, said no: she is not named, and still clears.
      ann: { html, data: DATA, user: { id: 'ann', name: 'Ann' }, people: { list, me: null, owner: true }, width: 420, height: 420 },
      bob: { html, data: DATA, user: { id: 'bob', name: 'Bob' }, people: { list, me: BOB.id }, width: 420, height: 420 },
    });
    if (!board) return t.skip('no Chromium');
    try {
      await board.locator('bob').getByRole('checkbox', { name: 'Take the bins out: I did it' }).click();
      await until(async () => (await meta(board, 'ann'))[0] === 'Take the bins out|for Bob, done by Bob', { message: 'ticked' });
      // Bob, a named non-owner, deletes "Water the plants" after ticking it: its mark stays, unseen.
      await board.page.waitForTimeout(1100);
      await board.locator('bob').getByRole('checkbox', { name: 'Water the plants: I did it' }).click();
      await until(async () => Object.keys(await marks(board)).includes('w2'), { message: 'w2 ticked' });
      await board.locator('bob').getByRole('button', { name: 'Delete Water the plants' }).click();
      await until(async () => (await board.stored()).items.length === 2, { message: 'w2 gone from the data' });
      assert.ok(Object.keys(await marks(board)).includes('w2'), 'a non-owner cannot clear everyone’s marks');
      assert.equal((await board.log()).marks.filter((m) => m.frame === 'bob' && m.clear === 'all').length, 0, 'and does not try');
      // Ann clears what is done: the done to-do goes from the data, and its marks and w2's in one change.
      await board.locator('ann').getByRole('button', { name: 'Clear 1 done' }).click();
      await until(async () => (await board.stored()).items.length === 1, { message: 'the done one taken out' });
      await until(async () => Object.keys(await marks(board)).length === 0, { message: 'every mark of what is gone cleared' });
      assert.equal((await board.log()).marks.filter((m) => m.frame === 'ann').length, 1, 'one change');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('an item without an id cannot be ticked until a change gives it one, never by its place; a new to-do is for one of its people (German page)', async (t) => {
    const html = starterPage('who-does-what', 'de');
    const data = { items: [{ text: 'Fenster putzen', for: null }] };
    const board = await openBoard({ ann: { html, data, user: { id: 'ann', name: 'Ann' }, people: { list: [ANN, BOB], me: ANN.id, owner: true }, width: 420, height: 360 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      const ann = board.locator('ann');
      assert.equal(await ann.getByRole('checkbox', { name: 'Fenster putzen: erledigt' }).isDisabled(), true);
      await ann.getByRole('combobox', { name: 'Für wen' }).selectOption({ label: 'Bob' });
      await ann.getByRole('textbox', { name: 'Neue Aufgabe' }).fill('Fahrrad flicken');
      await ann.getByRole('textbox', { name: 'Neue Aufgabe' }).press('Enter');
      await until(async () => (await board.stored())?.items?.length === 2, { message: 'stored' });
      const [first, second] = (await board.stored()).items;
      assert.match(first.id, /^[a-z0-9]{8,}$/);
      assert.equal(second.for, BOB.id);
      assert.equal(await ann.getByRole('checkbox', { name: 'Fenster putzen: erledigt' }).isDisabled(), false);
      assert.deepEqual(await meta(board, 'ann'), ['Fenster putzen|', 'Fahrrad flicken|für Bob']);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('without its people (a page, a preview) it is a plain to-do list and names nobody', async (t) => {
    const html = starterPage('who-does-what', 'en');
    const board = await openBoard({ ann: { html, data: DATA, user: { id: 'ann', name: 'Ann' }, width: 420, height: 360 } });
    if (!board) return t.skip('no Chromium');
    try {
      assert.deepEqual(await meta(board, 'ann'), ['Take the bins out|for someone not named here', 'Water the plants|', 'Clean the bathroom|for someone not named here']);
      assert.equal(await board.locator('ann').getByRole('combobox').isHidden(), true);
      await board.locator('ann').getByRole('checkbox', { name: 'Water the plants done' }).click();
      await until(async () => (await board.stored()).items[1].done === true, { message: 'done in the data' });
      assert.deepEqual((await board.log()).marks, []);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });
});

describe('"Who can do this?" at a to-do for anyone', () => {
  const list = [ANN, BOB];
  const question = (change, counts) => ({ id: 'ask_1', text: 'Who can do this? Water the plants', answers: ['Yes', 'No'], need: 1, until: '2026-12-11T09:00:00.000Z', asked: 2, counts, named: [], change });
  const asks = (board) => board.log().then((log) => log.asks);

  it('one press hands the question to the board, whose first yes is entered as whom it is for; asked, the to-do says so', async (t) => {
    const html = starterPage('who-does-what', 'en');
    const board = await openBoard({ ann: { html, data: DATA, user: { id: 'ann', name: 'Ann' }, people: { list, me: ANN.id, owner: true }, asks: { asks: [], can: true }, width: 420, height: 420 } });
    if (!board) return t.skip('no Chromium');
    try {
      const ann = board.locator('ann');
      // Only the to-do for anyone can be put to the others.
      assert.deepEqual(await ann.getByRole('button', { name: /^Ask who/ }).evaluateAll((all) => all.map((b) => b.getAttribute('aria-label'))), ['Ask who can do it: Water the plants']);
      await ann.getByRole('button', { name: 'Ask who can do it: Water the plants' }).click();
      await until(async () => (await asks(board)).length === 1, { message: 'the board is asked for its window' });
      assert.deepEqual(await asks(board), [{ frame: 'ann', request: { text: 'Who can do this? Water the plants', change: { list: 'items', id: 'w2', set: { for: '$person' } } }, refused: null }]);
      assert.deepEqual((await board.log()).writes, [], 'and nothing is written for it');
      await board.shell((asked) => window.fakeShell.asks('ann', [asked]), question({ list: 'items', id: 'w2' }, [0, 1]));
      await until(async () => (await meta(board, 'ann'))[1] === 'Water the plants|asked, 1 of 2 answered', { message: 'asked' });
      assert.equal(await ann.getByRole('button', { name: /^Ask who/ }).count(), 0);
      // Settled: the first yes is in the data, and the question is no longer open.
      await board.shell(([data, bob]) => { window.fakeShell.change('starter', { items: data.items.map((i) => (i.id === 'w2' ? { ...i, for: bob } : i)) }, null); window.fakeShell.asks('ann', []); }, [DATA, BOB.id]);
      await until(async () => (await meta(board, 'ann'))[1] === 'Water the plants|for Bob', { message: 'for Bob' });
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('without its people it asks and enters nothing; who may only look, a page and the cover offer nothing', async (t) => {
    const html = starterPage('who-does-what', 'de');
    const long = { items: [{ id: 'w1', text: 'x'.repeat(200), for: null, done: false }, { id: 'w2', text: 'Fenster putzen', for: null, done: true }] };
    const board = await openBoard({
      ann: { html, data: long, user: { id: 'ann', name: 'Ann' }, asks: { asks: [], can: true }, width: 420, height: 420 },
      cover: { html, user: { id: 'ann', name: 'Ann' }, asks: { asks: [], can: true }, view: 'cover', width: 300, height: 300 },
      looking: { html, user: { id: 'bob', name: 'Bob' }, asks: { asks: [], can: false }, readOnly: true, width: 420, height: 420 },
      page: { html, readOnly: true, width: 420, height: 420 },
    }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      for (const name of ['cover', 'looking', 'page']) assert.equal(await board.locator(name).getByRole('button', { name: /^Fragen/ }).filter({ visible: true }).count(), 0, name);
      await board.locator('ann').getByRole('button', { name: /^Fragen, wer das machen kann/ }).click();
      await until(async () => (await asks(board)).length === 1, { message: 'handed over' });
      const [{ request }] = await asks(board);
      assert.deepEqual(Object.keys(request), ['text']);
      assert.equal(request.text, `Wer kann das machen? ${'x'.repeat(138)}…`);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });
});

describe('the who-does-what starter fresh and emptied', () => {
  it('fresh it invites on its cover and stays open; used and emptied it says "Nothing to do" and is empty (both languages)', async (t) => {
    for (const [lang, locale, words] of [
      ['en', 'en-GB', { cover: 'What needs doing, and who does it? Add a to-do', opened: 'What needs doing, and who does it? Add a to-do below.', emptied: 'Nothing to do Add a to-do', add: 'New to-do', del: 'Delete Milk' }],
      ['de', 'de-DE', { cover: 'Was ist zu tun, und wer macht’s? Aufgabe eintragen', opened: 'Was ist zu tun, und wer macht’s? Trag unten eine Aufgabe ein.', emptied: 'Nichts zu tun Aufgabe eintragen', add: 'Neue Aufgabe', del: 'Milk löschen' }],
    ]) {
      const html = starterPage('who-does-what', lang);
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
