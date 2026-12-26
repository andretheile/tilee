// What the notes ask of the hub, and the news of them. No note is kept here, but for the page that the person changed
// last: whoever shows notes asks for them, and they are gone from the page with it.

import { useSyncExternalStore } from 'react';
import { ask, hear, whenSignedOut, type AssistantWish, type NoteChange, type NotePage, type NotePageShown, type NotesFromOthers, type NotesOutline, type ShownAnswer, type ShownNotes } from '../server/index.ts';
import { tileOfConversation, type ChatEvent } from '../shared/index.ts';
import type { SetKey } from './pages.ts';
import type { NotesClient, NotesNews } from './reader.ts';

let news: NotesNews | null = null;
/** How often the hub said that who sees what is another one now. */
let shownStamp = 0;
const hearers = new Set<() => void>();

const tell = () => {
  for (const hearer of [...hearers]) hearer();
};
const subscribe = (hearer: () => void): (() => void) => {
  hearers.add(hearer);
  return () => void hearers.delete(hearer);
};
const changed = (what: NotesNews) => {
  news = what;
  tell();
};

// Whatever an assistant wrote down is in its files when its run has ended: a tile's or a folder's in its own notes and
// in no others, the board's perhaps in anybody's.
hear<ChatEvent>('chat', (event) => {
  if (!('run' in event) || typeof event.run !== 'object' || event.run.status === 'queued' || event.run.status === 'running') return;
  changed({ set: tileOfConversation(event.conversation ?? 'builder') ?? undefined });
});
hear('shown-notes', () => {
  shownStamp += 1;
  tell();
});
whenSignedOut(() => {
  news = null;
});

/** What may have changed the notes last; null until something did. */
export const useNews = (): NotesNews | null => useSyncExternalStore(subscribe, () => news);

/** Another number whenever who sees what may be another one: what the person shows, and what is shown to them. */
export const useShownStamp = (): number => useSyncExternalStore(subscribe, () => shownStamp);
export const shownStampNow = (): number => shownStamp;

/** One set of notes: a tile's or a folder's by its key, the board's for null. */
export const loadNotes = async (set: SetKey): Promise<NotesOutline> => (await ask('POST /api/notes/list', { body: { set } })).outline;

export const loadNotePage = (set: SetKey, path: string): Promise<NotePage> => ask('POST /api/notes/page', { body: { set, path } });

/** For the reader (reader.ts), which is told of the news as any store tells. */
export const notesClient: NotesClient = { getState: () => ({ notesNews: news }), subscribe, loadNotes, loadNotePage };

/** Changes a page; refused with `notes_changed` when it is another one now, which the error's details then hold. */
export async function changeNotes(set: SetKey, change: NoteChange): Promise<NotePage> {
  const now = await ask('POST /api/notes/change', { body: { set, change } });
  changed('path' in change ? { set, page: { path: change.path, now } } : { set });
  return now;
}

/**
 * `person` sees these notes of a page, in the words it has here (`shown`): exactly these, or with
 * `beside` these as well as what they see of it already (and its new title and first words, with `head`).
 */
export async function showNotes(set: SetKey, shown: NotePage & { page: NotePageShown }, show: { person: string; facts: string[]; beside?: { head: boolean } }): Promise<NotePage> {
  const { path, sha } = shown.page;
  const { readers } = await ask('POST /api/notes/show', { body: { set, path, sha, ...show } });
  const now = { ...shown, readers };
  // Whether somebody still sees older words stands with the notes, which are read again.
  changed({ set, page: { path, now } });
  return now;
}

/** `person` sees a note no more, or with a page's id all of that page; null is everything. It needs no workspace. */
export async function unshowNotes(person: string, entry: string | null, set?: SetKey): Promise<void> {
  await ask('POST /api/notes/unshow', { body: { person, entry } });
  changed({ set });
}

/** Whom the person shows notes to, and whom else they know. */
export const loadShownNotes = (): Promise<ShownNotes> => ask('GET /api/notes/shown');

/** What others show the person of their notes, and who asks to. */
export const loadNotesFromOthers = (): Promise<NotesFromOthers> => ask('GET /api/shown-notes');

export const answerShownNotes = (owner: string, answer: ShownAnswer): Promise<NotesFromOthers> => ask('PUT /api/shown-notes/{owner}', { owner, body: { answer } });

export const loadWishes = async (): Promise<AssistantWish[]> => (await ask('GET /api/notes/wishes')).wishes;

/** How an assistant should be, in the person's words; an empty text takes them away. */
export const setWish = async (set: SetKey, text: string): Promise<AssistantWish[]> => (await ask('PUT /api/notes/wish', { body: { set, text } })).wishes;
