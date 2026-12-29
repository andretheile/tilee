// What an app does with tiles: it lists them, reads what they hold and writes it, whole or in part. The
// person has tiles of their own and one that somebody shares with them.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { boardFiles, publish } from '../support/board.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { accessFor, callTool, createMcpWorld, ofTheBoard, type Result } from '../support/mcp-world.ts';
import { closeWorlds, type World } from '../support/world.ts';

/** The page of a tile that says the form of its data at the top of its script. */
const TODO = '<!doctype html><script src="/sdk.js"></script><script>\n/*\n * Data: { "items": [{ "title": string, "done": boolean }] }\n */\nboard.onData(() => {});\n</script>';

let world: World;
let ann: string;

beforeEach(async () => {
  world = await createMcpWorld();
  await world.addUser('ann', 'Ann Example', { password: PASSWORD });
  await world.addUser('bob', 'Bob Example', { password: PASSWORD });
  await publish(
    world,
    'ann',
    boardFiles({
      'widgets/todo/index.html': TODO,
      'widgets/todo/widget.json': JSON.stringify({ version: 1, title: 'Todo', description: 'What to do', de: { title: 'Aufgaben' } }),
      'widgets/extra/index.html': '<p>extra</p>',
      'widgets/extra/widget.json': JSON.stringify({ version: 1, title: 'Extra' }),
    }),
  );
  await publish(world, 'bob', {
    'board.json': JSON.stringify({ version: 1, title: 'Bob', pinned: [{ widget: 'shop', x: 0, y: 0, w: 4, h: 3 }] }),
    'widgets/shop/index.html': '<p>shop</p>',
    'widgets/shop/widget.json': JSON.stringify({ version: 1, title: 'Shop', description: "Bob's list" }),
  });
  ann = (await accessFor(world, 'ann', ['board:read', 'board:write'])).accessToken;
});
afterEach(closeWorlds);

async function share(owner: string, tile: string, instance: 'view' | 'edit'): Promise<void> {
  expect((await world.api('PUT', `/api/shares/${tile}`, { as: owner, body: { lists: [], instance, page: false } })).status).toBe(200);
}

const tool = (name: string, args?: Parameters<typeof callTool>[3], token = ann) => callTool(world, token, name, args);
const read = async (args: Record<string, unknown>) => (await tool('read_tile_data', args)).structuredContent;
const held = async (as: string, tile: string) => (await world.api('GET', `/api/data/${tile}`, { as })).body.data;

/** What a tool did not do, and how it says so. */
async function refused(answer: Promise<Result>): Promise<string> {
  const { isError, structuredContent, content } = await answer;
  const { code, message } = structuredContent.error;
  expect([isError, content]).toEqual([true, [{ type: 'text', text: `${message} [${code}]` }]]);
  return code;
}

test("the list has the person's tiles, with whom they are shared, and those that others share with them", async () => {
  await share('ann', 'notes', 'view');
  await share('bob', 'shop', 'edit');
  await tool('write_tile_data', { tile: 'todo', data: { items: [] }, base: null });
  const listed = await tool('list_tiles');
  expect(ofTheBoard(listed)).toEqual(listed.structuredContent);
  const about = { description: '', kind: 'tile', on_board: false, has_data: false, shared: null };
  expect(listed.structuredContent).toEqual({
    // Those on the board come first, in its order.
    tiles: [
      { ...about, tile: 'todo', title: 'Todo', description: 'What to do', on_board: true, has_data: true },
      { ...about, tile: 'extra', title: 'Extra' },
      { ...about, tile: 'notes', title: 'Notes', shared: { lists: [], everyone_on_server: true, public_link: false, page: false, others_can_edit: false, written_by_push: false } },
    ],
    shared_with_me: [{ tile: '@bob/shop', title: 'Shop', description: "Bob's list", owner: { handle: 'bob', name: 'Bob Example' }, access: 'edit' }],
    left_out: 0,
  });
  expect((await world.api('PUT', '/api/me', { as: 'ann', body: { language: 'de' } })).status).toBe(200);
  expect((await tool('list_tiles')).structuredContent.tiles[0].title).toBe('Aufgaben');
});

