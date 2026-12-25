// An answer of the hub that stays current by itself. There is one of each route for the whole page, whoever asks
// for it: an area reads there what another one changes, and neither knows the other.

import { useSyncExternalStore } from 'react';
import { ask, type Answer, type Route, type Sends } from './ask.ts';
import { whenSignedOut } from './session.ts';
import { hear, whenMissed } from './stream.ts';

/** The routes that only read and need nothing besides their address. */
type Read = { [R in Route]: R extends `GET ${string}` ? (Sends<R> extends [] ? R : never) : never }[Route];

/** The events by which the hub says that an answer is another one now. */
const AGAIN: Record<Read, readonly string[]> = {
  'GET /api/channels': ['channels'],
  'GET /api/notices': ['notices'],
  // They are of the tiles on the board.
  'GET /api/playbooks': ['playbooks', 'board'],
  'GET /api/routines': ['routines'],
  'GET /api/rules': ['rules'],
};

/**
 * What may be another answer for many people at the same moment, and takes the hub a while to make: each page waits a
 * random time of up to so many ms before it asks again, and what comes in that time is one more ask, not many.
 */
const WITHIN: Partial<Record<Read, number>> = { 'GET /api/notices': 3000 };

export interface Seen<T> {
  /** The last answer; null until there is one. */
  readonly value: T | null;
  /** Why the last try brought none, for errorSentence; null when it did. */
  readonly error: unknown;
}

export interface Kept<T> {
  readonly get: () => Seen<T>;
  readonly subscribe: (hearer: () => void) => () => void;
  /**
   * Asks for it, the first time or once more. From then on it is asked for again whenever the hub says that it is
   * another one, and after a gap in the stream.
   */
  readonly load: () => Promise<void>;
  /** The page did something after which it may be another answer: asks for it again as if the hub had said so. */
  readonly again: () => void;
  /** Changes the answer at hand by what the hub said to a change of the person's; nothing while there is none. */
  readonly change: (to: (value: T) => T) => void;
}

const NOTHING: Seen<never> = { value: null, error: null };

function keep<R extends Read>(route: R): Kept<Answer<R>> {
  let seen: Seen<Answer<R>> = NOTHING;
  let asked = 0;
  /** The newest request that has its answer: an older one's comes too late. */
  let answered = 0;
  /** Somebody asked for it since the person signed in. */
  let wanted = false;
  const hearers = new Set<() => void>();
  const set = (next: Seen<Answer<R>>) => {
    seen = next;
    for (const hearer of [...hearers]) hearer();
  };
  const load = async () => {
    const turn = ++asked;
    wanted = true;
    const next = await (ask as (route: R) => Promise<Answer<R>>)(route).then(
      (value) => ({ value, error: null }),
      (error: unknown) => ({ value: seen.value, error }),
    );
    if (turn <= answered) return;
    answered = turn;
    set(next);
  };
  const within = WITHIN[route];
  let soon: number | undefined;
  const again = () => {
    if (!wanted) return;
    if (within === undefined) return void load();
    soon ??= window.setTimeout(() => {
      soon = undefined;
      void load();
    }, Math.random() * within);
  };
  for (const event of AGAIN[route]) hear(event, again);
  whenMissed(again);
  whenSignedOut(() => {
    window.clearTimeout(soon);
    soon = undefined;
    answered = asked;
    wanted = false;
    set(NOTHING);
  });
  return {
    get: () => seen,
    subscribe: (hearer) => {
      hearers.add(hearer);
      return () => hearers.delete(hearer);
    },
    load,
    again,
    change: (to) => {
      if (seen.value !== null) set({ ...seen, value: to(seen.value) });
    },
  };
}

const all = new Map<Read, unknown>();

/** The page's one copy of what a route answers. It is empty until somebody loads it. */
export function kept<R extends Read>(route: R): Kept<Answer<R>> {
  if (!all.has(route)) all.set(route, keep(route));
  return all.get(route) as Kept<Answer<R>>;
}

/** What is known of it now, in a component: drawn again when that changes. It loads nothing. */
export const useKept = <T>({ subscribe, get }: Kept<T>): Seen<T> => useSyncExternalStore(subscribe, get);
