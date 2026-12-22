// A file for a tile that knows its kind: the tile's own reader (`intake` in its widget.json) reads it in
// the workspace, without the assistant. Here is what the page knows of one it asked for, and how that is
// said: in the window (FileReading.tsx), or on the board when the window was closed meanwhile.
//
// The file's name and the reader's own sentence are a stranger's text: shown as text, in quotation marks
// that nothing in them can close.

import type { IntakeFailure, IntakeReading, ProposedContents, Unsure } from '@tilee/hub/shared';
import { t } from './i18n/index.ts';
import { errorSentence } from './client.ts';

export interface FileReading {
  /** Counts the page's own. */
  n: number;
  tile: string;
  /** The file's name. */
  name: string;
  /** The file itself, and the chat it goes to when the reader does not know it; null for one that is read again. */
  given: { file: File; chat: { key: string; title: string } } | null;
  /** The proposal it is read again for, as the tile changed since. */
  again: ProposedContents | null;
  /** Null until the hub has the file. */
  reading: IntakeReading | null;
  /** It did not get as far as being read. */
  error: unknown;
}

/** A stranger's words for a pair of quotation marks. */
export const quoted = (text: string): string => text.replace(/[“”„"«»]/g, "'");

/** "Not known: “FB”, “K2”", "Not known: “FB”, “K2”, “U” and 4 more". */
export function unsureWords({ names, count }: Unsure): string {
  const things = names.map((name) => t('“{name}”', { name: quoted(name) })).join(', ');
  const n = count - names.length;
  return t('Not known: {things}', { things: n > 0 ? t('{names} and {n} more|{names} and {n} more', { names: things, n }) : things });
}

function failureText(why: IntakeFailure | undefined): string {
  switch (why) {
    case 'fence':
      return t('Your workspace has no safe place yet in which a tile can read files by itself. It needs an update.');
    case 'file':
      return t('Your workspace could not open the file.');
    case 'time':
      return t('The tile took longer than a minute to read it, so it was stopped.');
    case 'size':
      return t('What the tile read is more than a tile can hold.');
    case 'busy':
      return t('Other files are still being read. Try again in a moment.');
    case 'changed':
      return t('The tile kept changing while it read the file. Try again in a moment.');
    case 'away':
      return t('Nothing came back from your workspace. Try again in a moment.');
    default:
      return t('Something went wrong in the tile while it read the file.');
  }
}

/** Why there is no proposal, or null while it is read and when there is one. */
export function readingWords({ name, reading, error }: FileReading): string | null {
  const file = quoted(name);
  if (error !== null) return t('“{file}” was not read. {reason}', { file, reason: errorSentence(error) });
  switch (reading?.state) {
    case 'same':
      return t('The tile holds everything from “{file}” already.', { file });
    case 'refused':
      return t('The tile does not know what to do with “{file}”. It says: “{said}”', { file, said: quoted(reading.said ?? '') });
    case 'failed':
      return t('“{file}” was not read. {reason}', { file, reason: failureText(reading.why) });
    default:
      return null;
  }
}
