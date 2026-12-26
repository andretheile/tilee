// The server without accounts looks at the folder of its board while a page is open, so that whoever edits a tile
// sees it change.

import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { createLocalWorld } from '../support/local-world.ts';
import type { BoardResponse } from '../support/types.ts';
import { waitFor } from '../support/wait.ts';
import { closeWorlds } from '../support/world.ts';

afterEach(closeWorlds);

test('an open page is told of what changes in the folder, by whatever program', async () => {
  const { world, workspace: folder } = await createLocalWorld();
  const board = async () => (await world.api<BoardResponse>('GET', '/api/board')).body;
  const { revision } = (await board()).widgets.todo!;
  const page = await world.events('/api/events');
  /** What the page hears first of this kind once the files are written. */
  const heardOf = async (event: 'board' | 'widget', files: Record<string, unknown>) => {
    const before = page.events.length;
    for (const [name, content] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(folder, name)), { recursive: true });
      // Put there whole: one that is written in its place is empty for a moment, which the page may hear of first.
      await fs.writeFile(`${folder}.new`, typeof content === 'string' ? content : JSON.stringify(content));
      await fs.rename(`${folder}.new`, path.join(folder, name));
    }
    return (await waitFor(() => page.events.slice(before).find((heard) => heard.event === event))).data;
  };
  const tile = await heardOf('widget', { 'widgets/todo/index.html': '<p>edited</p>' });
  expect([(tile as { name: string }).name, (await board()).widgets.todo!.revision]).toEqual(['todo', (tile as { revision: string }).revision]);
  expect((tile as { revision: string }).revision).not.toBe(revision);
  await heardOf('board', { 'theme.json': { version: 1, mode: 'dark' } });
  await heardOf('board', { 'widgets/notes/widget.json': { version: 1, title: 'Renamed' } });
  await heardOf('board', { 'widgets/fresh/widget.json': { version: 1, title: 'Fresh' }, 'widgets/fresh/index.html': '<p>fresh</p>' });
  await heardOf('board', { 'board.json': '{ broken' });
  const { theme, widgets, problems } = await board();
  expect([theme.mode, widgets.notes!.manifest.title, widgets.fresh!.manifest.title]).toEqual(['dark', 'Renamed', 'Fresh']);
  expect(problems).toContainEqual(expect.objectContaining({ file: 'board.json', message: expect.stringMatching(/^is not valid JSON/) }));
  page.close();
});
