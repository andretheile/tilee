// The conversations of the person: with the board's assistant, with the builder, and one for each tile chat. They are loaded
// when the chat opens and stay current from then on, whether it is open or not. A run says what it does as it goes.

import { useEffect } from 'react';
import { account, session } from '../entry/index.ts';
import { held, useHeld } from '../parts/held.ts';
import { ask, hear, HubError, kept, whenMissed, type ChatEvent, type ChatMessage, type Conversation, type CurrentRun, type TileChat } from '../server/index.ts';
import { CONVERSATIONS, conversationMode, type ChatMode } from '../shared/index.ts';
import { shownBoard } from './around.ts';
import { noteReport } from './reports.ts';
import { isNewIn, runBegan, runEnded, runsThere, shown } from './shown.ts';

/** One conversation, as the page has it. */
export interface ChatView {
  /** The oldest first. */
  messages: readonly ChatMessage[];
  /** The run that goes, with its answer so far and what it did. */
  run: CurrentRun | null;
  /** So many wait after it. */
  queued: number;
  /** The run that the person asked to stop. */
  stopping: string | null;
}

interface Conversations {
  views: Readonly<Record<Conversation, ChatView>>;
  /** Runs that wait in the one queue of a mode: the board's assistant and all tile chats share theirs. */
  queued: Readonly<Record<ChatMode, number>>;
  /** Why the last try to load one brought nothing. */
  error: unknown;
}

/** Messages the page keeps of one; the hub keeps the last 500 and sends the last 100. */
const MESSAGES_KEPT = 300;
const ACTIVITY_KEPT = 20;

export const conversations = held<Conversations>({ views: {}, queued: { assistant: 0, builder: 0 }, error: null });

export const tileChats = kept('GET /api/chat/tiles');
export const tileChatsNow = (): readonly TileChat[] => tileChats.get().value?.tileChats ?? [];
const all = (): Conversation[] => [...CONVERSATIONS, ...tileChatsNow().map((one) => one.conversation)];

/** What the page has of a conversation; null until it is loaded. */
export const viewOf = (conversation: Conversation): ChatView | null => conversations.get().views[conversation] ?? null;
/** The person opened the chat on this page: what is new from then on is loaded too. */
const wasOpened = (): boolean => viewOf('assistant') !== null;

function show(conversation: Conversation, view: ChatView): void {
  const now = conversations.get();
  conversations.set({ ...now, views: { ...now.views, [conversation]: view } });
}

function waitIn(conversation: Conversation, queued: number): void {
  const now = conversations.get();
  conversations.set({ ...now, queued: { ...now.queued, [conversationMode(conversation)]: queued } });
}

/** Puts a message at the end of its conversation, once, however the page heard of it. Says whether it was new. */
export function add(message: ChatMessage): boolean {
  const view = viewOf(message.conversation);
  if (!view || view.messages.some((other) => other.id === message.id)) return false;
  show(message.conversation, { ...view, messages: [...view.messages, message].slice(-MESSAGES_KEPT) });
  return true;
}

const FAILED: ReadonlySet<string | undefined> = new Set(['failed', 'auth', 'unavailable']);

export async function load(conversation: Conversation): Promise<void> {
  try {
    const { messages, run, queued, queuedInMode } = await ask('GET /api/chat', { query: { conversation } });
    const before = viewOf(conversation);
    const went = before ? (before.run?.origin === 'routine' ? undefined : before.run?.id) : shown.get().runs[conversation];
    show(conversation, { messages, run, queued, stopping: before?.stopping && run?.id === before.stopping ? before.stopping : null });
    waitIn(conversation, queuedInMode);
    conversations.set({ ...conversations.get(), error: null });
    runsThere(conversation, null);
    // The run this page last heard of ended while it was cut off: its last message tells how.
    if (went === undefined || run?.id === went) return;
    const last = messages.findLast((message) => message.run === went && message.role !== 'user' && !message.routine);
    if (last && last.notice !== 'cancelled') runEnded(conversation, !FAILED.has(last.notice));
  } catch (error) {
    // A tile chat removed meanwhile (in another tab, say) is no error here: the list says it went.
    if (error instanceof HubError && error.code === 'unknown_tile_chat') return;
    conversations.set({ ...conversations.get(), error });
  }
}

/** Every conversation, as the chat opens: the tile chats first, then what is in each. */
export async function loadAll(): Promise<void> {
  await tileChats.load();
  await Promise.all(all().map(load));
}

/** Loads one that the page may not have. */
export const loadOnce = async (conversation: Conversation): Promise<void> => (viewOf(conversation) ? undefined : load(conversation));

