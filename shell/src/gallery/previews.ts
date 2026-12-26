// Which cards show their tile live. A tile is a page of its own in a frame, so only a few are live at once.

import { useCallback, useEffect, useRef, useState } from 'react';

/** How far beyond the visible part a card counts as near. */
const NEAR_MARGIN = '400px 0px';
/** At most this many previews are live at once; the others show their title on a plain tile. */
const LIVE_PREVIEWS = 12;

/**
 * Which cards show their preview live: of those near the visible part (`near`), in the page's
 * order, at most `max`; those live already stay so first, so that scrolling a little does not load
 * a frame again (which would also lose what was changed in it).
 */
export function chooseLive(order: readonly string[], near: ReadonlySet<string>, current: readonly string[], max = LIVE_PREVIEWS): string[] {
  const kept = current.filter((id) => near.has(id) && order.includes(id)).slice(0, max);
  const chosen = new Set(kept);
  for (const id of order) {
    if (chosen.size >= max) break;
    if (near.has(id)) chosen.add(id);
  }
  // In the page's order, so that the answer does not depend on how it came about.
  return order.filter((id) => chosen.has(id));
}

/**
 * Watches the cards' previews and keeps at most 12 of those near the visible part live. `observe`
 * is the ref of a card's preview, which carries its id. `margin` is how far beyond the visible part
 * a card counts as near.
 */
export function useLivePreviews(order: readonly string[], margin = NEAR_MARGIN): { ids: ReadonlySet<string>; observe: (id: string) => (element: HTMLElement | null) => void } {
  const [near, setNear] = useState<ReadonlySet<string>>(() => new Set());
  const observer = useRef<IntersectionObserver | null>(null);
  const elements = useRef(new Map<string, HTMLElement>());
  const refs = useRef(new Map<string, (element: HTMLElement | null) => void>());
  const liveRef = useRef<string[]>([]);

  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return;
    const watcher = new IntersectionObserver(
      (records) => {
        setNear((before) => {
          const next = new Set(before);
          for (const record of records) {
            const id = (record.target as HTMLElement).dataset.entry;
            if (!id) continue;
            if (record.isIntersecting) next.add(id);
            else next.delete(id);
          }
          return next;
        });
      },
      { rootMargin: margin },
    );
    observer.current = watcher;
    for (const element of elements.current.values()) watcher.observe(element);
    return () => {
      watcher.disconnect();
      observer.current = null;
    };
  }, [margin]);

  const observe = useCallback((id: string) => {
    let ref = refs.current.get(id);
    if (!ref) {
      ref = (element: HTMLElement | null) => {
        const before = elements.current.get(id);
        if (before && before !== element) {
          observer.current?.unobserve(before);
          elements.current.delete(id);
          setNear((set) => {
            if (!set.has(id)) return set;
            const next = new Set(set);
            next.delete(id);
            return next;
          });
        }
        if (element) {
          elements.current.set(id, element);
          observer.current?.observe(element);
        }
      };
      refs.current.set(id, ref);
    }
    return ref;
  }, []);

  const ids = chooseLive(order, near, liveRef.current);
  liveRef.current = ids;
  return { ids: new Set(ids), observe };
}

/** A tile's address that went stale is asked for again with the whole list, at most this often. */
const STALE_MS = 20_000;

/** Asks for the list again, `again`, when a frame says that its address went stale. */
export function useStale(again: () => void): () => void {
  const last = useRef(0);
  return useCallback(() => {
    if (Date.now() - last.current < STALE_MS) return;
    last.current = Date.now();
    again();
  }, [again]);
}
