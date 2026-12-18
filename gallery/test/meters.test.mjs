// The meter readings starter: interpolation between readings and at month boundaries, billing
// years (one starting on 29 February, one of 366 days), both ways of projecting the year, the
// comparison with the plan and its rounding, a reading that would make the meter count down,
// and switching meters and adding a reading with the keyboard alone, each change a board.update.

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { renderStarter, starterExample } from '../render.mjs';
import { closeBrowser, NOW, openBoard, TODAY, until } from './harness.mjs';

after(closeBrowser);

describe('the meters starter calculates', () => {
  let board;
  // The page's top-level functions, called by name in its frame.
  const call = (fn, ...args) => board.frame('w').evaluate(([f, a]) => globalThis[f](...a), [fn, args]);

  before(async () => {
    board = await openBoard({ w: { html: renderStarter('meters', 'en'), data: null } });
  });
  after(async () => {
    await board?.close();
  });

  it('the value on a day by a straight line between readings, and nothing outside them', async (t) => {
    if (!board) return t.skip('no Chromium');
    const readings = [{ date: '2026-01-15', value: 1000 }, { date: '2026-02-14', value: 1300 }, { date: '2026-03-16', value: 1500 }];
    assert.equal(await call('valueAt', readings, '2026-01-15'), 1000);
    assert.equal(await call('valueAt', readings, '2026-02-01'), 1170);   // 17 of 30 days
    assert.equal(await call('valueAt', readings, '2026-03-16'), 1500);
    assert.equal(await call('valueAt', readings, '2026-01-14'), null);
    assert.equal(await call('valueAt', readings, '2026-03-17'), null);
    // In any order, and of two on one day the later one in the list.
    const sorted = await call('sortedReadings', { readings: [{ date: '2026-02-14', value: 1300 }, { date: '2026-01-15', value: 999 }, { date: '2026-01-15', value: 1000 }, { date: 'soon', value: 5 }, { date: '2026-03-01', value: 'x' }] });
    assert.deepEqual(sorted, [{ date: '2026-01-15', value: 1000 }, { date: '2026-02-14', value: 1300 }]);
  });

  it('the use of each month from its first day to the next, and the same month a year before', async (t) => {
    if (!board) return t.skip('no Chromium');
    const readings = [{ date: '2025-01-01', value: 0 }, { date: '2025-02-01', value: 310 }, { date: '2025-03-01', value: 590 }, { date: '2026-01-01', value: 3000 }, { date: '2026-02-01', value: 3320 }, { date: '2026-03-01', value: 3600 }];
    const months = await call('monthlyUse', readings, '2026-02', 2);
    assert.deepEqual(months, [{ month: '2026-01', use: 320, before: 310 }, { month: '2026-02', use: 280, before: 280 }]);
    assert.equal(await call('lastFullMonth', readings), '2026-02');
    assert.equal(await call('lastFullMonth', [...readings, { date: '2026-03-20', value: 3800 }]), '2026-02');
    assert.equal(await call('lastFullMonth', [{ date: '2026-03-20', value: 1 }]), null);
  });

  it('the billing year, counted from its first day so that 29 February does not drift', async (t) => {
    if (!board) return t.skip('no Chromium');
    assert.deepEqual(await call('periodOf', { periodStart: '2024-02-29' }, '2026-03-10'), { start: '2026-02-28', end: '2027-02-28' });
    assert.deepEqual(await call('periodOf', { periodStart: '2024-02-29' }, '2028-03-01'), { start: '2028-02-29', end: '2029-02-28' });
    assert.deepEqual(await call('periodOf', { periodStart: '2026-07-01' }, '2026-06-30'), { start: '2025-07-01', end: '2026-07-01' });
    assert.deepEqual(await call('periodOf', {}, '2026-11-27'), { start: '2026-01-01', end: '2027-01-01' });
  });

  it('a straight line over a year of 366 days when last year is not covered, and nothing from too few days', async (t) => {
    if (!board) return t.skip('no Chromium');
    const meter = { periodStart: '2027-03-01', readings: [{ date: '2027-04-30', value: 600 }, { date: '2027-03-01', value: 0 }] };
    const p = await call('projection', meter, '2027-05-02');
    assert.equal(p.method, 'straight');
    assert.equal(p.projected, 3660);   // 10 a day for 60 days, over 366
    assert.equal((await call('projection', { periodStart: '2027-03-01', readings: [{ date: '2027-03-01', value: 0 }, { date: '2027-03-10', value: 90 }] }, '2027-03-12')).reason, 'tooFew');
    assert.equal((await call('projection', { periodStart: '2027-03-01', readings: [{ date: '2027-02-01', value: 0 }] }, '2027-03-12')).reason, 'noReading');
    // Without a reading on the first day, the line starts at the first reading of the year.
    const late = await call('projection', { periodStart: '2026-01-01', readings: [{ date: '2026-02-01', value: 100 }, { date: '2026-03-03', value: 400 }] }, '2026-03-10');
    assert.equal(late.method, 'straight');
    assert.equal(late.from, '2026-02-01');
    assert.equal(late.projected, 3650);
  });

  it('like the same weeks a year before when the readings cover them, so winter weighs as it did', async (t) => {
    if (!board) return t.skip('no Chromium');
    const meter = { periodStart: '2025-01-01', readings: [{ date: '2025-01-01', value: 0 }, { date: '2025-07-01', value: 1000 }, { date: '2026-01-01', value: 3000 }, { date: '2026-07-01', value: 4100 }] };
    const p = await call('projection', meter, '2026-07-10');
    assert.equal(p.method, 'lastYear');
    assert.equal(p.projected, 3300);   // last year 3,000, and this half year 1,100 against 1,000
    assert.equal(p.soFar, 1100);
  });

  it('the difference to the plan in whole percent and euros, rounded the same way up and down', async (t) => {
    if (!board) return t.skip('no Chromium');
    assert.deepEqual(await call('againstPlan', 2544, 2400, 0.34), { percent: 6, cents: 4900 });
    assert.deepEqual(await call('againstPlan', 2460, 2400, null), { percent: 3, cents: null });   // 2.5 %
    assert.deepEqual(await call('againstPlan', 2340, 2400, 0.34), { percent: -3, cents: -2000 });   // -2.5 %, -20.40 €
    assert.equal(await call('againstPlan', 2340, 0, 0.34), null);
    assert.deepEqual(await board.frame('w').evaluate('[nice(2534), nice(2535), nice(84.4)]'), [2530, 2540, 84]);   // a const: reached by name
  });

  it('refuses a reading that would make the meter count down, before or after another', async (t) => {
    if (!board) return t.skip('no Chromium');
    const readings = [{ date: '2026-10-01', value: 100 }, { date: '2026-11-01', value: 200 }];
    assert.match(await call('readingProblem', readings, '2026-11-20', 150), /less than the reading of 1 Nov \(200\)/);
    assert.match(await call('readingProblem', readings, '2026-10-15', 250), /more than the later reading of 1 Nov \(200\)/);
    assert.equal(await call('readingProblem', readings, '2026-10-15', 150), null);
    assert.equal(await call('readingProblem', readings, '2026-11-01', 190), null, 'the same day replaces that reading');
  });
});

