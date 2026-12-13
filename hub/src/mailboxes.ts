// What the hub knows of the mailbox a person connected for their assistant (MAILBOXES=on): the
// server's name, when the runner took it, and when the server last refused its user name or
// password. Never the user name or the password: the page seals them for the runner, the hub relays
// the bytes (mailboxes-api.ts), and only the runner holds them (runner/src/mail.ts).
//
// The row follows the runner: its report of what it holds, at every connection and after every
// change (PUT /api/workspace/mailbox), replaces the row, so a runner of a new workspace token shows
// its own file, or none. Its answers to the mail triggers set the row at once for the page that
// waits: `mail-set` answered ok keeps the server and the time, `mail-delete` answered ok forgets it,
// `mail-test` marks or clears the refusal, and a runner that says no mailbox is connected makes the
// hub forget its own.

import type { DatabaseSync } from 'node:sqlite';
import type { MailboxInfo, TriggerOutcome } from './shared/types.ts';
import type { TriggerRecord } from './triggers.ts';

interface Row {
  server: string;
  set_at: string;
  refused_at: string | null;
}

export class MailboxStore {
  readonly #db: DatabaseSync;
  readonly #now: () => number;

  constructor(db: DatabaseSync, now: () => number = Date.now) {
    this.#db = db;
    this.#now = now;
  }

  get(user: string): MailboxInfo | null {
    const row = this.#db.prepare('SELECT server, set_at, refused_at FROM mailboxes WHERE user_id = ?').get(user) as Row | undefined;
    return row ? { server: row.server, setAt: row.set_at, refused: row.refused_at !== null } : null;
  }

  /** Forgets the account's mailbox. Returns whether there was one. */
  forget(user: string): boolean {
    return this.#db.prepare('DELETE FROM mailboxes WHERE user_id = ?').run(user).changes > 0;
  }

  /** The server refused the user name or password. Returns whether anything changed. */
  refused(user: string): boolean {
    return this.#db.prepare('UPDATE mailboxes SET refused_at = ? WHERE user_id = ? AND refused_at IS NULL').run(this.#iso(), user).changes > 0;
  }

  /**
   * The runner's report of what it holds, or null for none: the row becomes that. A refusal keeps
   * the time the hub first heard of it. Returns whether what the page shows changed.
   */
  report(user: string, held: { server: string; setAt: string; refused: boolean } | null): boolean {
    if (held === null) return this.forget(user);
    const before = this.get(user);
    if (before && before.server === held.server && before.setAt === held.setAt && before.refused === held.refused) return false;
    this.#db
      .prepare(
        `INSERT INTO mailboxes (user_id, server, set_at, refused_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (user_id) DO UPDATE SET server = excluded.server, set_at = excluded.set_at,
           refused_at = CASE WHEN excluded.refused_at IS NULL THEN NULL ELSE COALESCE(mailboxes.refused_at, excluded.refused_at) END`,
      )
      .run(user, held.server, held.setAt, held.refused ? this.#iso() : null);
    return true;
  }

  /**
   * The runner's answer to a mail trigger, or none in time. Returns whether what the page shows
   * changed.
   */
  answered(user: string, record: TriggerRecord, outcome: TriggerOutcome, timedOut: boolean): boolean {
    if (timedOut) return false;
    const code = outcome.messageSaid?.code;
    switch (record.type) {
      case 'mail-set':
        if (!outcome.ok || record.server === undefined) return false;
        this.#db
          .prepare(
            `INSERT INTO mailboxes (user_id, server, set_at, refused_at) VALUES (?, ?, ?, NULL)
             ON CONFLICT (user_id) DO UPDATE SET server = excluded.server, set_at = excluded.set_at, refused_at = NULL`,
          )
          .run(user, record.server, this.#iso());
        return true;
      case 'mail-delete':
        return outcome.ok ? this.forget(user) : false;
      case 'mail-test':
        if (outcome.ok) return this.#db.prepare('UPDATE mailboxes SET refused_at = NULL WHERE user_id = ? AND refused_at IS NOT NULL').run(user).changes > 0;
        if (code === 'mail.failed.auth') return this.refused(user);
        // The runner has none: what the hub kept is not so.
        if (code === 'mail.not_connected') return this.forget(user);
        return false;
      default:
        return false;
    }
  }

  #iso(): string {
    return new Date(this.#now()).toISOString();
  }
}
