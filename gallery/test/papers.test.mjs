// The papers starter: when a paper runs out and from when to renew it, with the awkward cases
// (a month alone as on an inspection sticker, month ends and leap years when counting back, the
// last valid day itself), the example as a person sees it, and adding, changing and deleting a
// paper with the keyboard alone, each change a board.update.

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { renderStarter, starterExample } from '../render.mjs';
import { nowLinesOf } from '../../shell/src/shared/types.ts';
import { closeBrowser, NOW, openBoard, TODAY, until } from './harness.mjs';

after(closeBrowser);

describe('the papers starter', () => {
  let board;
  const run = (fn, ...args) => board.frame('w').evaluate(([f, a]) => globalThis[f](...a), [fn, args]);

  before(async () => {
    board = await openBoard({ w: { html: renderStarter('papers', 'en'), data: null } });
  });
  after(async () => {
    await board?.close();
  });

  it('reads a month alone as that month\'s last day', async (t) => {
    if (!board) return t.skip('no Chromium');
    assert.equal(await run('lastDay', { expires: '2027-02' }), '2027-02-28');
    assert.equal(await run('lastDay', { expires: '2028-02' }), '2028-02-29');
    assert.equal(await run('lastDay', { expires: '2026-12' }), '2026-12-31');
    assert.equal(await run('lastDay', { expires: '2026-11-15', monthOnly: true }), '2026-11-30');
    assert.equal(await run('lastDay', { expires: '2026-11-15' }), '2026-11-15');
    assert.equal(await run('lastDay', { expires: '15.11.2026' }), null);
    assert.equal(await run('lastDay', {}), null);
  });

  it('counts back the time renewing takes, never too late', async (t) => {
    if (!board) return t.skip('no Chromium');
    const w = (n) => ({ n, unit: 'weeks' });
    const m = (n) => ({ n, unit: 'months' });
    assert.equal(await run('renewFrom', '2027-01-15', w(8)), '2026-11-20');
    assert.equal(await run('renewFrom', '2027-01-03', w(1)), '2026-12-27');   // across the year end
    assert.equal(await run('renewFrom', '2027-05-31', m(3)), '2027-02-28');   // no 31 February: the earlier day
    assert.equal(await run('renewFrom', '2028-05-31', m(3)), '2028-02-29');   // a leap year
    assert.equal(await run('renewFrom', '2027-03-31', m(1)), '2027-02-28');
    assert.equal(await run('renewFrom', '2026-11-30', w(0)), '2026-11-30');
    assert.equal(await run('renewFrom', '2026-11-30', undefined), '2026-11-30');
  });

  it('is valid on its last day, to renew from the day renewing starts, and expired the day after', async (t) => {
    if (!board) return t.skip('no Chromium');
    const p = { name: 'Passport', expires: '2027-01-15', renewAhead: { n: 8, unit: 'weeks' } };
    assert.equal((await run('standing', p, '2026-11-19')).state, 'fine');
    assert.equal((await run('standing', p, '2026-11-20')).state, 'renew');
    assert.equal((await run('standing', p, '2027-01-15')).state, 'renew');
    assert.equal((await run('standing', p, '2027-01-16')).state, 'expired');
    const sticker = { name: 'TÜV', expires: '2027-02', renewAhead: { n: 1, unit: 'months' } };
    assert.deepEqual(await run('standing', sticker, '2027-01-27'), { state: 'fine', expires: '2027-02-28', renewFrom: '2027-01-28' });
    assert.equal((await run('standing', sticker, '2027-02-28')).state, 'renew');
    assert.equal((await run('standing', sticker, '2027-03-01')).state, 'expired');
    assert.deepEqual(await run('standing', { name: 'x', expires: 'soon' }, '2026-11-27'), { state: 'nodate' });
  });
});

