// Something of the person's that the page holds for as long as they are signed in and that changes, such as how far a
// sign-in is: whatever shows it is drawn again with each change.

import { useSyncExternalStore } from 'react';
import { whenSignedOut } from '../server/index.ts';

export interface Held<T> {
  readonly get: () => T;
  readonly set: (next: T) => void;
  readonly subscribe: (hearer: () => void) => () => void;
}

/** It begins as `first`, and is that again once the person is signed out. */
export function held<T>(first: T): Held<T> {
  let now = first;
  const hearers = new Set<() => void>();
  const set = (next: T) => {
    if (Object.is(next, now)) return;
    now = next;
    for (const hearer of [...hearers]) hearer();
  };
  whenSignedOut(() => set(first));
  return {
    get: () => now,
    set,
    subscribe: (hearer) => {
      hearers.add(hearer);
      return () => void hearers.delete(hearer);
    },
  };
}

/** What it is now, in a component. */
export const useHeld = <T>({ subscribe, get }: Held<T>): T => useSyncExternalStore(subscribe, get);
