// The numbers of accounts. A trial draws them from the handles, so that a test can name one before it is
// made and after it is gone; and a number stays inside the server: whoever is told of an account, in an
// answer, an event, a mail or the log, is told its handle. Every `World` looks for a number in all of them,
// so that a new route that hands one out fails there.

import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

/**
 * The number that the account with this handle has. `draw` counts the numbers drawn for one account: one
 * that comes back under the handle of an account that is gone gets `idFor(handle, 1)`.
 */
export function idFor(handle: string, draw = 0): string {
  // A test that asks for the number of a number would look where nothing is, and pass.
  if (/^\d{15}$/.test(handle)) throw new Error(`${handle} is the number of an account, not a handle`);
  const drawn = createHash('sha256').update(`${draw} ${handle}`).digest().readBigUInt64BE();
  return String(100_000_000_000_000n + (drawn % 900_000_000_000_000n));
}

/**
 * A number that stands by itself: a whole string, after an `@`, or a word of a text. Not one within an
 * address or a key that only the server reads, such as `/w/<number>/todo/` or `share:<number>/todo`.
 */
const BY_ITSELF = /(?<![\w:/=.-])[1-9][0-9]{14}(?![\w=-])/g;

/** Throws when `text`, said by the server at `where`, holds the number of one of its accounts. */
export function noNumberIn(db: () => DatabaseSync, text: string, where: string): void {
  for (const [number] of text.matchAll(BY_ITSELF)) {
    const account = db().prepare('SELECT handle FROM users WHERE id = ?1 UNION ALL SELECT handle FROM account_deletions WHERE user_id = ?1').get(number) as { handle: string } | undefined;
    if (account) throw new Error(`${where} tells the number of @${account.handle}: ${text.slice(Math.max(0, text.indexOf(number) - 120), text.indexOf(number) + 60)}`);
  }
}
