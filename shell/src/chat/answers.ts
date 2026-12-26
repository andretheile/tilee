// What the page reads out of a conversation: which message belongs to what, and what can still be done about it.

import type { ChatMessage } from '../server/index.ts';
import type { ChatView } from './conversations.ts';

/** The first line of a request the assistant passes to the builder: words for the AI, in English. */
const SUGGESTION_PREFIX = 'Suggested by the assistant:\n\n'; // i18n-ignore

/** What the builder reads of the assistant's suggestion. */
export const passedText = (request: string): string => `${SUGGESTION_PREFIX}${request}`;
/** The request in a message that passed one on; null for any other message. */
export const passedRequest = (text: string): string | null => (text.startsWith(SUGGESTION_PREFIX) ? text.slice(SUGGESTION_PREFIX.length) : null);

/** The last message of each run, by the run. */
export function lastOfRuns(messages: readonly ChatMessage[]): ReadonlyMap<string, string> {
  return new Map(messages.flatMap(({ run, role, id }) => (run && role !== 'user' ? [[run, id] as const] : [])));
}

/** Whether no later answer names the same thing: a tile, a look or a key, where `names` has them. */
export function isLastWith(messages: readonly ChatMessage[], message: ChatMessage, names: (of: ChatMessage) => readonly string[] | undefined, name: string): boolean {
  return messages.findLast((other) => other.role === 'agent' && names(other)?.includes(name))?.id === message.id;
}

/** The queue keeps the order of the messages: the person's last ones are those that wait. */
export function waitingIn({ messages, queued, run }: ChatView): ReadonlySet<string> {
  if (queued === 0) return new Set();
  return new Set(
    messages
      .filter((message) => message.role === 'user' && message.run !== run?.id)
      .slice(-queued)
      .map(({ id }) => id),
  );
}

const DID_NOT_WORK: ReadonlySet<string | undefined> = new Set(['failed', 'unavailable', 'auth']);

/** The person's requests that failed while nothing was answered since, by the notice that says so: each can go again as it was. */
export function failedRequests(messages: readonly ChatMessage[]): ReadonlyMap<string, ChatMessage> {
  const answered = messages.findLastIndex(({ role, notice }) => role === 'agent' || notice === 'conversation');
  const failed = new Map<string, ChatMessage>();
  for (const { id, run, routine, notice } of messages.slice(answered + 1)) {
    if (!run || routine || !DID_NOT_WORK.has(notice)) continue;
    const at = messages.findIndex((message) => message.role === 'user' && message.run === run);
    const request = messages[at];
    // Sent again already: the newer one says how it went.
    if (request && !messages.slice(at + 1).some((message) => message.role === 'user' && message.text === request.text)) failed.set(id, request);
  }
  return failed;
}

/**
 * The answer under which the next steps stand: the newest one, while nothing newer was said there (a notice is not said).
 * `isLong`: the conversation has grown long, and none was begun anew since.
 */
export function newestAnswer(messages: readonly ChatMessage[]): { message: ChatMessage; isLong: boolean } | null {
  const at = messages.findLastIndex(({ role }) => role !== 'notice');
  const message = messages[at];
  if (message?.role !== 'agent') return null;
  return { message, isLong: message.long === true && !messages.slice(at).some(({ notice }) => notice === 'conversation') };
}

/** The request that a run answers, as long as it is there. */
export const requestOf = (messages: readonly ChatMessage[], run: string | null): string | null => (run === null ? null : (messages.find((message) => message.role === 'user' && message.run === run)?.text ?? null));

