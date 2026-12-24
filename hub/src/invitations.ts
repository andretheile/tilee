// Administrators and the `invitations` event.
//
// Who is an administrator is the hub's setting ADMINS, read at start: a person named there, never a
// page account. It belongs to the person who signed in, also while the session acts for a page
// account. The administrators' event streams hear `invitations` (`{}`) when an invitation is made,
// withdrawn, used or runs out, and when the workspace of an account made by one changes; the page
// then loads the list again. An invitation runs out by time alone, so a timer looks at the next one
// to run out (and at least once an hour, which also catches one the admin CLI made in its own
// process, and deletes the records of invitations that ended 90 days ago).

import type { AccountStore } from './accounts.ts';

/** The key the administrators' streams listen to on the hub's admin bus. */
export const ADMIN_STREAM = 'admins';

const HOUR_MS = 60 * 60 * 1000;

interface InvitationHubOptions {
  accounts: AccountStore;
  /** ADMINS, as the hub read them at start. */
  admins: readonly string[];
  /** Sends `invitations` to every administrator's streams. */
  publish(): void;
}

export class InvitationHub {
  readonly #options: InvitationHubOptions;
  #timer: NodeJS.Timeout | undefined;
  /** Invitations that ran out up to this time have been told. */
  #checkedAt = new Date().toISOString();

  constructor(options: InvitationHubOptions) {
    this.#options = options;
    this.#schedule();
  }

  /** Whether `person`, who signed in, is an administrator: named in ADMINS, and a person. */
  isAdmin(person: string): boolean {
    const known = this.#options.accounts.person(person);
    return known !== null && this.#options.admins.includes(known.handle);
  }

  /** Something on the administrators' list changed: they hear it, and the timer follows. */
  changed(): void {
    this.#options.publish();
    this.#schedule();
  }

  /** Tells the administrators of invitations that ran out since the last look, and forgets old records. */
  tick(): void {
    const { accounts } = this.#options;
    accounts.pruneInvitations();
    const from = this.#checkedAt;
    this.#checkedAt = new Date().toISOString();
    if (accounts.expiredSince(from) > 0) this.#options.publish();
    this.#schedule();
  }

  #schedule(): void {
    clearTimeout(this.#timer);
    const next = this.#options.accounts.nextExpiry();
    const delay = next === null ? HOUR_MS : Math.min(Math.max(Date.parse(next) - Date.now() + 50, 0), HOUR_MS);
    this.#timer = setTimeout(() => this.tick(), delay);
    this.#timer.unref();
  }

  close(): void {
    clearTimeout(this.#timer);
    this.#timer = undefined;
  }
}
