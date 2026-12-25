// A question to the people who have a tile (crates/sharing/src/asks): its text and answers as they are kept, and
// what the change it may carry says for a person, before the press and after. The hub and the page use
// the same, so that what the window shows is what is sent.
//
// A text here is somebody's own words, or a tile's, and is shown as text and never followed.

import { codePoints, CONTROL_OR_BIDI } from './text.ts';
import type { ItemChange, PlainValue } from './item-change.ts';

/** What a thing in a tile is called by: its text or name, else its day. */
const NAME_KEYS = ['text', 'title', 'name', 'label', 'date', 'day'] as const;
const NAME_MAX = 60;
const NOT_IN_A_LINE = new RegExp(`(?:${CONTROL_OR_BIDI.source}|[\\s\\p{Cf}\\p{Cs}])+`, 'gu');

/** A text as one line: without what draws nothing or turns the direction, each run of space one space. */
function askLine(text: string): string {
  return text.normalize('NFC').replace(NOT_IN_A_LINE, ' ').trim();
}

/** One line of at most `max` characters; null when it is empty or longer. */
export function askText(text: string, max: number): string | null {
  const line = askLine(text);
  return line === '' || codePoints(line) > max ? null : line;
}

/** Whether an answer is the plain yes or no, in either language. */
export const isPlainYes = (answer: string): boolean => /^(?:yes|ja)$/i.test(answer);
export const isPlainNo = (answer: string): boolean => /^(?:no|nein)$/i.test(answer);

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** What the thing a change is about is called in the tile's contents; '' when it is not there or has no name. */
export function changedItemName(data: unknown, change: Pick<ItemChange, 'list' | 'id'>): string {
  const list = isObject(data) && Object.hasOwn(data, change.list) ? data[change.list] : null;
  if (!Array.isArray(list)) return '';
  const item: unknown = list.find((one) => isObject(one) && Object.hasOwn(one, 'id') && String(one.id) === change.id);
  if (!isObject(item)) return '';
  for (const key of NAME_KEYS) {
    const value = Object.hasOwn(item, key) ? item[key] : null;
    if (typeof value !== 'string') continue;
    const line = Array.from(askLine(value.slice(0, 1000)));
    if (line.length > 0) return line.length > NAME_MAX ? `${line.slice(0, NAME_MAX - 1).join('')}…` : line.join('');
  }
  return '';
}

/** The keys a change gives a value, and the values; a key inside a list of the thing as `done.by`. */
export function changedValues(change: ItemChange): [string, PlainValue][] {
  if (change.set) return Object.entries(change.set);
  return Object.entries(change.add ?? {}).flatMap(([key, entry]) => Object.entries(entry).map(([inner, value]): [string, PlainValue] => [`${key}.${inner}`, value]));
}
