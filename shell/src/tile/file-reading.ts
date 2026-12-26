// A file for a tile that knows its kind: the tile's own reader (`intake` in its widget.json) reads it in
// the workspace, without the assistant. Here is what the page knows of one it asked for, and how that is
// said: in the window (FileReading.tsx), or on the board when the window was closed meanwhile.
//
// The file's name and the reader's own sentence are a stranger's text: shown as text, in quotation marks
// that nothing in them can close.

import { errorSentence } from '../error-sentence.ts';
import { t } from '../i18n/index.ts';
import { held } from '../parts/held.ts';
import { toChat } from '../parts/to-chat.ts';
import { HubError } from '../request.ts';
import { ask, askOnce, hear, type IntakeFailure, type IntakeReading, type ProposedContents, type Unsure, whenMissed, whenSignedOut } from '../server/index.ts';
import { around } from './around.ts';
import { askForItAgain, closeProposed, loadProposals } from './proposals.ts';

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
      return t('A tile cannot read files by itself here yet: this server needs an update first. Ask your administrator.');
    case 'file':
      return t('The file could not be opened.');
    case 'time':
      return t('The tile took longer than a minute to read it, so it was stopped.');
    case 'size':
      return t('What the tile read is more than a tile can hold.');
    case 'busy':
      return t('Other files are still being read. Try again in a moment.');
    case 'changed':
      return t('The tile kept changing while it read the file. Try again in a moment.');
    case 'away':
      return t('Nothing came back. Try again in a moment.');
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

/** The one whose window is open. */
export const fileReading = held<FileReading | null>(null);

/** Those this page started and has not heard the end of, by their ids: also one whose window was closed. */
const going = new Map<string, FileReading>();
/** What the hub said of one before its id was known here. */
const heardEarly = new Map<string, IntakeReading>();
let count = 0;

/**
 * The tile's own reader reads a file, without the assistant: `source` says how the hub has it (an upload, or a proposal
 * made from it before). The window shows that it is read, then the proposal or why there is none.
 */
export async function readFile(what: Pick<FileReading, 'tile' | 'name' | 'given' | 'again'>, source: () => Promise<{ upload: string } | { proposal: number }>): Promise<void> {
  const asked: FileReading = { ...what, n: ++count, reading: null, error: null };
  fileReading.set(asked);
  try {
    const reading = await askOnce('POST /api/widgets/{tile}/intake', { tile: what.tile, body: await source() });
    going.set(reading.id, asked);
    const heard = heardEarly.get(reading.id);
    heardEarly.clear();
    moved(heard ?? reading);
  } catch (failure) {
    show({ ...asked, error: failure });
  }
}

/**
 * Its tile changed since: the person asks for it to be read once more. What the tile's own reader made, it reads again
 * itself, and what comes of that takes the place of this one. Else whoever proposed it reads it again.
 */
export async function readProposedAgain(made: ProposedContents): Promise<void> {
  if (made.reader) return readFile({ tile: made.tile, name: made.from, given: null, again: made }, () => Promise.resolve({ proposal: made.id }));
  await askForItAgain(made);
}

/** Closes the window. What is still read goes on: its proposal then waits in the notices, and anything else is said on the board. */
export const closeReading = (): void => fileReading.set(null);

/** The person's way on when the reader did not take the file: the assistant looks at it, in the tile's chat. */
export async function askAboutReading({ tile, given, again }: FileReading): Promise<void> {
  closeReading();
  if (given) await toChat.takeFiles(tile, given.chat, [given.file]);
  else if (again) await askForItAgain(again);
}

function moved(reading: IntakeReading): void {
  const asked = going.get(reading.id);
  if (!asked) return void heardEarly.set(reading.id, reading);
  if (reading.state !== 'reading') going.delete(reading.id);
  // The tile holds all of it by now: the one that waited for the tile as it was has nothing left to do.
  if (reading.state === 'same' && asked.again) void closeProposed(asked.again.id, 'no').catch(() => {});
  if (reading.state === 'proposed') void loadProposals();
  show({ ...asked, reading });
}

function show(now: FileReading): void {
  if (fileReading.get()?.n === now.n) return fileReading.set(now);
  if (readingWords(now) !== null) around().say(() => readingWords(now) ?? '', 'info');
}

hear<IntakeReading>('intake', moved);
// The page may have missed how they ended. One the hub no longer knows came to nothing.
whenMissed(() => {
  for (const [id, { tile, name }] of going) {
    ask('GET /api/intakes/{id}', { id }).then(moved, (failure: unknown) => {
      if (failure instanceof HubError && failure.status === 404) moved({ id, tile, name, state: 'failed', why: 'away' });
    });
  }
});
whenSignedOut(() => {
  going.clear();
  heardEarly.clear();
});
