// What the tile Memory has read of the notes (shell/src/notes/reader.ts), with a workspace that answers
// when the test lets it: what is asked again after a change, and that an answer to a tile that has left
// the page is dropped.

import { describe, expect, it } from 'vitest';
import { EMPTY_OUTLINE } from '../src/notes/pages.ts';
import { MemoryNotes, type NotesClient, type NotesNews } from '../src/notes/reader.ts';
import type { NotePage as NotePageResponse, NotesOutline } from '../src/server/index.ts';

/** A page with these notes; the first is the newest. */
const entry = (path: string, facts: number) => ({ path, page: true, id: null, title: path, kind: 'topic' as const, about: '', facts, others: 0, newest: '2026-12-22', links: [], tiles: [] });
const pageOf = (path: string, ...texts: string[]): NotePageResponse => ({
  page: { ...entry(path, texts.length), sha: 'a', text: '', from: [], parts: texts.map((text, n) => ({ fact: { id: null, date: `2026-12-${22 - n}`, text, links: [], tiles: [], source: 'you', run: null, other: false, sha: `${n}` } })) },
  runs: {},
});

/** The client as far as the notes go: every question waits in `asked` until the test answers it. */
function fakeClient() {
  const listeners = new Set<() => void>();
  const asked: { what: string; answer: (value: unknown) => void; fail: (reason: unknown) => void }[] = [];
  let notesNews: NotesNews | null = null;
  const ask = (what: string) => new Promise((answer, fail) => asked.push({ what, answer, fail }));
  return {
    asked,
    client: {
      getState: () => ({ notesNews }),
      subscribe: (listener: () => void) => (listeners.add(listener), () => listeners.delete(listener)),
      loadNotes: (set: string | null) => ask(`list ${set ?? 'board'}`),
      loadNotePage: (set: string | null, path: string) => ask(`page ${set ?? 'board'} ${path}`),
    } as unknown as NotesClient,
    tell: (news: NotesNews) => {
      notesNews = news;
      for (const listener of [...listeners]) listener();
    },
    /** Answers the oldest question, which must be this one. */
    async answer(what: string, value: unknown) {
      await settled();
      const next = asked.shift();
      expect(next?.what).toBe(what);
      next!.answer(value);
      await settled();
    },
  };
}
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));
const list = (sets: string[] | null, ...entries: NotesOutline['entries']): NotesOutline => ({ ...EMPTY_OUTLINE, entries, sets: sets?.map((key) => ({ key, files: 1 })) ?? null });

describe('what the tile has read', () => {
  it('drops an answer that comes after the last tile has left, and reads all of it anew for the next one', async () => {
    const { client, asked, answer, tell } = fakeClient();
    const notes = new MemoryNotes(client, String);
    const leave = notes.subscribe(() => {});
    notes.want(true);
    await answer('list board', list([], entry('garden.md', 2)));
    expect(asked.map((one) => one.what)).toEqual(['page board garden.md']);
    const late = asked.shift()!;
    // The tile leaves, the person deletes the note in the settings, and only then the old page arrives.
    leave();
    await settled();
    tell({ set: null, page: { path: 'garden.md', now: pageOf('garden.md', 'The beans are out.') } });
    const again = notes.subscribe(() => {});
    notes.want(true);
    // It does not wait for the old question.
    await answer('list board', list([], entry('garden.md', 1)));
    late.answer(pageOf('garden.md', 'Deleted since.', 'The beans are out.'));
    await answer('page board garden.md', pageOf('garden.md', 'The beans are out.'));
    expect(notes.get()).toMatchObject({ error: null, line: { text: 'The beans are out.' } });
    expect(asked).toEqual([]);
    again();
  });

  it('drops a late list as well, and a late failure', async () => {
    for (const end of ['answer', 'fail'] as const) {
      const { client, asked, answer } = fakeClient();
      const notes = new MemoryNotes(client, String);
      const leave = notes.subscribe(() => {});
      notes.want(false);
      await settled();
      const late = asked.shift()!;
      leave();
      await settled();
      notes.subscribe(() => {});
      notes.want(false);
      late[end](end === 'answer' ? list(['old'], entry('old.md', 1)) : new Error('too late'));
      await answer('list board', list([], entry('new.md', 1)));
      expect([...notes.get().pages.values()].map((page) => page.path)).toEqual(['new.md']);
      expect(notes.get().error).toBeNull();
      expect(asked).toEqual([]);
    }
  });

  it('after a change reads its set and no other; a list that could not be read is asked for again, and those that could are not', async () => {
    const { client, asked, answer, tell } = fakeClient();
    const notes = new MemoryNotes(client, String);
    notes.subscribe(() => {});
    notes.want(false);
    await answer('list board', list(['coach', 'savings'], entry('garden.md', 2)));
    expect(asked.map((one) => one.what)).toEqual(['list coach', 'list savings']);
    asked.shift()!.answer(list(null, entry('run.md', 1)));
    asked.shift()!.fail(new Error('no'));
    await settled();
    expect(notes.get().error).not.toBeNull();
    notes.want(false);
    await answer('list savings', list(null, entry('bank.md', 1)));
    expect(notes.get()).toMatchObject({ error: null });
    expect(notes.get().pages.size).toBe(3);

    tell({ set: 'coach' });
    notes.want(false);
    await answer('list coach', list(null));
    expect([...notes.get().pages.values()].map((page) => page.path)).toEqual(['garden.md', 'bank.md']);
    expect(asked).toEqual([]);
  });
});
