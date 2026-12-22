// One rule for a day by which to act, across the tiles that keep papers, contracts and purchases: side
// by side in a folder, a nearer day is never marked less than a later one. Each tile is given the same
// days ahead; the mark is what its row shows (its chip's and its icon's colour), read from the page.

import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { renderStarter } from '../render.mjs';
import { closeBrowser, openBoard, TODAY } from './harness.mjs';

after(closeBrowser);

const DAYS = [0, 3, 4, 7, 8, 9, 20, 30, 31, 60];
const inDays = (n) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const name = (n) => `in ${n} days`;

/** The same days in each tile's own data. */
const TILES = {
  contracts: { contracts: DAYS.map((n) => ({ id: `c${n}`, name: name(n), price: 5, per: 'month', end: inDays(n), notice: { n: 0, unit: 'days' }, renews: null })) },
  // The last day to send something back, and the last day of a warranty.
  returns: { items: DAYS.map((n) => ({ id: `r${n}`, name: name(n), bought: inDays(n - 90), returnDays: 90, warrantyMonths: 36 })) },
  warranties: { items: DAYS.map((n) => ({ id: `w${n}`, name: name(n), bought: `2024${inDays(n).slice(4)}`, warrantyMonths: Number(inDays(n).slice(0, 4)) * 12 - 2024 * 12 })) },
  // A paper that needs no time to renew: only its last day counts.
  papers: { items: DAYS.map((n) => ({ id: `p${n}`, name: name(n), kind: 'other', expires: inDays(n), renewAhead: { n: 0, unit: 'weeks' } })) },
};

const RANK = { '': 0, soon: 1, urgent: 2 };

describe('the marks of deadlines', () => {
  it('are the same in Contracts, Warranties and Papers for the same day, and never less for a nearer one', async (t) => {
    const frames = Object.fromEntries(Object.entries(TILES).map(([id, data]) => [id, { html: renderStarter(id === 'returns' ? 'warranties' : id, 'en'), widget: id, data, width: 420, height: 900 }]));
    const board = await openBoard(frames);
    if (!board) return t.skip('no Chromium');
    try {
      const seen = {};
      for (const id of Object.keys(TILES)) {
        seen[id] = await board.frame(id).evaluate((lists) => {
          const out = {};
          for (const li of document.querySelectorAll(lists)) {
            const days = /in (\d+) days/.exec(li.querySelector('.name')?.textContent ?? '')?.[1];
            if (days !== undefined) out[days] = li.classList.contains('urgent') ? 'urgent' : li.classList.contains('soon') ? 'soon' : '';
          }
          return out;
        }, '#list li, #returns li, #warranties li');
      }
      for (const [id, marks] of Object.entries(seen)) {
        assert.deepEqual(Object.keys(marks).map(Number), DAYS, `${id} shows every one of them`);
        const ranks = DAYS.map((n) => RANK[marks[n]]);
        assert.deepEqual(ranks, [...ranks].sort((a, b) => b - a), `${id}: a nearer day is never marked less`);
        assert.deepEqual(marks, seen.contracts, `${id} marks as Contracts does`);
      }
      assert.equal(seen.contracts[7], 'urgent');
      assert.equal(seen.contracts[8], 'soon');
      assert.equal(seen.contracts[31], '');
      assert.deepEqual(await board.problems(), []);
    } finally {
      await board.close();
    }
  });
});