test('a tile is read with the form of its data, or a part of what it holds', async () => {
  const items = Array.from({ length: 30 }, (_, at) => ({ title: `item ${at}`, done: at % 2 === 0 }));
  const { updated_at } = (await tool('write_tile_data', { tile: 'todo', data: { items }, base: null })).structuredContent;
  const whole = await tool('read_tile_data', { tile: 'todo' });
  expect(whole.structuredContent).toEqual({
    tile: 'todo',
    about: { title: 'Todo', description: 'What to do', data_notes: 'Data: { "items": [{ "title": string, "done": boolean }] }' },
    updated_at,
    changed_by: null,
    data: { items },
  });
  expect(ofTheBoard(whole)).toEqual(whole.structuredContent);
  expect((await tool('read_tile_data', { tile: '@ann/todo' })).structuredContent).toEqual(whole.structuredContent);

  expect(await read({ tile: 'todo', pointer: '/items', offset: 10, limit: 5 })).toMatchObject({ part: { pointer: '/items', offset: 10, returned: 5, total: 30 }, data: items.slice(10, 15) });
  expect((await read({ tile: 'todo', pointer: '/items/3/title' })).data).toBe('item 3');
  expect(await read({ tile: 'notes' })).toMatchObject({ updated_at: null, data: null, about: { title: 'Notes', data_notes: null } });
  expect(await refused(tool('read_tile_data', { tile: 'todo', pointer: '/nope' }))).toBe('invalid_pointer');
  expect(await refused(tool('read_tile_data', { tile: 'ghost' }))).toBe('unknown_widget');
  expect(await refused(tool('read_tile_data', { tile: 'Not A Tile' }))).toBe('invalid_arguments');
});

test('of much data an app gets the outline, and then the parts that it asks for', async () => {
  const items = Array.from({ length: 4500 }, (_, id) => ({ id, text: 't'.repeat(200) }));
  expect((await world.api('PUT', '/api/data/todo', { as: 'ann', body: { items, owner: 'ann' } })).status).toBe(200);
  const whole = await read({ tile: 'todo' });
  expect(whole.data).toBeUndefined();
  expect(whole.too_large).toMatchObject({ outline: { type: 'object', keys: 2, fields: { items: { type: 'array', length: 4500 }, owner: { type: 'string' } } }, how: expect.stringContaining('pointer') });
  expect(whole.too_large.chars).toBeGreaterThan(900_000);
  const last = await read({ tile: 'todo', pointer: '/items', offset: 4490, limit: 50 });
  expect([last.part, last.data]).toEqual([{ pointer: '/items', offset: 4490, returned: 10, total: 4500 }, items.slice(4490)]);
  expect((await read({ tile: 'todo', pointer: '/items', limit: 200 })).too_large.outline).toMatchObject({ type: 'array', length: 200 });
});

