// The "who owes whom" starter: the sums people rely on (an equal split in whole cents, who paid
// everything, settlements, the fewest payments), the German example as it is shown, an expense and
// a settlement with the keyboard alone, two friends adding at the same moment, and a viewer.

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { renderStarter, starterExample } from '../render.mjs';
import { closeBrowser, NOW, openBoard, TODAY, until } from './harness.mjs';

after(closeBrowser);

const LENA = { id: 'u_lena', name: 'Lena' };
const JONAS = { id: 'u_jonas', name: 'Jonas' };
const people = (...names) => names.map((n) => ({ id: n.toLowerCase(), name: n }));

describe('the owes starter: the sums', () => {
  let board;
  before(async () => {
    board = await openBoard({ w: { html: renderStarter('owes', 'en'), data: null } });
  });
  after(async () => {
    await board?.close();
  });
  // balances() returns a Map; across the frame it comes back as [id, cents] pairs.
  const balance = (data) => board.frame('w').evaluate((d) => [...balances(d)], data);
  const settle = (data) => board.frame('w').evaluate((d) => settleUp(balances(d)), data);
  const book = (expenses, settlements = []) => ({ people: people('A', 'B', 'C'), expenses, settlements });

  it('splits 10,00 € among three as 3,34 + 3,33 + 3,33, the odd cent to the first of the split', async (t) => {
    if (!board) return t.skip('no Chromium');
    assert.deepEqual(await board.frame('w').evaluate(() => shares(1000, ['a', 'b', 'c'])), [['a', 334], ['b', 333], ['c', 333]]);
    assert.deepEqual(await board.frame('w').evaluate(() => shares(1001, ['c', 'a', 'b'])), [['c', 334], ['a', 334], ['b', 333]]);
    assert.deepEqual(await balance(book([{ amount: 10, paidBy: 'a' }])), [['a', 666], ['b', -333], ['c', -333]]);
    // Paid by someone outside the split: they get it all back, and pay no share.
    assert.deepEqual(await balance(book([{ amount: 10, paidBy: 'c', split: ['a', 'b'] }])), [['a', -500], ['b', -500], ['c', 1000]]);
  });

  it('adds amounts in whole cents, so that 0.1 and 0.2 make 0.30', async (t) => {
    if (!board) return t.skip('no Chromium');
    const b = await balance(book([{ amount: 0.1, paidBy: 'a', split: ['b'] }, { amount: 0.2, paidBy: 'a', split: ['b'] }]));
    assert.deepEqual(b, [['a', 30], ['b', -30], ['c', 0]]);
    const sum = (await balance(book([{ amount: 84.3, paidBy: 'a' }, { amount: 17.85, paidBy: 'b' }, { amount: 12.99, paidBy: 'c' }]))).reduce((s, [, c]) => s + c, 0);
    assert.equal(sum, 0, 'balances always add up to nothing');
  });

  it('lets settlements cancel what is owed, and ignores what it cannot place', async (t) => {
    if (!board) return t.skip('no Chromium');
    const expenses = [{ amount: 30, paidBy: 'a' }];
    assert.deepEqual(await settle(book(expenses)), [{ from: 'b', to: 'a', amount: 1000 }, { from: 'c', to: 'a', amount: 1000 }]);
    const settled = [{ from: 'b', to: 'a', amount: 10 }, { from: 'c', to: 'a', amount: 10 }];
    assert.deepEqual(await balance(book(expenses, settled)), [['a', 0], ['b', 0], ['c', 0]]);
    assert.deepEqual(await settle(book(expenses, settled)), []);
    // An unknown payer, a negative amount, a settlement to nobody: left out, nothing breaks.
    const odd = book([{ amount: 30, paidBy: 'zoe' }, { amount: -5, paidBy: 'a' }, { amount: 'x', paidBy: 'a' }], [{ from: 'a', to: 'zoe', amount: 5 }]);
    assert.deepEqual(await balance(odd), [['a', 0], ['b', 0], ['c', 0]]);
  });

  it('settles up with the fewest payments, largest first', async (t) => {
    if (!board) return t.skip('no Chromium');
    // One person paid everything for four: three payments to them.
    const four = { people: people('A', 'B', 'C', 'D'), expenses: [{ amount: 100, paidBy: 'a' }], settlements: [] };
    assert.deepEqual(await settle(four), [{ from: 'b', to: 'a', amount: 2500 }, { from: 'c', to: 'a', amount: 2500 }, { from: 'd', to: 'a', amount: 2500 }]);
    // Two who paid and two who owe the same: two payments, not four.
    const pairs = { people: people('A', 'B', 'C', 'D'), expenses: [{ amount: 20, paidBy: 'a', split: ['c'] }, { amount: 20, paidBy: 'b', split: ['d'] }], settlements: [] };
    assert.equal((await settle(pairs)).length, 2);
    // The German example: Jonas pays Mia 34,33, Can pays Mia 20,55 and Lena 5,10.
    const example = starterExample('owes', 'de', { today: TODAY, now: NOW });
    assert.deepEqual(await settle(example), [{ from: 'jonas', to: 'mia', amount: 3433 }, { from: 'can', to: 'mia', amount: 2055 }, { from: 'can', to: 'lena', amount: 510 }]);
  });
});

