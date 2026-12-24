// The contracts starter: the cancel-by date a person relies on, with the awkward cases (the end of
// a month, a leap year, notice in days, weeks and months, terms that renewed while nobody looked),
// the monthly total in whole cents, and adding, changing and deleting a contract with the keyboard
// alone, each change a board.update.

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { renderStarter, starterExample } from '../render.mjs';
import { nowLinesOf } from '../../shell/src/shared/types.ts';
import { closeBrowser, NOW, openBoard, pressed, TODAY, until } from './harness.mjs';

after(closeBrowser);

/** How a line of Today says that notice was given. */
const cancelled = (id) => ({ list: 'contracts', id, set: { cancelled: true } });

describe('the contracts starter', () => {
  let board;
  const calc = (fn, ...args) => board.frame('w').evaluate(([f, a]) => globalThis[f](...a), [fn, args]);
  // `standing` and the helpers are top-level declarations of the page's script: evaluate reaches them by name.
  const run = (expr) => board.frame('w').evaluate(expr);

  before(async () => {
    board = await openBoard({ w: { html: renderStarter('contracts', 'en'), data: null } });
  });
  after(async () => {
    await board?.close();
  });

  it('works out the last day to cancel', async (t) => {
    if (!board) return t.skip('no Chromium');
    const m = (n) => ({ n, unit: 'months' });
    const cases = [
      ['2026-12-31', m(1), '2026-11-30'],   // to the end of the year, one month: by 30 November
      ['2026-12-31', m(3), '2026-09-30'],
      ['2026-04-30', m(1), '2026-03-31'],   // a 30-day month: notice by the last day of the month before
      ['2027-02-28', m(1), '2027-01-31'],   // February's end in a common year
      ['2028-02-29', m(1), '2028-01-31'],   // and in a leap year
      ['2028-03-31', m(1), '2028-02-29'],   // into a leap February
      ['2026-03-30', m(1), '2026-02-27'],   // 31 March less a month has no 31 February: the earlier date, never too late
      ['2026-03-14', m(1), '2026-02-14'],
      ['2026-12-31', { n: 6, unit: 'weeks' }, '2026-11-19'],
      ['2026-03-31', { n: 4, unit: 'weeks' }, '2026-03-03'],
      ['2027-01-15', { n: 14, unit: 'days' }, '2027-01-01'],
      ['2026-11-30', { n: 0, unit: 'days' }, '2026-11-30'],
      ['2026-03-29', { n: 1, unit: 'days' }, '2026-03-28'], // across the night the clocks change
    ];
    for (const [end, notice, want] of cases) assert.equal(await calc('cancelBy', end, notice), want, `${end} with ${notice.n} ${notice.unit}`);
  });

  it('moves on to the next term when the date has passed and the contract renews', async (t) => {
    if (!board) return t.skip('no Chromium');
    const standing = (c, day) => board.frame('w').evaluate(([c, day]) => standing(c, day), [c, day]);
    const yearly = { name: 'x', end: '2025-12-31', notice: { n: 3, unit: 'months' }, renews: { n: 12, unit: 'months' } };
    assert.deepEqual(await standing(yearly, '2026-11-27'), { state: 'deadline', cancelBy: '2027-09-30', termEnd: '2027-12-31', renewed: true });
    assert.deepEqual(await standing(yearly, '2025-09-30'), { state: 'deadline', cancelBy: '2025-09-30', termEnd: '2025-12-31', renewed: false }, 'the last day itself still counts');
    assert.deepEqual(await standing(yearly, '2025-10-01'), { state: 'deadline', cancelBy: '2026-09-30', termEnd: '2026-12-31', renewed: true });
    // Monthly terms counted from the first end, so that month ends do not drift (31 Jan, 28 Feb, 31 Mar …).
    const monthly = { name: 'x', end: '2026-01-31', notice: { n: 0, unit: 'days' }, renews: { n: 1, unit: 'months' } };
    assert.equal((await standing(monthly, '2026-03-05')).termEnd, '2026-03-31');
    assert.equal((await standing(monthly, '2026-02-10')).termEnd, '2026-02-28');
    assert.equal((await standing({ ...monthly, end: '2026-01-30' }, '2026-03-05')).termEnd, '2026-03-30');
    // A leap day in the renewed terms.
    assert.equal((await standing({ ...yearly, end: '2027-02-28', notice: { n: 1, unit: 'months' } }, '2027-02-01')).termEnd, '2028-02-29');
    // Runs until cancelled: once the first date has passed, it can be cancelled any day.
    assert.deepEqual(await standing({ name: 'x', end: '2026-10-31', notice: { n: 1, unit: 'months' }, renews: null }, '2026-11-27'), { state: 'anytime', notice: { n: 1, unit: 'months' } });
    // Cancelled: it ends, then it is over; without an end of term there is nothing to work out.
    assert.equal((await standing({ name: 'x', end: '2026-12-08', cancelled: true }, '2026-11-27')).state, 'ending');
    assert.equal((await standing({ name: 'x', end: '2026-11-26', cancelled: true }, '2026-11-27')).state, 'ended');
    assert.equal((await standing({ name: 'x', end: 'soon' }, '2026-11-27')).state, 'nodate');
  });

  it('adds the monthly total in whole cents, so that it is the sum of the lines', async (t) => {
    if (!board) return t.skip('no Chromium');
    assert.equal(await run('monthlyCents(9.99, "month") * 3'), 2997);
    assert.equal(await run('monthlyCents(460.8, "year")'), 3840);
    assert.equal(await run('monthlyCents(100, "year")'), 833);
    assert.equal(await run('monthlyCents(29.99, "quarter")'), 1000);
    assert.equal(await run('monthlyCents(0.1, "month") + monthlyCents(0.2, "month")'), 30);
    assert.equal(await run('yearlyCents(100, "year") + yearlyCents(460.8, "year") + yearlyCents(29.99, "quarter")'), 68076);
  });
});

