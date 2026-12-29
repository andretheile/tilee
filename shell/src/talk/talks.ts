// The person's conversations with the server's own model: the list of them, the ones that were open on this page, and the
// answer that is being written. The hub writes an answer whether a page is there or not, and tells every page of the person
// each piece of it, so that a conversation goes on where another device left it.

import { held, useHeld } from '../parts/held.ts';
import { store } from '../parts/store.ts';
import { ask, askOnce, hear, HubError, kept, whenMissed, type TalkAnswer, type TalkLine } from '../server/index.ts';

/** What the hub tells of a conversation: a line that was added, a piece of the answer that is being written, or why there is none. */
type News = { talk: string } & ({ line: TalkLine } | { writes: TalkAnswer & { at: number } } | { failed: { code: string; message: string; status: number } });

/** A conversation as this page has it. */
export interface Open {
  readonly lines: readonly TalkLine[];
  /** The answer that is on its way. */
  readonly writes: TalkAnswer | null;
  /** Why the last question has no answer, as far as this page heard it. */
  readonly failed: unknown;
  /** Why it could not be loaded. */
  readonly error: unknown;
  readonly isLoaded: boolean;
}

const NOTHING: Open = { lines: [], writes: null, failed: null, error: null, isLoaded: false };

/** The list, and what this page has to know of the server's model. */
export const talks = kept('GET /api/talks');

const open = held<Readonly<Record<string, Open>>>({});

export const useOpen = (talk: string): Open => useHeld(open)[talk] ?? NOTHING;

/** Whether the next questions are to be thought about first. It belongs to the page, not to a conversation. */
export const thinks = store(false);

function change(talk: string, to: (now: Open) => Open): void {
  const now = open.get();
  open.set({ ...now, [talk]: to(now[talk] ?? NOTHING) });
}

const added = (lines: readonly TalkLine[], line: TalkLine): readonly TalkLine[] => (lines.some(({ id }) => id === line.id) ? lines.map((one) => (one.id === line.id ? line : one)) : [...lines, line]);

/** Loads a conversation, the first time or once more. */
export async function load(talk: string): Promise<void> {
  try {
    const { lines, writes = null } = await ask('GET /api/talks/{talk}', { talk });
    change(talk, ({ failed }) => ({ lines, writes, failed: lines.at(-1)?.role === 'person' ? failed : null, error: null, isLoaded: true }));
  } catch (error) {
    change(talk, (now) => ({ ...now, error }));
  }
}

hear<News>('talk', (news) => {
  const now = open.get()[news.talk];
  // Nobody opened it here: it is loaded when somebody does.
  if (!now?.isLoaded) return;
  if ('line' in news) change(news.talk, (all) => ({ ...all, lines: added(all.lines, news.line), failed: null, writes: news.line.role === 'answer' ? null : all.writes }));
  else if ('failed' in news) {
    const { message, code, status } = news.failed;
    change(news.talk, (all) => ({ ...all, writes: null, failed: new HubError(message, code, status) }));
  }
  else {
    const { at, text, state } = news.writes;
    const before = now.writes?.text ?? '';
    // A piece went past this page.
    if (at > before.length) return void load(news.talk);
    change(news.talk, (all) => ({ ...all, failed: null, writes: { state, text: before.slice(0, at) + text } }));
  }
});

whenMissed(() => {
  for (const [talk, { isLoaded }] of Object.entries(open.get())) if (isLoaded) void load(talk);
});

const newId = (): string => Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, '0')).join('');

/** Asks something, in a new conversation without `talk`. The answer is the conversation it is in; `onIts` hears it before anything is sent. */
export async function say(text: string, talk: string | null, onIts: (talk: string) => void): Promise<void> {
  const [id, to] = [newId(), talk ?? newId()];
  // It stands there at once. The hub's own line takes its place.
  change(to, (now) => ({ ...now, isLoaded: true, error: null, failed: null, lines: added(now.lines, { id, role: 'person', text, at: new Date().toISOString() }), writes: { state: 'waits', text: '' } }));
  onIts(to);
  try {
    await ask('POST /api/talks/{talk}/lines', { talk: to, body: { id, text, thinks: thinks.get() } });
  } catch (error) {
    change(to, (now) => ({ ...now, lines: now.lines.filter((line) => line.id !== id), writes: null, failed: error }));
    throw error;
  }
}

/** Asks for another answer to the last question. */
export async function again(talk: string): Promise<void> {
  change(talk, (now) => ({ ...now, failed: null, lines: now.lines.at(-1)?.role === 'answer' ? now.lines.slice(0, -1) : now.lines, writes: { state: 'waits', text: '' } }));
  try {
    await askOnce('POST /api/talks/{talk}/again', { talk, body: { thinks: thinks.get() } });
  } catch (error) {
    await load(talk);
    change(talk, (now) => ({ ...now, failed: error }));
  }
}

/** The answer ends as far as it is. */
export const stop = (talk: string): Promise<unknown> => askOnce('POST /api/talks/{talk}/stop', { talk }).catch(() => load(talk));

export async function rename(talk: string, title: string): Promise<void> {
  await ask('PATCH /api/talks/{talk}', { talk, body: { title } });
  talks.change((all) => ({ ...all, talks: all.talks.map((one) => (one.id === talk ? { ...one, title } : one)) }));
}

export async function remove(talk: string): Promise<void> {
  await ask('DELETE /api/talks/{talk}', { talk });
  talks.change((all) => ({ ...all, talks: all.talks.filter(({ id }) => id !== talk) }));
}