/** Asks a run to stop. The conversation shows that at once, and takes it back if it could not be asked. */
export async function stop({ id, conversation }: Pick<CurrentRun, 'id' | 'conversation'>): Promise<void> {
  const view = viewOf(conversation);
  if (view?.run?.id === id) show(conversation, { ...view, stopping: id });
  try {
    await ask('POST /api/chat/runs/{run}/cancel', { run: id });
  } catch (error) {
    const now = viewOf(conversation);
    if (now?.stopping === id) show(conversation, { ...now, stopping: null });
    // A run that just ended needs no stopping.
    if (!(error instanceof HubError && error.code === 'run_ended')) throw error;
  }
}

/** Begins a conversation anew: the next message starts fresh, and the earlier ones stay. */
export async function beginAnew(conversation: Conversation): Promise<void> {
  await ask('POST /api/chat/new', { body: { conversation } });
}

/** A routine's answer is a report for the person, unless the routine keeps a tile current: that tile shows what it brought. */
function heardMessage(message: ChatMessage): void {
  const { conversation, role, routine, at } = message;
  if (role === 'agent' && routine && !Object.values(shownBoard.get()?.widgets ?? {}).some((tile) => tile.routine?.id === routine.id)) noteReport(conversation, at);
  if (add(message)) return isNewIn(conversation);
  // A tile chat this page has not loaded yet (opened in another tab, say).
  if (viewOf(conversation) || conversation === shown.get().tab || !wasOpened()) return;
  isNewIn(conversation);
  void tileChats.load();
}

function heardProgress({ conversation, run: id, event }: Extract<ChatEvent, { event: unknown }>): void {
  const view = viewOf(conversation);
  if (!view) return runsThere(conversation, id);
  const { run } = view;
  if (run?.id !== id) return;
  if (event.type === 'text') return show(conversation, { ...view, run: { ...run, text: run.text + event.text } });
  if (event.type === 'waits') return show(conversation, { ...view, run: { ...run, before: event.before ?? undefined } });
  if (event.label === run.activity.at(-1)) return;
  // Each line keeps its code, so that it reads in the page's language.
  const said = run.activitySaid ?? run.activity.map(() => null);
  show(conversation, { ...view, run: { ...run, activity: [...run.activity, event.label].slice(-ACTIVITY_KEPT), activitySaid: [...said, event.labelSaid ?? null].slice(-ACTIVITY_KEPT) } });
}

function heardRun({ conversation, run, queued, queuedInMode }: Extract<ChatEvent, { queued: number }>): void {
  const { status } = run;
  if (run.origin !== 'routine') {
    if (status === 'queued' || status === 'running') runBegan(conversation);
    if (status === 'done' || status === 'failed') runEnded(conversation, status === 'done');
  }
  const view = viewOf(conversation);
  if (!view) return runsThere(conversation, status === 'running' ? run.id : null);
  waitIn(conversation, queuedInMode);
  const goes = view.run?.id === run.id;
  if (status !== 'running') return show(conversation, { ...view, queued, ...(goes && { run: null, stopping: null }) });
  show(conversation, { ...view, queued, run: goes ? { ...view.run!, ...run } : { ...run, text: '', activity: [], activitySaid: [] } });
  // A routine that starts by itself is news in a conversation the person is not looking at.
  if (!goes && run.origin === 'routine') isNewIn(conversation);
}

hear<ChatEvent>('chat', (event) => {
  if ('message' in event) heardMessage(event.message);
  else if ('event' in event) heardProgress(event);
  else heardRun(event);
});

whenMissed(() => {
  // A run that went in a conversation not loaded yet may have ended meanwhile: loading it tells.
  const known = all().filter((conversation) => viewOf(conversation));
  for (const conversation of new Set([...known, ...Object.keys(shown.get().runs)])) void load(conversation);
});

// The person has the builder again: what was said there meanwhile.
let hadNone = session.get().noBuilder;
session.subscribe(() => {
  const { noBuilder } = session.get();
  if (account.get().value && hadNone && !noBuilder && wasOpened()) void load('builder');
  hadNone = noBuilder;
});

/** Only these conversations are there. */
export function forgetOthers(there: ReadonlySet<Conversation>): void {
  const now = conversations.get();
  conversations.set({ ...now, views: Object.fromEntries(Object.entries(now.views).filter(([conversation]) => there.has(conversation))) });
}

/** Whether the person ever wrote in a conversation; undefined while not known. It is loaded while `wanted`. */
export function useHasWritten(conversation: Conversation, wanted: boolean): boolean | undefined {
  const view = useHeld(conversations).views[conversation];
  const isMissing = wanted && !view;
  useEffect(() => {
    if (isMissing) void load(conversation);
  }, [isMissing, conversation]);
  return view?.messages.some(({ role }) => role === 'user');
}
