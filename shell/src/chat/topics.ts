// The places to jump to in a conversation: one for each message of the person, and one for each report of a routine that no
// message asked for. Nothing of them is stored: they are the messages that the page holds.

import { formatDate, t } from '../i18n/index.ts';
import type { ChatMessage } from '../server/index.ts';
import { passedRequest } from './answers.ts';

export interface Topic {
  /** The message's id (its element's `data-message`). */
  id: string;
  /** `tick`: a message of one or two words, a small mark without a title that is not pressed. */
  kind: 'question' | 'routine' | 'tick';
  title: string;
  at: string;
  /** A gap before it: a new conversation, or a new day. */
  gap: 'conversation' | 'day' | null;
}

const TITLE_MAX = 60;

function cut(text: string): string {
  if (text.length <= TITLE_MAX) return text;
  const head = text.slice(0, TITLE_MAX);
  const space = head.lastIndexOf(' ');
  return `${(space > TITLE_MAX / 2 ? head.slice(0, space) : head).trimEnd()}…`;
}

const dayOf = (at: string) => new Date(at).toDateString();

/** The mark of what the person wrote; null for a message without words or files. */
function asked({ id, at, text: sent, attachments }: ChatMessage): Omit<Topic, 'gap'> | null {
  // A suggestion passed on to the builder is titled by what it asks.
  const text = passedRequest(sent) ?? sent;
  const line = text.split('\n').find((one) => one.trim())?.trim();
  if (line) return { id, kind: text.trim().split(/\s+/).length <= 2 ? 'tick' : 'question', title: cut(line), at };
  const file = attachments?.[0]?.name;
  return file ? { id, kind: 'question', title: cut(file), at } : null;
}

/** The marks of a conversation, oldest first. */
export function topicsOf(messages: readonly ChatMessage[]): Topic[] {
  /** The runs that have their mark: somebody asked for them, or their report has it. */
  const marked = new Set(messages.flatMap(({ role, run }) => (role === 'user' && run ? [run] : [])));
  const topics: Topic[] = [];
  let isFresh = false;
  for (const message of messages) {
    const { id, at, role, routine, run, notice } = message;
    if (notice === 'conversation') {
      isFresh = topics.length > 0;
      continue;
    }
    let topic = role === 'user' ? asked(message) : null;
    if (role === 'agent' && routine && !(run && marked.has(run))) {
      if (run) marked.add(run);
      topic = { id, kind: 'routine', title: cut(routine.title), at };
    }
    if (!topic) continue;
    const before = topics.at(-1);
    topics.push({ ...topic, gap: isFresh ? 'conversation' : before && dayOf(before.at) !== dayOf(at) ? 'day' : null });
    isFresh = false;
  }
  return topics;
}

/** The headings of the list: over its first entry, and over the one after each gap (a tick, which it leaves out, passes its gap on). */
export function headingsOf(topics: readonly Topic[]): ReadonlyMap<string, 'day' | 'conversation'> {
  const headings = new Map<string, 'day' | 'conversation'>();
  let pending: 'day' | 'conversation' | null = 'day';
  for (const { id, kind, gap } of topics) {
    if (gap && pending !== 'conversation') pending = gap;
    if (kind === 'tick' || !pending) continue;
    headings.set(id, pending);
    pending = null;
  }
  return headings;
}

export function dayText(at: string): string {
  return dayOf(at) === new Date().toDateString() ? t('Today') : formatDate(at, { weekday: 'short', day: 'numeric', month: 'short' });
}

/** When it was said: the day and the time, and for a routine's report that it is one. */
export function whenText({ at, kind }: Topic): string {
  const when = `${dayText(at)}, ${formatDate(at, { timeStyle: 'short' })}`;
  return kind === 'routine' ? `${t('Routine')}, ${when}` : when;
}

export function jumpLabel({ kind, title }: Topic): string {
  return kind === 'routine' ? t('Jump to the routine’s report: {title}', { title }) : t('Jump to: {title}', { title });
}
