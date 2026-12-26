// What stands in the input of each conversation and was not sent. It stays when the chat closes, however that happens, until
// the person signs out. Other parts of the page put something into it too: nothing of that is sent by itself.

import { held } from '../parts/held.ts';
import { holdReload } from '../parts/page-build.ts';
import type { Conversation } from '../server/index.ts';
import { outbox, whenDelivered } from './sending.ts';
import { choose } from './shown.ts';

export const texts = held<Readonly<Record<Conversation, string>>>({});

/** What the input of a conversation holds: also a message on its way is still what the person wrote. */
export const textIn = (conversation: Conversation): string => texts.get()[conversation] ?? '';

export function write(conversation: Conversation, text: string | ((now: string) => string)): void {
  texts.set({ ...texts.get(), [conversation]: typeof text === 'function' ? text(textIn(conversation)) : text });
}

/** The conversation whose input was written into from elsewhere, until the open chat has seen to it. */
export const putInto = held<{ conversation: Conversation } | null>(null);

/** Shows a conversation with this in its input, in the place of what was there. */
function putIn(conversation: Conversation, text: string): void {
  choose(conversation);
  write(conversation, text);
  putInto.set({ conversation });
}

export const askBuilder = (text: string): void => putIn('builder', text);
export const askAssistant = (text: string = textIn('assistant')): void => putIn('assistant', text);

/** The request that `tellBuilder` began last, as it stands in the builder's input while nothing is added to it. */
const begun = held('');

/**
 * The same from what is one press away on the board: what the person typed there and did not send stays, and `request` goes
 * under it. Only a request that was begun in this way and left as it was makes room for the next one, itself and nothing
 * before it. A message that is on its way already is no draft.
 */
export function tellBuilder(request = ''): void {
  let typed = outbox.get().builder ? '' : textIn('builder').trimEnd();
  if (request) {
    const before = begun.get();
    if (before && (typed === before || typed.endsWith(`\n\n${before}`))) typed = typed.slice(0, -before.length).trimEnd();
    begun.set(request.trimEnd());
  }
  askBuilder(typed && request ? `${typed}\n\n${request}` : typed || request);
}

/** Files for the message of a conversation, until its input has them. */
export const given = held<{ conversation: Conversation; files: readonly File[] } | null>(null);

/** Attaches files to the message of the conversation that shows, with `text` unless something is written there already. */
export function giveFiles(conversation: Conversation, files: readonly File[], text: string): void {
  write(conversation, (now) => now.trim() || text);
  given.set({ conversation, files });
  putInto.set({ conversation });
}

// A message that went by itself leaves the input, unless the person wrote something else meanwhile.
whenDelivered((conversation, text) => {
  if (textIn(conversation).trim() === text) write(conversation, '');
});

// A page with something unsent waits for the person's reload.
holdReload(() => Object.keys(outbox.get()).length > 0 || Object.values(texts.get()).some((text) => text.trim() !== ''));

/** Only these conversations are there. */
export function forgetOthers(there: ReadonlySet<Conversation>): void {
  texts.set(Object.fromEntries(Object.entries(texts.get()).filter(([conversation]) => there.has(conversation))));
}
