// Dragging an entry of the grid while it is arranged, or its corner: from the press to letting go, in places of the grid. The
// drag itself changes nothing: whoever has the grid shows it, and decides what letting go does.

import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { GRID_COLUMNS, GRID_ROW_HEIGHT, isFolder, type PinnedEntry } from '../shared/index.ts';
import { fit, type Rect } from './layout.ts';

type Mode = 'move' | 'resize';

export interface Drag {
  index: number;
  mode: Mode;
  pointer: number;
  /** A finger: while it drags, the page does not scroll. */
  touch: boolean;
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

/** The folder (its index) whose cover, where it stands now, is under the pointer, for the entry at `index`. */
function folderAt(grid: HTMLElement | null, layout: readonly PinnedEntry[], { clientX, clientY }: PointerEvent, index: number): number | null {
  if (!grid) return null;
  const { col, row } = stepsOf(grid);
  const rect = grid.getBoundingClientRect();
  const x = (clientX - rect.left) / col;
  const y = (clientY - rect.top) / row;
  const found = layout.findIndex((entry, i) => i !== index && isFolder(entry) && x >= entry.x && x < entry.x + entry.w && y >= entry.y && y < entry.y + entry.h);
  return found < 0 ? null : found;
}

/** Where a pointer was pressed. */
interface Press {
  pointer: number;
  touch: boolean;
  x: number;
  y: number;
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

  const begin = (element: HTMLElement, { pointer, touch, x, y }: Press, index: number, mode: Mode) => {
    const entry = layout[index];
    if (!entry) return;
    try {
      element.setPointerCapture(pointer);
    } catch {
      // The pointer is gone already.
      return;
    }
    const origin = { x: entry.x, y: entry.y, w: entry.w, h: entry.h };
    onBegin(index);
    setDrag({ index, mode, pointer, touch, startX: x, startY: y, origin, target: origin, dx: 0, dy: 0, over: null });
  };

  const start = (event: PointerEvent<HTMLElement>, index: number, mode: Mode) => {
    if (event.button !== 0 || !event.isPrimary || !layout[index]) return;
    const element = event.currentTarget;
    const at = { pointer: event.pointerId, touch: event.pointerType === 'touch', x: event.clientX, y: event.clientY };
    event.stopPropagation();
    if (at.touch && mode === 'move') {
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
    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;
    const over = active.mode === 'move' && overFolders ? folderAt(gridRef.current, layout, event, active.index) : null;
    setDrag({ ...active, dx, dy, target: targetOf(active, dx, dy, stepsOf(gridRef.current)), over });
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
    /** For the element that an entry is dragged by, or its size. */
    handlers: (index: number, mode: Mode) => ({
      onPointerDown: (event: PointerEvent<HTMLElement>) => start(event, index, mode),
      onPointerMove: move,
      onPointerUp: end,
      onPointerCancel: cancel,
    }),
  };
}
