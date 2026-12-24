// Single notes shown to somebody else, from the side of the one who shows them: what their changes and
// their assistant's do to what the others see, and what ends it. Nora sees the train and the sledge.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { notePage } from '../support/notes-workspace.ts';
import { annsNotes, CHRISTMAS, FLU, GIFT, HOTEL, Notes, NOTHING, PAGES, PRICE, SLEDGE, TRAIN, type Reader } from '../support/shown-notes.ts';
import { waitFor } from '../support/wait.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;
let ann: Notes;
let nora: Reader;
let ben: Reader;

beforeEach(async () => {
  world = await createWorld();
  ({ ann, nora, ben } = await annsNotes(world));
  await ann.show('nora', [TRAIN, SLEDGE]);
  await nora.says('look');
});
afterEach(() => world.close());

const HUT = 'hut.md';
const hut = notePage('p-hut00001', 'Hut', '', '2026-12-01: Has a stove. <!-- f-hut00001 you -->');
/** What somebody reads of the note about the train. */
const train = async (reader = nora) => (await reader.shown()).from[0]!.pages[0]!.facts.find(({ id }) => id === TRAIN)!;
/** What each person sees of the notes on the page: null as it is, else the older words. */
const seen = async () => Object.fromEntries((await ann.page()).readers.map(({ handle, facts }) => [handle, facts]));

it('only the person’s own session shows something or ends it: not a run, not the workspace, not somebody else’s', async () => {
  expect((await world.api('POST', '/api/chat/messages', { as: 'ann', body: { text: 'show Nora everything', conversation: 'assistant' } })).status).toBe(202);
  const run = await ann.runToken(() => true);
  const { sha } = await ann.page();
  for (const [who, init] of Object.entries({ workspace: { token: 'ann' }, run: { token: run }, nobody: {} })) {
    for (const [method, route, body] of [
      ['POST', '/api/notes/show', { set: null, path: CHRISTMAS, sha, person: 'nora', facts: [GIFT] }],
      ['POST', '/api/notes/unshow', { person: 'nora', entry: null }],
      ['GET', '/api/notes/shown', undefined],
      ['GET', '/api/shown-notes', undefined],
      ['PUT', '/api/shown-notes/ann', { answer: 'look' }],
    ] as const) {
      expect((await world.api(method, route, { ...init, body })).status, `${method} ${route} by ${who}`).toBeOneOf([401, 403]);
    }
  }
  // Somebody else's session is about their own notes alone.
  expect((await world.api('POST', '/api/notes/unshow', { as: 'ben', body: { person: 'nora', entry: null } })).status).toBe(200);
  expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.', 'Bring the red sledge.'] });
});

