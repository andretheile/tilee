// The countdown starter: days to go across the night the clocks change and a year end, the day
// itself and the days after, the progress clamped, milestones in date order with the next and the
// overdue ones marked; ticking, adding and changing with the keyboard, each a board.update.

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { renderStarter, starterExample } from '../render.mjs';
import { nowLinesOf } from '../../hub/src/shared/types.ts';
import { closeBrowser, NOW, openBoard, pressed, TODAY, until } from './harness.mjs';

after(closeBrowser);

/** How a line of Today says that its milestone is done. */
const ticked = (id) => ({ list: 'milestones', id, set: { done: true } });

const view = (board) =>
  board.frame('w').evaluate(() => ({
    event: document.getElementById('event').textContent,
    count: document.getElementById('count').textContent,
    unit: document.getElementById('unit').textContent,
    when: document.getElementById('when').textContent,
    edit: document.getElementById('edit').textContent,
    bar: document.getElementById('bar').hidden ? null : document.getElementById('bar').getAttribute('aria-valuenow'),
    rows: [...document.querySelectorAll('#list li')].map((li) => [li.className, li.querySelector('.text').textContent, li.querySelector('.date').textContent]),
  }));

describe('the countdown starter', () => {
  let board;
  const run = (expr) => board.frame('w').evaluate(expr);

  before(async () => {
    board = await openBoard({ w: { html: renderStarter('countdown', 'en'), data: null } });
  });
  after(async () => {
    await board?.close();
  });

  it('counts calendar days, the same across the clock change and a year end', async (t) => {
    if (!board) return t.skip('no Chromium');
    assert.equal(await run("daysLeft('2027-03-30', '2027-03-27')"), 3); // 28 March 2027: clocks go forward
    assert.equal(await run("daysLeft('2026-10-26', '2026-10-24')"), 2); // 25 October 2026: and back
    assert.equal(await run("daysLeft('2027-01-02', '2026-12-30')"), 3);
    assert.equal(await run("daysLeft('2028-03-01', '2028-02-28')"), 2); // over a leap day
    assert.equal(await run("daysLeft('2026-11-27', '2026-11-27')"), 0);
    assert.equal(await run("daysLeft('2026-11-24', '2026-11-27')"), -3);
  });

  it('clamps the progress and has none without a start', async (t) => {
    if (!board) return t.skip('no Chromium');
    assert.equal(await run("progress('2026-11-01', '2026-12-01', '2026-11-16')"), 0.5);
    assert.equal(await run("progress('2026-11-01', '2026-12-01', '2026-10-20')"), 0);
    assert.equal(await run("progress('2026-11-01', '2026-12-01', '2026-12-24')"), 1);
    assert.equal(await run("progress(null, '2026-12-01', '2026-11-16')"), null);
    assert.equal(await run("progress('2026-12-05', '2026-12-01', '2026-11-16')"), null);
  });

  it('puts milestones in date order, those without a date last in their own order', async (t) => {
    if (!board) return t.skip('no Chromium');
    const order = await run(`ordered([
      { text: 'c', date: '2027-01-05' }, { text: 'x' }, { text: 'a', date: '2026-12-31' }, { text: 'y', date: 'later' }, { text: 'b', date: '2027-01-01' },
    ]).map((m) => m.text).join('')`);
    assert.equal(order, 'abcxy');
  });
});

