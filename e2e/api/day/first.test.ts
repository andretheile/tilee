// A day in Today, from the first line to its undo: what a tile's page and its script say, what the person does with it
// there, and what their page gets and hears of it. The other files have each rule by itself.

import { afterEach, expect, test } from 'vitest';
import { boardFiles } from '../support/board.ts';
import { closeWorlds, createWorld } from '../support/world.ts';

afterEach(closeWorlds);

const HOUR = 3600_000;
const START = Date.parse('2026-12-22T12:00:00Z');
const at = (hours: number) => new Date(START + hours * HOUR).toISOString();

test('lines come, are finished, taken back and put off, and an entry stands beside them until its end', async () => {
  const world = await createWorld({ at: START });
  await world.addUser('alice');
  for (const view of ['draft', 'published']) {
    expect((await world.api('PUT', `/api/workspace/snapshot/${view}`, { token: 'alice', body: { commit: 'a1b2c3d', files: boardFiles() } })).status).toBe(200);
  }
  const page = await world.shell('alice');
  const board = async () => (await world.api('GET', '/api/board', { as: 'alice' })).body;
  const press = async (what: string, body: object) => (await world.api('POST', `/api/now-lines/${what}`, { as: 'alice', body })).body;
  const items = async () => (await world.api('GET', '/api/data/todo', { as: 'alice' })).body.data.items;

  await world.api('PUT', '/api/data/todo', { as: 'alice', body: { items: [{ id: 'rent', text: 'Pay the rent', done: false }] } });
  const rent = { text: 'Pay the rent', until: at(40), due: '2026-12-22', done: { list: 'items', id: 'rent', set: { done: true } } };
  expect((await world.api('PUT', '/api/now-lines', { as: 'alice', body: { widget: 'todo', lines: [rent] } })).body).toEqual({ lines: [rent] });
  await page.waitFor(({ event }) => event === 'now');
  const rain = { text: 'Rain from 15:00', until: at(10) };
  expect((await world.api('PUT', '/api/tile-lines/todo', { token: 'alice', body: { lines: [rain] } })).body).toEqual({ lines: [rain] });
  const entry = { widget: 'todo', reason: 'Two things', until: at(2) };
  const by = async (init: object) => (await world.api('PUT', '/api/now', { ...init, body: { entries: [entry] } })).body.entries[0].by;
  // Who put it there first stays its author.
  expect([await by({ token: 'alice' }), await by({ as: 'alice' })]).toEqual(['script', 'script']);
  const tomorrow = '2026-12-23T00:00:00.000Z';
  expect(await board()).toMatchObject({
    board: { now: [{ ...entry, by: 'script' }] },
    nowNote: null,
    nowLines: [{ widget: 'todo', ...rent, tick: 'open', tomorrow }, { widget: 'todo', ...rain, script: true }],
  });

  const { undo } = await press('done', { widget: 'todo', text: rent.text });
  expect(await items()).toEqual([{ id: 'rent', text: 'Pay the rent', done: true }]);
  expect((await board()).nowLines[0].tick).toBe('made');
  expect(await press('undo', { undo })).toEqual({});
  expect(await items()).toEqual([{ id: 'rent', text: 'Pay the rent', done: false }]);
  expect(await press('later', { widget: 'todo', text: rent.text })).toEqual({ until: tomorrow });
  expect(await press('dismiss', { widget: 'todo', text: rain.text })).toEqual({});
  expect((await board()).nowLines).toMatchObject([{ later: tomorrow }, { dismissed: true }]);
  expect((await world.api('GET', '/api/now', { token: 'alice' })).body.lines).toEqual([
    { widget: 'todo', text: rent.text, until: rent.until, due: rent.due, dismissed: true },
    { widget: 'todo', ...rain, script: true, dismissed: true },
  ]);

  await world.setClock(START + 12 * HOUR);
  const { board: later, nowLines } = await board();
  expect(later.now).toEqual([]);
  expect(nowLines).toHaveLength(1);
  expect(nowLines[0]).not.toHaveProperty('later');
});
