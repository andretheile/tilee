// The conversation's own scroll. While the person is at its end, the end stays in view as the conversation grows; scrolled
// up, nothing moves.

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react';

/** Nearer to the end than this is at the end. */
export const AT_END = 48;

export interface Follow {
  log: RefObject<HTMLDivElement | null>;
  /** The person is at the end. To set it brings the end into view with the next thing that is added. */
  atEnd: RefObject<boolean>;
  /** The log was scrolled. */
  onScroll: () => void;
}

/** Runs `changed` whenever something is put into an element or taken out, or a part of it changes its size, until the answer is called. */
export function watchContents(element: HTMLElement, changed: () => void): () => void {
  const sizes = new ResizeObserver(changed);
  const watch = () => {
    sizes.disconnect();
    sizes.observe(element);
    for (const child of element.children) sizes.observe(child);
  };
  const added = new MutationObserver(() => {
    watch();
    changed();
  });
  watch();
  added.observe(element, { childList: true });
  return () => {
    sizes.disconnect();
    added.disconnect();
  };
}

/** `grows` changes with everything that the conversation itself gets. */
export function useFollow(grows: readonly unknown[]): Follow {
  const log = useRef<HTMLDivElement>(null);
  const atEnd = useRef(true);
  // Where the log stood when the page last put it there or heard of the person's scrolling.
  const stood = useRef<{ top: number; height: number; view: number } | null>(null);
  const remember = ({ scrollTop, scrollHeight, clientHeight }: HTMLElement) => {
    stood.current = { top: scrollTop, height: scrollHeight, view: clientHeight };
  };
  // The browser tells of a scroll only with the next frame: a log that stands higher than it was left has been scrolled up
  // just now, and stays. What it lost in height, or its view gained, moves it up too without anyone scrolling.
  const follow = useCallback(() => {
    const el = log.current;
    if (!el || !atEnd.current) return;
    const was = stood.current;
    if (was) {
      const byItself = Math.max(0, was.height - el.scrollHeight) + Math.max(0, el.clientHeight - was.view);
      if (was.top - el.scrollTop - byItself >= AT_END) {
        atEnd.current = false;
        return;
      }
    }
    el.scrollTop = el.scrollHeight;
    remember(el);
  }, []);
  useLayoutEffect(() => {
    follow();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as many as there always are
  }, [follow, ...grows]);
  // What comes after the message that brought it (a routine's card, a proposal, tiles with their previews) grows the
  // conversation later: the new card then stands whole above the composer, its buttons included.
  useEffect(() => (log.current ? watchContents(log.current, follow) : undefined), [follow]);
  return useMemo(
    () => ({
      log,
      atEnd,
      onScroll: () => {
        const el = log.current;
        if (!el) return;
        // The browser tells of the page's own scroll to the end with the next frame, when the conversation may have grown
        // again: the end is then further away, and nobody went from it. Whoever leaves the end scrolls up.
        const isFurtherUp = stood.current === null || el.scrollTop < stood.current.top - 1;
        const isNear = el.scrollHeight - el.scrollTop - el.clientHeight < AT_END;
        atEnd.current = isNear || (atEnd.current && !isFurtherUp);
        remember(el);
      },
    }),
    [],
  );
}