describe('the countdown starter on a board', () => {
  it('says in Now a milestone due today and one overdue until it is ticked, and clears them', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('countdown', 'en'), data: starterExample('countdown', 'en', { today: TODAY, now: NOW }), view: 'cover', width: 270, height: 254 } });
    if (!board) return t.skip('no Chromium');
    const lastSaid = async () => (await board.log()).now.at(-1)?.lines;
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Now' });
      const lines = await lastSaid();
      // The passports were due on 24 November: overdue from the day after, for 30 days from today at
      // most. Travel insurance is due on 11 December. Midnight in Berlin is 23:00 UTC the day before.
      assert.deepEqual(lines, [
        { text: 'Overdue: Check passports are still valid', from: '2026-11-24T23:00:00.000Z', until: '2026-12-26T23:00:00.000Z', due: '2026-11-24', done: ticked('m3') },
        { text: 'Due today: Travel insurance', from: '2026-12-10T23:00:00.000Z', until: '2026-12-11T23:00:00.000Z', due: '2026-12-11', done: ticked('m4') },
        { text: 'Overdue: Travel insurance', from: '2026-12-11T23:00:00.000Z', until: '2026-12-26T23:00:00.000Z', due: '2026-12-11', done: ticked('m4') },
      ]);
      assert.deepEqual(nowLinesOf(lines, NOW.getTime()), { lines });
      // Ticked: its line goes at once.
      await board.frame('w').evaluate(() => document.querySelector('#first .check[data-id="m3"]').click());
      await until(async () => (await lastSaid()).length === 2, { message: 'the ticked line gone' });
      assert.deepEqual((await lastSaid()).map((line) => line.text), ['Due today: Travel insurance', 'Overdue: Travel insurance']);
      // Nothing within 30 days, and nothing without a date: nothing to say.
      await board.frame('w').evaluate(() => board.setData({ title: 'Trip', date: '2027-03-01', milestones: [{ id: 'a', text: 'Visa', date: '2027-01-15', done: false }, { id: 'b', text: 'Pack', done: false }] }));
      await until(async () => JSON.stringify(await lastSaid()) === '[]', { message: 'no lines' });
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('takes a press on the board\'s tick for a line as its own tick', async (t) => {
    const data = starterExample('countdown', 'en', { today: TODAY, now: NOW });
    const board = await openBoard({ w: { html: renderStarter('countdown', 'en'), data, view: 'cover', width: 270, height: 254 } });
    if (!board) return t.skip('no Chromium');
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Now' });
      const [line] = (await board.log()).now.at(-1).lines;
      const after = pressed(data, line.done);
      assert.deepEqual(after, { ...data, milestones: data.milestones.map((m) => (m.id === 'm3' ? { ...m, done: true } : m)) });
      await board.frame('w').evaluate((next) => board.setData(next), after);
      await until(async () => (await board.log()).now.at(-1).lines.every((one) => one.text !== line.text), { message: 'its line gone' });
      assert.equal(await board.frame('w').evaluate(() => document.querySelector('#list .check[data-id="m3"]').getAttribute('aria-checked')), 'true');
    } finally {
      await board.close();
    }
  });

  it('says its lines in German', async (t) => {
    const data = { title: 'Umzug', date: '2027-01-30', milestones: [{ id: 'a', text: 'Kartons besorgen', date: '2026-11-27', done: false }] };
    const board = await openBoard({ w: { html: renderStarter('countdown', 'de'), data, view: 'cover', width: 270, height: 254 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Now' });
      assert.deepEqual((await board.log()).now.at(-1).lines.map((line) => line.text), ['Heute fällig: Kartons besorgen', 'Überfällig: Kartons besorgen']);
    } finally {
      await board.close();
    }
  });

  it('keeps the box, the words and the date of a row in line on a touch screen, on the cover and opened', async (t) => {
    const data = starterExample('countdown', 'en', { today: TODAY, now: NOW });
    for (const view of ['cover', 'open']) {
      const board = await openBoard({ w: { html: renderStarter('countdown', 'en'), data, view, width: 358, height: 460 } }, { touch: true });
      if (!board) return t.skip('no Chromium');
      try {
        const off = await board.frame('w').evaluate((list) => {
          // The middle of what is written, not of the box around it.
          const middle = (el) => {
            const range = document.createRange();
            range.selectNodeContents(el);
            const r = (el.firstChild ? range : el).getBoundingClientRect();
            return r.top + r.height / 2;
          };
          return [...document.querySelectorAll(`${list} li`)].map((li) => {
            const box = li.querySelector('.check').getBoundingClientRect();
            const at = [box.top + box.height / 2, middle(li.querySelector('.text')), ...(li.querySelector('.date').textContent ? [middle(li.querySelector('.date'))] : [])];
            return Math.max(...at) - Math.min(...at);
          });
        }, view === 'cover' ? '#first' : '#list');
        assert.ok(off.length >= 3, view);
        assert.ok(Math.max(...off) <= 2, `${view}: ${off.map((n) => n.toFixed(1))}`);
      } finally {
        await board.close();
      }
    }
  });

  it('shows days to go, the progress, and the next and overdue milestones (German example)', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('countdown', 'de'), data: starterExample('countdown', 'de', { today: TODAY, now: NOW }), width: 600, height: 460 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      const v = await view(board);
      assert.equal(v.event, 'Umzug nach Leipzig');
      assert.equal(v.count, '113');
      assert.equal(v.unit, 'Tage (16 Wochen und 1 Tag)');
      assert.equal(v.when, 'bis Sa., 20. März 2027, 08:00 Uhr');
      assert.equal(v.bar, '35'); // 62 of 175 days
      assert.deepEqual(v.rows.slice(1, 4), [
        ['done', 'Alte Wohnung kündigen (3 Monate Frist)', '17. Okt.'],
        ['next late', 'Umzugswagen reservieren', 'überfällig seit 24. Nov.'],
        ['done', 'Urlaub für den Umzugstag beantragen', '6. Dez.'],
      ]);
      assert.deepEqual(v.rows.at(-1), ['', 'Freunde zum Einweihen einladen', '']);
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('says "Today!" on the day and how long ago afterwards, also on the day the clocks change', async (t) => {
    const html = renderStarter('countdown', 'en');
    const on = (date, time) => ({ title: 'Lisbon', date, time, since: '2026-01-01', milestones: [] });
    const board = await openBoard({ a: { html, widget: 'a', data: on(TODAY, '06:40') }, b: { html, widget: 'b', data: on('2026-11-24') } });
    if (!board) return t.skip('no Chromium');
    try {
      const a = await board.frame('a').evaluate(() => [document.getElementById('count').textContent, document.getElementById('unit').textContent, document.body.classList.contains('today')]);
      assert.deepEqual(a, ['Today!', 'at 06:40', true]);
      const b = await board.frame('b').evaluate(() => [document.getElementById('count').textContent, document.getElementById('unit').textContent, document.getElementById('when').textContent, document.getElementById('edit').textContent]);
      assert.deepEqual(b, ['3', 'days ago', 'How did it go? Set the next date.', 'Set a date']);
    } finally {
      await board.close();
    }
    // Late on the evening before the clocks go forward, two calendar days are two days.
    const dst = await openBoard({ w: { html, data: on('2026-03-30') } }, { now: new Date('2026-03-28T23:30:00+01:00') });
    try {
      assert.equal(await dst.frame('w').evaluate(() => document.getElementById('count').textContent), '2');
    } finally {
      await dst.close();
    }
  });

  it('ticks, adds and changes with the keyboard alone, each a board.update', async (t) => {
    const data = { title: 'Lisbon', date: '2027-03-20', since: '2026-10-01', milestones: [{ id: 'a', text: 'Book the flights', date: '2026-10-08', done: false }] };
    const board = await openBoard({ w: { html: renderStarter('countdown', 'en'), data, width: 380, height: 398 } });
    if (!board) return t.skip('no Chromium');
    const k = (key) => board.page.keyboard.press(key);
    const focused = () => board.frame('w').evaluate(() => document.activeElement.getAttribute('aria-label') || document.activeElement.id || document.activeElement.textContent);
    try {
      await k('Tab'); // the progress bar is not a control: the first is the milestone's box
      assert.equal(await board.frame('w').evaluate(() => document.activeElement.getAttribute('role')), 'checkbox');
      await until(async () => (await focused()) === 'Book the flights', { message: 'the focus on Book the flights' });
      await k('Space');
      await until(async () => (await board.stored()).milestones[0].done === true, { message: 'ticked' });
      await until(async () => (await focused()) === 'Book the flights', { message: 'the focus stays on the box' });

      // A new milestone without a date: "Add milestone", a text, Enter.
      await board.frame('w').evaluate(() => document.getElementById('add').focus());
      await k('Enter');
      await until(async () => (await focused()) === 'm-text', { message: 'the focus on m-text' });
      await board.page.keyboard.type('Travel insurance');
      await k('Enter');
      await until(async () => (await board.stored()).milestones.length === 2, { message: 'added' });
      assert.deepEqual({ ...(await board.stored()).milestones[1], id: 'x' }, { id: 'x', text: 'Travel insurance', date: null, done: false });
      await until(async () => (await focused()) === 'add', { message: 'the focus goes back to where it came from' });

      // Change the name; the same date keeps its start, so the progress does not jump.
      await board.frame('w').evaluate(() => document.getElementById('edit').focus());
      await k('Enter');
      await board.frame('w').evaluate(() => document.activeElement.select());
      await board.page.keyboard.type('Lisbon in March');
      await k('Enter');
      await until(async () => (await board.stored()).title === 'Lisbon in March', { message: 'renamed' });
      assert.equal((await board.stored()).since, '2026-10-01');
      await until(async () => (await focused()) === 'edit', { message: 'the focus on edit' });

      // Escape leaves a form without saving.
      await k('Enter');
      await k('Escape');
      await until(async () => (await focused()) === 'edit', { message: 'the focus on edit' });

      const writes = await board.writes();
      assert.equal(writes.length, 3);
      assert.ok(writes.every((w) => w.hasBase), 'every change is a board.update');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('sends quick ticks one after another: each shows at once and is stored at the first try', async (t) => {
    const milestones = [{ id: 'a', text: 'Book the flights', date: '2026-10-08', done: false }, { id: 'b', text: 'Book a hotel', date: '2026-10-15', done: false }];
    const board = await openBoard({ w: { html: renderStarter('countdown', 'en'), data: { title: 'Lisbon', date: '2027-03-20', since: '2026-10-01', milestones }, width: 380, height: 398 } });
    if (!board) return t.skip('no Chromium');
    const ticked = (name) => board.locator('w').getByRole('checkbox', { name }).getAttribute('aria-checked');
    try {
      await board.shell(() => window.fakeShell.hold(true));
      await board.locator('w').getByRole('checkbox', { name: 'Book the flights' }).click();
      await board.locator('w').getByRole('checkbox', { name: 'Book a hotel' }).click();
      // Both show at once, and both are with the board, the second made of the first.
      assert.equal(await ticked('Book the flights'), 'true');
      assert.equal(await ticked('Book a hotel'), 'true');
      await until(async () => (await board.shell(() => window.fakeShell.queued())) === 2, { message: 'both writes on their way' });
      await board.shell(() => window.fakeShell.release());
      await until(async () => (await board.stored()).milestones.every((m) => m.done), { message: 'both ticks stored' });
      assert.equal((await board.log()).refused, 0, 'neither competed with the other for the same version');
      assert.ok((await board.writes()).every((w) => w.hasBase), 'every change is a board.update');
    } finally {
      await board.close();
    }
  });

  it('starts the progress again from today when the date changes', async (t) => {
    const data = { title: 'Lisbon', date: '2027-03-20', since: '2026-10-01', milestones: [] };
    const board = await openBoard({ w: { html: renderStarter('countdown', 'de'), data, width: 380, height: 398 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      await board.locator('w').getByRole('button', { name: 'Ändern' }).click();
      await board.locator('w').getByLabel('Datum', { exact: true }).fill('2027-04-03');
      await board.locator('w').getByRole('button', { name: 'Speichern' }).click();
      await until(async () => (await board.stored()).date === '2027-04-03', { message: 'saved' });
      assert.equal((await board.stored()).since, TODAY);
    } finally {
      await board.close();
    }
  });
});
