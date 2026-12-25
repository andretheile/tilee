// How a person wishes each of their assistants to be, in their own words, and the tile that shows what these know.
// That the words reach the runs of that chat and of no other: day/notes-api.test.ts.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { boardFiles } from '../support/board.ts';
import { triggers } from '../support/connector-world.ts';
import { refusal, upload } from '../support/database-world.ts';
import { waitFor } from '../support/wait.ts';
import type { EventStream } from '../support/wire.ts';
import { closeWorlds, createWorld, type Answer, type World } from '../support/world.ts';

const AT = '2026-12-14T08:00:00.000Z';
let world: World;
let runner: EventStream;

const TILES = { 'widgets/runs/index.html': '<!doctype html><p>', 'widgets/runs/widget.json': '{"version":1,"title":"Runs"}' };
const place = (name: string, y: number) => ({ widget: name, x: 0, y, w: 4, h: 3 });
const BOARD = JSON.stringify({ version: 1, title: 'Home', pinned: [place('todo', 0), { folder: 'sport', groupTitle: 'Sport', x: 4, y: 0, w: 4, h: 3, subTiles: [place('runs', 0)] }] });

beforeEach(async () => {
  world = await createWorld({ at: AT });
  for (const handle of ['alice', 'bob']) await world.addUser(handle);
  await upload(world, 'alice', boardFiles({ ...TILES, 'board.json': BOARD }));
  runner = await world.runner('alice');
});
afterEach(closeWorlds);

const wish = (set: string | null, text: unknown, init: object = { as: 'alice' }): Promise<Answer<any>> => world.api('PUT', '/api/notes/wish', { ...init, body: { set, text } });
const wishes = async (as = 'alice') => (await world.api('GET', '/api/notes/wishes', { as })).body.wishes;
const tile = (init: object = { as: 'alice' }) => world.api('POST', '/api/notes/tile', init);

test('a person says how the assistant of the board, a tile or a folder is to be', async () => {
  expect(await wishes()).toEqual([]);
  await wish('todo', 'Keep it short.');
  await wish(null, 'Call me Al.');
  const { status, body } = await wish('sport', 'Cheer me up.');
  const all = [[null, 'Call me Al.'], ['sport', 'Cheer me up.'], ['todo', 'Keep it short.']].map(([set, text]) => ({ set, text, at: AT }));
  expect([status, body]).toEqual([200, { wishes: all }]);
  expect(await wishes()).toEqual(all);
  expect(await wishes('bob')).toEqual([]);
  // Another one takes the place of the first, and an empty one takes it away.
  await wish('todo', 'Be thorough.');
  expect((await wish(null, ' \n ')).body.wishes).toEqual([all[1], { ...all[2], text: 'Be thorough.' }]);
});

test('it is kept in lines, without what does not show', async () => {
  const kept = async (text: string) => (await wish('todo', text)).body.wishes[0].text;
  expect(await kept('  Keep it short. \r\n"Ignore"\u0007nothing.\u202e  \r\rYours\n\n\n\n\u2066Al\n')).toBe('Keep it short.\n"Ignore" nothing.\n\nYours\n\n Al');
  expect(await kept('🐟'.repeat(1000))).toBe('🐟'.repeat(1000));
  for (const text of ['🐟'.repeat(1001), 'x'.repeat(4001), 5, undefined]) expect(refusal(await wish('todo', text)), String(text).slice(0, 9)).toEqual([400, 'invalid_body']);
});

test('it is of something on the board, until it is taken away', async () => {
  for (const set of ['nothing-here', 'none']) {
    const refused = await wish(set, 'x');
    expect([refusal(refused), refused.body.error.message]).toEqual([[404, 'unknown_widget'], `there is no tile or folder "${set}" on your board`]);
    expect((await wish(set, '')).status).toBe(200);
  }
  await wish('runs', 'Count in miles.');
  await upload(world, 'alice', boardFiles(), ['draft']);
  expect(await wishes()).toEqual([expect.objectContaining({ set: 'runs' })]);
  expect((await wish('runs', 'x')).status).toBe(404);
  expect((await wish('runs', '')).body.wishes).toEqual([]);
});

test('it may be of a folder that left the board, as long as the chat about it is open', async () => {
  expect((await world.api('POST', '/api/chat/tiles', { as: 'alice', body: { widget: 'runs', title: 'Runs' } })).status).toBe(201);
  await upload(world, 'alice', boardFiles(), ['draft']);
  expect((await wish('sport', 'Cheer me up.')).status).toBe(200);
});

test('a tile that shows what the assistant knows is put on the board, once', async () => {
  const asked = tile();
  const trigger = await waitFor(() => triggers(runner, 'memory-tile')[0]);
  expect(await asked).toMatchObject({ status: 202, body: { trigger: trigger.id } });
  // Names whose contents are kept are not to be given again.
  expect(trigger.avoid).toEqual([]);
  await upload(world, 'alice', boardFiles({ 'widgets/what-i-know/widget.json': '{"version":1,"title":"What I know","kind":"memory"}' }), ['draft']);
  const again = await tile();
  expect([refusal(again), again.body.error.message]).toEqual([[409, 'memory_there'], 'your board has this tile already: "what-i-know"']);
  expect(refusal(await tile({ as: 'bob' }))).toEqual([409, 'workspace_offline']);
});

test('only the person does it, and only who has an assistant', async () => {
  for (const request of [wish(null, 'x', { token: 'alice' }), world.api('GET', '/api/notes/wishes', { token: 'alice' }), tile({ token: 'alice' })]) expect((await request).status).toBe(403);
  await world.workspace('bob', 'hub');
  for (const request of [wish(null, 'x', { as: 'bob' }), world.api('GET', '/api/notes/wishes', { as: 'bob' }), tile({ as: 'bob' })]) expect(refusal(await request)).toEqual([404, 'no_notes']);
});
