// The chores rota starter: whose turn it is, worked out from the date alone (weeks across a year
// end, days across the summer-time change, months from the 31st, before the start), the example
// as it is shown, ticking with the keyboard alone, two people ticking at the same moment, a chore
// and a person added, and a viewer.

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { renderStarter, starterExample } from '../render.mjs';
import { nowLinesOf } from '../../hub/src/shared/types.ts';
import { closeBrowser, NOW, openBoard, TODAY, until } from './harness.mjs';

after(closeBrowser);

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
        { text: "Bathroom: Alex's turn", from: '2026-11-22T23:00:00.000Z', until: '2026-11-29T23:00:00.000Z' },
        { text: "Bins and recycling: Sophie's turn", from: '2026-11-22T23:00:00.000Z', until: '2026-11-29T23:00:00.000Z' },
        { text: "Clear out the fridge: Alex's turn", from: '2026-10-31T23:00:00.000Z', until: '2026-11-30T23:00:00.000Z' },
      ]);
      assert.deepEqual(nowLinesOf(lines, NOW.getTime()), { lines });
      // Ticked: its line goes at once.
      await board.frame('w').evaluate(() => document.querySelector('#first .chore[data-id="c1"] .done').click());
      await until(async () => (await lastSaid()).length === 2, { message: 'the ticked line gone' });
      assert.deepEqual((await lastSaid()).map((line) => line.text), ["Bins and recycling: Sophie's turn", "Clear out the fridge: Alex's turn"]);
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
