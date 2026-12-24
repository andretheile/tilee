// What changed between two contents of a tile, as facts and not as sentences: for each list of
// things, how many were added, removed, ticked, unticked or changed, and the names of the first few.
// The page makes the sentence, in the language of whoever reads it. The hub's store tells them
// (crates/storage/src/tiles/changes.rs says what counts as what); this is their form, and how a thing
// is named.

import { CONTROL_OR_BIDI } from './text.ts';

/** Things of one list that had the same done to them: how many, and the names of the first that have one. */
export interface ChangedThings {
  count: number;
  names: string[];
}

export interface ListChanges {
  /** The list's key in the contents; '' when the contents are the list. */
  list: string;
  added?: ChangedThings;
  removed?: ChangedThings;
  ticked?: ChangedThings;
  unticked?: ChangedThings;
  changed?: ChangedThings;
}

export interface DataChanges {
  lists: ListChanges[];
  /** Something changed that `lists` does not say. */
  other: boolean;
}

/** A name's length at most, in code points, the "…" of a cut one included. */
export const CHANGE_NAME_MAX = 40;

const NAME_KEYS = ['text', 'title', 'name', 'label'] as const;

const NOT_IN_A_NAME = new RegExp(`(?:${CONTROL_OR_BIDI.source}|[\\s\\p{Cs}\\ufffd])+`, 'gu');

/**
 * A text as a name in a summary; '' when nothing of it can be shown. Names are text that somebody typed,
 * or a stranger's, from a script: this is one line, cut, without control or direction characters.
 * docs/test-vectors/names.json has the cases that the store in Rust is held to as well.
 */
export function shortName(text: string): string {
  // Of a very long text only its beginning is looked at.
  const line = [...text.slice(0, 1000).replace(NOT_IN_A_NAME, ' ').trim()];
  return line.length <= CHANGE_NAME_MAX ? line.join('') : `${line.slice(0, CHANGE_NAME_MAX - 1).join('').trimEnd()}…`;
}

/** What a thing of a list is called; '' when it has no name that can be shown. */
export function nameOf(item: Record<string, unknown>): string {
  for (const key of NAME_KEYS) {
    const value = Object.hasOwn(item, key) ? item[key] : undefined;
    const name = typeof value === 'string' ? shortName(value) : '';
    if (name) return name;
  }
  return '';
}
