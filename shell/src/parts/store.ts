// A value that the page draws from, for what an area keeps itself. What the hub has is in server/ (kept.ts).

import { useSyncExternalStore } from 'react';
import { alike } from '../rules/alike.ts';

export interface Read<T> {
  readonly get: () => T;
  /** `hearer` runs whenever it changes, until what this answers is called. */
  readonly subscribe: (hearer: () => void) => () => void;
  /** The value now, in a component: drawn again when it changes. */
  readonly use: () => T;
}

export interface Store<T> extends Read<T> {
  readonly set: (next: T) => void;
}

export function store<T>(value: T): Store<T> {
  const hearers = new Set<() => void>();
  const get = () => value;
  const subscribe = (hearer: () => void) => {
    hearers.add(hearer);
    return () => void hearers.delete(hearer);
  };
  return {
    get,
    subscribe,
    set: (next) => {
      if (Object.is(next, value)) return;
      value = next;
      for (const hearer of [...hearers]) hearer();
    },
    use: () => useSyncExternalStore(subscribe, get),
  };
}

type Values<Of extends readonly unknown[]> = { [I in keyof Of]: Of[I] extends Pick<Read<infer T>, 'get'> ? T : never };

/** A value that is made of others. It stays the same object as long as each of them does, and where the new one would hold the same: nothing is drawn again for it. */
export function madeOf<const Of extends readonly Pick<Read<unknown>, 'get' | 'subscribe'>[], T>(of: Of, make: (...values: Values<Of>) => T): Read<T> {
  let last: { values: readonly unknown[]; made: T } | null = null;
  const get = () => {
    const values = of.map((one) => one.get());
    if (last && values.every((value, i) => Object.is(value, last!.values[i]))) return last.made;
    const made = make(...(values as Values<Of>));
    last = { values, made: last && alike(last.made, made) ? last.made : made };
    return last.made;
  };
  const subscribe = (hearer: () => void) => {
    const ends = of.map((one) => one.subscribe(hearer));
    return () => ends.forEach((end) => end());
  };
  return { get, subscribe, use: () => useSyncExternalStore(subscribe, get) };
}
