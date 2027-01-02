// A version in the page's words: the first of a board, and one that a restore made. The workspace (or the hub, for a board that
// lives there) saves it under an English message with a time in the zone it runs in, "Restore Steps
// from 2026-12-21 22:22 UTC (614f532)", and under the workspace's own name. The page reads the
// message and says it in its language, with the time in the person's own zone.

import { formatDate, t } from '../i18n/index.ts';

const RESTORED = /^Restore (.+) from (\d{4}-\d\d-\d\d) (\d\d:\d\d) UTC([+-]\d\d:\d\d)? \(([0-9a-f]{7})\)$/;

/** The name that a board's first version is saved under, and those that the workspace saves under by itself, which name nobody. */
const FIRST = 'Initial board'; // i18n-ignore
const NOBODY = new Set(['Board workspace', 'Board setup', 'agent', 'Tilee']); // i18n-ignore

interface Version {
  sha: string;
  message: string;
  at: string;
  author: string;
}

/** The version a restore's message names: what was restored, and when that version was saved. */
export function restoredOf(message: string, versions: readonly { sha: string; at: string }[]): { title: string | null; at: number } | null {
  const [, what = '', day = '', clock = '', offset = 'Z', sha = ''] = RESTORED.exec(message.split('\n')[0] ?? '') ?? [];
  if (!sha) return null;
  // The version itself knows its time to the second; one that is no longer listed has the message's.
  const at = Date.parse(versions.find((v) => v.sha.startsWith(sha))?.at ?? `${day}T${clock}:00${offset}`);
  return Number.isFinite(at) ? { title: what === 'the board' ? null : what, at } : null;
}

/** "21 Dec, 11:22 PM" in the person's zone; with the year when it is another one. */
export function savedAt(at: number, now: number): string {
  const other = new Date(at).getFullYear() !== new Date(now).getFullYear();
  return formatDate(at, { day: 'numeric', month: 'short', ...(other ? { year: 'numeric' as const } : {}), hour: 'numeric', minute: '2-digit' });
}

/**
 * What a version's row says: its message, and who saved it where that was somebody. Only a person restores, so a restore on
 * their own board says "you"; on a page account, which several people manage, nobody is named.
 * `own`: the row is in the tile's own history, which needs no title. `titleOf`: a tile's title by its
 * folder's name, which is all a restore on a board on the hub says ("widgets/todo/").
 */
export function versionLines(
  version: Version,
  versions: readonly Version[],
  now: number,
  actor: object | null,
  { own = false, titleOf = (name) => name }: { own?: boolean; titleOf?: (name: string) => string } = {},
): { subject: string; author: string } {
  const restored = restoredOf(version.message, versions);
  if (!restored) {
    const subject = version.message.split('\n')[0] ?? '';
    return { subject: subject === FIRST ? t('First version') : subject, author: NOBODY.has(version.author) ? '' : version.author };
  }
  const time = savedAt(restored.at, now);
  const folder = /^widgets\/([^/]+)\/$/.exec(restored.title ?? '')?.[1];
  const title = folder === undefined ? restored.title : titleOf(folder);
  return {
    subject: own || title === null ? t('Back to the version from {time}', { time }) : t('“{title}” back to the version from {time}', { title, time }),
    author: actor ? '' : t('you#restored it'),
  };
}