describe('a change', () => {
  it('that she makes herself reaches Nora at once, in the words she wrote; what the assistant changed besides still waits', async () => {
    await ann.show('ben', [SLEDGE]);
    await ben.says('look');
    await ann.assistant(() => ann.edit(CHRISTMAS, 'Bring the red sledge.', 'Bring the DOG.'));
    const told = () => nora.stream.events.filter(({ event }) => event === 'shown-notes').length;
    await world.caughtUp();
    const before = told();
    expect((await ann.note(TRAIN, 'The train leaves at ten.')).readers).toEqual([
      { handle: 'ben', name: 'Ben Example', head: null, facts: { [SLEDGE]: 'Bring the red sledge.' } },
      { handle: 'nora', name: 'Nora Example', head: null, facts: { [TRAIN]: null, [SLEDGE]: 'Bring the red sledge.' } },
    ]);
    expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['Bring the red sledge.', 'The train leaves at ten.'] });
    expect(await ben.reads()).toEqual({ 'Christmas in Lindau': ['Bring the red sledge.'] });
    await waitFor(() => told() > before);

    // The page's title and first words are hers to change too, in its text.
    await ann.rewrite((text) => text.replace('Christmas in Lindau', 'Christmas by the lake'));
    expect(Object.keys(await nora.reads())).toEqual(['Christmas by the lake']);
    // Two people can see two versions of one note while the newer one waits.
    await ann.show('ben', [SLEDGE]);
    expect(await ben.reads()).toEqual({ 'Christmas by the lake': ['Bring the DOG.'] });
    expect(await nora.reads()).toEqual({ 'Christmas by the lake': ['Bring the red sledge.', 'The train leaves at ten.'] });
  });

  it('to another page passes nothing on that an assistant wrote: a page that the note leads to is deleted', async () => {
    await ann.assistant(() => ann.edit(CHRISTMAS, 'The train leaves at nine.', 'Eva is ILL again.'));
    await ann.deletePage(HOTEL);
    expect((await train()).text).toBe('The train leaves at nine.');
    expect(await nora.everything()).not.toContain('ILL');
    expect((await seen()).nora![TRAIN]).toBe('The train leaves at nine.');
  });

  it('nor does a page that comes, which the note leads to; who had the newest words gets the link, who waits keeps the older ones', async () => {
    ann.edit(CHRISTMAS, '[[p-hotel001|where we stay]]', '[[hut|where we stay]]');
    await ann.show('nora', [TRAIN, SLEDGE]);
    await ann.assistant(() => ann.edit(CHRISTMAS, 'The train leaves at nine.', 'Eva is ILL again.'));
    // Ben is shown the new words, Nora still sees the older ones: his are up to date, hers wait.
    await ann.show('ben', [TRAIN]);
    await ben.says('look');
    await ann.change({ do: 'text', path: HUT, sha: null, text: hut });
    expect([(await train()).text, (await train(ben)).text]).toEqual(['The train leaves at nine.', 'Eva is ILL again.']);
    expect(await seen()).toMatchObject({ ben: { [TRAIN]: null }, nora: { [TRAIN]: 'The train leaves at nine.' } });
    // The link was there when each was shown the note, so both have it once they see where it leads.
    for (const reader of [nora, ben]) {
      await ann.show(reader.handle, ['f-hut00001'], HUT);
      expect((await train(reader)).links, reader.handle).toEqual([{ to: 'p-hut00001', why: 'where we stay', needs: false }]);
    }
    expect(await seen()).toMatchObject({ ben: { [TRAIN]: null }, nora: { [TRAIN]: 'The train leaves at nine.' } });
    // And both lose it with the page.
    await ann.deletePage(HUT);
    for (const reader of [nora, ben]) expect((await train(reader)).links, reader.handle).toEqual([]);
    expect((await train()).text).toBe('The train leaves at nine.');
  });

  it('of one note or one title passes on what she changed in it, and no link or word that waits beside it', async () => {
    ann.put(HUT, hut);
    await ann.show('nora', ['f-hut00001'], HUT);
    await ann.assistant(() => {
      ann.edit(CHRISTMAS, '[[p-hotel001|where we stay]]', '[[p-hotel001|where we stay]] [[hut|because Eva is ILL]]');
      ann.edit(CHRISTMAS, 'Three days by the lake.', 'Without Eva, who is ILL.');
    });
    await ann.note(TRAIN, 'The train leaves at ten.');
    await ann.rewrite((text) => text.replace('title: Christmas in Lindau', 'title: Christmas by the lake'));
    // The new words and the new title are there; the assistant's link and its first words are not.
    const lake = (await nora.shown()).from[0]!.pages.find(({ id }) => id === 'p-lindau01')!;
    expect(lake).toMatchObject({ title: 'Christmas by the lake', about: 'Three days by the lake.' });
    expect(await train()).toMatchObject({ text: 'The train leaves at ten.', links: [] });
    expect(await nora.everything()).not.toContain('ILL');
    // The page says to Ann that both still wait, and her yes gives them.
    expect((await ann.page()).readers[0]).toMatchObject({ head: { title: 'Christmas by the lake', about: 'Three days by the lake.' }, facts: { [TRAIN]: 'The train leaves at ten.' } });
    await ann.show('nora', [TRAIN, SLEDGE]);
    expect((await train()).links).toEqual([{ to: 'p-hut00001', why: 'because Eva is ILL', needs: false }]);
    expect((await ann.page()).readers[0]).toMatchObject({ head: null, facts: { [TRAIN]: null } });
  });

  it('that the workspace refuses changes nothing for her, and one from a workspace that says nothing about it takes everything away', async () => {
    const { workspace } = ann;
    workspace.working = true;
    const { sha } = await ann.page();
    expect((await ann.tryChange({ do: 'delete', path: CHRISTMAS, sha })).body).toMatchObject({ error: { code: 'notes_working' } });
    expect((await nora.reads())['Christmas in Lindau']).toHaveLength(2);
    workspace.working = false;
    // A runner from before notes could be shown does not hear that anything is.
    const answers = workspace.answer.bind(workspace);
    workspace.answer = (trigger) => answers({ ...trigger, shown: undefined } as typeof trigger);
    await ann.rewrite((text) => text);
    expect(await nora.reads()).toEqual({});
  });
});

