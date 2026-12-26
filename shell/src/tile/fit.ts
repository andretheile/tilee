// A tile as high as what its cover draws, on a phone (styles.css, the column outside arranging). The
// tile's frame keeps its full height from the wide grid, so nothing in it changes size; its page says
// where on it something is drawn (`board:extent`, the SDK's watchExtent), and the tile's body is a
// window on that band: `--band-top` moves the frame up, `--band-h` is the window's height, and
// `data-more` shows the fade and More where drawn content runs below the frame. A report only chooses
// which band of the tile's own frame shows.
//
// The column does not jump: a tile shows the band this browser saw last at its first paint (the full
// height for a tile never seen); later bands are applied in batches, at most four a second per tile,
// with the eye's place held (the first cell that crosses the viewport's top stays where it is); and
// while a finger is on the screen or the page scrolled in the last 150 ms only tiles wholly below the
// viewport change. The bands are set on the element here, not through React, so that the place is
// held in the same frame in which the heights change. The key holds a hash of the handle (marks.ts).

import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { accountMark } from '../parts/account-mark.ts';

/** Where a cover draws something, in its frame's pixels, and whether more runs below the frame. */
export interface Extent {
  top: number;
  bottom: number;
  more: boolean;
  /** In a frame of one line: the page has no form that fits it. */
  cut?: boolean;
}

/** A tile's band changes at most this often. */
const GAP_MS = 250;
/** After the page scrolled, changes at or above the viewport wait this long. */
const SCROLL_REST_MS = 150;

function fitKey(handle: string, widget: string): string {
  return `tilee.tile-fit:${accountMark(handle)}:${widget}`;
}

/** The band the tile showed last in this browser, or null for a tile never seen here. */
function lastExtent(handle: string, widget: string): Extent | null {
  try {
    const raw = window.localStorage.getItem(fitKey(handle, widget));
    const value = raw ? (JSON.parse(raw) as unknown) : null;
    if (!Array.isArray(value) || value.length !== 3) return null;
    const [top, bottom, more] = value as unknown[];
    if (typeof top !== 'number' || typeof bottom !== 'number' || !Number.isFinite(top) || !Number.isFinite(bottom) || top < 0 || bottom < top || bottom > 4000) return null;
    return { top, bottom, more: more === true };
  } catch {
    // No storage, or something else under the key: the full height.
    return null;
  }
}

function keepExtent(handle: string, widget: string, extent: Extent): void {
  try {
    window.localStorage.setItem(fitKey(handle, widget), JSON.stringify([extent.top, extent.bottom, extent.more]));
  } catch {
    // No storage: the band holds for this page only.
  }
}

interface Fitted {
  body: HTMLElement;
  handle: string;
  widget: string;
  /** The band reported and not shown yet. */
  waiting: Extent | null;
  /** When its band changed last (performance.now). */
  shownAt: number;
}

const fitted = new Set<Fitted>();
let touching = false;
let scrolledAt = -Infinity;
let frame = 0;
let timer: number | undefined;
let listening = false;
let heldBy = 0;

/**
 * How far this page has moved itself so far to hold the eye's place while tiles above it changed their
 * height: what asks which way the person scrolls takes it off (chat/dock-place.ts, the dock that steps aside).
 */
export function movedByItself(): number {
  return heldBy;
}

function show(body: HTMLElement, extent: Extent | null): void {
  if (extent) {
    body.style.setProperty('--band-top', `${extent.top}px`);
    body.style.setProperty('--band-h', `${extent.bottom - extent.top}px`);
  } else {
    body.style.removeProperty('--band-top');
    body.style.removeProperty('--band-h');
  }
  body.toggleAttribute('data-more', extent?.more === true);
}

function listen(): void {
  if (listening) return;
  listening = true;
  const options = { passive: true, capture: true };
  window.addEventListener('touchstart', () => (touching = true), options);
  const lift = () => {
    touching = false;
    schedule();
  };
  window.addEventListener('touchend', lift, options);
  window.addEventListener('touchcancel', lift, options);
  window.addEventListener('scroll', () => (scrolledAt = performance.now()), { passive: true });
}

function schedule(): void {
  if (frame) return;
  frame = window.requestAnimationFrame(flush);
}

/** The first cell of the column that reaches below the viewport's top, and where its top is now. */
function anchor(): { cell: Element; top: number } | null {
  let best: { cell: Element; top: number } | null = null;
  for (const cell of document.querySelectorAll('.grid[data-narrow]:not([data-arranging]) > .cell')) {
    const rect = cell.getBoundingClientRect();
    if (rect.bottom <= 0 || rect.height === 0) continue;
    if (!best || rect.top < best.top) best = { cell, top: rect.top };
  }
  return best;
}

