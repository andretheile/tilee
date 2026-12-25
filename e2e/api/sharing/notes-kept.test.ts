// Single notes shown to somebody else: how many, and what the server's disk holds of them and for how long.
// The words are in the owner's workspace; the server has copies of what is shown, in the owner's own file.

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { NOTE_LIMITS } from '../../../rules/note-pages.ts';
import { createDeletingWorld, deleted } from '../support/deletions.ts';
import { PASSWORD } from '../support/mail-world.ts';
import { notePage } from '../support/notes-workspace.ts';
import { idFor } from '../support/numbers.ts';
import { annsNotes, GIFT, Notes, SLEDGE, TRAIN, type Reader } from '../support/shown-notes.ts';
import { waitFor } from '../support/wait.ts';
import { createWorld, type World } from '../support/world.ts';

let world: World;
let ann: Notes;
let nora: Reader;
let ben: Reader;

const start = async () => {
  world = await createWorld();
  ({ ann, nora, ben } = await annsNotes(world));
};
afterEach(() => world.close());

describe('the most', () => {
  it('that one person sees of another is 200 notes', async () => {
    await start();
    const notes = (page: number, count: number) => Array.from({ length: count }, (_, i) => `f-n${page}x${String(i).padStart(4, '0')}`);
    for (const page of [1, 2]) ann.put(`n${page}.md`, notePage(`p-many000${page}`, `Many ${page}`, '', ...notes(page, 150).map((id) => `Note ${id}. <!-- ${id} you -->`)));
    await ann.show('nora', notes(1, 150), 'n1.md');
    const over = await ann.tryShow('nora', notes(2, 51), 'n2.md');
    expect([over.status, over.body.error!.code]).toEqual([409, 'too_many_shown']);
    await ann.show('nora', notes(2, 50), 'n2.md');
    // A page's notes are counted as they are to be shown, not beside what was shown of it before.
    await ann.show('nora', notes(2, 150).slice(100), 'n2.md');
    await ann.show('ben', notes(2, 150), 'n2.md');
    await nora.says('look');
    expect(Object.values(await nora.reads()).map(({ length }) => length)).toEqual([150, 50]);
  });

  it('that one person shows notes to is 30 people', async () => {
    await start();
    const friends = Array.from({ length: 31 }, (_, i) => `friend${i}`);
    const last = friends.at(-1)!;
    await world.addUsers(...friends);
    for (const handle of friends.slice(0, -1)) await ann.show(handle, [TRAIN]);
    const over = await ann.tryShow(last, [TRAIN]);
    expect([over.status, over.body.error!.code]).toEqual([409, 'too_many_readers']);
    // Those who are there may see more, and one who leaves makes room.
    await ann.show(friends[0]!, [TRAIN, SLEDGE]);
    await ann.hide(friends[1]!, null);
    await ann.show(last, [TRAIN]);
  });

  it('that a shown note may have is the letters of a note', async () => {
    await start();
    ann.put('long.md', notePage('p-long0001', 'Long', '', `${'x'.repeat(NOTE_LIMITS.fact + 1)} <!-- f-long0001 you -->`, 'Short. <!-- f-short001 you -->'));
    expect((await ann.tryShow('nora', ['f-long0001'], 'long.md')).body).toMatchObject({ error: { code: 'note_too_long' } });
    await ann.show('nora', ['f-short001'], 'long.md');
  });

  it('of handles that nobody has is counted with those of a tile’s share; after 30 nobody new is looked up, but the people whom Ann knows are', async () => {
    await start();
    await ann.show('nora', [TRAIN]);
    const list = (await world.api('POST', '/api/lists', { as: 'ann', body: { name: 'Friends' } })).body.id;
    const codes: (string | undefined)[] = [];
    for (let i = 0; i < 31; i++) codes.push((i % 2 === 0 ? await ann.tryShow(`nobody${i}`, [TRAIN]) : await world.api('PUT', `/api/lists/${list}/members/nobody${i}`, { as: 'ann' })).body.error?.code);
    expect(codes).toEqual([...Array(30).fill('unknown_user'), 'too_many_handles']);
    // Ben is there, and is refused as somebody who is not; Nora is known.
    expect((await ann.tryShow('ben', [TRAIN])).body.error!.code).toBe('too_many_handles');
    await ann.show('nora', [SLEDGE]);
  });
});

