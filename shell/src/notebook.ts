// The person's own notes in the picture of what their assistants know (memory-map.ts): the notes in the
// data of a tile that asks for the page's graph (`board.openGraph`, components/WidgetFrame.tsx), such as
// the starter Notebook.
//
// - The page reads `notes` (`[{ id, title, text }]`) of the tile's data and knows nothing else of the tile.
//   `edited` (an ISO time), `folder` and `folders` (`[{ id, name, icon }]`) are read where they are there.
// - A link is `[[Title]]`, also `[[Title|other words]]` and `[[Title#part]]`, as the tile and Obsidian have
//   it. It leads to the note of that title, or to the assistant's page of it.
// - A note and a page of the same title are one dot. In the files and in the tile's data they stay two:
//   nothing is written by this, and the tile is never told what the assistants know.
// It knows nothing of the page, so the tests can ask it.

import { inOrder, link, pageKey, type KnownPage, type OwnNote, type Pages } from './memory-map.ts';

/** How much of a note's text says what it is about, where only a line is shown. */
const ABOUT_MOST = 160;
const LINK = /\[\[([^[\]|#]+)(?:#[^[\]|]*)?(?:\|([^[\]]*))?\]\]/g;

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const listOf = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isObject) : []);
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '');
const same = (title: string): string => title.trim().toLocaleLowerCase();

/** The day of a time, where the person is, as the assistants' notes write days. */
function dayOf(time: unknown): string | null {
  const date = new Date(textOf(time));
  if (Number.isNaN(date.getTime())) return null;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

/** The notes in a tile's data; none where it has none. */
export function notesIn(data: unknown): OwnNote[] {
  if (!isObject(data)) return [];
  const folders = new Map(listOf(data.folders).map((folder) => [folder.id, folder]));
  return listOf(data.notes).flatMap((note) => {
    const title = textOf(note.title).trim();
    if (!title || typeof note.id !== 'string' || !note.id) return [];
    const text = textOf(note.text).replace(/^---\r?\n[\s\S]*?\r?\n---[ \t]*(\r?\n|$)/, '');
    const folder = folders.get(note.folder);
    return [{ id: note.id, title, text, day: dayOf(note.edited), subject: textOf(folder?.name).trim() || null, icon: textOf(folder?.icon).trim() || null }];
  });
}

/** A note's text to be read outside the tile: its links as their words, and its boxes as signs. */
export const readable = (text: string): string =>
  text.replace(LINK, (_, title: string, words?: string) => (words ?? title).trim()).replace(/^(\s*(?:[-*+]|\d+[.)])\s+)\[([ xX])\]\s+/gm, (_, item: string, tick: string) => `${item}${tick === ' ' ? '☐' : '☑'} `);

/** The first words of a note without the signs of Markdown. */
function firstWords(text: string): string {
  const plain = readable(text).replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '').replace(/[*`~=|]{1,3}/g, '').replace(/\s+/g, ' ').trim();
  return plain.length > ABOUT_MOST ? `${plain.slice(0, ABOUT_MOST).trimEnd()}…` : plain;
}

/** No set of notes has such a key: a set is named by a tile or a folder. */
const OWN = '#';
export const noteKey = (id: string): string => pageKey(OWN, id);

/** The page in the picture that has this key; a note whose title an assistant's page has too is found there. */
export function pageAt(pages: Pages, key: string): KnownPage | undefined {
  return pages.get(key) ?? [...pages.values()].find(({ note }) => note !== undefined && noteKey(note.id) === key);
}

/**
 * The pages with the person's own notes, linked both ways by what the notes name in `[[…]]`. Of several pages
 * of one title the note belongs to the first, the board's assistant's before another's; a second note of a title stands alone.
 */
export function withNotebook(pages: Pages, notes: readonly OwnNote[]): Pages {
  if (notes.length === 0) return pages;
  const all = new Map([...pages].map(([key, page]) => [key, { ...page, links: page.links.map((one) => ({ ...one, why: [...one.why] })) }]));
  const titled = new Map<string, KnownPage>();
  for (const page of all.values()) if (page.kind !== 'tile' && !page.of && !titled.has(same(page.title))) titled.set(same(page.title), page);
  const shown = notes.map((note): KnownPage => {
    const page = titled.get(same(note.title));
    if (page && !page.note) {
      page.note = note;
      if (note.day !== null && (page.newest === null || page.newest < note.day)) page.newest = note.day;
      return page;
    }
    const own: KnownPage = { key: noteKey(note.id), set: null, path: note.id, title: note.title, kind: 'note', about: firstWords(note.text), facts: 0, others: 0, newest: note.day, links: [], tiles: [], note };
    all.set(own.key, own);
    if (!page) titled.set(same(note.title), own);
    return own;
  });
  notes.forEach((note, index) => {
    const from = shown[index]!;
    for (const [, title] of note.text.matchAll(LINK)) {
      const to = titled.get(same(title!));
      if (!to || to === from) continue;
      link(from, to, '', null);
      link(to, from, '', null);
    }
  });
  inOrder(all);
  return all;
}
