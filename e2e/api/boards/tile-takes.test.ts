// What the assistant can put into a tile from a file or a picture: `takes` in widget.json, one line that the
// server keeps as it is, or leaves out with a warning.

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { boardOf } from '../support/board.ts';
import { createWorld, type World } from '../support/world.ts';

const MOST = 160;

let world: World;
beforeAll(async () => {
  world = await createWorld();
  await world.addUsers('alice');
});
afterAll(() => world.close());

/** The tile as its owner gets it, and what the server says against its widget.json. */
async function read(words: Record<string, unknown>) {
  const { widgets, problems } = await boardOf(world, 'alice', { 'board.json': '{"version":1}', 'widgets/meters/index.html': '<p>', 'widgets/meters/widget.json': JSON.stringify({ version: 1, title: 'Meter readings', ...words }) });
  return { manifest: widgets.meters!.manifest, problems: problems.filter(({ file }) => file === 'widgets/meters/widget.json') };
}

describe('what a tile takes', () => {
  it('is kept as one line of at most 160 characters', async () => {
    for (const takes of ['A photo of a meter, or the reading as a number', '🗓'.repeat(MOST)]) expect(await read({ takes })).toEqual({ manifest: expect.objectContaining({ takes }), problems: [] });
    expect((await read({})).manifest).not.toHaveProperty('takes');
  });

  it.each([['two\nlines'], ['x'.repeat(MOST + 1)], [' '], [7], [['a photo']], [null], ['a \u202e turned line']])('is left out with a warning when it is %j: the tile stays', async (takes) => {
    const { manifest, problems } = await read({ takes });
    expect(manifest).toMatchObject({ title: 'Meter readings' });
    expect(manifest).not.toHaveProperty('takes');
    expect(problems).toMatchObject([{ level: 'warning', messageSaid: { code: 'problem.takes', values: { n: MOST } } }]);
  });
});
