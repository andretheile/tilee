// The birthdays starter: the next birthday and the age, with the awkward cases (the year end,
// 29 February in common and leap years, a birthday without a year, the day itself and the day
// after), the example as a person sees it, its cover, and adding, changing and deleting a birthday
// with the keyboard alone, each change a board.update.

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { renderStarter, starterExample } from '../render.mjs';
import { nowLinesOf } from '../../hub/src/shared/types.ts';
import { closeBrowser, NOW, openBoard, TODAY, until } from './harness.mjs';

after(closeBrowser);

describe('the birthdays starter', () => {
  let board;
  const run = (fn, ...args) => board.frame('w').evaluate(([f, a]) => globalThis[f](...a), [fn, args]);
  const next = (date, day, extra = {}) => run('nextBirthday', { name: 'x', date, ...extra }, day);

  before(async () => {
    board = await openBoard({ w: { html: renderStarter('birthdays', 'en'), data: null } });
  });
  after(async () => {
    await board?.close();
  });

  it('reads a birthday with and without its year, and refuses a day that does not exist', async (t) => {
    if (!board) return t.skip('no Chromium');
    assert.deepEqual(await run('partsOf', { date: '1941-12-03' }), { month: 12, day: 3, year: 1941 });
    assert.deepEqual(await run('partsOf', { date: '--02-29' }), { month: 2, day: 29, year: null });
    assert.deepEqual(await run('partsOf', { date: '1990-05-01', noYear: true }), { month: 5, day: 1, year: null });
    assert.equal(await run('partsOf', { date: '1990-02-30' }), null);
    assert.equal(await run('partsOf', { date: '1990-04-31' }), null);
    assert.equal(await run('partsOf', { date: '1990-13-01' }), null);
    assert.equal(await run('partsOf', { date: '03.12.1941' }), null);
  });

  it('finds the next birthday and the age it brings, across the year end', async (t) => {
    if (!board) return t.skip('no Chromium');
    assert.deepEqual(await next('1941-12-03', '2026-11-27'), { date: '2026-12-03', days: 6, age: 85 });
    assert.deepEqual(await next('1941-12-03', '2026-12-03'), { date: '2026-12-03', days: 0, age: 85 }, 'the day itself');
    assert.deepEqual(await next('1941-12-03', '2026-12-04'), { date: '2027-12-03', days: 364, age: 86 }, 'the day after');
    assert.deepEqual(await next('1997-01-06', '2026-11-27'), { date: '2027-01-06', days: 40, age: 30 });
    assert.deepEqual(await next('1980-01-01', '2026-12-31'), { date: '2027-01-01', days: 1, age: 47 });
    assert.deepEqual(await next('--07-14', '2026-11-27'), { date: '2027-07-14', days: 229, age: null });
    assert.equal((await next('2030-01-01', '2026-11-27')).age, null, 'not born yet: no age');
    assert.equal((await next('1980-03-29', '2026-03-28')).days, 1, 'over the night the clocks change');
  });

  it('keeps 29 February on 28 February in a common year', async (t) => {
    if (!board) return t.skip('no Chromium');
    assert.deepEqual(await next('2000-02-29', '2027-01-10'), { date: '2027-02-28', days: 49, age: 27 });
    assert.deepEqual(await next('2000-02-29', '2028-01-10'), { date: '2028-02-29', days: 50, age: 28 });
    assert.equal((await next('2000-02-29', '2027-02-28')).days, 0);
    assert.deepEqual(await next('2000-02-29', '2027-03-01'), { date: '2028-02-29', days: 365, age: 28 });
    assert.deepEqual(await next('1900-02-28', '2100-02-28'), { date: '2100-02-28', days: 0, age: 200 });
    assert.equal(await run('inYear', { month: 2, day: 29 }, 2100), '2100-02-28', '2100 is no leap year');
  });
});

