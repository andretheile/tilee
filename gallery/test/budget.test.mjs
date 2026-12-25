// The budget starter: the days left at a month's end and in a leap February, cents that add up,
// the pace on the first and the last day, expenses of other months, an overspent category and an
// overspent month, and adding, changing and deleting an expense with the keyboard alone, each
// change a board.update.

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { renderStarter, starterExample } from '../render.mjs';
import { nowLinesOf } from '../../hub/src/shared/types.ts';
import { closeBrowser, NOW, openBoard, TODAY, until } from './harness.mjs';

after(closeBrowser);

const CATEGORIES = [{ id: 'food', name: 'Groceries', limit: 450 }, { id: 'out', name: 'Eating out', limit: 150 }, { id: 'fun', name: 'Going out', limit: 400 }];

describe('the budget starter calculates', () => {
  let board;
  const summary = (categories, expenses, day) => board.frame('w').evaluate(([c, e, d]) => summary(c, e, d), [categories, expenses, day]);

  before(async () => {
    board = await openBoard({ w: { html: renderStarter('budget', 'en'), data: null } });
  });
  after(async () => {
    await board?.close();
  });

  it('the days left, today included, at a month\'s end and in February', async (t) => {
    if (!board) return t.skip('no Chromium');
    // daysLeft is a const of the page's script: reached by name.
    const left = await board.frame('w').evaluate(`['2026-11-01', '2026-11-30', '2026-12-31', '2027-02-28', '2028-02-01', '2028-02-28', '2028-02-29'].map(daysLeft)`);
    assert.deepEqual(left, [30, 1, 1, 1, 29, 2, 1]);
  });

  it('in whole cents, only this month\'s expenses, with an overspent category and what has no category', async (t) => {
    if (!board) return t.skip('no Chromium');
    const expenses = [
      { date: '2026-11-03', amount: 0.1, category: 'food' },
      { date: '2026-11-04', amount: 0.2, category: 'food' },
      { date: '2026-11-05', amount: 173.2, category: 'out' },
      { date: '2026-11-06', amount: 9.99, category: 'gone' },   // a category deleted since
      { date: '2026-10-31', amount: 500, category: 'food' },    // last month
      { date: '2026-12-01', amount: 500, category: 'food' },    // next month
      { date: 'yesterday', amount: 500, category: 'food' },
    ];
    const s = await summary(CATEGORIES, expenses, '2026-11-27');
    assert.equal(s.budget, 100000);
    assert.equal(s.spent, 30 + 17320 + 999);
    assert.deepEqual(s.categories.map((c) => [c.id, c.spent, c.over]), [['food', 30, false], ['out', 17320, true], ['fun', 0, false]]);
    assert.equal(s.other, 999);
    assert.equal(s.left, 100000 - 18349);
    assert.equal(s.daysLeft, 4);
    assert.equal(s.perDay, Math.floor(81651 / 4));   // rounded down: following it never overspends
  });

  it('the pace against spending evenly, on the first and the last day and in a leap February', async (t) => {
    if (!board) return t.skip('no Chromium');
    assert.equal((await summary(CATEGORIES, [], '2026-11-01')).pace, 3333);   // a 30th of 1,000 € by the end of the 1st
    assert.equal((await summary(CATEGORIES, [{ date: '2026-11-30', amount: 1000, category: 'fun' }], '2026-11-30')).pace, 0);
    assert.equal((await summary(CATEGORIES, [{ date: '2028-02-15', amount: 600, category: 'fun' }], '2028-02-15')).pace, 51724 - 60000);
    const over = await summary(CATEGORIES, [{ date: '2026-11-02', amount: 1000.4, category: 'fun' }], '2026-11-27');
    assert.equal(over.left, -40);
    assert.equal(over.perDay, 0);
  });
});

