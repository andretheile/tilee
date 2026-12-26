// Where the dock with the chat button lies, and when it makes room for what is under it.

import { useEffect, useSyncExternalStore } from 'react';
import { movedByItself } from '../tile/index.ts';

/** Tiles on the board under the pointer (a mouse or a pen) or holding the focus. */
const TILE = '.tile';
/** What goes on from the First steps card's step (Steps.tsx). */
const ONWARD = '.first-steps .first-step-actions:has(> .button)';

/**
 * At rest the dock does not hide what the person points at or works in: while the pointer (not a
 * finger) or the focus is in a tile on the board that the dock lies over, the dock gives way
 * (`data-give-way` on its wrap; the keyboard guard's label marks the dock itself, float-clear.ts). As
 * there it fades and keeps its area, so that a press aimed at Chat is never the tile's; the pointer
 * coming onto it, or leaving the tile, and the focus leaving the tile bring it back. In an opened
 * tile's sheet it stays: there it opens that tile's chat.
 *
 * Over the First steps card's button that goes on (`data-onward`), which looks like Chat's, it is out
 * of the way for everybody, a finger too: a press there is the card's.
 */
export function useDockGivesWay(el: HTMLDivElement | null): void {
  useEffect(() => {
    if (!el || el.closest('.tile-sheet')) return;
    let pointed: Element | null = null;
    // The pointer on the dock: it shows, whatever has the focus.
    let onDock = false;
    let frame = 0;
    const decide = () => {
      frame = 0;
      const dock = el.firstElementChild;
      const focused = document.activeElement?.closest(TILE) ?? null;
      const box = dock?.getBoundingClientRect();
      const lies = (r: DOMRect) => box !== undefined && r.left < box.right && r.right > box.left && r.top < box.bottom && r.bottom > box.top;
      const under = (tile: Element | null) => tile !== null && tile.isConnected && !tile.closest('.tile-sheet') && lies(tile.getBoundingClientRect());
      const onward = document.querySelector(ONWARD);
      if (onward && lies(onward.getBoundingClientRect())) el.dataset.onward = '';
      else delete el.dataset.onward;
      if (!onDock && (under(pointed) || under(focused))) el.dataset.giveWay = '';
      else delete el.dataset.giveWay;
    };
    const later = () => {
      if (!frame) frame = window.requestAnimationFrame(decide);
    };
    const over = (event: PointerEvent) => {
      if (event.pointerType === 'touch') return;
      onDock = event.target instanceof Node && el.contains(event.target);
      pointed = event.target instanceof Element ? event.target.closest(TILE) : null;
      later();
    };
    // The pointer left the page (into the browser's own parts).
    const left = (event: PointerEvent) => {
      if (event.relatedTarget === null && event.pointerType !== 'touch') {
        pointed = null;
        onDock = false;
        later();
      }
    };
    document.addEventListener('pointerover', over, true);
    document.addEventListener('pointerout', left, true);
    document.addEventListener('focusin', later, true);
    document.addEventListener('focusout', later, true);
    // The focus going into a tile's frame, or out of it, is the window's blur and focus.
    window.addEventListener('blur', later);
    window.addEventListener('focus', later);
    window.addEventListener('scroll', later, { capture: true, passive: true });
    window.addEventListener('resize', later);
    // The card goes on to its next step, or the tiles find their height: the page's height changes.
    const height = new ResizeObserver(later);
    height.observe(document.body);
    return () => {
      height.disconnect();
      document.removeEventListener('pointerover', over, true);
      document.removeEventListener('pointerout', left, true);
      document.removeEventListener('focusin', later, true);
      document.removeEventListener('focusout', later, true);
      window.removeEventListener('blur', later);
      window.removeEventListener('focus', later);
      window.removeEventListener('scroll', later, { capture: true });
      window.removeEventListener('resize', later);
      window.cancelAnimationFrame(frame);
      delete el.dataset.giveWay;
      delete el.dataset.onward;
    };
  }, [el]);
}

/** Where the top bar stays in view while the page scrolls (board/board.css), so that the chat can stand in it. */
const BAR_STAYS = '(min-width: 721px) and (min-height: 501px)';

function subscribeBar(onChange: () => void): () => void {
  const media = window.matchMedia(BAR_STAYS);
  media.addEventListener('change', onChange);
  return () => media.removeEventListener('change', onChange);
}

export const useBarStays = (): boolean => useSyncExternalStore(subscribeBar, () => window.matchMedia(BAR_STAYS).matches);

/** A scroll of fewer pixels than this is no direction. */
const ASIDE_AFTER = 8;

/**
 * In a look that has the chat in the bar, the dock of a phone steps aside while the page scrolls down
 * (`data-aside` on its wrap) and comes back with the first scroll up, at the page's end, where the
 * last row has room above it, and when it has something new to say. It keeps its place for the
 * keyboard, which brings it back too (day.css). What the page moves by itself while tiles above find
 * their height (fit.ts) is no scroll of the person's.
 */
export function useDockStepsAside(el: HTMLDivElement | null, news: unknown): void {
  useEffect(() => {
    if (!el || el.closest('.tile-sheet')) return;
    delete el.dataset.aside;
    let from = window.scrollY - movedByItself();
    const look = () => {
      const by = window.scrollY - movedByItself() - from;
      if (Math.abs(by) < ASIDE_AFTER) return;
      from += by;
      const at = window.scrollY;
      const end = document.documentElement.scrollHeight - window.innerHeight;
      if (by > 0 && at > 0 && at < end - ASIDE_AFTER) el.dataset.aside = '';
      else delete el.dataset.aside;
    };
    window.addEventListener('scroll', look, { passive: true });
    return () => window.removeEventListener('scroll', look);
  }, [el, news]);
}
