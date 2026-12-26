// What stands before a take: whether the person is shown something first, and what of the entry's files that is.

import type { LibraryEntry, LibraryFile } from '../server/index.ts';
import { ask } from '../server/index.ts';
import { ENTRY_SCRIPT_PATTERN } from '../shared/index.ts';

/**
 * Whether a card says that it needs an AI of the person's own: a tile with a script or a project, not the person's own,
 * for a board that lives on the hub. A visitor's new account starts on one (open registration never
 * makes a workspace by itself).
 */
export function needsWorkspace(entry: Pick<LibraryEntry, 'hasScript' | 'project'> & { mine?: boolean }, hubBoard: boolean): boolean {
  return hubBoard && !entry.mine && (entry.hasScript || entry.project !== undefined);
}

/**
 * Whether a take of this entry needs the step first: another person's entry, with a script
 * or without, whose page was written by them and can pass on what is put into it. A starter and
 * the asker's own entry need none.
 */
export function needsTakeStep(entry: Pick<LibraryEntry, 'starter' | 'mine' | 'project'>): boolean {
  // An entry that goes with a project of packages shows what will be installed, to its owner too.
  return !entry.starter && (!entry.mine || entry.project !== undefined);
}

/** Whether the step shows a script too and the take says `"script": "seen"`: another person's entry with a script. */
export function needsScriptStep(entry: Pick<LibraryEntry, 'hasScript' | 'starter' | 'mine' | 'project'>): boolean {
  return entry.hasScript && needsTakeStep(entry);
}

/** Whether one's own entry can be shared with everyone: one's own offer, not an idea of a gallery. */
export function canShareWithEveryone(entry: Pick<LibraryEntry, 'mine' | 'starter' | 'gallery'>): boolean {
  return entry.mine && !entry.starter && !entry.gallery;
}

/** The page of an entry, as the step offers to read it. */
export function pageFile(files: readonly LibraryFile[]): LibraryFile | undefined {
  return files.find((f) => f.path === 'index.html');
}

/** The scripts of an entry, as the script step shows them: `refresh.*`, `connect.*` and `job.*`, in the hub's order. */
export function scriptFiles(files: readonly LibraryFile[]): LibraryFile[] {
  return files.filter((f) => ENTRY_SCRIPT_PATTERN.test(f.path));
}

/**
 * Whether the entry's widget.json says that it is made to know
 * the people it is shared with. Only the word: the switch is the taker's, when sharing it.
 */
export function madeForPeople(files: readonly LibraryFile[]): boolean {
  try {
    const manifest = JSON.parse(files.find((f) => f.path === 'widget.json')?.content ?? '') as { people?: unknown };
    return manifest !== null && typeof manifest === 'object' && manifest.people === true;
  } catch {
    return false;
  }
}

/** Of the secrets an entry's script declares, those the taker has set already: the script gets them from its first run. */
export function secretsItGets(wanted: readonly string[], set: readonly string[]): string[] {
  const have = new Set(set);
  return wanted.filter((name) => have.has(name));
}

/** The same, asked now; null when it cannot be known, and then every one it declares is named. */
export async function askWhatItGets(wanted: readonly string[]): Promise<string[] | null> {
  if (wanted.length === 0) return [];
  const now = await ask('GET /api/secrets').catch(() => null);
  return now?.available ? secretsItGets(wanted, now.secrets.map(({ name }) => name)) : null;
}
