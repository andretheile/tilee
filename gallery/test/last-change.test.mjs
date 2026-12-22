// Something changed twice in a row, ticked and unticked: the second change stays on the screen, also
// when the board tells the tile only of the last version, which holds both. So it is after a while
// without the network: what was held is sent together.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, describe, it } from 'node:test';
import { renderStarter } from '../render.mjs';
import { closeBrowser, openBoard, until } from './harness.mjs';

after(closeBrowser);

const en = (starter) => renderStarter(starter, 'en');
const item = { id: 'a', text: 'Milk', done: false };

/** `press`: the button that turns something on and off again, `on` the attribute that says which it is. */
const TILES = [
  { name: 'todo', html: () => en('todo'), data: { items: [item] }, press: ['checkbox', 'Milk'], on: 'aria-checked' },
  { name: 'shopping', html: () => en('shopping'), data: { items: [item], recent: [] }, press: ['checkbox', 'Milk'], on: 'aria-checked' },
  { name: 'countdown', html: () => en('countdown'), data: { title: 'Lisbon', date: '2027-03-20', since: '2026-10-01', milestones: [{ ...item, date: '2026-12-08' }] }, press: ['checkbox', 'Milk'], on: 'aria-checked' },
  { name: 'habits', html: () => en('habits'), data: { habits: [{ id: 'a', name: 'Read', done: [] }] }, press: ['button', 'Read, today'], on: 'aria-pressed' },
  { name: 'chores', html: () => en('chores'), data: { people: [{ id: 'p', name: 'Lena' }], chores: [{ id: 'a', name: 'Bins', every: { n: 1, unit: 'weeks' }, start: '2026-11-23', order: ['p'], done: [] }] }, press: ['button', /^Bins done/], on: 'aria-pressed' },
  { name: 'examples/todo', html: () => fs.readFileSync(new URL('../../workspace-template/examples/todo/index.html', import.meta.url), 'utf8'), data: { items: [item] }, press: ['checkbox', 'Milk'], on: 'aria-checked' },
];

describe('a change taken back at once', () => {
  for (const { name, html, data, press: [role, label], on } of TILES) {
    it(`${name}: stays taken back when both changes come back together`, async (t) => {
      const board = await openBoard({ w: { html: html(), data, width: 440, height: 500 } });
      if (!board) return t.skip('no Chromium');
      const button = board.locator('w').getByRole(role, { name: label }).first();
      const queued = (n) => until(async () => (await board.shell(() => window.fakeShell.queued())) === n, { message: `${n} on their way` });
      try {
        assert.equal(await button.getAttribute(on), 'false');
        await board.shell(() => window.fakeShell.hold(true));
        await button.click();
        await queued(1);
        assert.equal(await button.getAttribute(on), 'true', 'shown at once');
        await button.click();
        await queued(2);
        assert.equal(await button.getAttribute(on), 'false', 'and taken back at once');
        await board.shell(() => window.fakeShell.release());
        await board.stored();
        assert.equal((await board.log()).stored, 2);
        assert.equal(await button.getAttribute(on), 'false', 'the first change does not come back over the second');
        assert.deepEqual(await board.problems(), []);
      } finally {
        await board.close();
      }
    });
  }
});
