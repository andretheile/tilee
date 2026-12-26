import { useEffect, type RefObject } from 'react';

/**
 * Marks the top bar `data-scrolled` while the page is scrolled down: on a wide screen, where the bar
 * stays in view, it takes its smaller form then (styles.css). Set on the element itself, so that a
 * scroll does not render the board again.
 *
 * The smaller bar leaves the room of the full one to the page (`--bar-rest`, the difference, below
 * it): nothing under the bar moves and the page stays as long as it was. Without that the browser
 * scrolled back by what the bar had lost, to hold what was in view in its place, and at the top
 * again the bar grew: a small scroll went back by itself, and on a page hardly longer than the
 * window the bar changed its form again and again. The smaller bar's height is `--bar-pinned` on
 * the root, for what sticks under it.
 */
export function usePinnedBar(bar: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    let frame = 0;
    const look = () => {
      frame = 0;
      const el = bar.current;
      if (!el) return;
      const scrolled = window.scrollY > 4;
      if (scrolled === 'scrolled' in el.dataset) return;
      if (scrolled) {
        // To measure the smaller bar the page is laid out once with too much room below it (never
        // too little: a shorter page would pull the scroll position back), and the browser does
        // not hold the page for that one layout.
        // Measured to the fraction of a pixel (offsetHeight rounds), so that the page's length stays exact.
        const root = document.documentElement;
        const height = () => el.getBoundingClientRect().height;
        const full = height();
        // On the body too: the browser holds the window by either of them.
        for (const held of [root, document.body]) held.style.overflowAnchor = 'none';
        el.style.setProperty('--bar-rest', `${full}px`);
        el.dataset.scrolled = '';
        const small = height();
        el.style.setProperty('--bar-rest', `${Math.max(0, full - small)}px`);
        // What sticks under the smaller bar (Arrange's bar) stands this far down.
        root.style.setProperty('--bar-pinned', `${small}px`);
        void el.offsetHeight;
        for (const held of [root, document.body]) held.style.overflowAnchor = '';
      } else {
        delete el.dataset.scrolled;
        el.style.removeProperty('--bar-rest');
      }
    };
    const onScroll = () => {
      if (!frame) frame = window.requestAnimationFrame(look);
    };
    look();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [bar]);
}
