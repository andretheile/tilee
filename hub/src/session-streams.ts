// Every event stream opened with a session belongs to that session.
// One record per stream: the person signed in, the session, and the account the stream acts
// for (the person, or a page account they manage).
//
// One mechanism ends them all: recheck() asks, for each stream, whether its session would still act
// for that account right now, and closes the stream when it would not. That one question covers a
// session that ended (signed out, or its password reset ended every session of the person), a session
// that lost the right to act for a page account (its manager was removed), a session that switched
// to another account, and a session that expired. The hub asks it after each of these changes, for
// the person concerned, and once per keepalive for every stream, which also catches a change made by
// another process (the admin CLI).
//
// A person has at most MAX_STREAMS_PER_USER of their board's streams (`/api/events`) at once, across
// all their sessions; one more closes the oldest, which is told to wait a minute before it comes
// back. A page's stream opened with a session is recorded too, so that it ends with its session, but
// it does not count: pages have limits of their own.

/** At most this many board streams per person, across all their sessions. */
export const MAX_STREAMS_PER_USER = 12;

/** How long a stream that was replaced by a newer one waits before its page connects again. */
const REPLACED_RETRY_MS = 60_000;

interface SessionStream {
  /** The person signed in. */
  person: string;
  /** The session, as stored (its hash); '' in local mode. */
  session: string;
  /** The account the stream was opened for. */
  account: string;
  /** Ends the stream; `retryMs` tells its client when to come back. */
  close(options?: { retryMs?: number }): void;
  /** Whether it counts toward MAX_STREAMS_PER_USER. */
  counted: boolean;
}

/** Who a session acts for right now, or null when it would not be signed in. */
type SessionCheck = (session: string) => { person: string; account: string } | null;

export class SessionStreams {
  /** Each person's streams, in the order they were opened, so the oldest comes first; nobody without one. */
  readonly #streams = new Map<string, Set<SessionStream>>();
  readonly #check: SessionCheck;

  constructor(check: SessionCheck) {
    this.#check = check;
  }

  /** Records a stream; returns how to forget it again (when it closes). */
  add(stream: SessionStream): () => void {
    if (stream.counted) {
      const mine = this.#of(stream.person).filter((s) => s.counted);
      for (const oldest of mine.slice(0, Math.max(0, mine.length - MAX_STREAMS_PER_USER + 1))) {
        this.#forget(oldest);
        oldest.close({ retryMs: REPLACED_RETRY_MS });
      }
    }
    const streams = this.#streams.get(stream.person);
    if (streams) streams.add(stream);
    else this.#streams.set(stream.person, new Set([stream]));
    return () => this.#forget(stream);
  }

  /** Whether the stream's session still acts for its account. */
  holds(stream: SessionStream): boolean {
    const now = this.#check(stream.session);
    return now !== null && now.person === stream.person && now.account === stream.account;
  }

  /**
   * Closes every stream, of `person` or of everyone, whose session no longer acts for the account
   * it was opened for. Returns how many it closed.
   */
  recheck(person?: string): number {
    let closed = 0;
    for (const one of person === undefined ? [...this.#streams.keys()] : [person]) {
      for (const stream of this.#of(one)) {
        if (this.holds(stream)) continue;
        this.#forget(stream);
        stream.close();
        closed += 1;
      }
    }
    return closed;
  }

  /** Open streams of a person (counted or all), for tests and the admin. */
  count(person: string, counted = true): number {
    return this.#of(person).filter((s) => !counted || s.counted).length;
  }

  /** A person's streams now, as a list that stays as it is while streams close. */
  #of(person: string): SessionStream[] {
    return [...(this.#streams.get(person) ?? [])];
  }

  #forget(stream: SessionStream): void {
    const streams = this.#streams.get(stream.person);
    if (streams?.delete(stream) && streams.size === 0) this.#streams.delete(stream.person);
  }
}

/**
 * One stream about to open with a session: `attach` records it once the stream subscribes, with how
 * to close it, and `keepalive` (every keepalive comment) closes it when its session no longer holds.
 */
export function sessionStream(
  streams: SessionStreams,
  fields: Omit<SessionStream, 'close'>,
): { attach(close: SessionStream['close']): () => void; keepalive(): void } {
  let stream: SessionStream | null = null;
  return {
    attach(close) {
      stream = { ...fields, close };
      return streams.add(stream);
    },
    keepalive() {
      if (stream && !streams.holds(stream)) stream.close();
    },
  };
}
