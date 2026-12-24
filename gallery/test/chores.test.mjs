// The chores rota starter: whose turn it is, worked out from the date alone (weeks across a year
// end, days across the summer-time change, months from the 31st, before the start), the example
// as it is shown, ticking with the keyboard alone, two people ticking at the same moment, a chore
// and a person added, and a viewer; where it knows its people, a name tied to one of them, and
// Today's lines for each person looking; a turn that is swapped, by hand of the data or by a question.

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { renderStarter, starterExample, starterWidgetJson } from '../render.mjs';
import { nowLinesOf } from '../../shell/src/shared/types.ts';
import { closeBrowser, NOW, openBoard, pressed, TODAY, until } from './harness.mjs';

after(closeBrowser);

/** How a line of Today says that a turn is done: entered once, on the day of whoever presses. */
const turnDone = (id, period, by) => ({ list: 'chores', id, add: { done: { period, by, at: '$today' } }, once: 'period' });

const LENA = { id: 'u_lena', name: 'Lena' };
const JONAS = { id: 'u_jonas', name: 'Jonas' };
const PEOPLE = [{ id: 'a', name: 'Ana' }, { id: 'b', name: 'Ben' }, { id: 'c', name: 'Cem' }];

describe('the chores starter: whose turn it is', () => {
  let board;
  before(async () => {
    board = await openBoard({ w: { html: renderStarter('chores', 'en'), data: null } });
  });
  after(async () => {
    await board?.close();
  });
  const at = (chore, day) => board.frame('w').evaluate(([c, d]) => { const k = periodIndex(c, d); return [k, periodStart(c, k)]; }, [chore, day]);

  it('counts weeks across the end of a year, and days across the night the clocks change', async (t) => {
    if (!board) return t.skip('no Chromium');
    const weekly = { start: '2026-12-21', every: { n: 1, unit: 'weeks' } };
    assert.deepEqual(await at(weekly, '2027-01-03'), [1, '2026-12-28']);
    assert.deepEqual(await at(weekly, '2027-01-04'), [2, '2027-01-04']);
    const fortnightly = { start: '2026-12-21', every: { n: 2, unit: 'weeks' } };
    assert.deepEqual(await at(fortnightly, '2027-01-04'), [1, '2027-01-04']);
    assert.deepEqual(await at(fortnightly, '2027-01-17'), [1, '2027-01-04']);
    const daily = { start: '2026-03-27', every: { n: 1, unit: 'days' } };
    assert.deepEqual(await at(daily, '2026-03-30'), [3, '2026-03-30']);   // 29 March has 23 hours in Europe
    const third = { start: '2026-10-23', every: { n: 3, unit: 'days' } };
    assert.deepEqual(await at(third, '2026-10-26'), [1, '2026-10-26']);   // and 25 October 25 hours
    assert.deepEqual(await at(third, '2026-10-28'), [1, '2026-10-26']);
  });

  it('counts months from the first turn, so that a start on the 31st does not drift', async (t) => {
    if (!board) return t.skip('no Chromium');
    const monthly = { start: '2026-01-31', every: { n: 1, unit: 'months' } };
    assert.deepEqual(await at(monthly, '2026-02-27'), [0, '2026-01-31']);
    assert.deepEqual(await at(monthly, '2026-02-28'), [1, '2026-02-28']);
    assert.deepEqual(await at(monthly, '2026-03-30'), [1, '2026-02-28']);
    assert.deepEqual(await at(monthly, '2026-03-31'), [2, '2026-03-31']);
    assert.deepEqual(await at({ ...monthly, start: '2027-12-31' }, '2028-02-29'), [2, '2028-02-29']);   // 31 Jan, then a leap February
    const quarterly = { start: '2026-11-30', every: { n: 3, unit: 'months' } };
    assert.deepEqual(await at(quarterly, '2027-02-28'), [1, '2027-02-28']);
    assert.deepEqual(await at(quarterly, '2027-05-29'), [1, '2027-02-28']);
    assert.deepEqual(await at(quarterly, '2027-05-30'), [2, '2027-05-30']);
  });

  it('takes turns round and round, and knows a rota that has not started', async (t) => {
    if (!board) return t.skip('no Chromium');
    const turns = (chore, ks) => board.frame('w').evaluate(([c, list, people]) => list.map((k) => turnOf(c, k, people)), [chore, ks, PEOPLE]);
    assert.deepEqual(await turns({ order: ['b', 'c', 'a'] }, [0, 1, 2, 3, 7]), ['b', 'c', 'a', 'b', 'c']);
    assert.deepEqual(await turns({ order: ['zoe', 'c'] }, [0, 1]), ['c', 'c'], 'somebody who left is skipped');
    assert.deepEqual(await turns({}, [0, 1, 2]), ['a', 'b', 'c'], 'no order: everyone');
    const s = await board.frame('w').evaluate((people) => standing({ start: '2026-12-01', every: { n: 1, unit: 'weeks' }, order: ['c', 'a'] }, people, '2026-11-27'), PEOPLE);
    assert.equal(s.started, false);
    assert.equal(s.who, 'c');
    assert.equal(s.period, '2026-12-01');
  });

  it('a swap gives the turn to who helps out and their next own turn to whose it was, in any order of entries', async (t) => {
    if (!board) return t.skip('no Chromium');
    const turns = (chore, people = PEOPLE) => board.frame('w').evaluate(([c, list]) => Array.from({ length: 9 }, (_, k) => turnOf(c, k, list)).join(''), [chore, people]);
    const weekly = { start: '2026-11-02', every: { n: 1, unit: 'weeks' } };
    assert.equal(await turns(weekly), 'abcabcabc');
    // Turn 3 (Ana's) is done by Cem; Ana does turn 5, Cem's next.
    assert.equal(await turns({ ...weekly, swaps: [{ period: '2026-11-23', by: 'c' }] }), 'abccbaabc');
    // Then turn 5, now Ana's, goes to Ben, who gives his next one, turn 7.
    const two = [{ period: '2026-12-07', by: 'b' }, { period: '2026-11-23', by: 'c' }];
    assert.equal(await turns({ ...weekly, swaps: two }), 'abccbbaac');
    assert.equal(await turns({ ...weekly, swaps: [...two].reverse() }), 'abccbbaac');
    // The board's id for somebody is the name tied to it; a helper outside the rota gives no turn.
    assert.equal(await turns({ ...weekly, swaps: [{ period: '2026-11-23', by: 'pp_ben' }] }, PEOPLE.map((p) => (p.id === 'b' ? { ...p, is: 'pp_ben' } : p))), 'abcbacabc');
    assert.equal(await turns({ ...weekly, swaps: [{ period: '2026-11-23', by: 'x' }] }), 'abcxbcabc');
    // Whose turn it is anyway, a day no turn begins on, and entries that are none change nothing.
    assert.equal(await turns({ ...weekly, swaps: [{ period: '2026-11-23', by: 'a' }, { period: '2026-11-24', by: 'c' }, { period: '2026-10-26', by: 'c' }, null, { by: 'c' }] }), 'abcabcabc');
  });
});

