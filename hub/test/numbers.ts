// An account's number stays inside the hub: whoever is told of an account, in an answer, an event, a mail
// or the log, is told its handle. Every test that goes through a world (world.ts, mail-world.ts) looks for
// a number in all of them, so that a new route that hands one out fails there.

import type { Hub } from '../src/hub.ts';

/**
 * A number that stands by itself: a whole string, after an `@`, or a word of a text. Not one within an
 * address or a key that only the hub reads, such as `/w/<number>/todo/` or `share:<number>/todo`.
 */
const BY_ITSELF = /(?<![\w:/=.-])[1-9][0-9]{14}(?![\w=-])/g;

/** Throws when `text`, said by the hub at `where`, holds the number of one of its accounts. */
export function noNumberIn(hub: Hub, text: string, where: string): void {
  const server = hub.context.server;
  if (!server) return;
  for (const [number] of text.matchAll(BY_ITSELF)) {
    const account = server.db.prepare('SELECT handle FROM users WHERE id = ?1 UNION ALL SELECT handle FROM account_deletions WHERE user_id = ?1').get(number) as { handle: string } | undefined;
    if (account) throw new Error(`${where} tells the number of @${account.handle}: ${text.slice(Math.max(0, text.indexOf(number) - 120), text.indexOf(number) + 60)}`);
  }
}