describe('the papers starter on a board', () => {
  it('leads with the paper to renew, sorts by the day each runs out, and marks the states (English example)', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('papers', 'en'), data: starterExample('papers', 'en', { today: TODAY, now: NOW }), width: 420, height: 600 } });
    if (!board) return t.skip('no Chromium');
    try {
      const view = await board.frame('w').evaluate(() => ({
        headline: document.getElementById('headline').textContent,
        sub: document.getElementById('sub').textContent,
        rows: [...document.querySelectorAll('#list li')].map((li) => [li.className, li.querySelector('.name').firstChild.textContent, li.querySelector('.state').textContent, li.querySelector('.date').textContent]),
        dots: document.querySelectorAll('#strip .dot').length,
      }));
      assert.equal(view.headline, 'RenewPassport (Tom)');
      assert.equal(view.sub, 'Valid until 15 Jan 2027 · renewing takes about 8 weeks');
      assert.deepEqual(view.rows.slice(0, 3), [
        ['fine', 'Bank card', 'Runs out in 34 days', 'Dec 2026'],
        ['renew', 'Passport', 'Renew now · takes about 8 weeks', '15 Jan 2027'],
        ['fine', 'Car inspection (TÜV)', 'Runs out in 3 months', 'Feb 2027'],
      ]);
      assert.equal(view.rows.length, 7);
      assert.equal(view.dots, 4, 'the papers that run out within twelve months are on the strip');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('says in Now, from the day renewing starts, which papers to renew, at most 30 days ahead', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('papers', 'en'), data: starterExample('papers', 'en', { today: TODAY, now: NOW }), view: 'cover', width: 270, height: 254 } });
    if (!board) return t.skip('no Chromium');
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Now' });
      const lines = (await board.log()).now.at(-1).lines;
      // The bank card runs out first (renew from 10 December); the passport is to renew now. Both end
      // 30 days from today at the latest; the inspection starts too late to be said yet. Midnight in
      // Berlin is 23:00 UTC the day before.
      assert.deepEqual(lines, [
        { text: 'Bank card (Tom): start renewing now', from: '2026-12-09T23:00:00.000Z', until: '2026-12-26T23:00:00.000Z', due: '2026-12-10' },
        { text: 'Passport (Tom): start renewing now', from: '2026-11-19T23:00:00.000Z', until: '2026-12-26T23:00:00.000Z', due: '2026-11-20' },
      ]);
      assert.deepEqual(nowLinesOf(lines, NOW.getTime()), { lines });
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('puts an expired paper first, in German', async (t) => {
    const data = { items: [{ id: 'a', name: 'Reisepass', who: 'Jonas', expires: '2027-01-15', renewAhead: { n: 8, unit: 'weeks' } }, { id: 'b', name: 'Bibliotheksausweis', expires: '2026-11-18', renewAhead: { n: 2, unit: 'weeks' } }] };
    const board = await openBoard({ w: { html: renderStarter('papers', 'de'), data, width: 420, height: 300 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      const view = await board.frame('w').evaluate(() => [document.getElementById('headline').textContent, document.getElementById('sub').textContent, document.querySelector('#list li .state').textContent]);
      assert.deepEqual(view, ['AbgelaufenBibliotheksausweis', 'Abgelaufen am 18. Nov. 2026', 'Abgelaufen vor 9 Tagen']);
    } finally {
      await board.close();
    }
  });

  it('adds, changes and deletes a paper with the keyboard alone, each a board.update', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('papers', 'en'), data: null, width: 390, height: 420 } });
    if (!board) return t.skip('no Chromium');
    const k = (key) => board.page.keyboard.press(key);
    const type = (text) => board.page.keyboard.type(text);
    const focused = () => board.frame('w').evaluate(() => document.activeElement.id || document.activeElement.dataset.id || document.activeElement.textContent);
    const focus = (id) => board.frame('w').evaluate((i) => document.getElementById(i).focus(), id);
    try {
      await k('Tab');
      await until(async () => (await focused()) === 'add-empty', { message: 'an empty tile offers to add one' });
      await k('Enter');
      await until(async () => (await focused()) === 'f-name', { message: 'the focus on f-name' });
      await type('Car inspection');
      await k('Tab');
      await type('Estate');
      await k('Tab');
      await type('Car'); // a closed select picks the option its first letters name
      // The date field is the browser's own control (its parts and their order differ by browser):
      // it is filled directly, everything else with the keyboard.
      await board.locator('w').getByLabel('Valid until').fill('2027-03-12');
      await focus('f-month');
      await k('Space');
      await k('Tab');
      await board.frame('w').evaluate(() => document.activeElement.select());
      await type('4');
      await k('Tab'); // weeks
      await k('Tab');
      await until(async () => (await focused()) === 'Save', { message: 'the focus on Save' });
      await k('Enter');
      await until(async () => (await board.stored())?.items?.length === 1, { message: 'the paper stored' });
      const [stored] = (await board.stored()).items;
      assert.deepEqual({ ...stored, id: undefined }, { id: undefined, name: 'Car inspection', who: 'Estate', kind: 'car', expires: '2027-03-31', monthOnly: true, renewAhead: { n: 4, unit: 'weeks' } });
      await until(async () => (await focused()) === stored.id, { message: 'the focus on the new row' });
      assert.equal(await board.frame('w').evaluate(() => document.querySelector('#list .date').textContent), 'Mar 2027');

      // Enter opens it, Escape goes back to its row; then delete it: the first press asks.
      await k('Enter');
      await until(async () => (await focused()) === 'f-name', { message: 'the focus on f-name' });
      await k('Escape');
      await until(async () => (await focused()) === stored.id, { message: 'the focus on stored.id' });
      await k('Enter');
      await focus('delete');
      await k('Enter');
      assert.equal(await board.frame('w').evaluate(() => document.getElementById('delete').textContent), 'Delete for good?');
      assert.equal((await board.stored()).items.length, 1);
      await k('Enter');
      await until(async () => (await board.stored()).items.length === 0, { message: 'deleted' });

      const writes = await board.writes();
      assert.equal(writes.length, 2);
      assert.ok(writes.every((w) => w.hasBase), 'every change is a board.update');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('changes a paper and keeps what an agent stored beside it', async (t) => {
    const data = { owner: 'kept', items: [{ id: 'a', name: 'Reisepass', who: 'Jonas', expires: '2027-01-15', renewAhead: { n: 8, unit: 'weeks' }, number: 'C01X00T47' }] };
    const board = await openBoard({ w: { html: renderStarter('papers', 'de'), data, width: 390, height: 420 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      await board.locator('w').getByRole('button', { name: /^Reisepass \(Jonas\)/ }).click();
      await board.locator('w').getByLabel('Gültig bis', { exact: true }).fill('');
      await board.locator('w').getByRole('button', { name: 'Speichern' }).click();
      assert.equal(await board.frame('w').evaluate(() => document.getElementById('sheet-error').textContent), 'Trag ein, bis wann es gültig ist.');
      await board.locator('w').getByLabel('Gültig bis', { exact: true }).fill('2036-11-26');
      await board.locator('w').getByRole('button', { name: 'Speichern' }).click();
      await until(async () => (await board.stored()).items[0].expires === '2036-11-26', { message: 'saved' });
      const stored = await board.stored();
      assert.equal(stored.owner, 'kept');
      assert.equal(stored.items[0].number, 'C01X00T47');
      assert.equal(stored.items[0].kind, 'other');
    } finally {
      await board.close();
    }
  });
});
