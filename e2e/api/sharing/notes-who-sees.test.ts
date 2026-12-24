// Single notes shown to somebody else: the five rules of who sees what, each by itself.

import { afterEach, beforeEach, expect, it } from 'vitest';
import { annsNotes, CHRISTMAS, DOCTOR, GIFT, HIDDEN, HOTEL, NOTHING, PAGES, PRICE, SLEDGE, TRAIN, type Notes, type Reader } from '../support/shown-notes.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;
let ann: Notes;
let nora: Reader;
let ben: Reader;

beforeEach(async () => {
  world = await createWorld();
  ({ ann, nora, ben } = await annsNotes(world));
});
afterEach(() => world.close());

const NORA = { handle: 'nora', name: 'Nora Example' };

it('1: without a right only the owner sees a note: of four Nora sees the two she was shown, and what is new on the page stays the owner’s', async () => {
  expect(await ann.show('nora', [TRAIN, SLEDGE])).toEqual([{ ...NORA, head: null, facts: { [TRAIN]: null, [SLEDGE]: null } }]);
  await nora.says('look');
  expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.', 'Bring the red sledge.'] });
  // Nothing says how many there are besides, whose words they were, or which file it is.
  expect((await nora.shown()).from[0]!.pages).toEqual([
    {
      id: 'p-lindau01',
      title: 'Christmas in Lindau',
      kind: 'plan',
      about: 'Three days by the lake.',
      facts: [
        { id: TRAIN, date: '2026-12-01', text: 'The train leaves at nine.', links: [] },
        { id: SLEDGE, date: '2026-12-02', text: 'Bring the red sledge.', links: [] },
      ],
    },
  ]);
  expect(await ben.shown()).toEqual(NOTHING);

  // The assistant notes something on the page she sees, and so does Ann.
  await ann.assistant(() => ann.edit(CHRISTMAS, '- 2026-12-04', '- 2026-12-22: SOCKS for Nora. <!-- f-socks001 -->\n- 2026-12-04'));
  await ann.rewrite((text) => `${text}- 2026-12-22: BOOKS for Nora. <!-- f-books001 you -->\n`);
  const all = await nora.everything();
  for (const word of [...HIDDEN, 'SOCKS', 'BOOKS']) expect(all, word).not.toContain(word);
  expect((await ann.page()).readers).toEqual([{ ...NORA, head: null, facts: { [TRAIN]: null, [SLEDGE]: null } }]);
});

it('2: a right never follows a link: a page that a shown note leads to stays closed until it is shown itself', async () => {
  await ann.show('nora', [TRAIN]);
  await nora.says('look');
  // Shown to somebody else, it is still not hers.
  await ann.show('ben', [PRICE], HOTEL);
  expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.'] });
  expect(await nora.everything()).not.toMatch(/p-hotel001|SEEHOF|where we stay/);
  await ann.show('nora', [PRICE], HOTEL);
  expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.'], 'Hotel SEEHOF': ['Costs 412 euros.'] });
});

it('3: a right holds for the words that the person saw: what the assistant makes of a note waits for a yes', async () => {
  await ann.show('nora', [TRAIN, SLEDGE]);
  await nora.says('look');
  await ann.assistant(() => {
    ann.edit(CHRISTMAS, 'The train leaves at nine.', 'Eva is ILL again.');
    ann.edit(CHRISTMAS, 'title: Christmas in Lindau', 'title: SURPRISE for Nora');
  });
  expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.', 'Bring the red sledge.'] });
  // Ann is told on the page, and in the list that there is one.
  const before = await ann.page();
  expect(before.readers).toEqual([{ ...NORA, head: { title: 'Christmas in Lindau', kind: 'plan', about: 'Three days by the lake.' }, facts: { [TRAIN]: 'The train leaves at nine.', [SLEDGE]: null } }]);
  expect((await world.api('POST', '/api/notes/list', { as: 'ann', body: { set: null } })).body.outline.older).toEqual([CHRISTMAS]);

  // Her yes is to the words she has before her, not to those that came since.
  ann.edit(CHRISTMAS, 'Eva is ILL again.', 'Eva is VERY ill.');
  const late = await ann.tryShow('nora', [TRAIN, SLEDGE], CHRISTMAS, undefined, before.sha);
  expect([late.status, late.body.error!.code]).toEqual([409, 'notes_changed']);
  expect(await nora.everything()).not.toMatch(/ILL|VERY|SURPRISE/);
  await ann.show('nora', [TRAIN, SLEDGE]);
  expect(await nora.reads()).toEqual({ 'SURPRISE for Nora': ['Eva is VERY ill.', 'Bring the red sledge.'] });
});

