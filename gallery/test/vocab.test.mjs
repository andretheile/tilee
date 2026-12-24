// The vocabulary starter: Leitner boxes with their awkward cases (the top box, a month end, a leap
// day, a card without a box or a date), a "not yet" card that comes again in the same session, a
// whole session with the keyboard alone in which every answer is a board.update, and the session's
// card fitting its tile.

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { renderStarter, starterExample } from '../render.mjs';
import { nowLinesOf } from '../../shell/src/shared/types.ts';
import { layoutProblemsInPage } from './checks.mjs';
import { closeBrowser, NOW, openBoard, sizesFor, TODAY, until } from './harness.mjs';

after(closeBrowser);

describe('the vocabulary starter', () => {
  let board;
  const answered = (card, knew, day) => board.frame('w').evaluate(([c, k, d]) => answered(c, k, d), [card, knew, day]);

  before(async () => {
    board = await openBoard({ w: { html: renderStarter('vocab', 'en'), data: null } });
  });
  after(async () => {
    await board?.close();
  });

  it('moves a card up a box and makes it due after that box\'s interval, or back to box 1 today', async (t) => {
    if (!board) return t.skip('no Chromium');
    const card = (box) => ({ id: 'a', front: 'x', back: 'y', box, due: '2026-11-20' });
    assert.deepEqual(await answered(card(1), true, '2026-11-27'), { ...card(2), due: '2026-11-29' });
    assert.deepEqual(await answered(card(3), true, '2026-11-27'), { ...card(4), due: '2026-12-05' }, 'over a month end');
    assert.deepEqual(await answered(card(4), true, '2026-12-20'), { ...card(5), due: '2027-01-05' }, 'over a year end');
    assert.deepEqual(await answered(card(5), true, '2026-11-27'), { ...card(5), due: '2026-12-13' }, 'box 5 is the top');
    assert.deepEqual(await answered(card(1), true, '2028-02-27'), { ...card(2), due: '2028-02-29' }, 'onto a leap day');
    assert.deepEqual(await answered(card(4), false, '2026-11-27'), { ...card(1), due: '2026-11-27' });
    assert.deepEqual(await answered({ id: 'b', front: 'x', back: 'y' }, true, '2026-11-27'), { id: 'b', front: 'x', back: 'y', box: 2, due: '2026-11-29' }, 'a card without a box is in box 1');
    assert.deepEqual(await answered(card(9), true, '2026-11-27'), { ...card(5), due: '2026-12-13' }, 'a box out of range is box 5');
  });

  it('knows which cards are due and which comes next in a session', async (t) => {
    if (!board) return t.skip('no Chromium');
    const run = (expr) => board.frame('w').evaluate(expr);
    assert.deepEqual(await run(`['2026-11-27', '2026-11-26', undefined, 'soon', '2026-11-28'].map((due) => isDue({ due }, '2026-11-27'))`), [true, true, true, true, false]);
    const order = await run(`(() => {
      const cards = [{ id: 'a', box: 2, due: '2026-11-27' }, { id: 'b', box: 1, due: '2026-11-25' }, { id: 'c', box: 1, due: '2026-11-27' }, { id: 'd', box: 1, due: '2026-12-01' }];
      const shown = new Map();
      const seen = [];
      for (let i = 0; i < 4; i++) { const card = pick(cards, '2026-11-27', shown); seen.push(card.id); shown.set(card.id, (shown.get(card.id) || 0) + 1); }
      return seen.join('');
    })()`);
    assert.equal(order, 'bcab', 'longest due first, the lower box first on the same day, then round again; never one not yet due');
  });
});

