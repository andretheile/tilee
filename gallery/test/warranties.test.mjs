// The warranties starter: the last day to send something back and the last day of its warranty,
// with the awkward cases (a return window over a month end and a year end, a month without the
// day, a purchase on a leap day), the example as a person sees it, and adding, changing and
// deleting a purchase with the keyboard alone, each change a board.update.

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { renderStarter, starterExample } from '../render.mjs';
import { nowLinesOf } from '../../shell/src/shared/types.ts';
import { closeBrowser, NOW, openBoard, TODAY, until } from './harness.mjs';

after(closeBrowser);

describe('the warranties starter', () => {
  let board;
  const run = (fn, ...args) => board.frame('w').evaluate(([f, a]) => globalThis[f](...a), [fn, args]);

  before(async () => {
    board = await openBoard({ w: { html: renderStarter('warranties', 'en'), data: null } });
  });
  after(async () => {
    await board?.close();
  });

  it('counts the return window without the day of purchase', async (t) => {
    if (!board) return t.skip('no Chromium');
    assert.equal(await run('returnBy', '2026-11-20', 14), '2026-12-04');
    assert.equal(await run('returnBy', '2026-12-20', 14), '2027-01-03');   // over the year end
    assert.equal(await run('returnBy', '2026-01-31', 30), '2026-03-02');   // over a short February
    assert.equal(await run('returnBy', '2028-02-15', 14), '2028-02-29');   // into a leap day
    assert.equal(await run('returnBy', '2026-03-20', 14), '2026-04-03');   // over the night the clocks change
    assert.equal(await run('returnBy', '2026-11-20', 0), null);
    assert.equal(await run('returnBy', '2026-11-20', undefined), null);
  });

  it('runs the warranty to the same day number, or to the month\'s last day', async (t) => {
    if (!board) return t.skip('no Chromium');
    assert.equal(await run('warrantyUntil', '2026-11-20', 24), '2028-11-20');
    assert.equal(await run('warrantyUntil', '2024-02-29', 24), '2026-02-28');   // bought on a leap day
    assert.equal(await run('warrantyUntil', '2024-02-29', 48), '2028-02-29');
    assert.equal(await run('warrantyUntil', '2026-01-31', 1), '2026-02-28');
    assert.equal(await run('warrantyUntil', '2028-01-31', 1), '2028-02-29');
    assert.equal(await run('warrantyUntil', '2026-08-31', 6), '2027-02-28');
    assert.equal(await run('warrantyUntil', '2026-08-31', 0), null);
  });

  it('can go back up to and including the last day, and is under warranty up to its last day', async (t) => {
    if (!board) return t.skip('no Chromium');
    const item = { name: 'Kettle', bought: '2026-11-20', returnDays: 14, warrantyMonths: 24 };
    assert.equal((await run('standing', item, '2026-12-04')).state, 'return');
    assert.equal((await run('standing', item, '2026-12-05')).state, 'warranty');
    assert.equal((await run('standing', item, '2028-11-20')).state, 'warranty');
    assert.equal((await run('standing', item, '2028-11-21')).state, 'expired');
    const half = await run('standing', { name: 'x', bought: '2026-01-01', warrantyMonths: 24 }, '2027-01-01');
    assert.equal(half.elapsed, 365 / 730);
    assert.equal((await run('standing', { name: 'x', bought: '2026-01-01' }, '2026-01-01')).state, 'expired', 'nothing to keep track of');
    assert.deepEqual(await run('standing', { name: 'x', bought: 'last week' }, '2026-11-27'), { state: 'nodate' });
  });
});