describe('the meters starter on a board', () => {
  it('shows the projection against the plan and how it was made (German example)', async (t) => {
    const data = starterExample('meters', 'de', { today: TODAY, now: NOW });
    const board = await openBoard({ w: { html: renderStarter('meters', 'de'), data, width: 488, height: 400 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    const view = () => board.frame('w').evaluate(() => ({
      amount: document.getElementById('amount').textContent,
      plan: document.getElementById('plan').textContent,
      method: document.getElementById('method').textContent,
      bars: document.querySelectorAll('#svg .now').length,
      before: document.querySelectorAll('#svg .before').length,
    }));
    try {
      assert.deepEqual(await view(), { amount: '≈ 2.530 kWh', plan: '5 % über Plan≈ 45\u00a0€ Nachzahlung', method: 'Hochgerechnet wie dieselben Wochen ein Jahr davor · 1. Juli – 30. Juni', bars: 12, before: 12 });
      await board.locator('w').getByRole('tab', { name: 'Wasser' }).click();
      const water = await view();
      assert.equal(water.amount, '≈ 84 m³');
      assert.match(water.method, /^Gleichmäßig aus den Ablesungen hochgerechnet · 1\. Jan\. – 31\. Dez\.$/);
      assert.deepEqual(await board.writes(), [], 'switching meters stores nothing');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('opened, the chart is 160 to 320 px high whatever the frame (40 % of its height between); the cover\'s fills what is left', async (t) => {
    const data = starterExample('meters', 'en', { today: TODAY, now: NOW });
    const board = await openBoard({
      tall: { html: renderStarter('meters', 'en'), data, width: 390, height: 1400 },
      phone: { html: renderStarter('meters', 'en'), data, width: 390, height: 600 },
      cover: { html: renderStarter('meters', 'en'), data, view: 'cover', width: 390, height: 600 },
    });
    if (!board) return t.skip('no Chromium');
    const chart = (name) => board.frame(name).evaluate(() => Math.round(document.getElementById('chart').getBoundingClientRect().height));
    try {
      assert.equal(await chart('tall'), 320);
      assert.equal(await chart('phone'), 240);
      assert.ok((await chart('cover')) > 320, `the cover's chart fills: ${await chart('cover')} px`);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('switches meters with the arrow keys and adds a reading with the keyboard alone', async (t) => {
    const data = starterExample('meters', 'en', { today: TODAY, now: NOW });
    const board = await openBoard({ w: { html: renderStarter('meters', 'en'), data, width: 488, height: 400 } });
    if (!board) return t.skip('no Chromium');
    const k = (key) => board.page.keyboard.press(key);
    const focused = () => board.frame('w').evaluate(() => document.activeElement.id || document.activeElement.textContent);
    const gas = async () => (await board.stored()).meters.find((m) => m.id === 'gas').readings;
    try {
      await k('Tab');
      await until(async () => (await focused()) === 'Electricity', { message: 'one stop for the tabs: the selected one' });
      await k('ArrowRight');
      await until(async () => (await focused()) === 'Gas', { message: 'the focus on Gas' });
      assert.equal(await board.frame('w').evaluate(() => document.querySelector('[aria-selected="true"]').textContent), 'Gas');
      await k('End');
      await until(async () => (await focused()) === 'Water', { message: 'the focus on Water' });
      await k('ArrowRight');
      await until(async () => (await focused()) === 'Electricity', { message: 'round again' });
      await k('ArrowLeft');
      await k('ArrowLeft');
      await until(async () => (await focused()) === 'Gas', { message: 'the focus on Gas' });
      for (const want of ['new-meter', 'edit', 'add']) {
        await k('Tab');
        await until(async () => (await focused()) === want, { message: 'the focus on want' });
      }
      const before = (await gas()).length;
      await k('Enter');
      await until(async () => (await focused()) === 'r-value', { message: 'the focus on r-value' });
      assert.equal(await board.frame('w').evaluate(() => document.getElementById('r-date').value), TODAY);
      // Less than the last reading: refused, with the reason, and nothing stored.
      await board.page.keyboard.type('100');
      await k('Enter');
      assert.match(await board.frame('w').evaluate(() => document.getElementById('reading-error').textContent), /^That is less than the reading of 11 Nov \(15,476\.7\)/);
      await board.frame('w').evaluate(() => document.getElementById('r-value').select());
      await board.page.keyboard.type('15491.3');
      await k('Enter');
      await until(async () => (await gas()).length === before + 1, { message: 'the reading stored' });
      assert.deepEqual((await gas()).at(-1), { date: TODAY, value: 15491.3 });
      await until(async () => (await focused()) === 'add', { message: 'the focus back where the form was opened' });
      assert.equal(await board.frame('w').evaluate(() => document.getElementById('last').textContent), 'Last reading 15,491.3 m³ on 27 Nov');

      // The last reading can be deleted again: the first press asks, the second deletes.
      await k('Enter');
      await board.frame('w').evaluate(() => document.getElementById('r-delete').focus());
      await k('Enter');
      assert.equal(await board.frame('w').evaluate(() => document.getElementById('r-delete').textContent), 'Delete for good?');
      await k('Enter');
      await until(async () => (await gas()).length === before, { message: 'deleted' });
      assert.ok(!(await gas()).some((r) => r.date === TODAY));

      const writes = await board.writes();
      assert.equal(writes.length, 2);
      assert.ok(writes.every((w) => w.hasBase), 'every change is a board.update');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('adds a first meter from the empty tile and keeps what an agent stored beside it', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('meters', 'de'), data: { note: 'kept' }, width: 488, height: 400 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    const frame = board.locator('w');
    try {
      await frame.getByRole('button', { name: 'Zähler eintragen' }).click();
      await frame.locator('#m-kind').selectOption('gas');   // a label around a select is also named by its options
      assert.equal(await frame.getByLabel('Einheit', { exact: true }).inputValue(), 'm³');
      await frame.getByLabel('Name', { exact: true }).fill('Gas Keller');
      await frame.getByLabel('Geplant pro Jahr').fill('850');
      await frame.getByRole('button', { name: 'Speichern' }).click();
      await until(async () => (await board.stored()).meters?.length === 1, { message: 'the meter stored' });
      const stored = await board.stored();
      assert.equal(stored.note, 'kept');
      assert.deepEqual({ ...stored.meters[0], id: undefined }, { id: undefined, name: 'Gas Keller', kind: 'gas', unit: 'm³', planned: 850, readings: [] });
      await until(async () => (await board.frame('w').evaluate(() => document.getElementById('empty-title').textContent)) === 'Noch keine Ablesungen', { message: 'asks for a reading' });
    } finally {
      await board.close();
    }
  });
});
