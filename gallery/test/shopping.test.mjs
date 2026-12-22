// The shopping list starter: aisles found from the words of each language, quantities read from
// the front, the example as it is shown, ticking, clearing the basket and adding back with the
// keyboard alone, two people ticking and adding at the same moment, a viewer, and its cover: the
// count, the first three with their tick and how many more, following a change made opened.

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { renderStarter, starterExample } from '../render.mjs';
import { closeBrowser, NOW, openBoard, TODAY, until } from './harness.mjs';

after(closeBrowser);

const ANN = { id: 'u_ann', name: 'Ann' };
const BOB = { id: 'u_bob', name: 'Bob' };

describe('the shopping starter: aisles and quantities', () => {
  let board;
  before(async () => {
    board = await openBoard({ en: { html: renderStarter('shopping', 'en'), data: null }, de: { html: renderStarter('shopping', 'de'), data: null } }, { locale: 'de-DE' });
  });
  after(async () => {
    await board?.close();
  });
  const aisles = (lang, texts) => board.frame(lang).evaluate((list) => list.map((t) => aisleOf(t)), texts);

  it('finds the aisle in German, the longest keyword winning', async (t) => {
    if (!board) return t.skip('no Chromium');
    const cases = {
      Hafermilch: 'dairy', Vollkornbrot: 'bakery', Milchschokolade: 'sweets', Zahnpasta: 'household', 'Passierte Tomaten': 'pantry',
      Reis: 'pantry', Eis: 'frozen', Eisbergsalat: 'produce', Thunfisch: 'pantry', Lachs: 'meat', Wassermelone: 'produce',
      Kölsch: 'drinks', Tiefkühlpizza: 'frozen', 'Äpfel': 'produce', Geburtstagskerzen: 'other', '': 'other',
    };
    assert.deepEqual(Object.fromEntries((await aisles('de', Object.keys(cases))).map((a, i) => [Object.keys(cases)[i], a])), cases);
  });

  it('finds the aisle in English, with the English meaning of the words', async (t) => {
    if (!board) return t.skip('no Chromium');
    const cases = {
      'Oat milk': 'dairy', 'Sourdough loaf': 'bakery', Shampoo: 'household', 'Peanut butter': 'pantry', 'Ice cream': 'frozen',
      Peppers: 'produce', 'Black pepper': 'pantry', 'Chopped tomatoes': 'pantry', Tomatoes: 'produce', Steak: 'meat',
      Watermelon: 'produce', 'Washing-up liquid': 'household', Crisps: 'sweets', 'Oven chips': 'frozen', 'Birthday candles': 'other',
    };
    assert.deepEqual(Object.fromEntries((await aisles('en', Object.keys(cases))).map((a, i) => [Object.keys(cases)[i], a])), cases);
  });

  it('reads a quantity and a unit from the front, and only there', async (t) => {
    if (!board) return t.skip('no Chromium');
    const parse = (lang, texts) => board.frame(lang).evaluate((list) => list.map((x) => parseItem(x)), texts);
    assert.deepEqual(await parse('de', ['2 Hafermilch', '500 g Mehl', '1 Kasten Wasser', '2x Butter', '1,5 kg Kartoffeln', 'Milch', '3 ', '7 Zwerge Figur', ' Brot  mit  Kruste ']), [
      { qty: '2', text: 'Hafermilch' }, { qty: '500 g', text: 'Mehl' }, { qty: '1 Kasten', text: 'Wasser' }, { qty: '2x', text: 'Butter' },
      { qty: '1,5 kg', text: 'Kartoffeln' }, { text: 'Milch' }, { text: '3' }, { qty: '7', text: 'Zwerge Figur' }, { text: 'Brot mit Kruste' },
    ]);
    assert.deepEqual(await parse('en', ['2 tins chopped tomatoes', '6 eggs', '2 bottles', 'Pack of 4']), [
      { qty: '2 tins', text: 'chopped tomatoes' }, { qty: '6', text: 'eggs' }, { qty: '2', text: 'bottles' }, { text: 'Pack of 4' },
    ]);
  });
});

