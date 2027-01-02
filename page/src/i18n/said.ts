// What the hub and the runner say to a person, in the page's language. Such a sentence comes as its
// English text and, beside it, `xSaid`: a code and its values. A page in German shows its own sentence
// for the code (said-table.ts), made with `t` like every other sentence of the
// page, and the English text for a code it does not know (a hub or a runner newer than the page),
// for a sentence that came without a code (a stored one, or one of a runner that sends none), and
// for one whose values do not fill its places. No sentence is ever recognised by its English words.

import { CHAT_COMMANDS, type Said } from '../shared/index.ts';
import { language, saidSentences, t } from './index.ts';
import type { Values } from './said-table.ts';

/** What the suggestions under the input say about each of the hub's chat commands; `/help` lists them too. */
export const COMMAND_TEXT: Record<(typeof CHAT_COMMANDS)[number]['name'], () => string> = {
  '/model': () => t('Sets the model of this conversation, or shows it'),
  '/effort': () => t('Sets the thinking level of this conversation, or shows it'),
  '/web': () => t('Sets how much internet the assistant has, or shows it'),
  '/new': () => t('The next message starts a new conversation'),
  '/stop': () => t('Stops the run that is going here'),
  '/help': () => t('Lists these commands'),
};

const PLACE = /\{[a-zA-Z][a-zA-Z0-9]*\}/;
const DEPTH_MAX = 3;

/**
 * The page's words for `said`, or null when it lacks the code of it or of a sentence inside it, or
 * the said is not one (the hub checks every said, saidOf; the page does not count on it). Only the
 * table's own codes count: a code such as "constructor" finds nothing.
 */
function render(said: unknown, depth: number): string | null {
  if (depth > DEPTH_MAX || !said || typeof said !== 'object' || Array.isArray(said)) return null;
  const { code, values: given } = said as { code?: unknown; values?: unknown };
  const sentences = saidSentences();
  if (typeof code !== 'string' || !sentences || !Object.hasOwn(sentences, code)) return null;
  const sentence = sentences[code];
  if (!sentence) return null;
  if (given !== undefined && (!given || typeof given !== 'object' || Array.isArray(given))) return null;
  const values: Values = {};
  for (const [name, value] of Object.entries(given ?? {})) {
    if (Object.hasOwn(Object.prototype, name)) return null;
    if (typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) values[name] = value;
    else {
      const inner = render(value, depth + 1);
      if (inner === null) return null;
      values[name] = inner;
    }
  }
  const out = sentence(values);
  // A place left without its value: the said is not the one this page knows.
  return typeof out !== 'string' || PLACE.test(out) ? null : out;
}

/**
 * A sentence of the hub or the runner in the page's language: its code's sentence, else its English
 * text. An English page shows the text as it came, which is the same sentence (said.test.ts).
 */
export function saidText(text: string, said: Said | null | undefined): string {
  if (!said || language() === 'en') return text;
  return render(said, 0) || text;
}

/**
 * A sentence the page keeps in its state and shows later: the hub's or the runner's text with its
 * said, or one of the page's own, as a function, so that it is read in the language of the moment
 * it is shown, also after a switch of the language.
 */
export type Told = { text: string; said?: Said | null } | (() => string);

/** What a kept sentence says now, in the page's language. */
export function toldText(told: Told): string {
  return typeof told === 'function' ? told() : saidText(told.text, told.said);
}
