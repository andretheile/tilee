// A value that the page draws from, for what an area keeps itself. What the hub has is in server/ (kept.ts).

import { useSyncExternalStore } from 'react';

export interface Store<T> {
  readonly get: () => T;
  readonly set: (next: T) => void;
  /** The value now, in a component: drawn again when it changes. */
  readonly use: () => T;
}

export function store<T>(value: T): Store<T> {
  const hearers = new Set<() => void>();
  const get = () => value;
  const subscribe = (hearer: () => void) => {
    hearers.add(hearer);
    return () => hearers.delete(hearer);
  };
  return {
    get,
    set: (next) => {
      if (Object.is(next, value)) return;
      value = next;
      for (const hearer of [...hearers]) hearer();
    },
    use: () => useSyncExternalStore(subscribe, get),
  };
}