/** Shows the bands that may change now, as one batch, and holds the eye's place; the rest wait. */
function flush(): void {
  frame = 0;
  window.clearTimeout(timer);
  timer = undefined;
  const now = performance.now();
  const held = touching || now - scrolledAt < SCROLL_REST_MS;
  const ready: Fitted[] = [];
  let again = Infinity;
  for (const fit of fitted) {
    if (!fit.waiting) continue;
    const gap = fit.shownAt + GAP_MS - now;
    if (gap > 0) {
      again = Math.min(again, gap);
      continue;
    }
    // While the person scrolls or touches, only what lies wholly below the viewport changes.
    if (held && (fit.body.closest('.cell') ?? fit.body).getBoundingClientRect().top < window.innerHeight) {
      // A finger on the screen: its lift asks again.
      if (!touching) again = Math.min(again, scrolledAt + SCROLL_REST_MS - now);
      continue;
    }
    ready.push(fit);
  }
  if (ready.length > 0) {
    const place = anchor();
    for (const fit of ready) {
      const extent = fit.waiting!;
      fit.waiting = null;
      fit.shownAt = now;
      show(fit.body, extent);
      keepExtent(fit.handle, fit.widget, extent);
    }
    if (place) {
      const moved = place.cell.getBoundingClientRect().top - place.top;
      if (Math.abs(moved) >= 0.5) {
        const from = window.scrollY;
        window.scrollBy(0, moved);
        heldBy += window.scrollY - from;
      }
    }
  }
  if (again !== Infinity) timer = window.setTimeout(schedule, Math.max(16, again));
}

/** So long a page's drawing has to be cut off on its line before the line takes it for that: a page on its way draws more than one thing. */
const CUT_MS = 500;

/**
 * A tile's body as the window on its cover's band, while `as` is `band` (a cover in the board's column
 * whose frame is shown): `ref` goes on the body, `report` takes the frame's reports. The band seen last
 * in this browser is set before the first paint. As one `line` of the list (looks.ts) the body says
 * whether the page has a form of one line (`data-line`: `drawn`, or `cut`), which decides whether it
 * shows or the page's own words do; without the attribute the page has not said it yet. What the page
 * draws is moved to the middle of the line (`--line-shift`).
 */
export function useFit(handle: string, widget: string, as: 'band' | 'line' | null): { ref: RefObject<HTMLDivElement | null>; report: (extent: Extent) => void } {
  const ref = useRef<HTMLDivElement>(null);
  const current = useRef<Fitted | null>(null);
  const isLine = useRef(false);
  const cutTimer = useRef(0);
  useLayoutEffect(() => {
    const body = ref.current;
    isLine.current = as === 'line';
    if (as === 'line') {
      return () => {
        window.clearTimeout(cutTimer.current);
        body?.removeAttribute('data-line');
        body?.style.removeProperty('--line-shift');
      };
    }
    if (as !== 'band' || !body) return;
    listen();
    const fit: Fitted = { body, handle, widget, waiting: null, shownAt: -Infinity };
    show(body, lastExtent(handle, widget));
    fitted.add(fit);
    current.current = fit;
    return () => {
      fitted.delete(fit);
      if (current.current === fit) current.current = null;
      show(body, null);
    };
  }, [as, handle, widget]);
  const report = useCallback((extent: Extent) => {
    if (isLine.current) {
      const body = ref.current;
      window.clearTimeout(cutTimer.current);
      if (!body) return;
      if (extent.cut) {
        cutTimer.current = window.setTimeout(() => body.setAttribute('data-line', 'cut'), CUT_MS);
        return;
      }
      body.setAttribute('data-line', 'drawn');
      body.style.setProperty('--line-shift', `${Math.round((body.clientHeight - extent.top - extent.bottom) / 2)}px`);
      return;
    }
    const fit = current.current;
    if (!fit) return;
    fit.waiting = extent;
    schedule();
  }, []);
  return { ref, report };
}

/**
 * The height a tile's body offers a card that fits itself to its room (the set-up card, the yes to what
 * runs at a connector): its own; in the phone's column, where such a body is as high as its card, the
 * most it may grow to.
 */
export function bodyRoom(body: HTMLElement): number {
  const most = parseFloat(window.getComputedStyle(body).maxHeight);
  return Math.max(body.clientHeight, Number.isFinite(most) ? most : 0);
}
