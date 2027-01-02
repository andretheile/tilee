// Which conversation the chat shows and whether it is open, and what there is to say of the conversations that it does not
// show: something new in one, a run that goes, and how the person's last run ended.

import { session } from '../entry/index.ts';
import { held } from '../parts/held.ts';
import type { Conversation } from '../server/index.ts';
import { DEFAULT_CONVERSATION } from '../shared/index.ts';

interface Shown {
  isOpen: boolean;
  /** The conversation that it shows, or will when it opens. */
  tab: Conversation;
  /** The conversations in which something happened while another one was shown. */
  unseen: ReadonlySet<Conversation>;
  /** The runs that go in conversations this page has not loaded, by the conversation: it was loaded again while the AI worked. */
  runs: Readonly<Record<Conversation, string>>;
  /** The last run of the person's that ended while the chat was closed, and whether it left an answer; until the chat opens. */
  ended: { conversation: Conversation; ok: boolean } | null;
  /** Why the chat of a tile or a folder that somebody asked for could not be opened. */
  notOpened: unknown;
  /** The message that is to come into view, until it did. */
  message: { conversation: Conversation; id: string } | null;
  /** Counts how often somebody outside the chat asked for it to open. */
  asked: number;
}

export const shown = held<Shown>({ isOpen: false, tab: DEFAULT_CONVERSATION, unseen: new Set(), runs: {}, ended: null, notOpened: null, message: null, asked: 0 });

function change(to: Partial<Shown>): void {
  const now = shown.get();
  if (Object.entries(to).some(([key, value]) => !Object.is(value, now[key as keyof Shown]))) shown.set({ ...now, ...to });
}

function without<T>(record: Readonly<Record<Conversation, T>>, conversation: Conversation): Readonly<Record<Conversation, T>> {
  const { [conversation]: _, ...others } = record;
  return others;
}

/** Shows a conversation: nothing in it is new any more. */
export function choose(conversation: Conversation): void {
  const { unseen } = shown.get();
  change({ tab: conversation, unseen: new Set([...unseen].filter((other) => other !== conversation)), notOpened: null });
}

export function openedOrClosed(isOpen: boolean): void {
  change(isOpen ? { isOpen, ended: null } : { isOpen });
}

/** Something happened in a conversation: it is new to the person unless it is the one that is shown. */
export function isNewIn(conversation: Conversation): void {
  const { tab, unseen } = shown.get();
  if (conversation !== tab && !unseen.has(conversation)) change({ unseen: new Set([...unseen, conversation]) });
}

/** The run that goes in a conversation this page has not loaded, or none. */
export function runsThere(conversation: Conversation, run: string | null): void {
  const { runs } = shown.get();
  if ((runs[conversation] ?? null) !== run) change({ runs: run === null ? without(runs, conversation) : { ...runs, [conversation]: run } });
}

/** The person asked for more in a conversation: what ended there before is no longer the news. */
export function runBegan(conversation: Conversation): void {
  if (shown.get().ended?.conversation === conversation) change({ ended: null });
}

/** A run of the person's ended: the Chat button says so until the chat opens, unless it is open now. */
export function runEnded(conversation: Conversation, ok: boolean): void {
  if (!shown.get().isOpen) change({ ended: { conversation, ok } });
}

/** Asks for the chat to open, on the conversation that it shows. */
export const askToOpen = (): void => change({ asked: shown.get().asked + 1 });

export const couldNotOpen = (why: unknown): void => change({ notOpened: why });

export const bringIntoView = (conversation: Conversation, id: string): void => change({ message: { conversation, id } });
export const isInView = (): void => change({ message: null });

/** Only these conversations are there: the chat goes back to the assistant if it showed another one. */
export function onlyThese(there: ReadonlySet<Conversation>): void {
  const { tab, unseen, runs, ended } = shown.get();
  if ([tab, ...unseen, ...Object.keys(runs), ...(ended ? [ended.conversation] : [])].every((conversation) => there.has(conversation))) return;
  change({
    tab: there.has(tab) ? tab : DEFAULT_CONVERSATION,
    unseen: new Set([...unseen].filter((conversation) => there.has(conversation))),
    runs: Object.fromEntries(Object.entries(runs).filter(([conversation]) => there.has(conversation))),
    ended: ended && there.has(ended.conversation) ? ended : null,
  });
}

// Without the builder the chat shows the assistant.
session.subscribe(() => {
  if (session.get().noBuilder && shown.get().tab === 'builder') choose(DEFAULT_CONVERSATION);
});
