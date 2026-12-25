// A workspace that sleeps is woken for what its person changes on their board: the change waits until it is awake, and
// goes on as always. Somebody else's wishes wait in workbench/woken.test.ts.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { boardFiles } from '../support/board.ts';
import { triggers } from '../support/connector-world.ts';
import { Machine } from '../support/machine.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, type World } from '../support/world.ts';

const SHA = 'a'.repeat(40);
const FIRST = { sha: SHA, message: 'Initial board', at: '2026-12-13T12:00:00.000Z', author: 'agent' };
const pinned = [{ widget: 'todo', x: 6, y: 0, w: 4, h: 3 }];
const theme = { version: 1, mode: 'dark', style: 'day', fontSize: 'medium', density: 'comfortable', background: { kind: 'gradient', preset: 'mist' }, tileOpacity: 1 };

let world: World;
let machine: Machine;

beforeEach(async () => {
  world = await Machine.world({ at: '2026-12-14T08:00:00.000Z' });
  await world.addUser('alice');
  machine = await Machine.connect(world, 'alice');
  const history = { head: SHA, commits: [{ ...FIRST, widgets: ['todo'] }], widgets: { todo: [{ ...FIRST, dataVersion: 1 }] }, removedWidgets: {} };
  for (const [path, body] of [['snapshot/draft', { commit: 'abc1234', files: boardFiles() }], ['history', history]] as const) {
    const { status, text } = await world.api('PUT', `/api/workspace/${path}`, { token: 'alice', body });
    expect(status, text).toBe(200);
  }
});
afterEach(closeWorlds);

for (const [what, method, path, body, asks] of [
  ['an arrangement', 'PUT', '/api/layout', { pinned }, { type: 'board-edit', layout: { pinned } }],
  ['an order of the page', 'PUT', '/api/layout', { page: { pinned } }, { type: 'board-edit', page: { pinned } }],
  ['a look', 'PUT', '/api/theme', theme, { type: 'board-edit', theme }],
  ['an earlier board', 'POST', '/api/history/restore', { sha: SHA }, { type: 'restore', sha: SHA }],
  ['an earlier tile', 'POST', '/api/widgets/todo/history/restore', { sha: SHA }, { type: 'restore', sha: SHA, widget: 'todo' }],
] as const) {
  test(`${what} waits until it is awake`, async () => {
    await machine.fallAsleep('alice');
    const answer = world.api(method, path, { as: 'alice', body });
    await machine.nextJob('start', 'alice');
    await machine.wake('alice');
    const { status, body: told } = await answer;
    expect([status, told]).toEqual([202, { trigger: expect.any(String) }]);
    expect(await waitFor(() => triggers(machine.stream('alice'), asks.type)[0])).toEqual({ id: told.trigger, ...asks });
    await machine.disconnect();
  });
}