describe('the owes starter on a board', () => {
  it('shows what to pay, the balances and the newest expenses first (German example)', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('owes', 'de'), data: starterExample('owes', 'de', { today: TODAY, now: NOW }), width: 380, height: 700 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      const view = await board.frame('w').evaluate(() => ({
        head: document.getElementById('head').textContent,
        sub: document.getElementById('sub').textContent,
        transfers: [...document.querySelectorAll('.transfer')].map((li) => `${li.querySelector('.who').textContent} ${li.querySelector('.money').textContent}`),
        balances: [...document.querySelectorAll('.bal')].map((li) => li.textContent),
        first: document.querySelector('.expense').textContent,
      }));
      assert.equal(view.head, '3 Zahlungen, dann seid ihr quitt');
      assert.equal(view.sub, '273,18 € ausgegeben · 6 Ausgaben');
      assert.deepEqual(view.transfers, ['Jonas→Mia 34,33 €', 'Can→Mia 20,55 €', 'Can→Lena 5,10 €']);
      assert.deepEqual(view.balances, ['Lena+5,10 €', 'Jonas-34,33 €', 'Mia+54,88 €', 'Can-25,65 €']);
      assert.equal(view.first, 'Blumen für Frau Kowalski12,99 €25. Nov. · Lena hat bezahlt');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('adds an expense for some and marks a payment as settled with the keyboard alone, each a board.update', async (t) => {
    const data = { people: people('Sam', 'Priya', 'Tom'), expenses: [], settlements: [] };
    const board = await openBoard({ w: { html: renderStarter('owes', 'en'), data, width: 380, height: 520 } });
    if (!board) return t.skip('no Chromium');
    const k = (key) => board.page.keyboard.press(key);
    const focused = () => board.frame('w').evaluate(() => document.activeElement.id || document.activeElement.textContent);
    try {
      await k('Tab');
      await until(async () => (await focused()) === 'add-expense', { message: 'the focus on add-expense' });
      await k('Enter');
      await until(async () => (await focused()) === 'f-what', { message: 'the focus on f-what' });
      await board.page.keyboard.type('Pizza');
      await k('Tab');
      await board.page.keyboard.type('30');
      await board.frame('w').evaluate(() => document.getElementById('f-paid-by').focus());
      await board.page.keyboard.type('P'); // a select picks by the first letters typed: Priya
      await k('Tab'); // Sam
      await k('Tab'); // Priya
      await k('Tab'); // Tom
      await k('Space'); // Tom is not in it
      await k('Tab'); // Save
      await k('Enter');
      await until(async () => (await board.stored())?.expenses?.length === 1, { message: 'the expense stored' });
      const [expense] = (await board.stored()).expenses;
      assert.deepEqual({ ...expense, id: 'x' }, { id: 'x', what: 'Pizza', amount: 30, paidBy: 'priya', date: TODAY, split: ['sam', 'priya'] });
      await until(async () => (await focused()) === 'add-expense', { message: 'the focus goes back to where the form was opened' });
      await until(async () => (await board.frame('w').evaluate(() => document.getElementById('head').textContent)) === "1 payment and you're all square", { message: 'one payment' });

      // The settle button is a plain button in the list: Enter on it records the payment.
      await board.frame('w').evaluate(() => document.querySelector('.settle').focus());
      await k('Enter');
      await until(async () => (await board.stored()).settlements.length === 1, { message: 'the settlement stored' });
      assert.deepEqual({ ...(await board.stored()).settlements[0], id: 'x' }, { id: 'x', date: TODAY, from: 'sam', to: 'priya', amount: 15 });
      await until(async () => (await board.frame('w').evaluate(() => document.getElementById('head').textContent)) === 'All square', { message: 'all square' });

      // Add a person: Escape leaves the form without saving.
      await board.frame('w').evaluate(() => document.getElementById('add-person').focus());
      await k('Enter');
      await board.page.keyboard.type('Ellie');
      await k('Escape');
      assert.equal((await board.stored()).people.length, 3);
      await k('Enter');
      await board.page.keyboard.type('Ellie');
      await k('Enter');
      await until(async () => (await board.stored()).people.length === 4, { message: 'Ellie stored' });

      const writes = await board.writes();
      assert.equal(writes.length, 3);
      assert.ok(writes.every((w) => w.hasBase), 'every change is a board.update');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('sends two payments settled quickly one after another, each stored at the first try', async (t) => {
    const data = { people: people('Ann', 'Ben', 'Cy'), expenses: [{ id: 'e', what: 'Pizza', amount: 30, paidBy: 'ann', date: TODAY, split: ['ann', 'ben', 'cy'] }], settlements: [] };
    const board = await openBoard({ w: { html: renderStarter('owes', 'en'), data, width: 380, height: 520 } });
    if (!board) return t.skip('no Chromium');
    try {
      await until(async () => (await board.frame('w').evaluate(() => document.querySelectorAll('.settle').length)) === 2, { message: 'two payments to settle' });
      await board.shell(() => window.fakeShell.hold(true));
      await board.locator('w').locator('.settle').nth(0).click();
      await board.locator('w').locator('.settle').nth(1).click();
      // One write is on its way, the other waits in the frame behind it.
      await until(async () => (await board.shell(() => window.fakeShell.queued())) === 1, { message: 'one write on its way' });
      await board.shell(() => window.fakeShell.release());
      await until(async () => (await board.stored()).settlements.length === 2, { message: 'both payments stored' });
      assert.deepEqual((await board.stored()).settlements.map((x) => `${x.from}>${x.to} ${x.amount}`).sort(), ['ben>ann 10', 'cy>ann 10']);
      assert.equal((await board.log()).refused, 0, 'neither competed with the other for the same version');
      await until(async () => (await board.frame('w').evaluate(() => document.getElementById('head').textContent)) === 'All square', { message: 'all square' });
    } finally {
      await board.close();
    }
  });

  it('keeps both expenses when two friends add one at the same moment, and changes and deletes one', async (t) => {
    const html = renderStarter('owes', 'de');
    const data = { people: people('Lena', 'Jonas'), expenses: [], settlements: [], trip: 'kept' };
    const board = await openBoard({ lena: { html, data, user: LENA, width: 380, height: 520 }, jonas: { html, data, user: JONAS, width: 380, height: 520 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    const add = async (frame, what, amount) => {
      await board.locator(frame).getByRole('button', { name: 'Ausgabe eintragen' }).click();
      await board.locator(frame).getByLabel('Wofür?').fill(what);
      await board.locator(frame).getByLabel('Betrag (€)').fill(amount);
      await board.locator(frame).getByRole('button', { name: 'Speichern' }).click();
    };
    try {
      await board.shell(() => window.fakeShell.hold(true));
      await add('lena', 'Brötchen', '6.40');
      await add('jonas', 'Kaffee', '8.99');
      await until(async () => (await board.shell(() => window.fakeShell.queued())) === 2, { message: 'two writes on their way' });
      await board.shell(() => window.fakeShell.release());
      await until(async () => (await board.stored()).expenses?.length === 2, { message: 'both stored' });
      const stored = await board.stored();
      assert.deepEqual(stored.expenses.map((e) => e.what).sort(), ['Brötchen', 'Kaffee']);
      assert.equal(stored.trip, 'kept');
      assert.equal((await board.log()).refused, 1, 'the later write met newer data and was made again on it');
      await until(async () => (await board.frame('lena').evaluate(() => document.getElementById('by').textContent)) === 'Zuletzt geändert von Jonas' || (await board.frame('jonas').evaluate(() => document.getElementById('by').textContent)) === 'Zuletzt geändert von Lena', { message: 'a "last changed by" line' });

      // Change one, then delete it: the first press asks, the second deletes.
      await board.locator('lena').getByRole('button', { name: /^Kaffee/ }).click();
      await board.locator('lena').getByLabel('Betrag (€)').fill('9.49');
      await board.locator('lena').getByRole('button', { name: 'Speichern' }).click();
      await until(async () => (await board.stored()).expenses.find((e) => e.what === 'Kaffee').amount === 9.49, { message: 'changed' });
      await board.locator('lena').getByRole('button', { name: /^Kaffee/ }).click();
      await board.locator('lena').getByRole('button', { name: 'Löschen' }).click();
      await board.locator('lena').getByRole('button', { name: 'Wirklich löschen?' }).click();
      await until(async () => (await board.stored()).expenses.length === 1, { message: 'deleted' });
      assert.ok((await board.writes()).every((w) => w.hasBase));
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('is read-only for a viewer: no buttons to add, settle or change', async (t) => {
    const data = starterExample('owes', 'en', { today: TODAY, now: NOW });
    const board = await openBoard({ eve: { html: renderStarter('owes', 'en'), data, readOnly: true, user: { id: 'u_eve', name: 'Eve' }, width: 380, height: 700 } });
    if (!board) return t.skip('no Chromium');
    try {
      const shown = await board.frame('eve').evaluate(() => [...document.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().width > 0).map((b) => b.textContent));
      assert.deepEqual(shown, []);
      assert.equal(await board.frame('eve').evaluate(() => document.querySelectorAll('.transfer').length), 3);
      assert.deepEqual(await board.writes(), []);
    } finally {
      await board.close();
    }
  });
});