describe('the birthdays starter on a board', () => {
  it('celebrates today\'s birthday large and lists the week and later (English example)', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('birthdays', 'en'), data: starterExample('birthdays', 'en', { today: TODAY, now: NOW }), width: 300, height: 700 } });
    if (!board) return t.skip('no Chromium');
    try {
      const view = await board.frame('w').evaluate(() => ({
        today: document.getElementById('hero').classList.contains('t-now'),
        hero: [document.getElementById('hero-name').textContent, document.getElementById('hero-when').textContent, document.getElementById('hero-more').textContent],
        week: [...document.querySelectorAll('#week li')].map((li) => [li.querySelector('.leaf').textContent, li.querySelector('.who').textContent, li.querySelector('.rel').textContent]),
        later: [...document.querySelectorAll('#later li .who .name')].map((e) => e.textContent),
        noYear: [...document.querySelectorAll('#later li')].find((li) => li.textContent.includes('Okafor')).querySelector('.age').textContent,
      }));
      assert.equal(view.today, true);
      assert.deepEqual(view.hero, ['Maya', 'Birthday today', 'turns 30 Bring cake']);
      assert.deepEqual(view.week, [['Nov29', 'Samturns 34', 'in 2 days'], ['Dec3', 'Grandma Roseturns 85 Ring her, she loves a card', 'in 6 days']]);
      assert.deepEqual(view.later, ['Dad', 'Ellie', 'Leo (godson)', 'Mrs Okafor', 'Uncle Frank']);
      assert.equal(view.noYear, 'Next door, flowers', 'no age without a year');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('is today\'s birthday and as many after it as fit on its cover, with nothing to press, and follows the opened tile', async (t) => {
    const html = renderStarter('birthdays', 'en');
    const data = starterExample('birthdays', 'en', { today: TODAY, now: NOW });
    const board = await openBoard({ cover: { html, data, view: 'cover', width: 270, height: 254 }, open: { html, data, view: 'open', width: 758, height: 786 } });
    if (!board) return t.skip('no Chromium');
    const cover = board.locator('cover');
    try {
      assert.equal(await cover.locator('#hero-name').textContent(), 'Maya');
      assert.deepEqual(await cover.locator('#after .who .name').allTextContents(), ['Sam', 'Grandma Rose', 'Dad']);
      assert.equal(await cover.locator('#lists').isVisible(), false);
      assert.equal(await cover.getByRole('button', { name: 'Add a birthday' }).isVisible(), false);
      assert.equal(await cover.locator('#hero-open').isDisabled(), true);
      assert.equal(await cover.locator('button:not([disabled])').evaluateAll((buttons) => buttons.filter((b) => b.checkVisibility()).length), 0);
      // Opened: the lists and adding, and not the cover's line.
      const open = board.locator('open');
      assert.equal(await open.locator('#after').isVisible(), false);
      assert.equal(await open.locator('#lists').isVisible(), true);
      // Someone added opened whose birthday is tomorrow comes onto the cover after today's.
      await open.getByRole('button', { name: 'Add a birthday' }).click();
      await open.getByLabel('Name').fill('Noor');
      await open.getByLabel('Birthday', { exact: true }).fill('1990-11-28');
      await open.getByRole('button', { name: 'Save' }).click();
      await until(async () => JSON.stringify(await cover.locator('#after .who .name').allTextContents()) === '["Noor","Sam","Grandma Rose"]', { message: 'the cover follows' });
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('says in Now who has a birthday today and tomorrow, each line for its own local day, in English and German', async (t) => {
    const lastSaid = async (b) => {
      await until(async () => (await b.log()).now.length > 0, { message: 'lines for Now' });
      return (await b.log()).now.at(-1).lines;
    };
    for (const [lang, locale, texts] of [
      ['en', 'en-GB', ['Maya turns 30 today', 'Sam turns 34 tomorrow', 'Sam turns 34 today']],
      ['de', 'de-DE', ['Mia wird heute 30', 'Jonas wird morgen 34', 'Jonas wird heute 34']],
    ]) {
      const board = await openBoard({ w: { html: renderStarter('birthdays', lang), data: starterExample('birthdays', lang, { today: TODAY, now: NOW }), view: 'cover', width: 270, height: 254 } }, { locale });
      if (!board) return t.skip('no Chromium');
      try {
        const lines = await lastSaid(board);
        // Midnight in Berlin, the viewer's zone, is 23:00 UTC the day before.
        assert.deepEqual(lines, [
          { text: texts[0], from: '2026-11-26T23:00:00.000Z', until: '2026-11-27T23:00:00.000Z' },
          { text: texts[1], from: '2026-11-27T23:00:00.000Z', until: '2026-11-28T23:00:00.000Z' },
          { text: texts[2], from: '2026-11-28T23:00:00.000Z', until: '2026-11-29T23:00:00.000Z' },
        ]);
        // As the board checks them.
        assert.deepEqual(nowLinesOf(lines, NOW.getTime()), { lines });
        assert.deepEqual(await board.problems(), []);
      } finally {
        await board.close();
      }
    }
  });

  it('says nothing in Now without birthdays, and a name too long or with control characters as one short line', async (t) => {
    const long = 'Bartholomew-Maximilian Featherstonehaugh-Wolfeschlegelsteinhausen';
    const board = await openBoard({ w: { html: renderStarter('birthdays', 'en'), data: { people: [{ id: 'a', name: `${long}\u0007`, date: '1990-11-28' }] }, view: 'cover' } });
    if (!board) return t.skip('no Chromium');
    try {
      await until(async () => (await board.log()).now.length > 0, { message: 'lines for Now' });
      const [first] = (await board.log()).now.at(-1).lines;
      assert.equal(Array.from(first.text).length, 80);
      assert.ok(first.text.endsWith('…'));
      assert.ok(!('error' in nowLinesOf([first], NOW.getTime())));
      await board.frame('w').evaluate(() => board.setData({ people: [] }));
      await until(async () => JSON.stringify((await board.log()).now.at(-1).lines) === '[]', { message: 'no lines' });
    } finally {
      await board.close();
    }
  });

  it('says it in German, two days ahead as "übermorgen"', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('birthdays', 'de'), data: starterExample('birthdays', 'de', { today: TODAY, now: NOW }), width: 300, height: 500 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      const view = await board.frame('w').evaluate(() => [document.getElementById('hero-more').textContent, document.querySelector('#week li .rel').textContent, document.querySelector('#week li .age').textContent]);
      assert.deepEqual(view, ['wird 30 Kuchen mitbringen', 'übermorgen', 'wird 34']);
    } finally {
      await board.close();
    }
  });

  it('adds, changes and deletes a birthday with the keyboard alone, each a board.update', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('birthdays', 'en'), data: null, width: 290, height: 360 } });
    if (!board) return t.skip('no Chromium');
    const k = (key) => board.page.keyboard.press(key);
    const type = (text) => board.page.keyboard.type(text);
    const focused = () => board.frame('w').evaluate(() => document.activeElement.id || document.activeElement.dataset.id || document.activeElement.textContent);
    const focus = (id) => board.frame('w').evaluate((i) => document.getElementById(i).focus(), id);
    const hero = () => board.frame('w').evaluate(() => [document.getElementById('hero-name').textContent, document.getElementById('hero-when').textContent, document.getElementById('hero-more').textContent]);
    try {
      await k('Tab');
      await until(async () => (await focused()) === 'add-empty', { message: 'the focus on add-empty' });
      await k('Enter');
      await until(async () => (await focused()) === 'f-name', { message: 'the focus on f-name' });
      await type('Carla');
      // The date field is the browser's own control; it is filled directly.
      await board.locator('w').getByLabel('Birthday', { exact: true }).fill('1992-02-29');
      await focus('f-note');
      await type('Leap day!');
      await k('Enter');
      await until(async () => (await board.stored())?.people?.length === 1, { message: 'the birthday stored' });
      const [stored] = (await board.stored()).people;
      assert.deepEqual({ ...stored, id: undefined }, { id: undefined, name: 'Carla', date: '1992-02-29', note: 'Leap day!' });
      // The only person is on the large card: the focus goes to it.
      await until(async () => (await focused()) === 'hero-open', { message: 'the focus on the large card' });
      assert.deepEqual(await hero(), ['Carla', 'in 93 days (Sun 28 Feb)', 'turns 35 Leap day!']);

      // Change it: the year is not known after all.
      await k('Enter');
      await until(async () => (await focused()) === 'f-name', { message: 'the focus on f-name' });
      await focus('f-noyear');
      await k('Space');
      await k('Tab');
      await k('Enter');
      await until(async () => (await board.stored()).people[0].noYear === true, { message: 'no year stored' });
      await until(async () => (await hero())[2] === 'Leap day!', { message: 'no age without a year' });

      await until(async () => (await focused()) === 'hero-open', { message: 'the focus back on the card' });
      await k('Enter');
      await focus('delete');
      await k('Enter');
      assert.equal(await board.frame('w').evaluate(() => document.getElementById('delete').textContent), 'Delete for good?');
      await k('Enter');
      await until(async () => (await board.stored()).people.length === 0, { message: 'deleted' });
      await until(async () => (await focused()) === 'add-empty', { message: 'the focus on add-empty' });

      const writes = await board.writes();
      assert.equal(writes.length, 3);
      assert.ok(writes.every((w) => w.hasBase), 'every change is a board.update');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('opens a person of the list, keeps what an agent stored beside them, and shows nothing to change to a viewer', async (t) => {
    const data = { owner: 'kept', people: [{ id: 'a', name: 'Oma Inge', date: '1941-12-03', phone: '0351 000000' }, { id: 'b', name: 'Papa', date: '1963-12-16' }] };
    const html = renderStarter('birthdays', 'de');
    const board = await openBoard({ w: { html, data, width: 290, height: 360 }, v: { html, data, width: 290, height: 360, readOnly: true, user: { id: 'u_v', name: 'V' } } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      await board.locator('w').getByRole('button', { name: /^Papa/ }).click();
      await board.locator('w').getByLabel('Notiz').fill('Werkzeug');
      await board.locator('w').getByRole('button', { name: 'Speichern' }).click();
      await until(async () => (await board.stored()).people[1].note === 'Werkzeug', { message: 'saved' });
      await board.locator('w').getByRole('button', { name: /^Oma Inge/ }).click();
      await board.locator('w').getByRole('button', { name: 'Speichern' }).click();
      await until(async () => (await board.frame('w').evaluate(() => document.getElementById('sheet').hidden)), { message: 'closed' });
      const stored = await board.stored();
      assert.equal(stored.owner, 'kept');
      assert.equal(stored.people[0].phone, '0351 000000');
      const viewer = await board.frame('v').evaluate(() => ({
        add: getComputedStyle(document.getElementById('add')).display,
        open: document.getElementById('hero-open').disabled,
        rows: document.querySelectorAll('#lists button.row').length,
      }));
      assert.deepEqual(viewer, { add: 'none', open: true, rows: 0 });
    } finally {
      await board.close();
    }
  });
});
