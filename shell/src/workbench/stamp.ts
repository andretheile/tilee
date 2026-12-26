import { useSyncExternalStore } from 'react';
import { hear, whenMissed } from '../server/index.ts';

/**
 * A hook with another number whenever the hub says one of these events, and after every gap in the stream: for what a
 * component asks for by itself, as it belongs to nobody else on the page.
 */
export function stamp(...events: readonly string[]): () => number {
  let now = 0;
  const hearers = new Set<() => void>();
  const count = () => {
    now += 1;
    for (const hearer of [...hearers]) hearer();
  };
  for (const event of events) hear(event, count);
  whenMissed(count);
  const subscribe = (hearer: () => void) => {
    hearers.add(hearer);
    return () => void hearers.delete(hearer);
  };
  return () => useSyncExternalStore(subscribe, () => now);
}
