// The cover of a tile, as the check of a copy looks at it: fields and forms belong into the part that shows
// when the tile is opened (`.t-detail`), and a cover is small. What is wrong with one is a warning.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Agents, type AgentRun } from '../support/agents.ts';
import { at, CHART } from '../support/code-hosts.ts';
import { asRun, Library, tally, TALLY_PAGE } from '../support/library.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;
let run: AgentRun;
beforeEach(async () => {
  world = await createWorld();
  await world.addUsers('alice');
  run = await (await Agents.of(world, 'alice')).chat('alice', 'builder');
});
afterEach(() => world.close());

/** What the builder is told of a copy of a tile with this page and size. */
async function warned(page: string, size = { w: 3, h: 2 }): Promise<any[]> {
  const { status, body, text } = await asRun(world, run)('POST', '/api/library/check', { body: { widget: 'tally', files: tally({ 'index.html': page }, { size }) } });
  expect([status, body.problems], text).toEqual([200, []]);
  return body.warnings;
}
/** A page with these lines from its third on. */
const page = (...lines: string[]) => `<!doctype html>\n<html><head><style>input { color: red }</style></head><body>\n${lines.join('\n')}\n</body></html>`;
/** The fields that a cover is warned of, with their lines. */
const fields = async (...lines: string[]) => (await warned(page(...lines))).map(({ reason, line, messageSaid }) => (expect(reason).toBe('cover_field'), [messageSaid.values.element, line]));

describe('a field on a cover', () => {
  it('is warned of with its line, and one in the opened part, a box to tick and a hidden one are not', async () => {
    expect(
      await fields(
        '<p class="lead">3 open</p>',
        '<input type="checkbox" aria-label="Done"><input type=radio name=a><input type="hidden" name="x">',
        '<form class="add"><input placeholder="Add"></form>',
        '<div class="t-muted t-detail"><form><input type="date"><select><option>a</option></select><textarea>a <input> in text</textarea></form></div>',
        '<section class="t-detail"><div><p>deep</p><input></div></section>',
        '<select id="s"></select>',
        '<textarea></textarea>',
      ),
    ).toEqual([['<form>', 5], ['<input type="text">', 5], ['<select>', 8], ['<textarea>', 9]]);
  });

  it('is none in a script, a style or a comment; tags that are missing or too many change nothing', async () => {
    expect(
      await fields('<script>const s = "<input>"; document.body.innerHTML = "<form></form>";</script>', '<!-- <select></select> -->', '<div class="t-detail"><p>open <b>bold</div></p></span>', '<input type="email">'),
    ).toEqual([['<input type="email">', 6]]);
  });

  it('is one of five that are named', async () => {
    expect(await fields('<input>'.repeat(40))).toHaveLength(5);
  });
});

describe('the size of a cover', () => {
  const tooLarge = async (body: string, w: number, h: number) => (await warned(page(body), { w, h })).map(({ file, line, reason, messageSaid }) => [file, line, reason, messageSaid]);
  const said = (w: number, h: number) => [['widget.json', null, 'cover_size', { code: 'library.warning.cover_size', values: { w, h } }]];

  it.each([
    ['4 by 4', '<p>7</p>', [[3, 2], [4, 4]], [[5, 3], [4, 5]]],
    ['4 by 4 with a mere picture', '<svg aria-hidden="true"></svg>', [[4, 4]], [[5, 4]]],
    ['6 by 4 with a chart', '<svg role="img" aria-label="Rain"></svg>', [[6, 4]], [[7, 4], [6, 5]]],
    ['6 by 4 with a canvas', '<canvas></canvas>', [[6, 4]], [[7, 4]]],
    ['6 by 4 with a library for charts', `<script src="${at(CHART)}"></script>`, [[6, 4]], [[7, 4]]],
  ] as [string, string, [number, number][], [number, number][]][])('is at most %s', async (_, body, right, wrong) => {
    for (const [w, h] of right) expect(await tooLarge(body, w, h), `${w} by ${h}`).toEqual([]);
    for (const [w, h] of wrong) expect(await tooLarge(body, w, h), `${w} by ${h}`).toEqual(said(w, h));
  });
});

describe('a warning', () => {
  it('is said in the dialog too, and stops no offer', async () => {
    const library = new Library(world);
    const files = tally({ 'index.html': TALLY_PAGE.replace('<p id="v">', '<form><input aria-label="Count"></form><p id="v">') }, { size: { w: 6, h: 5 } });
    const { problems, warnings } = (await asRun(world, run)('POST', '/api/library/check', { body: { widget: 'tally', files } })).body;
    expect([problems, warnings.map(({ reason }: { reason: string }) => reason)]).toEqual([[], ['cover_field', 'cover_field', 'cover_size']]);
    await library.upload('alice', 'tally', files);
    const shown = await library.prepared('alice');
    expect([shown.problems, shown.warnings]).toEqual([[], warnings]);
    expect((await library.tryOffer('alice', 'tally', shown.shown)).status).toBe(201);
  });
});
