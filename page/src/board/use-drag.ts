// Dragging an entry of the grid while it is arranged, or its corner: from the press to letting go, in places of the grid. The
// drag itself changes nothing: whoever has the grid shows it, and decides what letting go does. Near the upper and the lower
// edge of the window the page scrolls along, and Escape ends the drag as if nothing had been dragged.

import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { GRID_COLUMNS, GRID_ROW_HEIGHT, isFolder, type PinnedEntry } from '../shared/index.ts';
import { fit, type Rect } from './layout.ts';

type Mode = 'move' | 'resize';

export interface Drag {
  index: number;
  mode: Mode;
  pointer: number;
  /** A finger: while it drags, the page does not scroll under it. */
  touch: boolean;
  /** Where it was pressed, from the grid's upper left corner, so that the tile stays under the pointer while the page scrolls. */
  startX: number;
  startY: number;
  origin: Rect;
  target: Rect;
  dx: number;
  dy: number;
  /** The folder whose cover the pointer is over (its index): let go there, the tile goes into it. */
  over: number | null;
}

/**
 * On a touch screen a tile is picked up by holding it this long; a finger that moves sooner scrolls
 * the board, which is mostly tiles, instead of dragging one.
 */
const HOLD_MS = 350;
/** How far a finger may wander while it holds a tile. */
const HOLD_SLOP = 8;

/** So near to the window's edge, or to the bar that stands there, the page scrolls along; the nearer, the faster. */
const EDGE = 72;
/** At the edge itself and beyond it, in pixels a second. */
const EDGE_SPEED = 1100;

/** How fast the page scrolls with the pointer at this height: up below 0, and 0 away from the edges. */
function edgeSpeed(clientY: number): number {
  // While arranging, the bar with Done stands at the top of the window (board.css).
  const top = Math.max(0, document.querySelector('.arrange-bar:not([data-narrow]), .arrange-bar[data-narrow] > .arrange-head')?.getBoundingClientRect().bottom ?? 0);
  const near = (distance: number) => Math.min(1, Math.max(0, 1 - distance / EDGE)) * EDGE_SPEED;
  return near(window.innerHeight - clientY) - near(clientY - top);
}

/** A point of the window, from the grid's upper left corner. */
function onGrid(grid: HTMLElement | null, { x, y }: Point): Point {
  const rect = grid?.getBoundingClientRect();
  return { x: x - (rect?.left ?? 0), y: y - (rect?.top ?? 0) };
}

interface Point {
  x: number;
  y: number;
}

/** How far it is from one column to the next, and from one row, in pixels. */
function stepsOf(grid: HTMLElement | null): { col: number; row: number } {
  const style = grid ? getComputedStyle(grid) : null;
  const gap = style ? parseFloat(style.columnGap) || 0 : 16;
  const width = grid?.getBoundingClientRect().width ?? 1200;
  // A look may have rows of its own height (`--row`).
  const row = (style && parseFloat(style.gridAutoRows)) || GRID_ROW_HEIGHT;
  return { col: (width - gap * (GRID_COLUMNS - 1)) / GRID_COLUMNS + gap, row: row + gap };
}

/** Where the entry would land, or how large it would be, with the pointer this far from where it was pressed. */
function targetOf({ mode, origin }: Drag, dx: number, dy: number, { col, row }: { col: number; row: number }): Rect {
  if (mode === 'move') return fit({ ...origin, x: origin.x + dx / col, y: origin.y + dy / row });
  return fit({ ...origin, w: Math.min(origin.w + dx / col, GRID_COLUMNS - origin.x), h: origin.h + dy / row });
}

/** The folder (its index) whose cover, where it stands now, is at this point of the grid, for the entry at `index`. */
function folderAt(layout: readonly PinnedEntry[], at: Point, { col, row }: { col: number; row: number }, index: number): number | null {
  const x = at.x / col;
  const y = at.y / row;
  const found = layout.findIndex((entry, i) => i !== index && isFolder(entry) && x >= entry.x && x < entry.x + entry.w && y >= entry.y && y < entry.y + entry.h);
  return found < 0 ? null : found;
}

/** Where a pointer was pressed, in the window. */
interface Press extends Point {
  pointer: number;
  touch: boolean;
}

/** A finger holding a tile, not yet long enough to pick it up. */
function useHold() {
  const holding = useRef<(Press & { timer: number }) | null>(null);
  const letGo = () => {
    if (holding.current) window.clearTimeout(holding.current.timer);
    holding.current = null;
  };
  useEffect(() => letGo, []);
  return {
    is: () => holding.current !== null,
    /** `then` once the finger has held the tile long enough. */
    begin: (press: Press, then: () => void) => {
      letGo();
      const timer = window.setTimeout(() => {
        holding.current = null;
        then();
      }, HOLD_MS);
      holding.current = { ...press, timer };
    },
    wanders: ({ pointerId, clientX, clientY }: PointerEvent) => {
      const held = holding.current;
      if (held && pointerId === held.pointer && Math.hypot(clientX - held.x, clientY - held.y) > HOLD_SLOP) letGo();
    },
    ends: ({ pointerId }: PointerEvent) => {
      if (holding.current?.pointer === pointerId) letGo();
    },
  };
}

/** While a finger drags a tile, the page under it does not scroll. */
function useStillPage(byFinger: boolean): void {
  useEffect(() => {
    if (!byFinger) return;
    const keep = (event: TouchEvent) => {
      if (event.cancelable) event.preventDefault();
    };
    window.addEventListener('touchmove', keep, { passive: false });
    return () => window.removeEventListener('touchmove', keep);
  }, [byFinger]);
}

