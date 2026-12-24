// Boards that no board is: with thousands of tiles, with one tile twice, with thousands of fields that nobody
// knows. Whoever has one is told in a few words, and nobody else has to wait for it.

import { beforeEach, afterEach, expect, it } from 'vitest';
import { boardFiles, boardOf, publish } from '../support/board.ts';
import { Sharing } from '../support/shares.ts';
import type { PinnedTile } from '../support/types.ts';
import { closeWorlds, createWorld, type World } from '../support/world.ts';

let world: World;
beforeEach(async () => {
  world = await createWorld();
  await world.addUsers('alice');
});
afterEach(closeWorlds);

/** Rows of twelve small tiles, all of the same one. */
const rows = (count: number, more: Record<string, unknown> = {}): PinnedTile[] =>
  Array.from({ length: count * 12 }, (_, i) => ({ widget: 'notes', x: i % 12, y: Math.floor(i / 12), w: 1, h: 1, ...more }));
const TWICE = [{ widget: 'notes', x: 0, y: 0, w: 4, h: 2 }, { widget: 'todo', x: 4, y: 0, w: 4, h: 2 }, { widget: 'notes', x: 8, y: 0, w: 4, h: 2 }];

it('18,000 tiles are one problem of the board, not one each; on the page its tiles stand each at its own size', async () => {
  const board = JSON.stringify({ version: 1, title: 'B', pinned: rows(1500, { zz: 1 }) });
  expect(board.length).toBeGreaterThan(900_000);
  const seen = await boardOf(world, 'alice', boardFiles({ 'board.json': board }));
  expect(seen.board.pinned).toEqual([]);
  expect(seen.problems.filter(({ file }) => file === 'board.json')).toEqual([{ level: 'error', file: 'board.json', message: expect.stringMatching(/^pinned has 18000 tiles/) }]);
  expect((await world.api('GET', '/api/check', { token: 'alice' })).body.ok).toBe(false);
  await boardOf(world, 'alice', boardFiles({ 'board.json': board }), 'published');
  await new Sharing(world).share('alice', { page: true }, 'notes');
  await world.api('PUT', '/api/me/page', { as: 'alice', body: { enabled: true } });
  expect((await world.api('GET', '/api/pages/alice')).body.layout).toEqual([{ widget: 'notes', x: 0, y: 0, w: 4, h: 3 }]);
});

it('the same for the order of the page', async () => {
  const own = { version: 1, title: 'B', pinned: TWICE.slice(0, 2) };
  const seen = await boardOf(world, 'alice', boardFiles({ 'board.json': JSON.stringify({ ...own, page: { pinned: rows(400) } }) }));
  expect([seen.board.pinned.length, seen.board.page]).toEqual([2, undefined]);
  expect(seen.problems.map(({ message }) => message)).toEqual([expect.stringMatching(/^page\.pinned has 4800 tiles .* the page follows the board's order/)]);
});

it('a tile stands once on the board, and once on the page', async () => {
  const seen = await boardOf(world, 'alice', boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'B', pinned: TWICE, page: { pinned: TWICE } }) }));
  expect([seen.board.pinned, seen.board.page]).toEqual([[], undefined]);
  expect(seen.problems.map(({ message }) => message)).toEqual([
    expect.stringContaining('pinned[2] is "notes" again (also pinned[0])'),
    expect.stringContaining('page.pinned[2] is "notes" again (also page.pinned[0])'),
  ]);
  const once = { pinned: TWICE.slice(0, 2) };
  const fine = await boardOf(world, 'alice', boardFiles({ 'board.json': JSON.stringify({ version: 1, title: 'B', ...once, page: once }) }));
  expect([fine.board.pinned, fine.board.page?.pinned, fine.problems]).toEqual([once.pinned, once.pinned, []]);
});

it('an order from the page that is not one is refused', async () => {
  await publish(world, 'alice');
  for (const body of [{ pinned: TWICE }, { page: { pinned: TWICE } }, { pinned: rows(17) }]) {
    const { status, body: said } = await world.api('PUT', '/api/layout', { as: 'alice', body });
    expect([status, said.error.code], JSON.stringify(body).slice(0, 60)).toEqual([400, 'invalid_layout']);
  }
});

it('5,000 fields that nobody knows are a few problems, the last of which counts the others', async () => {
  const many = Object.fromEntries(Array.from({ length: 5000 }, (_, i) => [`field${i}`, i]));
  const { problems } = await boardOf(world, 'alice', boardFiles({
    'widgets/notes/widget.json': JSON.stringify({ version: 1, title: 'Notes', ...many }),
    'theme.json': JSON.stringify({ version: 1, ...many }),
    'board.json': JSON.stringify({ version: 1, title: 'B', pinned: [{ widget: 'notes', x: 0, y: 0, w: 4, h: 3, ...many }], ...many }),
  }));
  expect(problems.length).toBeLessThan(100);
  expect(problems).toContainEqual({ level: 'warning', file: 'widgets/notes/widget.json', message: expect.stringMatching(/and 4990 more/), messageSaid: { code: 'problem.more_fields', values: { n: 4990 } } });
});