it('3: an id that stands at another text, on another page or at two texts opens nothing', async () => {
  await ann.show('nora', [TRAIN]);
  await nora.says('look');
  // The id of the note she sees is at the text of another now.
  await ann.assistant(() => {
    ann.edit(CHRISTMAS, TRAIN, 'f-train002');
    ann.edit(CHRISTMAS, GIFT, TRAIN);
  });
  expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.'] });
  // Ann changes something else on that page: what waits is not taken along.
  ann.edit(CHRISTMAS, 'The present', 'So the present');
  await ann.rewrite((text) => text.replace('FLU', 'flu'));
  expect(await nora.everything()).not.toContain('CELLAR');

  // Twice on the page, the first has it. Ann deletes that one in the page's text: the second has it now, and is not shown.
  ann.put(CHRISTMAS, PAGES[CHRISTMAS]!);
  await ann.show('nora', [TRAIN, SLEDGE]);
  ann.put(CHRISTMAS, PAGES[CHRISTMAS]!.replace('- 2026-12-04', `- 2026-12-04: The CODE is 7731. <!-- ${TRAIN} you -->\n- 2026-12-04`));
  await ann.rewrite((text) => text.replace(/^- 2026-12-01.*\n/m, ''));
  expect(ann.text(CHRISTMAS)).not.toContain('at nine');
  expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['Bring the red sledge.'] });
  expect(await nora.everything()).not.toContain('CODE');
  expect((await ann.page()).readers.map(({ facts }) => facts)).toEqual([{ [SLEDGE]: null }]);

  // On another page, it is no longer there: the right ends.
  await ann.assistant(() => {
    ann.edit(CHRISTMAS, SLEDGE, 'f-other001');
    ann.edit(DOCTOR, 'f-doctor01', SLEDGE);
  });
  expect(await nora.shown()).toEqual(NOTHING);
});

it('4: a link to something that the reader does not see is left out, and nothing says so', async () => {
  await ann.show('nora', [TRAIN, SLEDGE]);
  await nora.says('look');
  const facts = async () => (await nora.shown()).from[0]!.pages.find(({ id }) => id === 'p-lindau01')!.facts;
  const without = await facts();
  expect(without.map(({ links }) => links)).toEqual([[], []]);
  await ann.show('nora', [PRICE], HOTEL);
  expect((await facts())[0]!.links).toEqual([{ to: 'p-hotel001', why: 'where we stay', needs: false }]);
  // Closed again, it is as if it never was.
  await ann.hide('nora', 'p-hotel001');
  expect(await facts()).toEqual(without);
  // And a note that has no link says the same as one of which a link was left out.
  ann.edit(CHRISTMAS, ' [[p-hotel001|where we stay]]', '');
  await ann.show('nora', [TRAIN, SLEDGE]);
  expect(await facts()).toEqual(without);
});

it('5: only to look, and only for people who are named: no page account, not oneself, and no way to change or to pass on', async () => {
  expect((await world.api('POST', '/api/page-accounts', { as: 'nora', body: { handle: 'club', name: 'The club' } })).status).toBe(201);
  const nobody = await ann.tryShow('nobody', [TRAIN]);
  expect([nobody.status, nobody.body.error!.code]).toEqual([404, 'unknown_user']);
  expect((await ann.tryShow('club', [TRAIN])).text).toBe(nobody.text.replace('nobody', 'club'));
  for (const [person, code] of [['ann', 'own_notes'], ['*', 'unknown_user'], ['nora@example.org', 'other_server']] as const) {
    expect((await ann.tryShow(person, [TRAIN])).body.error?.code, person).toBe(code);
  }
  expect(await ann.shows()).toEqual([]);

  // By the address of this server she is the same person.
  await ann.show(`@nora@${new URL(world.origin).host}`, [TRAIN]);
  await nora.says('look');
  // What she sees is nobody's to share on, and she cannot change it: there is only the list, and her answer.
  for (const [method, route, body] of [
    ['PUT', '/api/shown-notes/ann', { answer: 'edit' }],
    ['PATCH', '/api/shown-notes/ann', { text: 'x' }],
    ['POST', '/api/shown-notes/ann', { text: 'x' }],
    ['POST', '/api/notes/show', { set: null, path: CHRISTMAS, sha: 'a'.repeat(64), person: 'ben', facts: [TRAIN] }],
  ] as const) {
    const { status } = await world.api(method, route, { as: 'nora', body });
    expect([status >= 400, status < 500], `${method} ${route} ${status}`).toEqual([true, true]);
  }
  expect(await ben.shown()).toEqual(NOTHING);
  expect(ann.text(CHRISTMAS)).toBe(PAGES[CHRISTMAS]);
  // Acting for the club she sees nothing of it there.
  expect((await world.api('POST', '/api/session/act-as', { as: 'nora', body: { handle: 'club' } })).status).toBe(200);
  expect((await world.api('GET', '/api/shown-notes', { as: 'nora' })).text).not.toContain('Lindau');
});