test('a write says what it was made from, and one that comes too late gets what is there', async () => {
  const first = await tool('write_tile_data', { tile: 'todo', data: { items: ['a'] }, base: null });
  expect(first.structuredContent).toEqual({ tile: 'todo', updated_at: expect.any(String) });
  // Nothing of the board is in it, so it is not marked.
  expect([ofTheBoard(first), JSON.parse(first.content[0]!.text)]).toEqual([undefined, first.structuredContent]);

  const base = first.structuredContent.updated_at;
  expect((await world.api('PUT', `/api/data/todo?base=${encodeURIComponent(base)}`, { as: 'ann', body: { items: ['a', 'b'] } })).status).toBe(200);
  const late = await tool('write_tile_data', { tile: 'todo', data: { items: ['a', 'c'] }, base });
  expect(late).toMatchObject({ isError: true, structuredContent: { error: 'changed', current: { updated_at: expect.any(String), data: { items: ['a', 'b'] } } } });
  expect(ofTheBoard(late)).toEqual(late.structuredContent);
  expect(await held('ann', 'todo')).toEqual({ items: ['a', 'b'] });
  const again = await tool('write_tile_data', { tile: 'todo', data: { items: ['a', 'b', 'c'] }, base: late.structuredContent.current.updated_at });
  expect(again.isError).toBeUndefined();
  expect(await held('ann', 'todo')).toEqual({ items: ['a', 'b', 'c'] });
  expect(await refused(tool('write_tile_data', { tile: 'todo', data: 1, base: 'yesterday' }))).toBe('invalid_base');
  expect(await refused(tool('write_tile_data', { tile: 'todo', data: 1 }))).toBe('invalid_arguments');
});

test('parts of much data are changed without sending the rest', async () => {
  const bakes = Array.from({ length: 1000 }, (_, id) => ({ id, bread: `bread ${id}`, notes: 'n'.repeat(100), at: 1.5 }));
  const { updated_at } = (await tool('write_tile_data', { tile: 'todo', data: { 'a/b': 0, bakes, left: { flour: 2 } }, base: null })).structuredContent;
  expect((await read({ tile: 'todo' })).too_large).toBeDefined();
  const changed = await tool('change_tile_data', {
    tile: 'todo',
    base: updated_at,
    changes: [
      { op: 'test', path: '/bakes/7/id', value: 7 },
      { op: 'replace', path: '/bakes/7/bread', value: 'rye' },
      { op: 'remove', path: '/bakes/0' },
      { op: 'add', path: '/bakes/-', value: { id: 1000, bread: 'spelt' } },
      { op: 'add', path: '/left/salt', value: null },
      { op: 'remove', path: '/a~1b' },
    ],
  });
  expect(changed.structuredContent).toEqual({ tile: 'todo', updated_at: expect.any(String) });
  expect([changed.isError, ofTheBoard(changed), changed.structuredContent.updated_at === updated_at]).toEqual([undefined, undefined, false]);
  const wanted = { bakes: [...bakes.slice(1, 7), { ...bakes[7], bread: 'rye' }, ...bakes.slice(8), { id: 1000, bread: 'spelt' }], left: { flour: 2, salt: null } };
  // All the rest is as it was, in its order too.
  expect(JSON.stringify(await held('ann', 'todo'))).toBe(JSON.stringify(wanted));

  const base = changed.structuredContent.updated_at;
  const next = await tool('change_tile_data', { tile: 'todo', base, changes: [{ op: 'replace', path: '/left/flour', value: 1 }] });
  expect(next.isError).toBeUndefined();
  // A tile that holds nothing gets its first data the same way.
  expect((await tool('change_tile_data', { tile: 'extra', base: null, changes: [{ op: 'add', path: '', value: { list: [] } }, { op: 'add', path: '/list/-', value: 1 }] })).isError).toBeUndefined();
  expect(await held('ann', 'extra')).toEqual({ list: [1] });
});