describe('on the disk', () => {
  /** The files of the server that hold any of these words, also in what a deleted row leaves. */
  const holding = (...words: string[]): string[] =>
    fs
      .readdirSync(world.dataDir, { recursive: true, withFileTypes: true })
      .filter((file) => file.isFile())
      .map((file) => path.join(file.parentPath, file.name))
      .filter((file) => words.some((word) => fs.readFileSync(file).includes(word)))
      .map((file) => path.relative(world.dataDir, file));

  it('is only what is shown, in its owner’s own file, no longer than it is shown, to the last byte; and no word of it in the log', async () => {
    await start();
    await ann.show('nora', [TRAIN, GIFT]);
    await nora.says('look');
    const files = holding('at nine');
    expect(files).not.toEqual([]);
    // The server's own database says who sees which note, without a word of it.
    expect(files.filter((file) => !file.startsWith(`users/${idFor('ann')}/`))).toEqual([]);
    expect(holding('FLU', 'SEEHOF', 'red sledge')).toEqual([]);
    await ann.hide('nora', GIFT);
    expect(holding('CELLAR')).toEqual([]);
    await ann.hide('nora', null);
    expect(holding('at nine', 'Lindau')).toEqual([]);
    await world.caughtUp();
    expect(world.log.join('\n')).not.toMatch(/Lindau|train|CELLAR|christmas\.md/);
  });

  it('a right without its copy, or with other words in it, shows nothing; and a copy without a right goes', async () => {
    await start();
    await ann.show('nora', [TRAIN, SLEDGE]);
    await nora.says('look');
    const file = world.file('ann');
    const { sha } = file.shownNotes().find(({ entry }) => entry === TRAIN)!;
    file.removeShownNote(TRAIN);
    expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['Bring the red sledge.'] });
    const forged = JSON.stringify({ page: 'p-lindau01', date: null, text: 'FORGED', links: [] });
    file.putShownNote('p-lindau01', TRAIN, sha, forged);
    expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['Bring the red sledge.'] });
    file.putShownNote('p-lindau01', 'f-orphan01', sha, forged);
    await world.round('files');
    expect(file.shownNotes().map(({ entry }) => entry)).not.toContain('f-orphan01');
    expect(await nora.reads()).toEqual({ 'Christmas in Lindau': ['Bring the red sledge.'] });
  });

  it('nothing is left of what a deleted account showed and of what only it was shown, to the last byte, also of two who showed each other something', async () => {
    const deleting = await createDeletingWorld();
    world = deleting;
    ({ ann, nora, ben } = await annsNotes(world, PASSWORD));
    const noras = await Notes.of(world, 'nora', { 'xmas.md': notePage('p-noraxmas', 'Nora’s WISHES', '', 'A blue SCARF. <!-- f-scarf001 you -->') });
    await noras.show('ann', ['f-scarf001'], 'xmas.md');
    expect((await world.api('PUT', '/api/shown-notes/nora', { as: 'ann', body: { answer: 'look' } })).status).toBe(200);
    await ann.show('nora', [TRAIN, SLEDGE]);
    await nora.says('look');
    await ann.show('ben', [TRAIN]);
    await ben.says('look');

    noras.workspace.close();
    await deleted(deleting, 'nora');
    expect((await world.api('GET', '/api/shown-notes', { as: 'ann' })).body.from).toEqual([]);
    expect(await ann.shows()).toEqual([['ben', 'Christmas in Lindau: 1']]);
    // The server's database writes its log back in its own time.
    await waitFor(() => holding('SCARF', 'WISHES', 'sledge').length === 0, 20_000);
    // Ben still sees his.
    expect(await ben.reads()).toEqual({ 'Christmas in Lindau': ['The train leaves at nine.'] });

    ann.workspace.close();
    await deleted(deleting, 'ann');
    expect((await ben.shown()).from).toEqual([]);
    await waitFor(() => holding('Lindau', 'at nine', 'SCARF', 'p-lindau01', TRAIN, 'p-noraxmas').length === 0, 20_000);
  });
});
