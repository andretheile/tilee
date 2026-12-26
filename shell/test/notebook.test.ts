// The person's own notes in the picture of what their assistants know (shell/src/notes/notebook.ts): what is
// read out of a tile's data, however it looks; a note and an assistant's page of one title are one dot;
// links lead both ways, to notes and to pages; and the assistants' pages as given stay as they were.

import { describe, expect, it } from 'vitest';
import { noteKey, notesIn, pageAt, readable, withNotebook } from '../src/notes/notebook.ts';
import { byWeight, EMPTY_OUTLINE, knownPages, newestPage, pageKey } from '../src/notes/pages.ts';
import type { NoteListed } from '../src/server/index.ts';

const page = (path: string, title: string, links: string[] = [], more: Partial<NoteListed> = {}): NoteListed => ({
  path, page: true, id: null, title, kind: 'topic', about: '', facts: 1, others: 0, newest: '2026-12-01', tiles: [], ...more,
  links: links.map((to) => ({ fact: null, to, page: to, why: 'said so', needs: false })),
});
const known = (...entries: NoteListed[]) => knownPages(new Map([[null, { ...EMPTY_OUTLINE, entries }]]));
const note = (id: string, title: string, text = '', more: Record<string, unknown> = {}) => ({ id, title, text, ...more });
const read = (...notes: unknown[]) => notesIn({ notes });
const titles = (pages: ReturnType<typeof withNotebook>, key: string) => pages.get(key)!.links.map((link) => pages.get(link.to)!.title).sort();

describe('the notes in a tile’s data', () => {
  it('are read with their subject and the day they were changed', () => {
    const data = { folders: [{ id: 'g', name: 'Garden', icon: '🌱' }], notes: [note('a', ' Tomatoes ', 'Sow in March.', { folder: 'g', edited: '2026-12-20T12:00:00.000Z' }), note('b', 'Loose')] };
    expect(notesIn(data)).toEqual([
      { id: 'a', title: 'Tomatoes', text: 'Sow in March.', day: '2026-12-20', subject: 'Garden', icon: '🌱' },
      { id: 'b', title: 'Loose', text: '', day: null, subject: null, icon: null },
    ]);
  });

  it('are none where the data is something else, and what is no note is left out', () => {
    for (const data of [null, undefined, 'text', 3, [], {}, { notes: null }, { notes: 'a' }, { notes: { a: 1 } }]) expect(notesIn(data)).toEqual([]);
    expect(read(null, 'x', note('', 'No id'), note('b', '  '), { id: 4, title: 'Number' }, note('c', 'Kept', undefined, { edited: 'never', folder: 7 }))).toEqual([{ id: 'c', title: 'Kept', text: '', day: null, subject: null, icon: null }]);
  });

  it('are without the properties Obsidian puts at their beginning', () => {
    expect(read(note('a', 'A', '---\ntags: [x]\n---\nText'))[0]!.text).toBe('Text');
    expect(read(note('a', 'A', 'One\n---\nTwo\n---\n'))[0]!.text).toBe('One\n---\nTwo\n---\n');
  });
});

it('a note is read with its links as words and its boxes as signs', () => {
  expect(readable('See [[Bed plan]], [[Bed plan#South|the south bed]] and [[Bed plan#South]].')).toBe('See Bed plan, the south bed and Bed plan.');
  expect(readable('- [ ] Seeds\n  - [x] Compost\n1. [X] Pots')).toBe('- ☐ Seeds\n  - ☑ Compost\n1. ☑ Pots');
});

describe('the notes in the picture', () => {
  it('are linked both ways by what they name, in any case of letters, each pair once', () => {
    const all = withNotebook(new Map(), read(note('a', 'Tomatoes', '[[bed PLAN]] and [[Bed plan|again]], [[Tomatoes]], [[Nobody wrote this]]'), note('b', 'Bed plan', '[[Tomatoes]]'), note('c', 'Alone')));
    expect([...all.values()].map((one) => [one.title, one.kind, one.links.length])).toEqual([['Tomatoes', 'note', 1], ['Bed plan', 'note', 1], ['Alone', 'note', 0]]);
    expect(titles(all, noteKey('b'))).toEqual(['Tomatoes']);
  });

  it('are one dot with the page of the same title, which keeps its kind and its links', () => {
    const pages = known(page('swimming.md', 'Swimming', ['emil.md'], { kind: 'habit' }), page('emil.md', 'Emil', [], { kind: 'person' }));
    const all = withNotebook(pages, read(note('s', 'swimming', 'See [[Packing list]].', { edited: '2026-12-24T12:00:00.000Z' }), note('p', 'Packing list', 'For [[Emil]].')));
    expect(all.size).toBe(3);
    const both = all.get(pageKey(null, 'swimming.md'))!;
    expect([both.title, both.kind, both.note?.id, both.newest]).toEqual(['Swimming', 'habit', 's', '2026-12-24']);
    expect(titles(all, both.key)).toEqual(['Emil', 'Packing list']);
    expect(titles(all, pageKey(null, 'emil.md'))).toEqual(['Packing list', 'Swimming']);
    // It is found by the note too, and the picture begins with it, because it changed last.
    expect(pageAt(all, noteKey('s'))).toBe(both);
    expect(newestPage(all)).toBe(both);
    // The pages as they were given know nothing of it.
    expect(pages.size).toBe(2);
    expect(pages.get(both.key)!.note).toBeUndefined();
    expect(pages.get(both.key)!.links).toHaveLength(1);
  });

  it('of one title stand each alone, and the first of them has the page and the links', () => {
    const all = withNotebook(known(page('ideas.md', 'Ideas')), read(note('one', 'Ideas'), note('two', 'Ideas'), note('three', 'Trip', '[[Ideas]]')));
    expect(all.size).toBe(3);
    expect(all.get(pageKey(null, 'ideas.md'))!.note!.id).toBe('one');
    expect(titles(all, noteKey('three'))).toEqual(['Ideas']);
    expect(all.get(noteKey('two'))!.links).toEqual([]);
  });

  it('change nothing where there are none, and say in a line what they are about', () => {
    const pages = known(page('emil.md', 'Emil'));
    expect(withNotebook(pages, [])).toBe(pages);
    const [one] = [...withNotebook(new Map(), read(note('a', 'A', '## Head\n- [ ] **Buy** [[Seeds|the seeds]]\n> soon'))).values()].sort(byWeight);
    expect(one!.about).toBe('Head ☐ Buy the seeds soon');
  });
});
