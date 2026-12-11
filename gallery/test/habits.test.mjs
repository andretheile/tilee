// The habits starter: streaks with the awkward cases (a month end, a year end, the night the clocks
// change, a leap day, today not done yet, weeks from Monday for habits of a few times a week), and
// ticking days and adding a habit with the keyboard alone, each a board.update.

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { renderStarter, starterExample } from '../render.mjs';
import { closeBrowser, NOW, openBoard, TODAY, until } from './harness.mjs';

after(closeBrowser);

const range = (from, n) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${from}T00:00:00Z`) + i * 86400000).toISOString().slice(0, 10));

describe('the habits starter', () => {
  let board;
  const streak = (habit, day) => board.frame('w').evaluate(([h, d]) => streakOf(h, d), [habit, day]);

  before(async () => {
    board = await openBoard({ w: { html: renderStarter('habits', 'en'), data: null } });
  });
  after(async () => {
    await board?.close();
  });

  it('counts a daily streak back from today, or from yesterday while today is still open', async (t) => {
    if (!board) return t.skip('no Chromium');
    const h = (done) => ({ name: 'x', done });
    assert.deepEqual(await streak(h(range('2026-11-23', 5)), '2026-11-27'), { n: 5, unit: 'day' });
    assert.deepEqual(await streak(h(range('2026-11-15', 12)), '2026-11-27'), { n: 12, unit: 'day' }, 'today not done yet keeps yesterday\'s streak');
    assert.deepEqual(await streak(h(range('2026-11-15', 11)), '2026-11-27'), { n: 0, unit: 'day' }, 'a missed yesterday ends it');
    assert.deepEqual(await streak(h(range('2026-11-28', 5)), '2026-12-02'), { n: 5, unit: 'day' }, 'over a month end');
    assert.deepEqual(await streak(h(range('2026-12-29', 6)), '2027-01-03'), { n: 6, unit: 'day' }, 'over a year end');
    assert.deepEqual(await streak(h(range('2026-03-27', 4)), '2026-03-30'), { n: 4, unit: 'day' }, 'over the night the clocks go forward');
    assert.deepEqual(await streak(h(range('2026-10-24', 3)), '2026-10-26'), { n: 3, unit: 'day' }, 'and back');
    assert.deepEqual(await streak(h(range('2028-02-27', 4)), '2028-03-01'), { n: 4, unit: 'day' }, 'over a leap day');
    assert.deepEqual(await streak(h(['2026-11-27', '2026-11-27', '2026-11-26', 'nonsense']), '2026-11-27'), { n: 2, unit: 'day' }, 'a day twice counts once');
  });

  it('counts weeks from Monday for a habit of a few times a week', async (t) => {
    if (!board) return t.skip('no Chromium');
    assert.equal(await board.frame('w').evaluate(() => weekStart('2027-01-03')), '2026-12-28');
    assert.equal(await board.frame('w').evaluate(() => weekStart('2026-12-28')), '2026-12-28');
    assert.equal(await board.frame('w').evaluate(() => weekStart('2026-03-29')), '2026-03-23');
    const run = (done) => ({ name: 'run', perWeek: 3, done });
    // The week of Monday 28 December 2026 to Sunday 3 January 2027 has three runs, the week before too.
    const twoWeeks = ['2026-12-21', '2026-12-23', '2026-12-26', '2026-12-28', '2026-12-30', '2027-01-02'];
    assert.deepEqual(await streak(run(twoWeeks), '2027-01-03'), { n: 2, unit: 'week' });
    // On the Wednesday of that week, with one run so far: the running week does not break it.
    assert.deepEqual(await streak(run(twoWeeks.slice(0, 4)), '2026-12-30'), { n: 1, unit: 'week' });
    assert.deepEqual(await streak(run(['2026-12-21', '2026-12-23', '2026-12-28']), '2026-12-30'), { n: 0, unit: 'week' }, 'a week below the target ends it');
    assert.deepEqual(await streak({ name: 'x', perWeek: 1, done: ['2026-11-02', '2026-11-12', '2026-11-16', '2026-11-27'] }, '2026-11-27'), { n: 4, unit: 'week' });
    assert.deepEqual(await streak({ name: 'x', perWeek: 9, done: ['2026-11-27'] }, '2026-11-27'), { n: 1, unit: 'day' }, 'a value out of range is a daily habit');
  });
});

describe('the habits starter on a board', () => {
  it('shows today\'s score and each streak (German example)', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('habits', 'de'), data: starterExample('habits', 'de', { today: TODAY, now: NOW }), width: 380, height: 398 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      const view = await board.frame('w').evaluate(() => ({
        score: document.getElementById('score').textContent,
        rows: [...document.querySelectorAll('#list li')].map((li) => [li.querySelector('.name').textContent, li.querySelector('.streak').textContent, li.querySelectorAll('.day[aria-pressed="true"]').length]),
        today: document.querySelector('.day.today').getAttribute('aria-label'),
      }));
      assert.equal(view.score, '1/4');
      assert.deepEqual(view.rows, [
        ['20 Minuten lesen', '12 Tage', 6],
        ['Laufen', '6 Wochen · 1/3 diese Woche', 2],
        ['Kein Handy nach 22 Uhr', '5 Tage', 5],
        ['Gitarre üben', '3 Wochen · 0/2 diese Woche', 0],
      ]);
      assert.equal(view.today, '20 Minuten lesen, heute');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('ticks today and a past day, and adds a habit, with the keyboard alone', async (t) => {
    const data = { habits: [{ id: 'a', name: 'Read', done: ['2026-11-25'] }] };
    const board = await openBoard({ w: { html: renderStarter('habits', 'en'), data, width: 380, height: 398 } });
    if (!board) return t.skip('no Chromium');
    const k = (key) => board.page.keyboard.press(key);
    const focused = () => board.frame('w').evaluate(() => document.activeElement.getAttribute('aria-label') || document.activeElement.textContent);
    const done = async () => (await board.stored()).habits[0].done;
    try {
      await k('Tab');
      await until(async () => (await focused()) === 'Read', { message: 'the focus on Read' });
      for (let i = 0; i < 7; i++) await k('Tab');
      await until(async () => (await focused()) === 'Read, today', { message: 'the focus on Read, today' });
      await k('Space');
      await until(async () => (await done()).includes('2026-11-27'), { message: 'today stored' });
      await until(async () => (await focused()) === 'Read, today', { message: 'the focus stays on the button after the tile drew again' });
      assert.equal(await board.frame('w').evaluate(() => document.querySelector('.streak').textContent), '1 day');
      await k('Shift+Tab');
      await until(async () => (await focused()) === 'Read, Thursday 26 November', { message: 'the focus on Read, Thursday 26 November' });
      await k('Enter');
      await until(async () => (await done()).join() === '2026-11-25,2026-11-26,2026-11-27', { message: 'yesterday stored, in order' });
      assert.equal(await board.frame('w').evaluate(() => document.querySelector('.streak').textContent), '3 days');
      await k('Enter');
      await until(async () => (await done()).join() === '2026-11-25,2026-11-27', { message: 'yesterday untouched again' });

      // A new habit: the add button, a name, Enter.
      await board.frame('w').evaluate(() => document.getElementById('add').focus());
      await k('Enter');
      assert.equal(await board.frame('w').evaluate(() => document.activeElement.id), 'f-name');
      await board.page.keyboard.type('Stretch');
      await k('Tab');
      await k('ArrowDown'); // every day -> six times a week
      await k('Shift+Tab');
      await k('Enter');
      await until(async () => (await board.stored()).habits.length === 2, { message: 'the habit stored' });
      const added = (await board.stored()).habits[1];
      assert.equal(added.name, 'Stretch');
      assert.deepEqual(added.done, []);
      assert.ok([6, 7].includes(added.perWeek));
      await until(async () => (await focused()) === 'Stretch', { message: 'the focus on the new habit' });

      const writes = await board.writes();
      assert.equal(writes.length, 4);
      assert.ok(writes.every((w) => w.hasBase), 'every change is a board.update');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('shows a tap at once and goes back with a message when it cannot be saved', async (t) => {
    const data = { habits: [{ id: 'a', name: 'Read', done: [] }] };
    const board = await openBoard({ w: { html: renderStarter('habits', 'en'), data, width: 380, height: 398 } });
    if (!board) return t.skip('no Chromium');
    try {
      await board.shell(() => window.fakeShell.hold(true));
      await board.locator('w').getByRole('button', { name: 'Read, today' }).click();
      assert.equal(await board.locator('w').getByRole('button', { name: 'Read, today' }).getAttribute('aria-pressed'), 'true', 'shown before it is stored');
      await board.shell(() => window.fakeShell.release());
      await until(async () => (await board.stored()).habits[0].done.length === 1, { message: 'stored' });
      await board.shell(() => window.fakeShell.failNext('w', 'disk full'));
      await board.locator('w').getByRole('button', { name: 'Read, today' }).click();
      await until(async () => (await board.frame('w').evaluate(() => document.getElementById('error').textContent)) === 'Could not save: disk full', { message: 'the error line' });
      assert.equal(await board.locator('w').getByRole('button', { name: 'Read, today' }).getAttribute('aria-pressed'), 'true', 'back to what is stored');
    } finally {
      await board.close();
    }
  });
});