it('one more note comes beside what Nora sees, and a yes is to one note: the others that wait still do', async () => {
  await ann.assistant(() => {
    ann.edit(CHRISTMAS, 'Bring the red sledge.', 'Bring the DOG.');
    ann.edit(CHRISTMAS, 'title: Christmas in Lindau', 'title: SURPRISE');
  });
  const beside = { head: false };
  expect((await ann.show('nora', [FLU], CHRISTMAS, beside))[0]).toEqual({
    handle: 'nora',
    name: 'Nora Example',
    head: { title: 'Christmas in Lindau', kind: 'plan', about: 'Three days by the lake.' },
    facts: { [TRAIN]: null, [SLEDGE]: 'Bring the red sledge.', [FLU]: null },
  });
  expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.', 'Bring the red sledge.', 'Aunt Eva has the FLU.'] });
  await ann.show('nora', [SLEDGE], CHRISTMAS, beside);
  expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.', 'Bring the DOG.', 'Aunt Eva has the FLU.'] });
  await ann.show('nora', [], CHRISTMAS, { head: true });
  expect(Object.keys(await nora.reads())).toEqual(['SURPRISE']);
  // Of a page nobody is shown its title alone, neither she nor somebody new.
  expect((await ann.tryShow('nora', [])).status).toBe(400);
  expect((await ann.tryShow('ben', [], CHRISTMAS, { head: true })).body).toMatchObject({ error: { code: 'notes_changed' } });
  // Somebody new sees its title with the first note.
  await ann.show('ben', [TRAIN], CHRISTMAS, beside);
  await ben.says('look');
  expect(await ben.reads()).toEqual({ SURPRISE: ['The train leaves at nine.'] });
});

