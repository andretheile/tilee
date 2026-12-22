// What the assistant can put into a tile from a file or a picture: `takes` in widget.json, one line the
// hub keeps as it is, or ignores with a warning. bin/board's side is in runner/test/board-assistant-commands.test.ts.

import { describe, expect, it } from 'vitest';
import { TAKES_MAX, type Problem } from '../src/shared/types.ts';
import { validateManifest } from '../src/validate.ts';

const read = (more: Record<string, unknown>) => {
  const problems: Problem[] = [];
  return { manifest: validateManifest({ version: 1, title: 'Meter readings', ...more }, 'widgets/meters/widget.json', problems), problems };
};

describe('takes in widget.json', () => {
  it('is kept as one line of at most 160 characters', () => {
    for (const takes of ['A photo of a meter, or the reading as a number', '🗓'.repeat(TAKES_MAX)]) expect(read({ takes })).toEqual({ manifest: expect.objectContaining({ takes }), problems: [] });
    expect(read({}).manifest).not.toHaveProperty('takes');
  });

  it.each([['two\nlines'], ['x'.repeat(TAKES_MAX + 1)], [' '], [7], [['a photo']], [null], ['a \u202e turned line']])('is ignored with a warning when it is %j: the tile stays', (takes) => {
    const { manifest, problems } = read({ takes });
    expect(manifest).toMatchObject({ title: 'Meter readings' });
    expect(manifest).not.toHaveProperty('takes');
    expect(problems).toMatchObject([{ level: 'warning', messageSaid: { code: 'problem.takes', values: { n: TAKES_MAX } } }]);
  });
});