describe('the vocabulary starter on a board', () => {
  it('says in Now how many cards are due, one line for each of the next three days, and clears today\'s once learned', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('vocab', 'en'), data: starterExample('vocab', 'en', { today: TODAY, now: NOW }), view: 'cover', width: 270, height: 254 } });
    if (!board) return t.skip('no Chromium');
    const lastSaid = async () => (await board.log()).now.at(-1)?.lines;
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Now' });
      const lines = await lastSaid();
      // 8 cards are due today, two more tomorrow, two more the day after: each line for its own day.
      // Midnight in Berlin is 23:00 UTC the day before.
      assert.deepEqual(lines, [
        { text: '8 cards due today', from: '2026-11-26T23:00:00.000Z', until: '2026-11-27T23:00:00.000Z' },
        { text: '10 cards due today', from: '2026-11-27T23:00:00.000Z', until: '2026-11-28T23:00:00.000Z' },
        { text: '12 cards due today', from: '2026-11-28T23:00:00.000Z', until: '2026-11-29T23:00:00.000Z' },
      ]);
      assert.deepEqual(nowLinesOf(lines, NOW.getTime()), { lines });
      // Nothing due in the next three days: nothing to say.
      await board.frame('w').evaluate(() => board.setData({ cards: [{ id: 'a', front: 'der Bescheid', back: 'decision', box: 3, due: '2026-12-10' }] }));
      await until(async () => JSON.stringify(await lastSaid()) === '[]', { message: 'no lines' });
      // One card due today, learned: today's line goes at once; it is due again in two days.
      await board.frame('w').evaluate(() => board.setData({ cards: [{ id: 'a', front: 'der Bescheid', back: 'decision', box: 1, due: '2026-11-27' }] }));
      await until(async () => (await lastSaid()).length === 3, { message: 'a line for each day' });
      assert.equal((await lastSaid())[0].text, '1 card due today');
      const saidBefore = (await board.log()).now.length;
      await board.frame('w').evaluate(() => {
        document.getElementById('start').click();
        document.getElementById('show').click();
        document.getElementById('yes').click();
      });
      await until(async () => (await lastSaid()).length === 1, { message: 'today\'s line gone' });
      assert.deepEqual(await board.problems(), []);
      // The answer is stored behind the screen: when the stored cards come back, the card is not moved
      // a second time, not even for a moment (it would be due in four days, and the tile would say nothing).
      await new Promise((resolve) => setTimeout(resolve, 300));
      assert.deepEqual(await lastSaid(), [{ text: '1 card due today', from: '2026-11-28T23:00:00.000Z', until: '2026-11-29T23:00:00.000Z' }]);
      assert.ok((await board.log()).now.slice(saidBefore).every((said) => said.lines.length > 0), 'it never says nothing in between');
    } finally {
      await board.close();
    }
  });

  it('says its lines in German', async (t) => {
    const data = { cards: [{ id: 'a', front: 'notice period', back: 'die Kündigungsfrist', box: 1, due: '2026-11-27' }, { id: 'b', front: 'deposit', back: 'die Kaution', box: 1, due: '2026-11-20' }] };
    const board = await openBoard({ w: { html: renderStarter('vocab', 'de'), data, view: 'cover', width: 270, height: 254 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Now' });
      assert.deepEqual((await board.log()).now.at(-1).lines.map((line) => line.text), ['Heute 2 Karten fällig', 'Heute 2 Karten fällig', 'Heute 2 Karten fällig']);
    } finally {
      await board.close();
    }
  });

  it('shows how many are due and the boxes (English example)', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('vocab', 'en'), data: starterExample('vocab', 'en', { today: TODAY, now: NOW }), width: 277, height: 398 } });
    if (!board) return t.skip('no Chromium');
    try {
      const view = await board.frame('w').evaluate(() => [document.getElementById('due').textContent, document.getElementById('due-label').textContent, document.getElementById('deck').textContent, document.getElementById('boxes').getAttribute('aria-label')]);
      assert.deepEqual(view, ['8', 'due today', 'German → English · 20 cards', 'Cards per box: 1: 5, 2: 5, 3: 4, 4: 3, 5: 3']);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('runs a whole session with the keyboard alone; a card not known comes again; each answer a board.update', async (t) => {
    const card = (id, front, back, box, due) => ({ id, front, back, box, due });
    const data = {
      deck: { from: 'Deutsch', to: 'English' },
      cards: [card('a', 'der Termin', 'appointment', 1, '2026-11-25'), card('b', 'die Frist', 'deadline', 2, '2026-11-27'), card('c', 'der Beleg', 'receipt', 4, '2026-11-26'), card('d', 'die Kaution', 'deposit', 3, '2026-11-28')],
    };
    const board = await openBoard({ w: { html: renderStarter('vocab', 'en'), data, width: 277, height: 398 } });
    if (!board) return t.skip('no Chromium');
    const k = (key) => board.page.keyboard.press(key);
    const state = () => board.frame('w').evaluate(() => ({ focus: document.activeElement.id, front: document.getElementById('front').textContent, back: document.getElementById('back').hidden ? null : document.getElementById('back').textContent, left: document.getElementById('left').textContent }));
    const stored = async (id) => (await board.stored()).cards.find((c) => c.id === id);
    try {
      await k('Tab');
      assert.equal((await state()).focus, 'start');
      await k('Enter');
      assert.deepEqual(await state(), { focus: 'show', front: 'der Termin', back: null, left: '3 left' });
      await k('Enter');
      assert.deepEqual(await state(), { focus: 'yes', front: 'der Termin', back: 'appointment', left: '3 left' });
      await k('Enter'); // knew it
      assert.deepEqual(await state(), { focus: 'show', front: 'der Beleg', back: null, left: '2 left' });
      await k('Space');
      await k('Shift+Tab'); // from "Knew it" to "Not yet"
      assert.equal((await state()).focus, 'no');
      await k('Enter');
      assert.equal((await state()).front, 'die Frist', 'the card not known waits behind the others');
      await k('Enter');
      await k('Enter');
      assert.deepEqual(await state(), { focus: 'show', front: 'der Beleg', back: null, left: '1 left' });
      await k('Enter');
      await k('Enter');
      assert.equal((await state()).focus, 'done');
      assert.equal(await board.frame('w').evaluate(() => document.getElementById('finished-text').textContent), 'You went through 4 cards.');
      await k('Enter');
      assert.equal(await board.frame('w').evaluate(() => document.getElementById('due').textContent), '0');
      assert.equal(await board.frame('w').evaluate(() => document.getElementById('deck').textContent), 'Next: 1 tomorrow · Deutsch → English · 4 cards');

      // Answers given quickly are on their way together; one may be tried again on newer data.
      await until(async () => (await stored('c')).due === '2026-11-29' && (await stored('b')).box === 3, { message: 'every answer stored' });
      assert.deepEqual(await stored('a'), card('a', 'der Termin', 'appointment', 2, '2026-11-29'));
      assert.deepEqual(await stored('b'), card('b', 'die Frist', 'deadline', 3, '2026-12-01'));
      assert.deepEqual(await stored('c'), card('c', 'der Beleg', 'receipt', 2, '2026-11-29'), 'not yet, then known: box 1, then box 2');
      assert.deepEqual(await stored('d'), data.cards[3]);
      const writes = await board.writes();
      const log = await board.log();
      assert.equal(log.stored, 4, 'four answers stored');
      assert.equal(writes.length, 4 + log.refused, 'and a write tried again for each refused one');
      assert.ok(writes.every((w) => w.hasBase), 'every answer is a board.update');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('keeps the last answer to a card answered twice, also when all of them come back at once', async (t) => {
    const card = (id, box, due) => ({ id, front: id, back: id, box, due });
    const data = { cards: [card('a', 1, '2026-11-25'), card('b', 2, '2026-11-27'), card('c', 3, '2026-11-28')] };
    const board = await openBoard({ w: { html: renderStarter('vocab', 'en'), data, width: 277, height: 398 } });
    if (!board) return t.skip('no Chromium');
    const view = () => board.frame('w').evaluate(() => [document.getElementById('due').textContent, document.getElementById('deck').textContent]);
    try {
      // Held and let go together: the board tells the tile only of the last version, which holds every answer.
      await board.shell(() => window.fakeShell.hold(true));
      await board.frame('w').evaluate(async () => {
        document.getElementById('start').click();
        for (const said of ['no', 'yes', 'yes']) {
          document.getElementById('show').click();
          document.getElementById(said).click();
          await new Promise((resolve) => setTimeout(resolve, 20));   // each answer a write of its own
        }
        document.getElementById('done').click();
      });
      assert.deepEqual(await view(), ['0', 'Next: 1 tomorrow · 3 cards']);
      await until(async () => (await board.writes()).length === 3, { message: 'the answers sent' });
      await board.shell(() => window.fakeShell.release());
      assert.equal((await board.stored()).cards[0].due, '2026-11-29');
      assert.deepEqual(await view(), ['0', 'Next: 1 tomorrow · 3 cards'], 'the first answer does not come back over the second');
    } finally {
      await board.close();
    }
  });

  it('adds a card that is due at once, and fits a long card into its tile and onto a phone', async (t) => {
    const long = 'die Nebenkostenabrechnung für das vergangene Kalenderjahr';
    const data = { cards: [{ id: 'a', front: long, back: 'the annual statement of service charges for last year, with what is still owed', box: 1, due: '2026-11-27' }] };
    const sizes = sizesFor({ w: 3, h: 4 });
    const board = await openBoard({ own: { html: renderStarter('vocab', 'de'), widget: 'own', data, ...sizes.own, view: 'open' }, phone: { html: renderStarter('vocab', 'de'), widget: 'phone', data, ...sizes.phone, view: 'open' } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      for (const name of ['own', 'phone']) {
        await board.frame(name).evaluate(() => { document.getElementById('start').click(); document.getElementById('show').click(); });
        for (const mode of ['light', 'dark']) {
          await board.setTheme(name, mode);
          assert.deepEqual(await board.frame(name).evaluate(layoutProblemsInPage), [], `${name}, ${mode}`);
        }
      }
      await board.frame('own').evaluate(() => document.getElementById('stop').click());
      await board.locator('own').getByRole('button', { name: 'Karte eintragen' }).click();
      await board.page.keyboard.type('la playa');
      await board.page.keyboard.press('Tab');
      await board.page.keyboard.type('der Strand');
      await board.page.keyboard.press('Enter');
      await until(async () => (await board.stored('own')).cards.length === 2, { message: 'the card stored' });
      const added = (await board.stored('own')).cards[1];
      assert.deepEqual({ ...added, id: 'x' }, { id: 'x', front: 'la playa', back: 'der Strand', box: 1, due: TODAY });
      assert.equal(await board.frame('own').evaluate(() => document.getElementById('due').textContent), '2');
    } finally {
      await board.close();
    }
  });
});
