// What an app does with a person's day: the tiles in Today, the note above them, and routines, which it can
// only propose.

import { afterEach, beforeEach, expect, test } from 'vitest';
import { boardFiles, publish } from '../support/board.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { accessFor, callTool, createMcpWorld, ofTheBoard } from '../support/mcp-world.ts';
import { APP_PROPOSED, type Routine } from '../support/types.ts';
import { closeWorlds, type World } from '../support/world.ts';

let world: World;
let ann: string;

beforeEach(async () => {
  world = await createMcpWorld();
  await world.addUser('ann', 'Ann Example', { password: PASSWORD });
  await world.addUser('bob', 'Bob Example');
  const more = (name: string) => ({ [`widgets/${name}/index.html`]: `<p>${name}</p>`, [`widgets/${name}/widget.json`]: JSON.stringify({ version: 1, title: name }) });
  await publish(world, 'ann', boardFiles({ ...more('extra'), ...more('more') }));
  await publish(world, 'bob');
  expect((await world.api('PUT', '/api/shares/notes', { as: 'bob', body: { lists: [], instance: 'view', page: false } })).status).toBe(200);
  ann = (await accessFor(world, 'ann', ['board:read', 'board:write'])).accessToken;
});
afterEach(closeWorlds);

const tool = (name: string, args?: Record<string, unknown>) => callTool(world, ann, name, args);
const code = async (name: string, args?: Record<string, unknown>) => (await tool(name, args)).structuredContent.error?.code;
const until = (hours = 1) => new Date(Date.now() + hours * 3_600_000).toISOString();

test('an app puts tiles into Today, up to four, and takes them out', async () => {
  const set = async (tile: string, reason: string, more = {}) => {
    const { structuredContent } = await tool('set_today_entry', { tile, reason, until: until(), ...more });
    return structuredContent.error?.code ?? structuredContent.entries.map((entry: { tile: string; reason: string }) => `${entry.tile}: ${entry.reason}`);
  };
  const first = await tool('set_today_entry', { tile: 'todo', reason: 'Shopping', until: until() });
  expect(first.structuredContent).toEqual({ entries: [{ tile: 'todo', reason: 'Shopping', until: expect.any(String), placed_by: 'assistant', at: expect.any(String) }] });
  expect(ofTheBoard(first)).toEqual(first.structuredContent);
  expect(await set('@bob/notes', "Bob's")).toEqual(['todo: Shopping', "@bob/notes: Bob's"]);
  // A tile that is there already is there once.
  expect(await set('todo', 'Groceries')).toEqual(["@bob/notes: Bob's", 'todo: Groceries']);
  await set('extra', 'x');
  expect(await set('more', 'first', { first: true })).toEqual(['more: first', "@bob/notes: Bob's", 'todo: Groceries', 'extra: x']);
  expect(await set('notes', 'a fifth')).toBe('today_full');
  expect(await set('extra', 'y')).toEqual(['more: first', "@bob/notes: Bob's", 'todo: Groceries', 'extra: y']);

  const left = await tool('remove_today_entry', { tile: '@bob/notes' });
  expect(left.structuredContent.entries.map((entry: { tile: string }) => entry.tile)).toEqual(['more', 'todo', 'extra']);
  expect(await code('remove_today_entry', { tile: '@bob/notes' })).toBe('not_in_now');
  expect(await set('ghost', 'x')).toBe('unknown_widget');
  expect(await set('todo', 'x', { until: 'tomorrow' })).toBe('invalid_arguments');
  const now = (await world.api('GET', '/api/now', { as: 'ann' })).body.entries;
  expect(now.map((entry: { widget: string }) => entry.widget)).toEqual(['more', 'todo', 'extra']);
});

test('an app writes the note above Today, and takes it away', async () => {
  expect((await tool('read_today')).structuredContent).toEqual({ entries: [], note: null, lines: [] });
  const note = { text: 'Rain at four', until: expect.any(String), by: 'assistant' };
  expect((await tool('set_today_note', { text: 'Rain at four', until: until() })).structuredContent).toEqual({ note });
  const today = await tool('read_today');
  expect(today.structuredContent).toEqual({ entries: [], note, lines: [] });
  expect(ofTheBoard(today)).toEqual(today.structuredContent);
  expect((await tool('remove_today_note')).structuredContent).toEqual({ removed: true });
  expect(await code('remove_today_note')).toBe('no_note');
});

test('a routine that an app proposes waits for the person', async () => {
  const asked = { title: 'Morning', prompt: 'Look at my calendar.', schedule: { kind: 'daily', times: ['07:00'], days: ['mon', 'tue'] }, tile: 'todo' };
  const { id, ...rest } = (await tool('propose_routine', { ...asked, quiet: false })).structuredContent;
  expect(rest).toEqual({ title: 'Morning', waits_for_the_person: true });
  const { routines } = (await world.api<{ routines: Routine[] }>('GET', '/api/routines', { as: 'ann' })).body;
  expect(routines).toEqual([expect.objectContaining({ id, approved: false, proposedRun: APP_PROPOSED, widget: 'todo', quiet: false })]);
  const listed = await tool('list_routines');
  expect(listed.structuredContent).toEqual({ timezone: expect.any(String), runs_today: 0, daily_limit: expect.any(Number), routines: [{ ...asked, id, enabled: true, approved: false, last_run: null, next_run: null }] });
  expect(ofTheBoard(listed)).toEqual(listed.structuredContent);
  expect(await code('propose_routine', { ...asked, schedule: { kind: 'every', minutes: 5 } })).toBe('invalid_arguments');
  expect(await code('propose_routine', { ...asked, approved: true })).toBe('invalid_arguments');
});