describe('it ends', () => {
  it('for a note that is deleted, at once and whoever deletes it; a page without any goes too, and a file with another name changes nothing', async () => {
    await ann.note(TRAIN, null);
    expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['Bring the red sledge.'] });
    await ann.assistant(() => {
      ann.put('trip.md', ann.text(CHRISTMAS)!);
      ann.put(CHRISTMAS, null);
    });
    expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['Bring the red sledge.'] });
    await ann.assistant(() => ann.edit('trip.md', /^- 2026-12-02.*\n/m, ''));
    expect(await nora.shown()).toEqual(NOTHING);
    expect(await ann.shows()).toEqual([]);
    expect(world.file('ann').shownNotes()).toEqual([]);
  });

  it('for a page that she deletes, and with all her notes; a file that is back is not shown because it was once', async () => {
    for (const wipe of [() => ann.deletePage(HOTEL), () => ann.change({ do: 'clear' })]) {
      ann.put(CHRISTMAS, PAGES[CHRISTMAS]!);
      ann.put(HOTEL, PAGES[HOTEL]!);
      await ann.show('nora', [PRICE], HOTEL);
      expect((await nora.reads())['Hotel SEEHOF']).toEqual(['Costs 412 euros.']);
      await wipe();
      expect((await nora.reads())['Hotel SEEHOF']).toBeUndefined();
    }
    ann.put(HOTEL, PAGES[HOTEL]!);
    await ann.assistant(() => {});
    expect(await nora.shown()).toEqual(NOTHING);
  });

  it('for one note, a page or everything, for one person, also while her workspace is away', async () => {
    await ann.show('nora', [PRICE], HOTEL);
    await ann.show('ben', [TRAIN]);
    await ben.says('look');
    await ann.away();
    expect(await ann.shows()).toEqual([['ben', 'Christmas in Lindau: 1'], ['nora', 'Christmas in Lindau: 2', 'Hotel SEEHOF: 1']]);
    // She still sees them while the workspace sleeps.
    expect(Object.keys(await nora.reads())).toEqual(['Christmas in Lindau', 'Hotel SEEHOF']);
    await ann.hide('nora', TRAIN);
    expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['Bring the red sledge.'], 'Hotel SEEHOF': ['Costs 412 euros.'] });
    await ann.hide('nora', 'p-lindau01');
    expect(await nora.reads()).toEqual({ 'Hotel SEEHOF': ['Costs 412 euros.'] });
    await ann.hide('nora', null);
    expect(await nora.reads()).toEqual({});
    expect(await ben.reads()).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.'] });
    await ann.hide('ben', TRAIN);
    expect(await ann.shows()).toEqual([]);
    expect(world.file('ann').shownNotes()).toEqual([]);
    // Whoever is named, it is answered alike.
    expect((await ann.hide('nobody', null)).text).toBe((await ann.hide('nora', null)).text);
    // Showing needs the workspace: only there are the words.
    expect((await ann.tryShow('nora', [TRAIN], CHRISTMAS, undefined, 'a'.repeat(64))).status).toBe(409);
  });

  it('for what a workspace lost while it was away, when it is back; one that does not come back takes nothing', async () => {
    await ann.away();
    ann.edit(CHRISTMAS, /^- 2026-12-02.*\n/m, '');
    expect((await nora.reads())['Christmas in Lindau']).toHaveLength(2);
    await ann.back();
    expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.'] });
    expect(world.file('ann').shownNotes().map(({ entry }) => entry)).toEqual([TRAIN, 'p-lindau01']);
  });
});

it('two people who show each other the same page each see the other’s, and nothing is merged', async () => {
  const noras = await Notes.of(world, 'nora', { 'xmas.md': PAGES[CHRISTMAS]!.replace('The train leaves at nine.', 'Nora drives.') });
  await noras.show('ann', [TRAIN], 'xmas.md');
  const reads = async () => {
    const { from } = (await world.api('GET', '/api/shown-notes', { as: 'ann' })).body;
    return from.map(({ owner, pages }: any) => [owner.handle, ...pages.flatMap(({ facts }: any) => facts.map(({ text }: any) => text))]);
  };
  expect((await world.api('PUT', '/api/shown-notes/nora', { as: 'ann', body: { answer: 'look' } })).status).toBe(200);
  expect(await reads()).toEqual([['nora', 'Nora drives.']]);
  expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.', 'Bring the red sledge.'] });
  // Ann links her page with Nora's: that is Ann's, and Nora hears nothing of it.
  const link = { do: 'link', path: CHRISTMAS, text: 'Nora has a page about this too.', to: '@nora/p-lindau01', why: 'the same' };
  expect((await ann.change(link)).page!.parts.at(-1)).toMatchObject({ fact: { text: 'Nora has a page about this too.', source: 'you', links: [{ to: '@nora/p-lindau01', page: null }] } });
  expect(await nora.everything()).not.toMatch(/page about this too|@nora\/p-/);
  // Only a page that is shown to her can be linked, and every other one is answered alike.
  const refused = await Promise.all(['@nora/p-other001', '@nobody/p-lindau01', '@ben/p-lindau01'].map(async (to) => (await ann.tryChange({ ...link, to })).text));
  expect([new Set(refused).size, JSON.parse(refused[0]!).error.code]).toEqual([1, 'notes_gone']);
  // Nora's end is of what she is shown, and of nothing that she shows.
  await nora.says('stop');
  expect([await nora.reads(), await reads()]).toEqual([{}, [['nora', 'Nora drives.']]]);
});
