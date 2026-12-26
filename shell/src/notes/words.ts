// What the notes are called and say of themselves, wherever they are shown: whose they are, what a page is about, where a
// note comes from, and its day.

import { allPinnedWidgets, folderByKey, folderName, parseWidgetRef, type BoardResponse, type Conversation } from '../shared/index.ts';
import { formatDate, t } from '../i18n/index.ts';
import { tileIn, type Thing } from '../rules/note-tiles.ts';
import type { NoteFactShown, NoteRun, PageKind } from '../server/index.ts';
import { shownTitle } from '../tile/index.ts';
import { farIn, type SetKey } from './pages.ts';
import type { Surroundings } from './surroundings.ts';

type Around = Pick<Surroundings, 'board' | 'tileChats' | 'titleOfShared'>;

/** What the page calls a set: its tile's or folder's name, else its chat's, else its key. */
export function nameOfSet({ board, tileChats }: Around, set: string): string {
  const titleOf = (tile: string) => shownTitle(board?.widgets[tile]?.manifest);
  const folder = board ? folderByKey(board.board.pinned, set) : null;
  if (folder) return folderName(folder, titleOf);
  return titleOf(set) ?? tileChats?.find((c) => c.widget === set)?.title ?? set;
}

/** Whose notes, where there are several assistants'. */
export const nameOfAssistant = (around: Around, set: SetKey): string => (set === null ? t('Board') : nameOfSet(around, set));
/** The conversation with the assistant that has these notes; null before it had one. */
export const conversationOf = ({ tileChats }: Around, set: SetKey): Conversation | null => (set === null ? 'assistant' : (tileChats?.find((chat) => chat.widget === set)?.conversation ?? null));

/**
 * What the assistant finds the page by, in a message to it: the name of its file, which lasts, and no
 * title, which may be somebody else's words.
 */
export const pageName = (path: string): string => path.replace(/\.[a-z]+$/, '').replace(/[^\p{L}\p{N}._-]+/gu, ' ').trim().slice(0, 60);

/**
 * The tiles a note can lead to, by their names: those on the person's board, folders and all, while they
 * are there. A tile that somebody no longer shares is none of them.
 */
export function tilesOnBoard(board: BoardResponse | null): ReadonlyMap<string, string> {
  const tiles = new Map<string, string>();
  for (const name of board ? allPinnedWidgets(board.board.pinned) : []) {
    const manifest = board!.widgets[name]?.manifest;
    if (manifest && manifest.kind !== 'memory') tiles.set(name, shownTitle(manifest));
  }
  return tiles;
}

/** What a page is about, or that it is a tile or a note of the person's own, in a word. */
export const pageKind = (kind: PageKind | 'tile' | 'note'): string => KINDS[kind]();

const KINDS: Record<PageKind | 'tile' | 'note', () => string> = {
  person: () => t('Person#note'),
  place: () => t('Place#note'),
  plan: () => t('Plan#note'),
  habit: () => t('Habit#note'),
  topic: () => t('Topic#note'),
  tile: () => t('Tile#note'),
  note: () => t('Your note'),
};

/** A note's day, which is a date without a time: the same day wherever the page is. */
export function dayText(day: string): string {
  const thisYear = day.startsWith(String(new Date().getFullYear()));
  return formatDate(`${day}T00:00:00Z`, { day: 'numeric', month: 'short', ...(thisYear ? {} : { year: 'numeric' }), timeZone: 'UTC' });
}

/** Where a note comes from, as its assistant wrote it down; null when it does not say. */
export function sourceText(fact: Pick<NoteFactShown, 'source'>, run: NoteRun | undefined, around: Around): string | null {
  const { source } = fact;
  if (source === null) return null;
  if (source === 'you') return run ? t('You said so in “{chat}”', { chat: chatName(run.conversation, around) }) : t('You said so');
  if (source === 'corrected') return t('You corrected it');
  if (source === 'mail') return t('From a mail');
  if (source === 'calendar') return t('From your calendar');
  if (source === 'web') return t('From a web page');
  const far = farIn(source);
  if (far) return t('From the notes of {owner}', { owner: `@${far.owner}` });
  const at = source.indexOf(':');
  const [kind, name] = [source.slice(0, at), source.slice(at + 1)];
  if (kind === 'service') return t('From {name}', { name });
  if (kind === 'table') return t('From the table “{name}”', { name });
  if (kind === 'file') return t('From the file “{name}”', { name });
  const tile = tileIn(source)?.tile ?? name;
  const ref = parseWidgetRef(tile);
  const theirs = shownTitle(around.board?.widgets[tile]?.manifest) ?? around.titleOfShared(tile);
  return ref ? t('From the tile “{title}” of {owner}', { title: theirs ?? ref.name, owner: `@${ref.owner}` }) : t('From the tile “{title}”', { title: nameOfSet(around, tile) });
}

function chatName(conversation: string, { tileChats }: Around): string {
  return tileChats?.find((c) => c.conversation === conversation)?.title ?? t('Board');
}

const NAMES_FIRST = ['text', 'title', 'name', 'label'];
const THING_MOST = 160;
/** What says nothing to a person: which other thing this one belongs to, and a colour. */
const NOT_SAID = /(?:^id|Ids?|_ids?|colou?r)$/;
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g;

/** What one thing in a tile holds, as a line: its name, then its other plain values, days in the person's form. */
export function thingText(thing: Thing): string {
  const said = Object.entries(thing).flatMap(([key, value]): { first: number; text: string }[] => {
    if (NOT_SAID.test(key)) return [];
    const plain = Array.isArray(value) && value.every((one) => typeof one === 'string') ? value.join(', ') : value;
    const first = NAMES_FIRST.includes(key) ? NAMES_FIRST.indexOf(key) : NAMES_FIRST.length;
    if (typeof plain === 'number') return [{ first, text: String(plain) }];
    const words = plain === true ? `${key} ✓` : plain;
    if (typeof words !== 'string') return [];
    const text = /^\d{4}-\d{2}-\d{2}$/.test(words) && !Number.isNaN(Date.parse(words)) ? dayText(words) : words.slice(0, 2 * THING_MOST).replace(HIDDEN, ' ').trim();
    return text ? [{ first, text }] : [];
  });
  const line = [...said.sort((a, b) => a.first - b.first).map((one) => one.text).join(', ')];
  return line.length > THING_MOST ? `${line.slice(0, THING_MOST - 1).join('').trimEnd()}…` : line.join('');
}