describe('the warranties starter on a board', () => {
  it('says in Now how many days are left to send something back, one line a day on the last 5 days, and clears them', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('warranties', 'en'), data: starterExample('warranties', 'en', { today: TODAY, now: NOW }), view: 'cover', width: 270, height: 254 } });
    if (!board) return t.skip('no Chromium');
    const lastSaid = async () => (await board.log()).now.at(-1)?.lines;
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Now' });
      const lines = await lastSaid();
      // The headphones go back by 1 December: a line for each of the next days, each for its own day.
      // Midnight in Berlin is 23:00 UTC the day before.
      assert.deepEqual(lines, [
        { text: 'Headphones: 4 days left to send back', from: '2026-11-26T23:00:00.000Z', until: '2026-11-27T23:00:00.000Z', due: '2026-12-01' },
        { text: 'Headphones: 3 days left to send back', from: '2026-11-27T23:00:00.000Z', until: '2026-11-28T23:00:00.000Z', due: '2026-12-01' },
        { text: 'Headphones: 2 days left to send back', from: '2026-11-28T23:00:00.000Z', until: '2026-11-29T23:00:00.000Z', due: '2026-12-01' },
      ]);
      assert.deepEqual(nowLinesOf(lines, NOW.getTime()), { lines });
      // Only under warranty: nothing to say.
      await board.frame('w').evaluate(() => board.setData({ items: [{ id: 'a', name: 'Laptop', bought: '2026-01-10', warrantyMonths: 24 }] }));
      await until(async () => JSON.stringify(await lastSaid()) === '[]', { message: 'no lines' });
      // One day left, and the last day.
      await board.frame('w').evaluate(() => board.setData({ items: [{ id: 'a', name: 'Lamp', bought: '2026-11-14', returnDays: 14 }] }));
      await until(async () => (await lastSaid()).length === 2, { message: 'two lines' });
      assert.deepEqual(await lastSaid(), [
        { text: 'Lamp: 1 day left to send back', from: '2026-11-26T23:00:00.000Z', until: '2026-11-27T23:00:00.000Z', due: '2026-11-28' },
        { text: 'Lamp: last day to send back', from: '2026-11-27T23:00:00.000Z', until: '2026-11-28T23:00:00.000Z', due: '2026-11-28' },
      ]);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('says its lines in German', async (t) => {
    const data = { items: [{ id: 'a', name: 'Kopfhörer', bought: '2026-11-15', returnDays: 14 }] };
    const board = await openBoard({ w: { html: renderStarter('warranties', 'de'), data, view: 'cover', width: 270, height: 254 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Now' });
      assert.deepEqual((await board.log()).now.at(-1).lines.map((line) => line.text), [
        'Kopfhörer: noch 2 Tage zum Zurückschicken',
        'Kopfhörer: noch 1 Tag zum Zurückschicken',
        'Kopfhörer: heute letzter Tag zum Zurückschicken',
      ]);
    } finally {
      await board.close();
    }
  });

  it('lists open return windows, then warranties by their end, and folds the expired away (German example)', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('warranties', 'de'), data: starterExample('warranties', 'de', { today: TODAY, now: NOW }), width: 420, height: 800 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      const view = () => board.frame('w').evaluate(() => ({
        headline: document.getElementById('headline').textContent,
        sub: document.getElementById('sub').textContent,
        returns: [...document.querySelectorAll('#returns li')].map((li) => [li.querySelector('.name').firstChild.textContent, li.querySelector('.line').textContent]),
        warranties: [...document.querySelectorAll('#warranties li')].map((li) => [li.className, li.querySelector('.name').firstChild.textContent, li.querySelector('.right').textContent]),
        worth: document.getElementById('worth').textContent,
        fold: document.getElementById('fold').textContent,
        expired: document.getElementById('expired').hidden,
      }));
      const v = await view();
      assert.equal(v.headline, '3 Rückgaben noch möglich');
      assert.equal(v.sub, 'Kopfhörer bis Di., 1. Dez. (in 4 Tagen)');
      assert.deepEqual(v.returns, [['Kopfhörer', 'Zurückgeben bis Di., 1. Dez.in 4 Tagen'], ['Smartphone', 'Zurückgeben bis Di., 8. Dez.in 11 Tagen'], ['Winterstiefel', 'Zurückgeben bis Fr., 18. Dez.in 21 Tagen']]);
      assert.deepEqual(v.warranties, [
        ['warranty soon', 'Laptop', 'bis 16. Dez. 2026'],
        ['warranty', 'Fahrrad', 'bis 27. Juni 2027'],
        ['warranty', 'Waschmaschine', 'bis 22. Sept. 2027'],
        ['warranty', 'Kaffeevollautomat', 'bis 27. März 2028'],
      ]);
      assert.equal(v.worth, '3.126 €');
      assert.equal(v.fold, '2 abgelaufen · zeigen');
      assert.equal(v.expired, true);
      await board.locator('w').getByRole('button', { name: '2 abgelaufen · zeigen' }).click();
      const open = await view();
      assert.equal(open.expired, false);
      assert.equal(open.fold, 'Abgelaufene ausblenden');
      assert.deepEqual(await board.writes(), [], 'folding is only on this screen');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('adds, changes and deletes a purchase with the keyboard alone, each a board.update', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('warranties', 'en'), data: null, width: 390, height: 420 } });
    if (!board) return t.skip('no Chromium');
    const k = (key) => board.page.keyboard.press(key);
    const type = (text) => board.page.keyboard.type(text);
    const focused = () => board.frame('w').evaluate(() => document.activeElement.id || document.activeElement.dataset.id || document.activeElement.textContent);
    const focus = (id) => board.frame('w').evaluate((i) => document.getElementById(i).focus(), id);
    const selectAll = () => board.frame('w').evaluate(() => document.activeElement.select());
    try {
      await k('Tab');
      await until(async () => (await focused()) === 'add', { message: 'the focus on add' });
      await k('Enter');
      await until(async () => (await focused()) === 'f-name', { message: 'the focus on f-name' });
      await type('Kettle');
      await k('Tab');
      await type('Home Pro');
      // The purchase date starts as today; the date field itself is the browser's own control.
      await focus('f-price');
      await type('34.99');
      await k('Tab');
      await selectAll();
      await type('30');
      await k('Tab'); // 24 months, as offered
      await k('Tab');
      await type('Kitchen drawer');
      await k('Enter');
      await until(async () => (await board.stored())?.items?.length === 1, { message: 'the purchase stored' });
      const [stored] = (await board.stored()).items;
      assert.deepEqual({ ...stored, id: undefined }, { id: undefined, name: 'Kettle', bought: '2026-11-27', shop: 'Home Pro', price: 34.99, returnDays: 30, warrantyMonths: 24, receipt: 'Kitchen drawer' });
      await until(async () => (await focused()) === stored.id, { message: 'the focus on the new row' });
      assert.equal(await board.frame('w').evaluate(() => document.querySelector('#returns .line .text').textContent), 'Return by Sun 27 Dec');

      await k('Enter');
      await until(async () => (await focused()) === 'f-name', { message: 'the focus on f-name' });
      await k('Escape');
      await until(async () => (await focused()) === stored.id, { message: 'the focus on stored.id' });
      await k('Enter');
      await focus('delete');
      await k('Enter');
      assert.equal(await board.frame('w').evaluate(() => document.getElementById('delete').textContent), 'Delete for good?');
      await k('Enter');
      await until(async () => (await board.stored()).items.length === 0, { message: 'deleted' });
      await until(async () => (await focused()) === 'add', { message: 'the focus on add' });

      const writes = await board.writes();
      assert.equal(writes.length, 2);
      assert.ok(writes.every((w) => w.hasBase), 'every change is a board.update');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('refuses days that are not whole numbers, and keeps what an agent stored beside the items', async (t) => {
    const data = { owner: 'kept', items: [{ id: 'a', name: 'Fahrrad', bought: '2025-06-27', warrantyMonths: 24, serial: 'WTU 1234' }] };
    const board = await openBoard({ w: { html: renderStarter('warranties', 'de'), data, width: 390, height: 420 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      await board.locator('w').getByRole('button', { name: /^Fahrrad/ }).click();
      await board.locator('w').getByLabel('Tage für die Rückgabe').fill('2.5');
      await board.locator('w').getByRole('button', { name: 'Speichern' }).click();
      assert.equal(await board.frame('w').evaluate(() => document.getElementById('sheet-error').textContent), 'Trag Tage und Monate als ganze Zahlen ein.');
      await board.locator('w').getByLabel('Tage für die Rückgabe').fill('');
      await board.locator('w').getByLabel('Garantie in Monaten').fill('36');
      await board.locator('w').getByRole('button', { name: 'Speichern' }).click();
      await until(async () => (await board.stored()).items[0].warrantyMonths === 36, { message: 'saved' });
      const stored = await board.stored();
      assert.equal(stored.owner, 'kept');
      assert.equal(stored.items[0].serial, 'WTU 1234');
      assert.equal('returnDays' in stored.items[0], false);
    } finally {
      await board.close();
    }
  });
});