describe('the chores starter on a board', () => {
  it('says in Now whose turn it is for each turn not done, until its last day, and clears it when ticked', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('chores', 'en'), data: starterExample('chores', 'en', { today: TODAY, now: NOW }), view: 'cover', width: 270, height: 254 } });
    if (!board) return t.skip('no Chromium');
    const lastSaid = async () => (await board.log()).now.at(-1)?.lines;
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Now' });
      const lines = await lastSaid();
      // This week's turns end on Sunday 29 November, the month's on the 30th; the kitchen floor and the
      // plants are done. Midnight in Berlin is 23:00 UTC the day before.
      assert.deepEqual(lines, [
        { text: "Bathroom: Alex's turn", from: '2026-11-22T23:00:00.000Z', until: '2026-11-29T23:00:00.000Z', due: '2026-11-29', done: turnDone('c1', '2026-11-23', 'alex') },
        { text: "Bins and recycling: Sophie's turn", from: '2026-11-22T23:00:00.000Z', until: '2026-11-29T23:00:00.000Z', due: '2026-11-29', done: turnDone('c3', '2026-11-23', 'sophie') },
        { text: "Clear out the fridge: Alex's turn", from: '2026-10-31T23:00:00.000Z', until: '2026-11-30T23:00:00.000Z', due: '2026-11-30', done: turnDone('c5', '2026-11-01', 'alex') },
      ]);
      assert.deepEqual(nowLinesOf(lines, NOW.getTime()), { lines });
      // Ticked: its line goes at once.
      await board.frame('w').evaluate(() => document.querySelector('#first .chore[data-id="c1"] .done').click());
      await until(async () => (await lastSaid()).length === 2, { message: 'the ticked line gone' });
      assert.deepEqual((await lastSaid()).map((line) => line.text), ["Bins and recycling: Sophie's turn", "Clear out the fridge: Alex's turn"]);
      // The board's tick enters a turn as the tile does: who had it, and the day of the press.
      const own = (await board.stored()).chores.find((c) => c.id === 'c1').done.find((d) => d.period === '2026-11-23');
      assert.deepEqual(own, { period: '2026-11-23', by: 'alex', at: TODAY });
      const after = pressed(await board.stored(), lines[1].done);
      assert.deepEqual(after.chores.find((c) => c.id === 'c3').done.at(-1), { period: '2026-11-23', by: 'sophie', at: TODAY });
      await board.frame('w').evaluate((next) => board.setData(next), after);
      await until(async () => (await lastSaid()).length === 1, { message: 'the line ticked in Today gone' });
      // A rota that has not started: nothing to say.
      await board.frame('w').evaluate(() => board.setData({ people: [{ id: 'a', name: 'Alex' }], chores: [{ id: 'c', name: 'Windows', every: { n: 1, unit: 'weeks' }, start: '2026-12-07', done: [] }] }));
      await until(async () => JSON.stringify(await lastSaid()) === '[]', { message: 'no lines' });
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('says its lines in German', async (t) => {
    const data = { people: [{ id: 'a', name: 'Lena' }], chores: [{ id: 'c', name: 'Bad putzen', every: { n: 1, unit: 'weeks' }, start: '2026-11-23', done: [] }] };
    const board = await openBoard({ w: { html: renderStarter('chores', 'de'), data, view: 'cover', width: 270, height: 254 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Now' });
      assert.deepEqual((await board.log()).now.at(-1).lines.map((line) => line.text), ['Bad putzen: Lena ist dran']);
    } finally {
      await board.close();
    }
  });

  it('shows the German example: whose turn, until when, and the last turn', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('chores', 'de'), data: starterExample('chores', 'de', { today: TODAY, now: NOW }), width: 380, height: 700 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      const view = await board.frame('w').evaluate(() => ({
        big: document.getElementById('big').textContent,
        sub: document.getElementById('sub').textContent,
        cards: [...document.querySelectorAll('#list .chore')].map((c) => [c.querySelector('.name').textContent, c.querySelector('.turn').textContent, c.querySelector('.last').textContent, c.querySelector('.done').getAttribute('aria-pressed')]),
      }));
      assert.equal(view.big, '3 offen');
      assert.equal(view.sub, '2 von 5 in dieser Runde erledigt');
      assert.deepEqual(view.cards, [
        ['Bad putzen', 'Lena · bis So., 29. Nov.', 'Letztes Mal erledigt von Mia', 'false'],
        ['Küche wischen', 'Mia · bis So., 29. Nov.', 'Letztes Mal erledigt von Jonas', 'true'],
        ['Müll und Altglas', 'Mia · bis So., 29. Nov.', 'Letztes Mal: Jonas hat nicht abgehakt', 'false'],
        ['Pflanzen gießen', 'Lena · bis Sa., 28. Nov.', 'Letztes Mal erledigt von Jonas', 'true'],
        ['Kühlschrank ausmisten', 'Lena · bis Mo., 30. Nov.', 'Letztes Mal erledigt von Mia', 'false'],
      ]);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('a week later, the turns have moved on by themselves, without a write', async (t) => {
    const data = starterExample('chores', 'de', { today: TODAY, now: NOW });
    const board = await openBoard({ w: { html: renderStarter('chores', 'de'), data, width: 380, height: 700 } }, { locale: 'de-DE', now: new Date('2026-12-04T09:30:00+01:00') });
    if (!board) return t.skip('no Chromium');
    try {
      const who = await board.frame('w').evaluate(() => [...document.querySelectorAll('#list .chore .turn b')].map((b) => b.textContent));
      assert.deepEqual(who, ['Jonas', 'Lena', 'Lena', 'Lena', 'Jonas']);
      assert.deepEqual(await board.writes(), []);
    } finally {
      await board.close();
    }
  });

  it('ticks and unticks a turn with the keyboard alone, and adds a person and a chore, each a board.update', async (t) => {
    const data = { people: PEOPLE, chores: [{ id: 'k', name: 'Kitchen', every: { n: 1, unit: 'weeks' }, start: '2026-11-02', order: ['a', 'b', 'c'], done: [] }] };
    const board = await openBoard({ w: { html: renderStarter('chores', 'en'), data, width: 380, height: 500 } });
    if (!board) return t.skip('no Chromium');
    const k = (key) => board.page.keyboard.press(key);
    const focused = () => board.frame('w').evaluate(() => document.activeElement.className || document.activeElement.id);
    try {
      await k('Tab'); // the chore's name: opens it to change
      await until(async () => (await focused()) === 'name', { message: 'the focus on name' });
      await k('Tab');
      await until(async () => (await focused()) === 'done', { message: 'the focus on done' });
      await k('Space');
      // 2 November is a Monday; 27 November is in the fourth week: turn 3, Ana's again.
      await until(async () => (await board.stored()).chores[0].done.length === 1, { message: 'ticked' });
      assert.deepEqual((await board.stored()).chores[0].done, [{ period: '2026-11-23', by: 'a', at: TODAY }]);
      await until(async () => (await focused()) === 'done', { message: 'the focus stays on the button' });
      await k('Space');
      await until(async () => (await board.stored()).chores[0].done.length === 0, { message: 'unticked' });

      await board.frame('w').evaluate(() => document.getElementById('add-person').focus());
      await k('Enter');
      await board.page.keyboard.type('Dana');
      await k('Enter');
      await until(async () => (await board.stored()).people.length === 4, { message: 'Dana added' });
      // The form closes when the save is answered, which may come a moment after the data.
      await until(() => board.frame('w').evaluate(() => document.getElementById('person-sheet').hidden), { message: 'the person form closed' });

      await board.frame('w').evaluate(() => document.getElementById('add-chore').focus());
      await k('Enter');
      await board.page.keyboard.type('Bins');
      await k('Tab');
      await board.frame('w').evaluate(() => document.activeElement.select());
      await board.page.keyboard.type('2');
      await k('Enter');
      await until(async () => (await board.stored()).chores.length === 2, { message: 'the chore added' });
      const { id, ...bins } = (await board.stored()).chores[1];
      assert.deepEqual(bins, { name: 'Bins', every: { n: 2, unit: 'weeks' }, start: TODAY, order: ['a', 'b', 'c', bins.order[3]], done: [] });
      assert.equal((await board.log()).stored, 4);
      assert.ok((await board.writes()).every((w) => w.hasBase), 'every change is a board.update');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('keeps both ticks when two people tick different chores at the same moment', async (t) => {
    const html = renderStarter('chores', 'de');
    const data = starterExample('chores', 'de', { today: TODAY, now: NOW });
    const board = await openBoard({ lena: { html, data, user: LENA, width: 380, height: 700 }, jonas: { html, data, user: JONAS, width: 380, height: 700 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    const done = async (name) => (await board.stored()).chores.find((c) => c.name === name).done.some((d) => d.period === '2026-11-23');
    try {
      await board.shell(() => window.fakeShell.hold(true));
      await board.locator('lena').getByRole('button', { name: 'Bad putzen erledigt (Lena)' }).click();
      await board.locator('jonas').getByRole('button', { name: 'Müll und Altglas erledigt (Mia)' }).click();
      await until(async () => (await board.shell(() => window.fakeShell.queued())) === 2, { message: 'two writes on their way' });
      assert.equal(await board.locator('lena').getByRole('button', { name: 'Bad putzen erledigt (Lena)' }).getAttribute('aria-pressed'), 'true', 'shown at once');
      await board.shell(() => window.fakeShell.release());
      await until(async () => (await done('Bad putzen')) && (await done('Müll und Altglas')), { message: 'both ticks stored' });
      for (const frame of ['lena', 'jonas']) {
        await until(async () => (await board.frame(frame).evaluate(() => document.getElementById('big').textContent)) === '1 offen', { message: `${frame} shows one left` });
      }
      assert.equal((await board.log()).refused, 1);
      assert.ok((await board.writes()).every((w) => w.hasBase));
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('is read-only for a viewer', async (t) => {
    const data = starterExample('chores', 'en', { today: TODAY, now: NOW });
    const board = await openBoard({ eve: { html: renderStarter('chores', 'en'), data, readOnly: true, user: { id: 'u_eve', name: 'Eve' }, width: 380, height: 700 } });
    if (!board) return t.skip('no Chromium');
    try {
      const view = await board.frame('eve').evaluate(() => ({
        enabled: [...document.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().width > 0 && !b.disabled).map((b) => b.textContent),
        cards: document.querySelectorAll('#list .chore').length,
      }));
      assert.deepEqual(view, { enabled: [], cards: 5 });
      assert.deepEqual(await board.writes(), []);
    } finally {
      await board.close();
    }
  });
});

describe('the chores starter with its people', () => {
  // As a tile is told them: an id of that tile alone, and the name each person chose.
  const ALEX = { id: 'pp_alexAAAAAAAAAAAAA', name: 'Alex M.', owner: true };
  const JORDAN = { id: 'pp_jordanJJJJJJJJJJJ', name: 'Jordan' };
  const SOPHIE = { id: 'pp_sophieSSSSSSSSSSS', name: 'Sophie' };
  const example = () => starterExample('chores', 'en', { today: TODAY, now: NOW });
  const said = async (board, frame) => (await board.log()).now.filter((n) => n.frame === frame).at(-1)?.lines.map((line) => line.text);
  const ties = async (board) => Object.fromEntries((await board.stored()).people.map((p) => [p.id, p.is ?? null]));

  it('says in its widget.json that it is made to know its people', () => {
    assert.equal(starterWidgetJson('chores').people, true);
  });

  it('ties a name to one of its people and unties it, one person to one name, and says "Your turn" to them', async (t) => {
    const board = await openBoard({ alex: { html: renderStarter('chores', 'en'), data: example(), user: { id: 'alex', name: 'Alex' }, people: { list: [ALEX, JORDAN, SOPHIE], me: ALEX.id, owner: true }, width: 380, height: 700 } });
    if (!board) return t.skip('no Chromium');
    const alex = board.locator('alex');
    const tie = async (name, to) => {
      await alex.getByRole('button', { name: 'People' }).click();
      await alex.getByRole('combobox', { name: 'Person' }).selectOption({ label: name });
      await alex.getByRole('combobox', { name: 'This is …' }).selectOption({ label: to });
      await alex.getByRole('button', { name: 'Save' }).click();
      await until(() => board.frame('alex').evaluate(() => document.getElementById('person-sheet').hidden), { message: 'the person form closed' });
    };
    try {
      await until(async () => (await said(board, 'alex'))?.length === 3, { message: 'lines for Today' });
      assert.deepEqual(await said(board, 'alex'), ["Bathroom: Alex's turn", "Bins and recycling: Sophie's turn", "Clear out the fridge: Alex's turn"]);
      await tie('Alex', 'Alex M.');
      assert.deepEqual(await ties(board), { alex: ALEX.id, jordan: null, sophie: null });
      await until(async () => (await said(board, 'alex'))[0] === 'Your turn: Bathroom', { message: 'your turn' });
      assert.deepEqual(await said(board, 'alex'), ['Your turn: Bathroom', "Bins and recycling: Sophie's turn", 'Your turn: Clear out the fridge']);
      // The sheet shows the tie it has.
      await alex.getByRole('button', { name: 'People' }).click();
      await alex.getByRole('combobox', { name: 'Person' }).selectOption({ label: 'Alex' });
      assert.equal(await alex.getByRole('combobox', { name: 'This is …' }).inputValue(), ALEX.id);
      assert.equal(await alex.getByRole('textbox', { name: 'Name' }).isHidden(), true);
      await alex.getByRole('button', { name: 'Cancel' }).click();
      await tie('Sophie', 'Sophie');
      await until(async () => (await said(board, 'alex')).length === 2, { message: "Sophie's turn not said to Alex" });
      assert.deepEqual(await said(board, 'alex'), ['Your turn: Bathroom', 'Your turn: Clear out the fridge']);
      // Alex M. tied to Jordan: no longer to Alex.
      await tie('Jordan', 'Alex M.');
      assert.deepEqual(await ties(board), { alex: null, jordan: ALEX.id, sophie: SOPHIE.id });
      await until(async () => (await said(board, 'alex'))[0] === "Bathroom: Alex's turn", { message: 'Alex untied' });
      await tie('Jordan', 'nobody');
      assert.deepEqual(await ties(board), { alex: null, jordan: null, sophie: SOPHIE.id });
      // A new name is tied as it is added.
      await alex.getByRole('button', { name: 'People' }).click();
      await alex.getByRole('textbox', { name: 'Name' }).fill('Dana');
      await alex.getByRole('combobox', { name: 'This is …' }).selectOption({ label: 'Alex M.' });
      await alex.getByRole('button', { name: 'Save' }).click();
      await until(async () => (await board.stored()).people.length === 4, { message: 'Dana added' });
      assert.deepEqual((await board.stored()).people.at(-1), { id: (await board.stored()).people.at(-1).id, name: 'Dana', is: ALEX.id });
      assert.ok((await board.writes()).every((w) => w.hasBase), 'every change is a board.update');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('says to each person looking their own turns, nothing of turns tied to someone else, and the old line for an untied name, an unnamed person and where it knows no people', async (t) => {
    const html = renderStarter('chores', 'en');
    const data = example();
    // Alex is tied to Alex M.; Sophie to someone no longer among its people, so to nobody.
    data.people = data.people.map((p) => (p.id === 'alex' ? { ...p, is: ALEX.id } : p.id === 'sophie' ? { ...p, is: 'pp_goneGGGGGGGGGGGGG' } : p));
    const list = [ALEX, JORDAN];
    const board = await openBoard({
      alex: { html, data, user: { id: 'alex', name: 'Alex' }, people: { list, me: ALEX.id, owner: true }, view: 'cover', width: 270, height: 254 },
      jordan: { html, data, user: { id: 'jordan', name: 'Jordan' }, people: { list, me: JORDAN.id }, view: 'cover', width: 270, height: 254 },
      unnamed: { html, data, user: { id: 'carol', name: 'Carol' }, people: { list, me: null }, view: 'cover', width: 270, height: 254 },
      page: { html, data, user: { id: 'alex', name: 'Alex' }, view: 'cover', width: 270, height: 254 },
    });
    if (!board) return t.skip('no Chromium');
    const old = ["Bathroom: Alex's turn", "Bins and recycling: Sophie's turn", "Clear out the fridge: Alex's turn"];
    try {
      for (const frame of ['alex', 'jordan', 'unnamed', 'page']) await until(async () => (await said(board, frame)) !== undefined, { message: `lines from ${frame}` });
      assert.deepEqual(await said(board, 'alex'), ['Your turn: Bathroom', "Bins and recycling: Sophie's turn", 'Your turn: Clear out the fridge']);
      assert.deepEqual(await said(board, 'jordan'), ["Bins and recycling: Sophie's turn"]);
      assert.deepEqual(await said(board, 'unnamed'), old);
      assert.deepEqual(await said(board, 'page'), old);
      // Ticked: the line goes at once, also "Your turn".
      await board.frame('alex').evaluate(() => document.querySelector('#first .chore[data-id="c1"] .done').click());
      await until(async () => (await said(board, 'alex')).length === 2, { message: 'the ticked line gone' });
      assert.deepEqual(await said(board, 'alex'), ["Bins and recycling: Sophie's turn", 'Your turn: Clear out the fridge']);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('"Can someone swap?" hands the question to the board, whose first yes is entered as the swap; the rota and Today follow', async (t) => {
    const html = renderStarter('chores', 'en');
    const data = example();
    data.people = data.people.map((p) => (p.id === 'alex' ? { ...p, is: ALEX.id } : p));   // Jordan and Sophie are tied to nobody
    const list = [ALEX, SOPHIE];
    const board = await openBoard({
      alex: { html, data, user: { id: 'alex', name: 'Alex' }, people: { list, me: ALEX.id, owner: true }, asks: { asks: [], can: true }, width: 380, height: 700 },
      sophie: { html, data, user: { id: 'sophie', name: 'Sophie' }, people: { list, me: SOPHIE.id }, asks: { asks: [], can: true }, width: 380, height: 700 },
      cover: { html, data, user: { id: 'alex', name: 'Alex' }, people: { list, me: ALEX.id, owner: true }, asks: { asks: [], can: true }, view: 'cover', width: 270, height: 254 },
      page: { html, data, readOnly: true, width: 380, height: 700 },
    });
    if (!board) return t.skip('no Chromium');
    const buttons = (frame) => board.locator(frame).getByRole('button', { name: /ask whether someone swaps/ }).filter({ visible: true }).evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')));
    const turn = (frame) => board.locator(frame).locator('#list .chore[data-id="c1"] .turn').textContent();
    try {
      // For each turn that runs and is not done; not on the cover, and not where nobody can be asked.
      assert.deepEqual(await buttons('alex'), ['Bathroom: ask whether someone swaps with Alex', 'Bins and recycling: ask whether someone swaps with Sophie', 'Clear out the fridge: ask whether someone swaps with Alex']);
      assert.deepEqual([await buttons('cover'), await buttons('page')], [[], []]);
      await board.locator('alex').getByRole('button', { name: 'Bathroom: ask whether someone swaps with Alex' }).click();
      await until(async () => (await board.log()).asks.length === 1, { message: 'the board is asked for its window' });
      const change = { list: 'chores', id: 'c1', add: { swaps: { period: '2026-11-23', by: '$person' } }, once: 'period' };
      assert.deepEqual((await board.log()).asks, [{ frame: 'alex', request: { text: 'Can someone swap with me? Bathroom, until Sun 29 Nov. In return, I do your next turn.', until: '2026-11-29', change }, refused: null }]);
      await board.locator('sophie').getByRole('button', { name: 'Bathroom: ask whether someone swaps with Alex' }).click();
      await until(async () => (await board.log()).asks.length === 2, { message: 'asked by someone else' });
      assert.equal((await board.log()).asks[1].request.text, 'Can someone swap with Alex? Bathroom, until Sun 29 Nov. In return, Alex does your next turn.');
      assert.deepEqual((await board.log()).writes, []);
      await board.shell(() => window.fakeShell.asks('alex', [{ id: 'ask_1', text: 'Can someone swap?', answers: ['Yes', 'No'], need: 1, until: '2026-11-29T22:59:00.000Z', asked: 2, counts: [0, 1], named: [], change: { list: 'chores', id: 'c1' } }]));
      await until(async () => (await buttons('alex')).length === 2, { message: 'asked already' });
      assert.match(await board.locator('alex').locator('#list .chore[data-id="c1"]').textContent(), /Swap asked, 1 of 2 answered/);
      // Sophie said yes: the hub entered the board's id for her, and she is tied to no name of the rota.
      await board.shell(([d, by]) => { window.fakeShell.change('starter', { ...d, chores: d.chores.map((c) => (c.id === 'c1' ? { ...c, swaps: [{ period: '2026-11-23', by }] } : c)) }, null); window.fakeShell.asks('alex', []); }, [data, SOPHIE.id]);
      await until(async () => (await turn('alex')).startsWith('Sophie for Alex'), { message: 'Sophie does it' });
      assert.equal(await turn('page'), '? for Alex · until Sun 29 Nov', 'a page names nobody the tile knows only from the board');
      assert.deepEqual(await buttons('alex'), ['Bins and recycling: ask whether someone swaps with Sophie', 'Clear out the fridge: ask whether someone swaps with Alex']);
      await until(async () => (await said(board, 'sophie'))[0] === 'Your turn: Bathroom', { message: 'Today says it to Sophie' });
      assert.ok(!(await said(board, 'alex')).includes('Your turn: Bathroom'));
      // Ticked, it is done by her; the swap stays with the turn.
      await board.locator('sophie').getByRole('button', { name: 'Bathroom done (Sophie)' }).click();
      await until(async () => (await board.stored()).chores[0].done.some((d) => d.period === '2026-11-23'), { message: 'ticked' });
      assert.deepEqual((await board.stored()).chores[0].done[0], { period: '2026-11-23', by: SOPHIE.id, at: TODAY });
      assert.deepEqual((await board.stored()).chores[0].swaps, [{ period: '2026-11-23', by: SOPHIE.id }]);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('a question stays within its length and its time, also for long names and a turn of many months (German page)', async (t) => {
    const long = 'Treppenhaus und Keller gründlich putzen!';
    const data = { people: [{ id: 'a', name: 'Maximiliane-Charlotte Mustermeier', is: ALEX.id }, { id: 'b', name: 'Ben' }], chores: [{ id: 'c', name: long, every: { n: 6, unit: 'months' }, start: '2026-11-23', done: [] }, { name: 'Ohne Kennung', every: { n: 1, unit: 'weeks' }, start: '2026-11-23', done: [] }] };
    const board = await openBoard({ w: { html: renderStarter('chores', 'de'), data, people: { list: [JORDAN], me: JORDAN.id }, asks: { asks: [], can: true }, width: 380, height: 700 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      // A chore without an id of its own has no place a yes could be entered at.
      assert.equal(await board.locator('w').getByRole('button', { name: /fragen, ob jemand/ }).count(), 1);
      await board.locator('w').getByRole('button', { name: /fragen, ob jemand/ }).click();
      await until(async () => (await board.log()).asks.length === 1, { message: 'handed over' });
      const [{ request }] = (await board.log()).asks;
      assert.ok(Array.from(request.text).length <= 160, request.text);
      assert.match(request.text, /^Kann jemand mit Maximiliane-Charlotte Mustermeier tauschen\? Treppen/);
      assert.equal('until' in request, false);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('says "Your turn" in German', async (t) => {
    const data = { people: [{ id: 'a', name: 'Lena', is: ALEX.id }], chores: [{ id: 'c', name: 'Bad putzen', every: { n: 1, unit: 'weeks' }, start: '2026-11-23', done: [] }] };
    const board = await openBoard({ w: { html: renderStarter('chores', 'de'), data, people: { list: [ALEX], me: ALEX.id, owner: true }, view: 'cover', width: 270, height: 254 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Today' });
      assert.deepEqual((await board.log()).now.at(-1).lines.map((line) => line.text), ['Du bist dran: Bad putzen']);
    } finally {
      await board.close();
    }
  });
});