/** While something is dragged: the page scrolls as fast as `speed` says, `onMoved` hears when the grid went elsewhere in the window, however that came about, and Escape calls `onEscape` and nothing else. */
function useWhileDragging(dragging: boolean, gridRef: RefObject<HTMLElement | null>, speed: () => number, onMoved: () => void, onEscape: () => void): void {
  const latest = useRef({ speed, onMoved, onEscape });
  latest.current = { speed, onMoved, onEscape };
  useEffect(() => {
    if (!dragging) return;
    const topNow = () => gridRef.current?.getBoundingClientRect().top;
    let top = topNow();
    let before = performance.now();
    let rest = 0;
    const frame = (now: number) => {
      // A whole pixel at a time, or nothing would come of a slow one.
      rest += (latest.current.speed() * Math.min(now - before, 50)) / 1000;
      before = now;
      const whole = Math.trunc(rest);
      rest -= whole;
      // Down no further than to the end of the grid: what is dragged hangs below it, and the page would grow with it for ever.
      const left = Math.ceil((gridRef.current?.getBoundingClientRect().bottom ?? 0) - (window.innerHeight - EDGE));
      const by = Math.min(whole, Math.max(0, left));
      if (by !== 0) window.scrollBy({ top: by, behavior: 'instant' });
      if (topNow() !== top) latest.current.onMoved();
      top = topNow();
      next = requestAnimationFrame(frame);
    };
    let next = requestAnimationFrame(frame);
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      latest.current.onEscape();
    };
    window.addEventListener('keydown', onKey, { capture: true });
    return () => {
      cancelAnimationFrame(next);
      window.removeEventListener('keydown', onKey, { capture: true });
    };
  }, [dragging, gridRef]);
}

interface DragOptions {
  /** Off: nothing here reacts. */
  enabled: boolean;
  gridRef: RefObject<HTMLElement | null>;
  layout: readonly PinnedEntry[];
  /** An entry can be let go over the cover of a folder. */
  overFolders: boolean;
  onBegin: (index: number) => void;
  onEnd: (drag: Drag) => void;
}

export function useDrag({ enabled, gridRef, layout, overFolders, onBegin, onEnd }: DragOptions) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const active = enabled ? drag : null;
  useEffect(() => {
    if (!enabled) setDrag(null);
  }, [enabled]);

  const held = useHold();
  useStillPage(active?.touch ?? false);
  /** Where the pointer was pressed, and where it is. */
  const pointer = useRef<{ pressed: Point; now: Point }>({ pressed: { x: 0, y: 0 }, now: { x: 0, y: 0 } });
  // A press near the edge that goes nowhere scrolls nothing.
  const speed = () => {
    const { pressed, now } = pointer.current;
    return Math.hypot(now.x - pressed.x, now.y - pressed.y) > HOLD_SLOP ? edgeSpeed(now.y) : 0;
  };

  /** The drag as it is with the pointer where it was last, over the grid where it is now. */
  const follow = () => {
    if (!active) return;
    const steps = stepsOf(gridRef.current);
    const at = onGrid(gridRef.current, pointer.current.now);
    const [dx, dy] = [at.x - active.startX, at.y - active.startY];
    const over = active.mode === 'move' && overFolders ? folderAt(layout, at, steps, active.index) : null;
    setDrag({ ...active, dx, dy, target: targetOf(active, dx, dy, steps), over });
  };
  useWhileDragging(active !== null, gridRef, speed, follow, () => setDrag(null));

  const begin = (element: HTMLElement, press: Press, index: number, mode: Mode) => {
    const entry = layout[index];
    if (!entry) return;
    try {
      element.setPointerCapture(press.pointer);
    } catch {
      // The pointer is gone already.
      return;
    }
    const origin = { x: entry.x, y: entry.y, w: entry.w, h: entry.h };
    const { x: startX, y: startY } = onGrid(gridRef.current, press);
    pointer.current = { pressed: press, now: press };
    onBegin(index);
    setDrag({ index, mode, pointer: press.pointer, touch: press.touch, startX, startY, origin, target: origin, dx: 0, dy: 0, over: null });
  };

  const start = (event: PointerEvent<HTMLElement>, index: number, mode: Mode, atOnce: boolean) => {
    if (event.button !== 0 || !event.isPrimary || !layout[index]) return;
    const element = event.currentTarget;
    const at = { pointer: event.pointerId, touch: event.pointerType === 'touch', x: event.clientX, y: event.clientY };
    event.stopPropagation();
    if (at.touch && !atOnce) {
      // A finger moves a tile once it has held it a moment; a swipe before that scrolls the board.
      held.begin(at, () => begin(element, at, index, mode));
      return;
    }
    event.preventDefault();
    begin(element, at, index, mode);
  };

  const move = (event: PointerEvent) => {
    held.wanders(event);
    if (!active || event.pointerId !== active.pointer) return;
    pointer.current.now = { x: event.clientX, y: event.clientY };
    follow();
  };

  const end = (event: PointerEvent) => {
    held.ends(event);
    if (!active || event.pointerId !== active.pointer) return;
    setDrag(null);
    onEnd(active);
  };

  const cancel = (event: PointerEvent) => {
    // The browser took the finger for scrolling.
    held.ends(event);
    if (active && event.pointerId === active.pointer) setDrag(null);
  };

  return {
    drag: active,
    /** Whether a finger holds a tile or drags one. */
    isHeld: () => held.is() || active?.touch === true,
    /** For the element that an entry is dragged by, or its size. `atOnce`: a finger need not hold it first. */
    handlers: (index: number, mode: Mode, atOnce = mode === 'resize') => ({
      onPointerDown: (event: PointerEvent<HTMLElement>) => start(event, index, mode, atOnce),
      onPointerMove: move,
      onPointerUp: end,
      onPointerCancel: cancel,
    }),
  };
}