describe('the budget starter on a board', () => {
  it('says in Now, for today, the category furthest ahead of pace or over its limit, and clears it', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('budget', 'en'), data: starterExample('budget', 'en', { today: TODAY, now: NOW }), view: 'cover', width: 270, height: 254 } });
    if (!board) return t.skip('no Chromium');
    const lastSaid = async () => (await board.log()).now.at(-1)?.lines;
    // Today, 27 November, until midnight in Berlin (23:00 UTC).
    const today = { from: '2026-11-26T23:00:00.000Z', until: '2026-11-27T23:00:00.000Z' };
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Now' });
      // Eating out: 173.20 of 150 spent. Groceries, 425 of 450 (94%) on day 27 of 30 (90%), is not 20 points ahead.
      assert.deepEqual(await lastSaid(), [{ text: 'Eating out: €24 over budget', ...today }]);
      assert.deepEqual(nowLinesOf(await lastSaid(), NOW.getTime()), { lines: await lastSaid() });
      // Nothing ahead or over: nothing to say.
      await board.frame('w').evaluate(() => board.setData({ categories: [{ id: 'a', name: 'Groceries', limit: 400 }], expenses: [{ id: 'x', date: '2026-11-20', amount: 100, category: 'a' }] }));
      await until(async () => JSON.stringify(await lastSaid()) === '[]', { message: 'no lines' });
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('says on day 12 the one category furthest ahead, and one 20 points or more ahead of the month when none is over its limit', async (t) => {
    const categories = [{ id: 'a', name: 'Groceries', limit: 400 }, { id: 'b', name: 'Clothes', limit: 100 }, { id: 'c', name: 'Books', limit: 50 }, { id: 'd', name: 'Petrol', limit: 100 }, { id: 'e', name: 'Cinema', limit: 40 }];
    const spent = (category, amount) => ({ id: category, date: '2026-11-10', amount, category });
    // 12 November: 40% of the month gone, so 60% spent is ahead and 59% is not.
    const data = { categories, expenses: [spent('a', 320), spent('b', 120), spent('c', 25), spent('d', 49), spent('e', 39.99), { id: 'old', date: '2026-10-30', amount: 500, category: 'd' }] };
    const board = await openBoard({ w: { html: renderStarter('budget', 'en'), data, view: 'cover', width: 270, height: 254 } }, { now: new Date('2026-11-12T09:30:00+01:00') });
    if (!board) return t.skip('no Chromium');
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Now' });
      const today = { from: '2026-11-11T23:00:00.000Z', until: '2026-11-12T23:00:00.000Z' };
      assert.deepEqual((await board.log()).now.at(-1).lines, [{ text: 'Clothes: €20 over budget', ...today }]);
      // Nobody over the limit: the furthest ahead; 59% of the limit on a day with 40% of the month gone says nothing.
      await board.frame('w').evaluate((all) => board.setData({ categories: all, expenses: [{ id: 'a', date: '2026-11-10', amount: 320, category: 'a' }, { id: 'd', date: '2026-11-10', amount: 59, category: 'd' }] }), categories);
      await until(async () => (await board.log()).now.at(-1).lines[0]?.text.startsWith('Groceries'), { message: 'the line of the furthest ahead' });
      assert.deepEqual((await board.log()).now.at(-1).lines, [{ text: 'Groceries ahead of pace: 80% spent on day 12', ...today }]);
      await board.frame('w').evaluate((all) => board.setData({ categories: all, expenses: [{ id: 'd', date: '2026-11-10', amount: 59, category: 'd' }] }), categories);
      await until(async () => (await board.log()).now.at(-1).lines.length === 0, { message: 'no line' });
    } finally {
      await board.close();
    }
  });

  it('says its lines in German', async (t) => {
    const data = { categories: [{ id: 'a', name: 'Lebensmittel', limit: 400 }, { id: 'b', name: 'Kleidung', limit: 100 }], expenses: [{ id: 'x', date: '2026-11-02', amount: 396, category: 'a' }, { id: 'y', date: '2026-11-02', amount: 130.5, category: 'b' }] };
    const board = await openBoard({ w: { html: renderStarter('budget', 'de'), data, view: 'cover', width: 270, height: 254 } }, { locale: 'de-DE', now: new Date('2026-11-12T09:30:00+01:00') });
    if (!board) return t.skip('no Chromium');
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Now' });
      assert.deepEqual((await board.log()).now.at(-1).lines.map((line) => line.text), ['Kleidung: 31 € über dem Budget']);
    } finally {
      await board.close();
    }
  });

  it('shows what is left, a day, the pace and the categories (German example), and is read-only for a viewer', async (t) => {
    const data = starterExample('budget', 'de', { today: TODAY, now: NOW });
    const html = renderStarter('budget', 'de');
    const board = await openBoard({ w: { html, data, width: 371, height: 600 }, eve: { html, data, readOnly: true, width: 371, height: 600 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      const view = await board.frame('w').evaluate(() => ({
        amount: document.getElementById('amount').textContent,
        of: document.getElementById('of').textContent,
        perday: document.getElementById('perday').textContent,
        pace: [document.getElementById('pace').className, document.getElementById('pace').textContent],
        cats: [...document.querySelectorAll('#cats li')].map((li) => [li.className, li.querySelector('.name').textContent, li.querySelector('.figures').textContent]),
        recent: document.querySelectorAll('#recent li').length,
      }));
      assert.deepEqual(view, {
        amount: '110 €',
        of: 'übrig von 1.000 €',
        perday: '27 € pro Tag für die restlichen 4 Tage',
        pace: ['chip t-chip under', '10 € unter Plan'],
        cats: [
          ['', 'Lebensmittel', '425 / 450 €'],
          ['over', 'Auswärts essen', '173 / 150 €'],
          ['', 'Mobilität', '91 / 120 €'],
          ['', 'Freizeit', '81 / 120 €'],
          ['', 'Drogerie', '30 / 60 €'],
          ['', 'Kleidung', '89 / 100 €'],
        ],
        recent: 8,
      });
      const viewer = await board.frame('eve').evaluate(() => [getComputedStyle(document.getElementById('foot')).display, document.querySelectorAll('button.row').length, document.querySelectorAll('#scroll div.row').length]);
      assert.deepEqual(viewer, ['none', 0, 14]);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('is the figure, the pace and the fullest categories that fit on its cover, without the expenses and the buttons', async (t) => {
    const data = starterExample('budget', 'en', { today: TODAY, now: NOW });
    const html = renderStarter('budget', 'en');
    const board = await openBoard({ cover: { html, data, view: 'cover', width: 270, height: 254 }, low: { html, data, view: 'cover', width: 270, height: 100 }, open: { html, data, view: 'open', width: 758, height: 786 } });
    if (!board) return t.skip('no Chromium');
    const visible = (frame) => board.frame(frame).evaluate(() => ['amount', 'of', 'pace', 'first', 'perday', 'scroll', 'foot'].filter((id) => document.getElementById(id).checkVisibility()));
    try {
      assert.deepEqual(await visible('cover'), ['amount', 'of', 'pace', 'first']);
      assert.deepEqual(await board.locator('cover').locator('#first .name').allTextContents(), ['Eating out', 'Groceries', 'Clothes', 'Getting around'], 'what is over its limit first, then the fullest');
      assert.equal((await visible('low')).includes('first'), false, 'no room for one');
      assert.equal(await board.locator('cover').getByRole('button').count(), 0);
      assert.deepEqual(await visible('open'), ['amount', 'of', 'pace', 'perday', 'scroll', 'foot']);
      // An expense added opened: the cover's figure follows.
      const before = await board.locator('cover').locator('#amount').textContent();
      const open = board.locator('open');
      await open.getByRole('button', { name: 'Add expense' }).click();
      await open.getByLabel('Amount (€)').fill('10');
      await open.getByRole('button', { name: 'Save' }).click();
      await until(async () => (await board.locator('cover').locator('#amount').textContent()) !== before, { message: 'the cover follows' });
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('says plainly when the month is overspent', async (t) => {
    const data = { categories: [{ id: 'a', name: 'Groceries', limit: 100 }], expenses: [{ id: 'x', date: TODAY, amount: 100.4, category: 'a' }] };
    const board = await openBoard({ w: { html: renderStarter('budget', 'en'), data, width: 371, height: 398 } });
    if (!board) return t.skip('no Chromium');
    try {
      const view = await board.frame('w').evaluate(() => [document.body.className, document.getElementById('amount').textContent, document.getElementById('of').textContent, document.getElementById('perday').textContent]);
      assert.deepEqual(view, ['over', '€1', 'over the €100 budget', 'Nothing left for this month']);
    } finally {
      await board.close();
    }
  });

  it('adds, changes and deletes an expense with the keyboard alone, each a board.update', async (t) => {
    const data = starterExample('budget', 'en', { today: TODAY, now: NOW });
    const board = await openBoard({ w: { html: renderStarter('budget', 'en'), data, width: 371, height: 398 } });
    if (!board) return t.skip('no Chromium');
    const k = (key) => board.page.keyboard.press(key);
    const active = () => board.frame('w').evaluate(() => ({ id: document.activeElement.id, type: document.activeElement.type, value: document.activeElement.value, row: document.activeElement.dataset?.id ?? null }));
    const tabUntil = async (test, what) => {
      for (let i = 0; i < 40; i++) {
        await k('Tab');
        if (test(await active())) return;
      }
      throw new Error(`Tab never reached ${what}`);
    };
    const stored = async () => (await board.stored()).expenses;
    try {
      const count = (await stored()).length;
      await tabUntil((a) => a.id === 'add', 'Add expense');
      await k('Enter');
      assert.equal((await active()).id, 'e-amount');
      await board.page.keyboard.type('12.5');
      await tabUntil((a) => a.type === 'radio', 'the categories');
      assert.equal((await active()).value, 'food', 'the first category is chosen');
      await k('ArrowRight');
      assert.equal((await active()).value, 'out');
      await k('Tab');
      assert.equal((await active()).id, 'e-note');
      await board.page.keyboard.type('Coffee');
      await k('Enter');
      await until(async () => (await stored()).length === count + 1, { message: 'the expense stored' });
      const added = (await stored()).at(-1);
      assert.deepEqual({ ...added, id: undefined }, { id: undefined, date: TODAY, amount: 12.5, category: 'out', note: 'Coffee' });
      await until(async () => (await active()).row === added.id, { message: 'the focus on the new expense' });
      assert.equal(await board.frame('w').evaluate(() => document.querySelector('#cats li.over .figures').textContent), '186 / €150');

      // Enter on the row opens it; change the amount.
      await k('Enter');
      assert.equal(await board.frame('w').evaluate(() => document.getElementById('e-amount').value), '12.50');
      await board.frame('w').evaluate(() => document.getElementById('e-amount').select());
      await board.page.keyboard.type('14');
      await k('Enter');
      await until(async () => (await stored()).find((e) => e.id === added.id).amount === 14, { message: 'the change stored' });

      // Delete it: the first press asks, the second deletes.
      await until(async () => (await active()).row === added.id, { message: 'the focus back on the row' });
      await k('Enter');
      await board.frame('w').evaluate(() => document.getElementById('e-delete').focus());
      await k('Enter');
      assert.equal(await board.frame('w').evaluate(() => document.getElementById('e-delete').textContent), 'Delete for good?');
      await k('Enter');
      await until(async () => (await stored()).length === count, { message: 'deleted' });

      const writes = await board.writes();
      assert.equal(writes.length, 3);
      assert.ok(writes.every((w) => w.hasBase), 'every change is a board.update');
      assert.equal((await board.stored()).categories.length, 6, 'the categories are kept');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('starts from nothing: a category first, then an expense, and refuses an amount of nothing', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('budget', 'de'), data: null, width: 371, height: 398 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    const frame = board.locator('w');
    try {
      await frame.getByRole('button', { name: 'Neue Kategorie' }).click();
      await frame.getByLabel('Name', { exact: true }).fill('Lebensmittel');
      await frame.getByLabel('Im Monat (€)').fill('400');
      await frame.getByRole('button', { name: 'Speichern' }).click();
      await until(async () => (await board.stored())?.categories?.length === 1, { message: 'the category stored' });
      await frame.getByRole('button', { name: 'Ausgabe eintragen' }).click();
      await frame.getByRole('button', { name: 'Speichern' }).click();
      assert.equal(await board.frame('w').evaluate(() => document.getElementById('expense-error').textContent), 'Trag den Betrag ein.');
      await frame.getByLabel('Betrag (€)').fill('23.45');
      await frame.getByRole('button', { name: 'Speichern' }).click();
      await until(async () => (await board.stored()).expenses?.length === 1, { message: 'the expense stored' });
      assert.equal(await board.frame('w').evaluate(() => document.getElementById('amount').textContent), '376 €');
    } finally {
      await board.close();
    }
  });
});
