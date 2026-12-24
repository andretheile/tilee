// What the hub knows of the mailbox a person connected for their assistant (MAILBOXES=on): the
// server's name, when the runner took it, and when the server last refused its user name or
// password. Never the user name or the password: the page seals them for the runner, the hub relays
// the bytes (mailboxes-api.ts), and only the runner holds them (runner/src/mail.ts).
//
// The record follows the runner: its report of what it holds, at every connection and after every
// change (PUT /api/workspace/mailbox), replaces it, so a runner of a new workspace token shows
// its own file, or none. Its answers to the mail triggers set it at once for the page that
// waits: `mail-set` answered ok keeps the server and the time, `mail-delete` answered ok forgets it,
// `mail-test` marks or clears the refusal, and a runner that says no mailbox is connected makes the
// hub forget its own.

import type { Kind, Records } from './account-records.ts';
import type { MailboxInfo, TriggerOutcome } from './shared/types.ts';
import type { TriggerRecord } from './triggers.ts';

export const MAILBOX: Kind<{ server: string; setAt: string; refusedAt: string | null }> = { name: 'mailbox', id: () => '' };

export function mailboxOf(own: Records): MailboxInfo | null {
  const kept = own.get(MAILBOX, '');
  return kept ? { server: kept.server, setAt: kept.setAt, refused: kept.refusedAt !== null } : null;
}

const forget = (own: Records) => own.delete(MAILBOX, '');

/** The server refused the user name or the password, or took them. Returns whether anything changed. */
function setRefused(own: Records, refused: boolean, now: number): boolean {
  const kept = own.get(MAILBOX, '');
  if (!kept || (kept.refusedAt !== null) === refused) return false;
  own.put(MAILBOX, { ...kept, refusedAt: refused ? new Date(now).toISOString() : null });
  return true;
}

/**
 * The runner's report of what it holds, or null for none: that is what the hub keeps. A refusal keeps
 * the time the hub first heard of it. Returns whether what the page shows changed.
 */
export function keepMailbox(own: Records, held: { server: string; setAt: string; refused: boolean } | null, now: number): boolean {
  if (held === null) return forget(own);
  const { server, setAt, refused } = held;
  const kept = own.get(MAILBOX, '');
  const isAnother = kept?.server !== server || kept.setAt !== setAt;
  if (isAnother) own.put(MAILBOX, { server, setAt, refusedAt: kept?.refusedAt ?? null });
  return setRefused(own, refused, now) || isAnother;
}

/**
 * The runner's answer to a mail trigger, or none in time. Returns whether what the page shows
 * changed.
 */
export function mailAnswered(own: Records, record: TriggerRecord, outcome: TriggerOutcome, timedOut: boolean, now: number): boolean {
  if (timedOut) return false;
  const code = outcome.messageSaid?.code;
  switch (record.type) {
    case 'mail-set':
      if (!outcome.ok || record.server === undefined) return false;
      own.put(MAILBOX, { server: record.server, setAt: new Date(now).toISOString(), refusedAt: null });
      return true;
    case 'mail-delete':
      return outcome.ok && forget(own);
    case 'mail-test':
      if (outcome.ok) return setRefused(own, false, now);
      if (code === 'mail.failed.auth') return setRefused(own, true, now);
      // The runner has none: what the hub kept is not so.
      return code === 'mail.not_connected' && forget(own);
    default:
      return false;
  }
}
