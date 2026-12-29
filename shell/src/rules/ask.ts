// A question to the people who have a tile (crates/sharing/src/asks): its text and answers as they are kept, and
// what the change it may carry says for a person, before the press and after. The hub and the page use
// the same, so that what the window shows is what is sent.
//
// A text here is somebody's own words, or a tile's, and is shown as text and never followed.

import { codePoints, CONTROL_OR_BIDI } from './text.ts';
import type { ItemChange, PlainValue } from './item-change.ts';

/** A question's text and an answer's, in characters. */
export const ASK_TEXT_MAX = 160;
export const ASK_ANSWER_MAX = 40;
/** What somebody wishes for in a tile, in characters (crates/sharing/src/wishes.rs). */
export const WISH_MAX = 300;
/** So many answers a question offers. */
export const ASK_ANSWERS_MIN = 2;
export const ASK_ANSWERS_MAX = 5;
/** One question goes to at most this many people. */
export const ASK_PEOPLE_MAX = 30;
/** `need` of a question that is settled once everyone has answered. */
export const ASK_NEED_ALL = 0;
/** At most this many open questions per tile. */
export const ASK_OPEN_MAX = 10;
/** One person sends at most this many questions a day, and this many to one and the same person. */
export const ASKS_PER_DAY = 20;
export const ASKS_PER_DAY_TO_ONE = 10;
/** A question without a time ends after this many days; a time lies at most this many ahead. */
export const ASK_DAYS = 14;
export const ASK_DAYS_MAX = 90;

/**
 * An open question of the tile as the tile's page is told (`board.asks`): numbers, and by name only
 * who said yes to showing their name in this tile. Never whether the person looking was asked.
 */
export interface TileAsk {
  id: string;
  text: string;
  answers: string[];
  need: number | 'all';
  until: string;
  asked: number;
  counts: number[];
  named: { id: string; name: string; answer: number }[];
  /** The place in the tile's contents its first yes is entered at; null without one. */
  change: { list: string; id: string } | null;
}

/** A tile's open questions as its page is told them, and whether the person looking may ask here. */
export interface FrameAsks {
  asks: TileAsk[];
  can: boolean;
}

/** What `board.ask` hands to the page, which shows it in its own window and asks nobody by itself. */
export interface TileAskRequest {
  text: string;
  answers?: string[];
  need?: number | 'all';
  until?: string;
  change?: unknown;
}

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
