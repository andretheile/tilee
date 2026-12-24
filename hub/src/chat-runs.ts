// The runs that wait or go, of every account, as the hub has them in memory: whoever must know at once
// whether a run goes, whose it is and what waits before it asks here. The store has each of them too, and
// has them alone once they ended (chat-store.ts); a hub that starts takes them from there.

import type { Records } from './account-records.ts';
import type { RunAndMessage } from './chat-store.ts';
import { conversationMode, type ChatMode, type Conversation, type Said } from './shared/types.ts';

/** How far a run got. */
interface Progress {
  /** Whether the store has it. Until then it only keeps its place in the queue. */
  kept: boolean;
  /** Whether it went to the runner. */
  sent: boolean;
  /** Whether the runner told anything of it, and when it last did, or got it. */
  heard: boolean;
  lastHeard: number;
}

/** A run that waits or goes. */
export interface Underway extends RunAndMessage, Progress {
  /** The records of its account, which its end looks at in the same step. */
  own: Records;
  /** What it said and did so far, for a page that opens in the middle of it. */
  text: string;
  activity: string[];
  /** The code of each line of `activity`, or null. */
  activitySaid: (Said | null)[];
}

export class RunsUnderway {
  /** Per account, its runs in the order they were asked for. */
  readonly #runs = new Map<string, Underway[]>();
  /** The running runs, by the hash of their tokens. */
  readonly #tokens = new Map<string, { user: string; one: Underway }>();
  readonly #changed: () => void;

  /** `changed`: a run began to wait or to go, or ended. */
  constructor(changed: () => void) {
    this.#changed = changed;
  }

  /** The account's runs, the first asked first. */
  of(user: string): readonly Underway[] {
    return this.#runs.get(user) ?? [];
  }

  *all(): Iterable<[user: string, runs: readonly Underway[]]> {
    yield* this.#runs;
  }

  get(user: string, id: string): Underway | null {
    return this.of(user).find(({ run }) => run.id === id) ?? null;
  }

  /** The run that goes with this token, by the token's hash. */
  byToken(hash: string): { user: string; one: Underway } | null {
    return this.#tokens.get(hash) ?? null;
  }

  running(user: string, conversation: Conversation): Underway | null {
    return this.of(user).find(({ run }) => run.status === 'running' && run.conversation === conversation) ?? null;
  }

  /** The run that goes in a mode, in any of its conversations. */
  runningInMode(user: string, mode: ChatMode): Underway | null {
    return this.of(user).find(({ run }) => run.status === 'running' && conversationMode(run.conversation) === mode) ?? null;
  }

  /** The runs that wait in a mode's one queue, of all its conversations. */
  queuedInMode(user: string, mode: ChatMode): readonly Underway[] {
    return this.of(user).filter(({ run }) => run.status === 'queued' && conversationMode(run.conversation) === mode);
  }

  add(own: Records, { run, message }: RunAndMessage, progress: Progress): Underway {
    const user = own.account;
    const one: Underway = { own, run, message, ...progress, text: '', activity: [], activitySaid: [] };
    const runs = this.#runs.get(user);
    if (runs) runs.push(one);
    else this.#runs.set(user, [one]);
    if (run.token) this.#tokens.set(run.token, { user, one });
    this.#changed();
    return one;
  }

  /** The run goes from now on, and whoever has its token acts for it. */
  started(user: string, one: Underway, token: string, now: number): void {
    one.run.status = 'running';
    one.run.startedAt = new Date(now).toISOString();
    one.run.token = token;
    one.lastHeard = now;
    this.#tokens.set(token, { user, one });
    this.#changed();
  }

  /** It did not reach the runner: it waits again. */
  waitsAgain(one: Underway): void {
    this.#endToken(one);
    one.run.status = 'queued';
    one.run.startedAt = null;
    this.#changed();
  }

  remove(user: string, one: Underway): void {
    this.#endToken(one);
    const left = this.of(user).filter((other) => other !== one);
    if (left.length > 0) this.#runs.set(user, left);
    else this.#runs.delete(user);
    this.#changed();
  }

  /** Nothing of a deleted account is left here, nor its name with a run it sent the message of. */
  forget(user: string): void {
    for (const one of this.of(user)) this.#endToken(one);
    this.#runs.delete(user);
    for (const runs of this.#runs.values()) for (const { run } of runs) if (run.sentBy === user) delete run.sentBy;
    this.#changed();
  }

  #endToken(one: Underway): void {
    if (one.run.token) this.#tokens.delete(one.run.token);
    delete one.run.token;
  }
}
