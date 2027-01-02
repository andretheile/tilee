// What only the person can decide about their assistants' notes, as the outlines of the notes have it: which questions there
// are, and whether there are enough notes to offer that an assistant looks through them (ToCheck.tsx and TidyOffer.tsx show it).

import type { NoteCheck, NoteChecks, NotesOutline } from '../server/index.ts';
import type { SetKey } from './pages.ts';
import type { Known } from './reader.ts';

/** With more pages than this in one set, the routine that looks through them is offered. */
const MANY_PAGES = 30;

export interface ChecksOfSet {
  set: SetKey;
  checks: NoteChecks;
  /** Pages of which somebody still sees older words: whether they get the new ones is decided on the page. */
  older: { path: string; title: string }[];
}

/** What there is to decide about one assistant's notes; nothing where there is nothing. */
export function checksOf(set: SetKey, { check, older: paths = [], entries }: NotesOutline): ChecksOfSet[] {
  const older = entries.filter((entry) => paths.includes(entry.path)).map(({ path, title }) => ({ path, title }));
  const checks = check ?? { items: [], more: 0, noOffer: false };
  return checks.items.length + checks.more + older.length > 0 ? [{ set, checks, older }] : [];
}

/** What the person has to decide, of each assistant's notes that have anything. */
export const checksIn = (known: Known): ChecksOfSet[] => [...(known.outlines ?? [])].flatMap(([set, outline]) => checksOf(set, outline));

/** One question to the person, and whose notes it is about. */
export interface Question extends NoteCheck {
  key: string;
  set: SetKey;
}

/** One question by what it is about: the same note with other words is another question. */
const questionKey = (set: SetKey, check: NoteCheck): string => [set ?? '', check.why, ...check.notes.flatMap((note) => [note.path, note.sha])].join('\n');

export const checksCount = (sets: readonly ChecksOfSet[]): number => sets.reduce((sum, { checks, older }) => sum + checks.items.length + checks.more + older.length, 0);

export const questionsOf = (sets: readonly ChecksOfSet[]): Question[] => sets.flatMap(({ set, checks }) => checks.items.map((check): Question => ({ ...check, set, key: questionKey(set, check) })));

/** Whether there are enough notes for the offer, by those that were read and the files of the others, and the person did not say no to it. */
export function offersTidying(read: ReadonlyMap<SetKey, NotesOutline>): boolean {
  const board = read.get(null);
  if (!board || board.check.noOffer) return false;
  return [...read.values()].some(({ entries }) => entries.filter((entry) => entry.page).length > MANY_PAGES) || (board.sets ?? []).some(({ key, files }) => !read.has(key) && files > MANY_PAGES);
}
