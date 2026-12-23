// What the parts of the page that show an assistant's notes have in common: the window with everything
// one assistant knows (Knows.tsx), the questions about it (ToCheck.tsx) and the tile that shows it as a
// picture (Memory.tsx). Whose notes these are, what a note says of itself, and what was done to one last.

import { useEffect, useState } from 'react';
import { allPinnedWidgets, farIn, folderByKey, folderName, parseWidgetRef, tileIn, type BoardResponse, type Conversation, type NoteChange, type NoteFactShown, type NotePageResponse, type NoteRun, type PageKind, type Thing } from '@tilee/hub/shared';
import { errorSentence, type BoardClient, type ClientState } from '../client.ts';
import { formatDate, t } from '../i18n/index.ts';
import { shownTitle } from '../tile-names.ts';
import { SpinnerIcon } from './icons.tsx';

/** Whose notes: the key of a tile or a folder, or null for the board's assistant. */
export type SetKey = string | null;

/** What the page calls a set: its tile's or folder's name, else its chat's, else its key. */
export function nameOfSet(state: ClientState, set: string): string {
  const board = state.board;
  const titleOf = (tile: string) => shownTitle(board?.widgets[tile]?.manifest);
  const folder = board ? folderByKey(board.board.pinned, set) : null;
  if (folder) return folderName(folder, titleOf);
  return titleOf(set) ?? state.tileChats?.find((c) => c.widget === set)?.title ?? set;
}

/** Whose notes, where there are several assistants'. */
export const nameOfAssistant = (state: ClientState, set: SetKey): string => (set === null ? t('Board') : nameOfSet(state, set));
/** The conversation with the assistant that has these notes; null before it had one. */
export const conversationOf = (state: ClientState, set: SetKey): Conversation | null => (set === null ? 'assistant' : (state.tileChats?.find((chat) => chat.widget === set)?.conversation ?? null));

/** Asks the assistant that has these notes for something, in the person's words, and shows its chat. */
export async function askAssistant(client: BoardClient, state: ClientState, set: SetKey, text: string): Promise<void> {
  const chat = set === null ? ('assistant' as const) : (await client.openTileChat(set, nameOfSet(state, set))).conversation;
  await client.sendMessage(text, chat);
  client.showConversation(chat);
}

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

/** What a page is about, or that it is a tile, in a word. */
export const pageKind = (kind: PageKind | 'tile'): string => KINDS[kind]();

const KINDS: Record<PageKind | 'tile', () => string> = {
  person: () => t('Person#note'),
  place: () => t('Place#note'),
  plan: () => t('Plan#note'),
  habit: () => t('Habit#note'),
  topic: () => t('Topic#note'),
  tile: () => t('Tile#note'),
};

/** A note's day, which is a date without a time: the same day wherever the page is. */
export function dayText(day: string): string {
  const thisYear = day.startsWith(String(new Date().getFullYear()));
  return formatDate(`${day}T00:00:00Z`, { day: 'numeric', month: 'short', ...(thisYear ? {} : { year: 'numeric' }), timeZone: 'UTC' });
}

/** Where a note comes from, as its assistant wrote it down; null when it does not say. */
export function sourceText(fact: Pick<NoteFactShown, 'source'>, run: NoteRun | undefined, state: ClientState): string | null {
  const { source } = fact;
  if (source === null) return null;
  if (source === 'you') return run ? t('You said so in “{chat}”', { chat: chatName(run.conversation, state) }) : t('You said so');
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
  const theirs = shownTitle(state.board?.widgets[tile]?.manifest) ?? shownTitle(state.shared?.widgets.find((w) => w.ref === tile)?.manifest);
  return ref ? t('From the tile “{title}” of {owner}', { title: theirs ?? ref.name, owner: `@${ref.owner}` }) : t('From the tile “{title}”', { title: nameOfSet(state, tile) });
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
  const line = [...said.sort((a, b) => a.first - b.first).map((one) => one.text).join(' · ')];
  return line.length > THING_MOST ? `${line.slice(0, THING_MOST - 1).join('').trimEnd()}…` : line.join('');
}

function chatName(conversation: Conversation, state: ClientState): string {
  return state.tileChats?.find((c) => c.conversation === conversation)?.title ?? t('Board');
}

/** What was done to the notes last, and how it is undone. */
export interface Done {
  /** `kept`: an answer that left the note as it is; `right`: the note is right whatever the tile says; `asked`: the assistant was asked to do it. */
  what: 'changed' | 'deleted' | 'kept' | 'right' | 'asked';
  undo: (() => Promise<void>) | null;
}

export function Loading() {
  return (
    <p className="field-hint" role="status">
      <SpinnerIcon size={13} /> {t('Loading…')}
    </p>
  );
}

/**
 * Changes a page, or a note on it, and gives the way back: the page as it was right before. That is asked
 * for anew, because an assistant may have noted something on it since it was shown, which "Undo" would
 * take away without a word.
 */
export async function changePage(client: BoardClient, set: SetKey, change: Exclude<NoteChange, { do: 'clear' | 'keep' | 'no-offer' }>): Promise<{ after: NotePageResponse; back: (() => Promise<NotePageResponse>) | null }> {
  const { path } = change;
  const before = (await client.loadNotePage(set, path)).page;
  const after = await client.changeNotes(set, change);
  return { after, back: before && (() => client.changeNotes(set, { do: 'text', path, sha: after.page?.sha ?? null, text: before.text })) };
}

const SAID: Record<Done['what'], () => string> = {
  changed: () => t('That is what its notes say now.'),
  deleted: () => t('It no longer finds this in its notes.'),
  kept: () => t('It stays. You are not asked about it again.'),
  right: () => t('The note stays as it is.'),
  asked: () => t('Your assistant is at it. You can see in the chat what it does.'),
};

/** After a change: what it means for the conversation that goes on, a new one, and the way back. */
export function DoneNotice({ done, conversation, client, onDone }: { done: Done; conversation: Conversation | null; client: BoardClient; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setError(null), [done]);
  // Only what is another one now, or gone, is what a conversation may still go by.
  const remembers = done.what === 'changed' || done.what === 'deleted' ? conversation : null;
  const act = (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    work()
      .then(onDone, (failure: unknown) => setError(errorSentence(failure)))
      .finally(() => setBusy(false));
  };
  return (
    <div className="dialog-notice dialog-notice-action knows-done" role="status" data-testid="knows-done">
      <p>
        {SAID[done.what]()} {remembers !== null && (done.what === 'deleted' ? t('This conversation may still remember it.') : t('This conversation may still remember what was there.'))}
      </p>
      <span className="knows-done-actions">
        {done.undo && (
          <button type="button" className="button button-small" disabled={busy} onClick={() => act(done.undo!)}>
            {t('Undo')}
          </button>
        )}
        {remembers !== null && (
          <button type="button" className="button button-small" disabled={busy} onClick={() => act(() => client.newConversation(remembers))}>
            {t('New conversation')}
          </button>
        )}
      </span>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
