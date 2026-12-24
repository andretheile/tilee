// The server without accounts reads its board from a folder that its person and their tools write by hand: what
// is wrong in it is left out and said, and the rest is shown.

import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { tempDir } from '../support/folders.ts';
import { createLocalWorld } from '../support/local-world.ts';
import type { BoardResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds, type World } from '../support/world.ts';

/** The look of a board that says nothing of it. */
const DAY = { version: 1, mode: 'light', style: 'day', fontSize: 'medium', density: 'comfortable', background: { kind: 'gradient', preset: 'mist' }, tileOpacity: 1 };

let world: World;
let folder: string;
beforeEach(async () => {
  ({ world, workspace: folder } = await createLocalWorld());
});
afterEach(closeWorlds);

/** Writes files into the folder; what is no text is written as JSON. */
async function writes(files: Record<string, unknown>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await fs.writeFile(path.join(folder, name), typeof content === 'string' ? content : JSON.stringify(content));
  }
}
/** The board as the page shows it now, and what is said of one file. */
async function shown(): Promise<BoardResponse & { of: (file: string) => string[]; tiles: string[] }> {
  const { body } = await world.api<BoardResponse>('GET', '/api/board');
  return { ...body, of: (file) => body.problems.filter((problem) => problem.file === file).map(({ message }) => message), tiles: Object.keys(body.widgets).sort() };
}

test('an empty folder is an empty board', async () => {
  for (const name of await fs.readdir(folder)) await fs.rm(path.join(folder, name), { recursive: true });
  const { board, theme, problems } = await shown();
  expect(board).toEqual({ version: 1, title: 'My board', now: [], pinned: [] });
  expect(theme).toEqual(DAY);
  expect(problems).toEqual([
    { level: 'error', file: 'board.json', message: 'file not found', messageSaid: { code: 'problem.file_missing' } },
    { level: 'warning', file: 'theme.json', message: 'file not found; using the default theme', messageSaid: { code: 'problem.theme_missing' } },
  ]);
});

test('what is no JSON, or no object, counts as nothing, and the tiles are there', async () => {
  await writes({ 'board.json': '{ "title": ', 'theme.json': 'nope' });
  const first = await shown();
  expect([first.board.pinned, first.theme, first.tiles]).toEqual([[], DAY, ['notes', 'todo']]);
  for (const file of ['board.json', 'theme.json']) expect(first.of(file)).toEqual([expect.stringMatching(/^is not valid JSON/)]);
  await writes({ 'board.json': [] });
  expect((await shown()).of('board.json')).toEqual(['must be a JSON object']);
  await writes({ 'board.json': { version: 2, title: 'T' } });
  expect((await shown()).of('board.json')).toEqual(['version must be 1, found 2']);
});

test('a look that is wrong in one thing keeps the others', async () => {
  await writes({ 'theme.json': { version: 1, mode: 'dark', accent: 'blue', radius: 40, font: 'mono', density: 'compact' } });
  const { theme, of } = await shown();
  expect(theme).toEqual({ ...DAY, mode: 'dark', font: 'mono', density: 'compact' });
  expect(of('theme.json').sort()).toEqual([expect.stringMatching(/^accent must be a hex colour .* using the style's own/), expect.stringMatching(/^radius must be from 0 to 24; using the style's own/)]);
  await writes({ 'theme.json': { version: 1, accent: '#F80' } });
  expect((await shown()).theme.accent).toBe('#ff8800');
});

test('a tile that lacks something, or lies in a folder of no name, is not shown', async () => {
  await writes({
    'widgets/Weather/widget.json': { title: 'Weather' },
    'widgets/json/widget.json': '{ title: nope }',
    'widgets/json/index.html': '<p>',
    'widgets/nohtml/widget.json': { version: 1, title: 'No HTML' },
    'widgets/fast/widget.json': { version: 1, title: 'Fast', refresh: { command: 'x', every: '0m' } },
    'widgets/fast/index.html': '<p>',
  });
  const { tiles, of } = await shown();
  expect(tiles).toEqual(['notes', 'todo']);
  for (const [file, message] of [
    ['Weather', /is not a valid widget name/], ['json/widget.json', /^is not valid JSON/], ['nohtml/index.html', /^file not found$/], ['fast/widget.json', /^refresh\.every must be a number/],
  ] as const) expect(of(`widgets/${file}`), file).toEqual([expect.stringMatching(message)]);
});

test('a tile has another revision when its page changes', async () => {
  const revision = async () => (await shown()).widgets.todo!.revision;
  const before = await revision();
  await fs.appendFile(path.join(folder, 'widgets/todo/index.html'), '<!-- changed -->');
  expect(await revision()).not.toBe(before);
});

test('nothing outside the folder is shown', async () => {
  const outside = path.join(await tempDir('tilee-outside-'), 'secret.html');
  await fs.writeFile(outside, 'secret');
  await fs.rm(path.join(folder, 'widgets/notes/index.html'));
  await fs.symlink(outside, path.join(folder, 'widgets/notes/index.html'));
  const { tiles, of } = await shown();
  expect([tiles, of('widgets/notes/index.html')]).toEqual([['todo'], ['links to a file outside the workspace']]);
  const page = await world.widget('/w/local/notes/');
  expect([page.status, await page.text()]).toEqual([404, expect.not.stringContaining('secret')]);
});

test('an open page is told of what changes in the folder, by whatever program', async () => {
  const { revision } = (await shown()).widgets.todo!;
  const page = await world.events('/api/events');
  /** What the page hears first of this kind once the files are written. */
  const heardOf = async (event: 'board' | 'widget', files: Record<string, unknown>) => {
    const before = page.events.length;
    await writes(files);
    return (await waitFor(() => page.events.slice(before).find((heard) => heard.event === event))).data;
  };
  const tile = await heardOf('widget', { 'widgets/todo/index.html': '<p>edited</p>' });
  expect([(tile as { name: string }).name, (await shown()).widgets.todo!.revision]).toEqual(['todo', (tile as { revision: string }).revision]);
  expect((tile as { revision: string }).revision).not.toBe(revision);
  await heardOf('board', { 'theme.json': { version: 1, mode: 'dark' } });
  await heardOf('board', { 'widgets/notes/widget.json': { version: 1, title: 'Renamed' } });
  await heardOf('board', { 'widgets/fresh/widget.json': { version: 1, title: 'Fresh' }, 'widgets/fresh/index.html': '<p>fresh</p>' });
  await heardOf('board', { 'board.json': '{ broken' });
  const { theme, widgets, of } = await shown();
  expect([theme.mode, widgets.notes!.manifest.title, widgets.fresh!.manifest.title]).toEqual(['dark', 'Renamed', 'Fresh']);
  expect(of('board.json')).toEqual([expect.stringMatching(/^is not valid JSON/)]);
  page.close();
});