describe('the shopping starter on a board', () => {
  it('shows the German example aisle by aisle, the basket last and the chips of before', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('shopping', 'de'), data: starterExample('shopping', 'de', { today: TODAY, now: NOW }), width: 300, height: 1400 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    try {
      const view = await board.frame('w').evaluate(() => ({
        count: document.getElementById('count').textContent,
        sections: [...document.querySelectorAll('#list section')].map((s) => `${s.querySelector('h3').textContent}: ${[...s.querySelectorAll('.item')].map((i) => i.getAttribute('aria-label')).join(', ')}`),
        again: [...document.querySelectorAll('.chip')].filter((c) => !c.hidden).map((c) => c.textContent),
        withoutDelete: [...document.querySelectorAll('#list li')].filter((li) => !li.querySelector('.del')).map((li) => li.textContent),
      }));
      // Every item of the opened list has its delete button, the first of each aisle too.
      assert.deepEqual(view.withoutDelete, []);
      assert.equal(view.count, '13 Sachen fehlen noch');
      assert.deepEqual(view.sections, [
        'Obst & Gemüse: 1 kg Äpfel, Bananen, Rucola',
        'Brot & Backwaren: Vollkornbrot',
        'Kühlregal: 2 Hafermilch, Feta',
        'Fleisch & Fisch: Hähnchenbrust',
        'Vorrat: Spaghetti, 2 Dosen Passierte Tomaten, Kaffee',
        'Getränke: 1 Kasten Wasser',
        'Drogerie & Haushalt: Klopapier',
        'Sonstiges: Geburtstagskerzen',
        'Im Korb (3): Gurke, 6 Eier, Zahnpasta',
      ]);
      assert.ok(view.again.length >= 3 && view.again[0] === '+ Joghurt', view.again.join(' '));
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('adds, ticks, clears the basket and adds back with the keyboard alone, each a board.update', async (t) => {
    const board = await openBoard({ w: { html: renderStarter('shopping', 'en'), data: null, width: 300, height: 500 } });
    if (!board) return t.skip('no Chromium');
    const k = (key) => board.page.keyboard.press(key);
    const stored = async () => (await board.stored()) ?? {};
    try {
      await k('Tab');
      assert.equal(await board.frame('w').evaluate(() => document.activeElement.id), 'input');
      for (const item of ['2 oat milk', 'Bananas', 'Shampoo']) {
        await board.page.keyboard.type(item);
        await k('Enter');
      }
      await until(async () => (await stored()).items?.length === 3, { message: 'three items stored' });
      assert.deepEqual((await stored()).items.map(({ id, ...rest }) => rest), [
        { qty: '2', text: 'oat milk', aisle: 'dairy', done: false }, { text: 'Bananas', aisle: 'produce', done: false }, { text: 'Shampoo', aisle: 'household', done: false },
      ]);
      // The same thing twice is one line.
      await board.page.keyboard.type('bananas');
      await k('Enter');
      // It is still a write, and its answer draws the list anew: a Space that goes down on an item
      // before that and up after it presses nothing, as the button it went down on is gone. So the
      // write is answered and drawn first.
      await until(async () => (await board.log()).stored === 4, { message: 'the fourth write' });
      await stored();
      // Tab to the first item (Bananas, in fruit and veg) and tick it with Space.
      await k('Tab');
      assert.equal(await board.frame('w').evaluate(() => document.activeElement.getAttribute('aria-label')), 'Bananas');
      await k('Space');
      await until(async () => (await stored()).items.find((i) => i.text === 'Bananas').done === true, { message: 'ticked' });
      assert.equal((await stored()).items.length, 3);
      // The basket's "Clear basket" is a button too.
      await board.frame('w').evaluate(() => document.querySelector('.link').focus());
      await k('Enter');
      await until(async () => (await stored()).items.length === 2, { message: 'basket cleared' });
      assert.deepEqual((await stored()).recent, ['Bananas']);
      await until(async () => (await board.frame('w').evaluate(() => document.querySelector('.chip')?.textContent)) === '+ Bananas', { message: 'the chip' });
      await board.frame('w').evaluate(() => document.querySelector('.chip').focus());
      await k('Enter');
      await until(async () => (await stored()).items.some((i) => i.text === 'Bananas' && !i.done), { message: 'added back' });
      // Seven changes stored (a write that met newer data is made again, so there may be more writes).
      assert.equal((await board.log()).stored, 7);
      assert.ok((await board.writes()).every((w) => w.hasBase), 'every change is a board.update');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('keeps both people\'s ticks and items when they change the list at the same moment', async (t) => {
    const html = renderStarter('shopping', 'de');
    const data = { items: [{ id: 'a', text: 'Milch', done: false }, { id: 'b', text: 'Brot', done: false }], recent: [] };
    const board = await openBoard({ ann: { html, data, user: ANN, width: 300, height: 500 }, bob: { html, data, user: BOB, width: 300, height: 500 } }, { locale: 'de-DE' });
    if (!board) return t.skip('no Chromium');
    const add = async (frame, text) => {
      const input = board.locator(frame).getByRole('textbox', { name: 'Neuer Eintrag' });
      await input.fill(text);
      await input.press('Enter');
    };
    const summary = async () => ((await board.stored()).items ?? []).map((i) => i.text + (i.done ? ' (im Korb)' : '')).sort();
    try {
      await board.shell(() => window.fakeShell.hold(true));
      await board.locator('ann').getByRole('checkbox', { name: 'Milch' }).click();
      await board.locator('bob').getByRole('checkbox', { name: 'Brot' }).click();
      await add('ann', 'Äpfel');
      await add('bob', 'Kaffee');
      // Each frame's two writes are with the board, its second made of its first, and each sees both
      // own changes at once.
      await until(async () => (await board.shell(() => window.fakeShell.queued())) === 4, { message: 'both writes of each on their way' });
      assert.equal(await board.locator('ann').getByRole('checkbox', { name: 'Milch' }).getAttribute('aria-checked'), 'true');
      assert.equal(await board.locator('ann').getByRole('checkbox', { name: 'Äpfel' }).getAttribute('aria-checked'), 'false');
      await board.shell(() => window.fakeShell.release());
      await until(async () => JSON.stringify(await summary()) === JSON.stringify(['Brot (im Korb)', 'Kaffee', 'Milch (im Korb)', 'Äpfel']), { message: 'all four changes stored' });
      for (const frame of ['ann', 'bob']) {
        await until(async () => (await board.frame(frame).evaluate(() => document.querySelectorAll('#list .item').length)) === 4, { message: `${frame} shows all four` });
      }
      assert.ok((await board.log()).refused > 0, 'writes met newer data and were made again on it');
      assert.ok((await board.writes()).every((w) => w.hasBase));
      await until(async () => (await board.frame('ann').evaluate(() => document.getElementById('by').textContent)) === 'Zuletzt geändert von Bob' || (await board.frame('bob').evaluate(() => document.getElementById('by').textContent)) === 'Zuletzt geändert von Ann', { message: 'a "last changed by" line' });
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('shows the count, as many to get as fit and how many more on its cover, ticks there, and follows the opened tile', async (t) => {
    const html = renderStarter('shopping', 'en');
    const data = starterExample('shopping', 'en', { today: TODAY, now: NOW });
    const board = await openBoard({ cover: { html, data, view: 'cover', width: 270, height: 254 }, open: { html, data, view: 'open', width: 758, height: 786 } });
    if (!board) return t.skip('no Chromium');
    const cover = board.locator('cover');
    const shown = () => cover.getByRole('checkbox').evaluateAll((boxes) => boxes.map((b) => b.getAttribute('aria-label')));
    try {
      const open = (await board.stored()).items.filter((i) => !i.done).length;
      assert.equal(await cover.locator('#count').textContent(), `${open} things to get`);
      const rows = (await shown()).length;
      assert.ok(rows > 3 && rows < open, `${rows} of ${open} rows on the cover`);
      assert.equal(await cover.getByText(`+ ${open - rows} more`).isVisible(), true);
      assert.ok(await cover.locator('#more').evaluate((more) => more.getBoundingClientRect().bottom <= window.innerHeight - 16), 'nothing is cut');
      // Nothing of the opened tile: no field, no other aisles, no chips of before, no delete.
      for (const hidden of [cover.getByRole('textbox'), cover.locator('#list'), cover.locator('#again'), cover.getByRole('button', { name: /^Delete/ })]) {
        assert.equal(await hidden.first().isVisible(), false);
      }
      // Opened, the whole list and its field, and no "more" line.
      assert.equal(await board.locator('open').getByRole('textbox', { name: 'New item' }).isVisible(), true);
      assert.equal(await board.locator('open').locator('#more').isVisible(), false);
      assert.equal(await board.locator('open').locator('#list .item').count(), (await board.stored()).items.length);
      // Ticked off on the cover: the next one comes up.
      const items = (await board.locator('open').locator('#list .item').evaluateAll((items) => items.map((i) => i.getAttribute('aria-label'))));
      const first = items[0];
      assert.deepEqual((await shown())[0], first);
      await cover.getByRole('checkbox', { name: first }).click();
      await until(async () => (await shown())[rows - 1] === items[rows], { message: 'the next one comes up' });
      assert.equal((await board.stored()).items.find((i) => `${i.qty ? `${i.qty} ` : ''}${i.text}` === first).done, true);
      // Added in the opened tile: the cover counts it.
      const input = board.locator('open').getByRole('textbox', { name: 'New item' });
      await input.fill('Paper straws');
      await input.press('Enter');
      await until(async () => (await cover.locator('#count').textContent()) === `${open} things to get`, { message: 'the cover follows' });
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });

  it('goes back when a save fails, and is read-only for a viewer', async (t) => {
    const html = renderStarter('shopping', 'en');
    const data = { items: [{ id: 'a', text: 'Milk', done: false }], recent: ['Bread'] };
    const board = await openBoard({ ann: { html, data, user: ANN, width: 300, height: 500 }, eve: { html, data, user: { id: 'u_eve', name: 'Eve' }, readOnly: true, width: 300, height: 500 } });
    if (!board) return t.skip('no Chromium');
    try {
      await board.shell(() => window.fakeShell.failNext('ann', 'disk full'));
      await board.locator('ann').getByRole('checkbox', { name: 'Milk' }).click();
      await until(async () => (await board.frame('ann').evaluate(() => document.getElementById('error').textContent)) === 'Could not save: disk full', { message: 'the error' });
      await until(async () => (await board.locator('ann').getByRole('checkbox', { name: 'Milk' }).getAttribute('aria-checked')) === 'false', { message: 'back to unticked' });
      assert.equal(await board.locator('eve').getByRole('textbox', { name: 'New item' }).isVisible(), false);
      assert.equal(await board.locator('eve').getByRole('checkbox', { name: 'Milk' }).isDisabled(), true);
      assert.equal(await board.locator('eve').getByRole('button', { name: 'Put Bread back on the list' }).isVisible(), false);
      assert.equal(await board.locator('eve').getByRole('button', { name: 'Delete Milk' }).isVisible(), false);
    } finally {
      await board.close();
    }
  });
});

describe('the shopping starter fresh and emptied', () => {
  it('fresh it invites on its cover and stays open; used and emptied it says "The list is empty" and is empty (both languages)', async (t) => {
    for (const [lang, locale, words] of [
      ['en', 'en-GB', { cover: 'Nothing on the list yet Open it and type what you need; it sorts itself by aisle.', opened: 'Nothing on the list yet Type what you need; it sorts itself by aisle.', emptied: 'The list is empty Type what you need; it sorts itself by aisle.', add: 'New item', del: 'Delete Milk' }],
      ['de', 'de-DE', { cover: 'Noch nichts auf der Liste Öffne sie und schreib auf, was fehlt; sie sortiert sich nach Regalen.', opened: 'Noch nichts auf der Liste Schreib auf, was fehlt; sie sortiert sich nach Regalen.', emptied: 'Die Liste ist leer Schreib auf, was fehlt; sie sortiert sich nach Regalen.', add: 'Neuer Eintrag', del: 'Milk löschen' }],
    ]) {
      const html = renderStarter('shopping', lang);
      const board = await openBoard({
        fresh: { html, widget: 'fresh', view: 'cover', width: 300, height: 300 },
        opened: { html, widget: 'fresh', width: 400, height: 400 },
        emptied: { html, widget: 'emptied', data: { items: [], recent: ['Milk'] }, view: 'cover', width: 300, height: 300 },
      }, { locale });
      if (!board) return t.skip('no Chromium');
      try {
        const shown = (name) => board.frame(name).evaluate(() => document.getElementById('empty').innerText.replace(/\s+/g, ' ').trim());
        const empty = async (name) => (await board.log()).empty.filter((e) => e.frame === name).at(-1)?.empty;
        await until(async () => (await empty('emptied')) === true, { message: 'the emptied tile says it is empty' });
        assert.equal(await empty('fresh'), false, 'a fresh tile is not empty: it invites');
        assert.equal(await shown('fresh'), words.cover);
        assert.equal(await shown('opened'), words.opened);
        assert.equal(await shown('emptied'), words.emptied);
        // Used and emptied: the person adds one and takes it out again.
        const input = board.locator('opened').getByRole('textbox', { name: words.add });
        await input.fill('Milk');
        await input.press('Enter');
        await until(async () => ((await board.stored('fresh'))?.items ?? []).length === 1, { message: 'stored' });
        await board.locator('opened').getByRole('button', { name: words.del }).click();
        await until(async () => (await empty('fresh')) === true && (await empty('opened')) === true, { message: 'emptied, it says so' });
        assert.equal(await shown('fresh'), words.emptied);
        assert.deepEqual(await board.problems(), []);
      } finally {
        await board.close();
      }
    }
  });
});