test('all changes are made or none, and none to what somebody changed meanwhile', async () => {
  const { updated_at: base } = (await tool('write_tile_data', { tile: 'todo', data: { items: ['a', 'b'] }, base: null })).structuredContent;
  const add = { op: 'add', path: '/items/-', value: 'c' };
  const change = (changes: unknown[], from: string | null = base) => tool('change_tile_data', { tile: 'todo', changes, base: from });
  const wrong = [{ op: 'replace', path: '/items/9', value: 'x' }, { op: 'remove', path: '/nope' }, { op: 'test', path: '/items/0', value: 'b' }, { op: 'remove', path: '' }];
  for (const last of wrong) expect(await refused(change([add, last])), JSON.stringify(last)).toBe('invalid_change');
  expect((await change([add, wrong[0]])).structuredContent.error.message).toBe('changes.1: /items/9 leads nowhere: /items is {"type":"array","chars":13,"length":3}');
  for (const none of [[], [{ op: 'add', path: '/x' }], [{ op: 'copy', path: '/x', value: 1 }], Array(101).fill(add)]) expect(await refused(change(none))).toBe('invalid_arguments');
  expect(await held('ann', 'todo')).toEqual({ items: ['a', 'b'] });

  // Of many that come at once from the same data, one is made.
  const answers = await Promise.all(Array.from({ length: 8 }, (_, at) => change([{ op: 'add', path: '/items/0', value: at }])));
  const late = answers.filter((answer) => answer.isError);
  expect([late.length, (await held('ann', 'todo')).items.length]).toEqual([7, 3]);
  const now = await read({ tile: 'todo' });
  for (const answer of late) {
    expect(answer.structuredContent).toEqual({ error: 'changed', current: { updated_at: now.updated_at, data: now.data } });
    expect(ofTheBoard(answer)).toEqual(answer.structuredContent);
  }
  expect((await change([add], null)).structuredContent.error).toBe('changed');
  expect((await change([add], late[0]!.structuredContent.current.updated_at)).isError).toBeUndefined();
  expect((await held('ann', 'todo')).items.slice(1)).toEqual(['a', 'b', 'c']);
});

test('data may be nested as deep as nobody means it', async () => {
  const nested = (levels: number) => ({ sent: `{"tile":"todo","base":null,"data":${'['.repeat(levels)}1${']'.repeat(levels)}}` });
  expect(await refused(tool('write_tile_data', nested(200_000)))).toBe('invalid_arguments');
  expect(await held('ann', 'todo')).toBeNull();
  expect((await tool('write_tile_data', nested(60))).isError).toBeUndefined();
  expect(JSON.stringify(await held('ann', 'todo'))).toBe(`${'['.repeat(60)}1${']'.repeat(60)}`);
});

test("another person's tile is read, and written where it is shared to be edited", async () => {
  await share('bob', 'shop', 'edit');
  await share('ann', 'notes', 'view');
  const bob = (await accessFor(world, 'bob', ['board:read', 'board:write'], { name: "Bob's app" })).accessToken;
  expect((await tool('write_tile_data', { tile: '@bob/shop', data: { list: ['milk'] }, base: null })).structuredContent).toEqual({ tile: '@bob/shop', updated_at: expect.any(String) });
  const { updated_at } = await read({ tile: '@bob/shop' });
  expect((await tool('change_tile_data', { tile: '@bob/shop', changes: [{ op: 'add', path: '/list/-', value: 'rye' }], base: updated_at })).isError).toBeUndefined();
  expect(await held('bob', 'shop')).toEqual({ list: ['milk', 'rye'] });
  // It is the person who changed it, as with a run of their assistant.
  expect(await read({ tile: '@bob/shop' })).toMatchObject({
    tile: '@bob/shop',
    about: { title: 'Shop', description: "Bob's list", data_notes: null },
    changed_by: { handle: 'ann', name: 'Ann Example' },
    data: { list: ['milk', 'rye'] },
  });
  expect(await refused(tool('write_tile_data', { tile: '@ann/notes', data: { text: 'x' }, base: null }, bob))).toBe('read_only');
  expect(await refused(tool('change_tile_data', { tile: '@ann/notes', changes: [{ op: 'add', path: '', value: 'x' }], base: null }, bob))).toBe('read_only');
  expect(await held('ann', 'notes')).toBeNull();
  expect(await refused(tool('read_tile_data', { tile: '@bob/secret' }))).toBe('not_found');
  await share('bob', 'shop', 'view');
  expect(await refused(tool('write_tile_data', { tile: '@bob/shop', data: {}, base: null }))).toBe('read_only');
});