describe('the contracts starter on a board', () => {
  it('shows the total, marks the next 30 days and sorts by the cancel-by date (German example)', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('contracts', 'de'), data: starterExample('contracts', 'de', { today: TODAY, now: NOW }), width: 380, height: 600 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      const view = await board.frame('w').evaluate(() => ({
        total: document.getElementById('total').textContent,
        summary: document.getElementById('summary').textContent,
        rows: [...document.querySelectorAll('#list li')].map((li) => [li.className, li.querySelector('.name').firstChild.textContent, li.querySelector('.when').textContent]),
      }));
      // 460,80/12 + 24,99 + 29,90 + 13,99 + 84 + 39,90 + 89,40/12 + 19,50/3 + 9,99 (cancelled, not over yet)
      assert.equal(view.total, '255,12 €');
      assert.equal(view.summary, '4 Fristen in den nächsten 30 Tagen · 3.061 € im Jahr');
      assert.deepEqual(view.rows.slice(0, 4), [
        ['urgent', 'Kfz-Versicherung', 'Kündigen bis Mo., 30. Nov.in 3 Tagen'],
        ['urgent', 'Streaming', 'Kündigen bis Mo., 30. Nov.in 3 Tagen'],
        ['soon', 'Fitnessstudio', 'Kündigen bis Di., 8. Dez.in 11 Tagen'],
        ['soon', 'Handyvertrag', 'Kündigen bis Di., 15. Dez.in 18 Tagen'],
      ]);
      assert.deepEqual(view.rows.at(-1), ['quiet ending', 'Zeitung digital', 'Gekündigt · endet am Mi., 9. Dez.']);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('says in Now the last days to cancel, from 14 days before, the soonest first, and clears them', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('contracts', 'en'), data: starterExample('contracts', 'en', { today: TODAY, now: NOW }), view: 'cover', width: 270, height: 254 } });
    if (!board) return t.skip('no Chromium');
    const lastSaid = async () => (await board.log()).now.at(-1)?.lines;
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Now' });
      const lines = await lastSaid();
      // Car insurance and streaming are to be cancelled by Monday 30 November, the gym by 8 December:
      // three lines, those that end first. Midnight in Berlin is 23:00 UTC the day before.
      assert.deepEqual(lines, [
        { text: 'Car insurance: last day to cancel is Mon 30 Nov', from: '2026-11-15T23:00:00.000Z', until: '2026-11-29T23:00:00.000Z', due: '2026-11-30', done: cancelled('c1') },
        { text: 'Streaming: last day to cancel is Mon 30 Nov', from: '2026-11-15T23:00:00.000Z', until: '2026-11-29T23:00:00.000Z', due: '2026-11-30', done: cancelled('c4') },
        { text: 'Car insurance: today is the last day to cancel', from: '2026-11-29T23:00:00.000Z', until: '2026-11-30T23:00:00.000Z', due: '2026-11-30', done: cancelled('c1') },
      ]);
      assert.deepEqual(nowLinesOf(lines, NOW.getTime()), { lines });
      // A press on the board's tick for the first: notice was given, and nothing else about it changed.
      const example = starterExample('contracts', 'en', { today: TODAY, now: NOW });
      const after = pressed(example, lines[0].done);
      assert.deepEqual(after, { ...example, contracts: example.contracts.map((c) => (c.id === 'c1' ? { ...c, cancelled: true } : c)) });
      await board.frame('w').evaluate((next) => board.setData(next), after);
      await until(async () => (await lastSaid()).every((line) => !line.text.startsWith('Car insurance')), { message: 'its lines gone' });
      // Cancelled, or with the last day further off than 30 days: nothing to say.
      await board.frame('w').evaluate(() => board.setData({ contracts: [
        { id: 'a', name: 'Gym', end: '2026-12-31', notice: { n: 1, unit: 'months' }, renews: null, cancelled: true },
        { id: 'b', name: 'Phone', end: '2027-03-31', notice: { n: 1, unit: 'months' }, renews: null },
      ] }));
      await until(async () => JSON.stringify(await lastSaid()) === '[]', { message: 'no lines' });
      // On its last day, only the line for the day.
      await board.frame('w').evaluate(() => board.setData({ contracts: [{ id: 'b', name: 'Phone', end: '2026-12-27', notice: { n: 1, unit: 'months' }, renews: null }] }));
      await until(async () => (await lastSaid()).length === 1, { message: 'the last day' });
      assert.deepEqual(await lastSaid(), [{ text: 'Phone: today is the last day to cancel', from: '2026-11-26T23:00:00.000Z', until: '2026-11-27T23:00:00.000Z', due: '2026-11-27', done: cancelled('b') }]);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('says its lines in German', async (t) => {
    const data = { contracts: [{ id: 'b', name: 'Handy', end: '2027-01-04', notice: { n: 4, unit: 'weeks' }, renews: null }] };
    const board = await openBoard({ w: { html: renderStarter('contracts', 'de'), data, view: 'cover', width: 270, height: 254 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Now' });
      // 4 January with four weeks: by 7 December.
      assert.deepEqual((await board.log()).now.at(-1).lines, [
        { text: 'Handy: letzter Tag zum Kündigen ist Mo., 7. Dez.', from: '2026-11-22T23:00:00.000Z', until: '2026-12-06T23:00:00.000Z', due: '2026-12-07', done: cancelled('b') },
        { text: 'Handy: heute ist der letzte Tag zum Kündigen', from: '2026-12-06T23:00:00.000Z', until: '2026-12-07T23:00:00.000Z', due: '2026-12-07', done: cancelled('b') },
      ]);
    } finally {
      await board.close();
    }
  });

  it('adds, changes and deletes a contract with the keyboard alone, each a board.update', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('contracts', 'en'), data: null, width: 380, height: 500 } });
    if (!board) return t.skip('no Chromium');
    const k = (key) => board.page.keyboard.press(key);
    const type = (text) => board.page.keyboard.type(text);
    const focused = () => board.frame('w').evaluate(() => document.activeElement.id || document.activeElement.textContent);
    try {
      // Tab into the tile: the only control is "Add contract".
      await k('Tab');
      await until(async () => (await focused()) === 'add', { message: 'the focus on add' });
      await k('Enter');
      await until(async () => (await focused()) === 'f-name', { message: 'the form opens with the focus on its first field' });
      await type('Gym');
      await k('Tab');
      await type('Barbell House');
      await k('Tab');
      await type('29.90');
      await k('Tab'); // paid: monthly
      // A date field takes its digits in the browser's own order and Tab walks its parts, which is
      // the browser's business: this one field is filled directly, the rest stays on the keyboard.
      await board.locator('w').getByLabel('Current term ends on').fill('2026-12-31');
      await board.frame('w').evaluate(() => document.getElementById('f-notice').focus());
      await board.frame('w').evaluate(() => document.activeElement.select());
      await type('3');
      await k('Tab'); // in months
      await k('Tab'); // renews for 12 months
      await k('Tab'); // not cancelled
      await k('Tab'); // the note
      await k('Enter'); // Enter in a text field sends the form
      const fields = await board.frame('w').evaluate(() => [...document.querySelectorAll('#sheet input, #sheet select')].map((e) => `${e.id}=${e.type === 'checkbox' ? e.checked : e.value}`).join(' '));
      assert.equal(fields, 'f-name=Gym f-provider=Barbell House f-price=29.90 f-per=month f-end=2026-12-31 f-notice=3 f-notice-unit=months f-renews=12 months f-cancelled=false f-note=');
      await until(async () => (await board.stored())?.contracts?.length === 1, { message: 'the contract stored' });
      const [stored] = (await board.stored()).contracts;
      assert.deepEqual({ ...stored, id: undefined }, { id: undefined, name: 'Gym', provider: 'Barbell House', price: 29.9, per: 'month', end: '2026-12-31', notice: { n: 3, unit: 'months' }, renews: { n: 12, unit: 'months' } });
      await until(async () => (await focused())?.startsWith?.('Gym') || (await board.frame('w').evaluate(() => document.activeElement.dataset.id)) === stored.id, { message: 'the focus back on the new row' });
      // 31 Dec with three months: by 30 Sep, which has passed on 27 Nov 2026, so the next term counts.
      assert.equal(await board.frame('w').evaluate(() => document.querySelector('#list .when .text').textContent), 'Cancel by Thu 30 Sept');

      // Change it: Enter on the row opens it, Escape leaves it, Enter again and mark it cancelled.
      await k('Enter');
      await until(async () => (await focused()) === 'f-name', { message: 'the focus on f-name' });
      await k('Escape');
      assert.equal(await board.frame('w').evaluate(() => document.activeElement.dataset.id), stored.id);
      await k('Enter');
      await board.frame('w').evaluate(() => document.getElementById('f-cancelled').focus());
      await k('Space');
      await k('Enter');
      await until(async () => (await board.stored()).contracts[0].cancelled === true, { message: 'cancelled stored' });

      // Delete: the first press asks, the second deletes.
      await until(async () => (await board.frame('w').evaluate(() => document.activeElement.dataset.id)) === stored.id, { message: 'focus on the row' });
      await k('Enter');
      await board.frame('w').evaluate(() => document.getElementById('delete').focus());
      await k('Enter');
      assert.equal(await board.frame('w').evaluate(() => document.getElementById('delete').textContent), 'Delete for good?');
      assert.equal((await board.stored()).contracts.length, 1);
      await k('Enter');
      await until(async () => (await board.stored()).contracts.length === 0, { message: 'deleted' });
      await until(async () => (await focused()) === 'add', { message: 'the focus on add' });

      const writes = await board.writes();
      assert.equal(writes.length, 3);
      assert.ok(writes.every((w) => w.hasBase), 'every change is a board.update');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('keeps what an agent stored beside the contracts, and refuses a contract without an end of term', async (t) => {
    const data = { owner: 'kept', contracts: [{ id: 'a', name: 'Gym', end: '2027-03-31', notice: { n: 1, unit: 'months' }, renews: null, account: 'K-123' }] };
    const board = await openBoard({ w: { html: renderStarter('contracts', 'de'), data, width: 380, height: 500 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      await board.locator('w').getByRole('button', { name: /^Gym/ }).click();
      await board.locator('w').getByLabel('Laufzeit endet am', { exact: true }).fill('');
      await board.locator('w').getByRole('button', { name: 'Speichern' }).click();
      assert.equal(await board.frame('w').evaluate(() => document.getElementById('sheet-error').textContent), 'Trag ein, wann die Laufzeit endet.');
      await board.locator('w').getByLabel('Laufzeit endet am', { exact: true }).fill('2027-06-30');
      await board.locator('w').getByRole('button', { name: 'Speichern' }).click();
      await until(async () => (await board.stored()).contracts[0].end === '2027-06-30', { message: 'saved' });
      const stored = await board.stored();
      assert.equal(stored.owner, 'kept');
      assert.equal(stored.contracts[0].account, 'K-123');
    } finally {
      await board.close();
    }
  });
});
