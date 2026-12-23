// Naming a person by their handle: every way to do it (a list's member, a tile's Share, a note shown to
// somebody) answers alike, with one count of the handles that nobody has, so that no way tells more than
// another who has an account here. A person's full address with this server's name (`anna@tilee.example`)
// names them as their handle does.

import { parsePersonAddress } from '@tilee/rules/addresses';
import type { Context } from 'hono';
import { normalizeHandle } from './accounts.ts';
import type { Env } from './auth.ts';
import { apiError } from './http.ts';
import { FailureLimiter } from './limiter.ts';

/**
 * How many handles that nobody has one account may name in an hour: enough for typing mistakes, too few
 * to find out who has an account here.
 */
const HANDLE_MISSES_PER_HOUR = 30;

export class HandleMisses {
  readonly #misses = new FailureLimiter(HANDLE_MISSES_PER_HOUR, 60 * 60_000, Date.now, 10_000, 'forget');
  /** This server's name in an address (serverName, config.ts). */
  readonly #server: string;

  constructor(server: string) {
    this.#server = server;
  }

  /** The handle in what somebody typed to name a person of this server; what names nobody here stays as it is. */
  handleIn(typed: string): string {
    const person = parsePersonAddress(typed, this.#server);
    return person && person.server === null ? person.handle : normalizeHandle(typed);
  }

  /**
   * The answer to a person's address on another server, or null when `handle` is none. It is not
   * counted: that somebody is not from here says nothing of who is.
   */
  elsewhere(c: Context<Env>, handle: string): Response | null {
    const server = parsePersonAddress(handle, this.#server)?.server;
    return server ? apiError(c, 404, 'other_server', `"${handle.slice(0, 80)}" is on another server; only somebody with an account on ${this.#server} can be named`) : null;
  }

  /** The answer to a handle that nobody has, counted. */
  unknown(c: Context<Env>, handle: string): Response {
    const elsewhere = this.elsewhere(c, handle);
    if (elsewhere) return elsewhere;
    this.#misses.fail(c.get('user'));
    return apiError(c, 404, 'unknown_user', `there is no user "${handle.slice(0, 40)}"`);
  }

  /**
   * After too many handles nobody has, no new one is looked up for a while, whether somebody has it or
   * not, so that the refusal tells nothing; the people the owner knows already are still taken.
   */
  tooMany(c: Context<Env>, handles: readonly string[], knows: (handle: string) => boolean): Response | null {
    const owner = c.get('user');
    if (!this.#misses.blocked(owner) || handles.every((handle) => handle === owner || knows(handle))) return null;
    c.header('Retry-After', String(Math.max(1, Math.ceil(this.#misses.retryAfterMs(owner) / 1000))));
    return apiError(c, 429, 'too_many_handles', 'you named many handles that nobody has here; try again later');
  }
}
