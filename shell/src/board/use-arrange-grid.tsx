// Arrange mode: the owner moves and resizes the tiles of the pinned grid by hand, with the pointer or the keyboard. Taking
// a tile off the board is in the tile's own menu, and adding one under the bar's "+" (AddMenu.tsx); only the page's own
// arrangement, whose tiles have neither, is filled and emptied here. A layer over each tile takes the pointer, so a tile's
// frame never sees it; moves and sizes snap to the grid; a tile placed onto others pushes them down; tiles are at least 2 by
// 1. In one column, as on a narrow screen, nothing is dragged: there buttons move the tiles up and down (PhoneMoves.tsx).

import { useEffect, useRef, useState } from 'react';
import { RemoveIcon, ResizeIcon } from '../components/icons.tsx';
import { withoutTile } from '../folders.ts';
import { t } from '../i18n/index.ts';
import { describePlace, fit, place, type Rect } from '../layout.ts';
import { GRID_COLUMNS, GRID_ROW_HEIGHT, isFolder, type PinnedEntry } from '../shared/index.ts';

type Gesture = {
  index: number;
  mode: 'move' | 'resize';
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
};

/**
 * On a touch screen a tile is picked up by holding it this long; a finger that moves sooner scrolls
 * the board, which is mostly tiles, instead of dragging one.
 */
const HOLD_MS = 350;
/** How far a finger may wander while it holds a tile. */
const HOLD_SLOP = 8;

interface ArrangeOptions {
  /** Off: the grid is shown as it is, and nothing here reacts. */
  enabled: boolean;
  /** Tiles are taken off here too, with a button and the Delete key: on the page's own arrangement. */
  removes: boolean;
  layout: readonly PinnedEntry[];
  /** The title of an entry: a tile's, or a folder's name. */
  titleOf: (entry: PinnedEntry) => string;
  onChange: (layout: PinnedEntry[], said: string) => void;
  /**
   * The entry at `index` was let go over the cover of folder `key`: a tile goes into it; a folder is
   * refused. Without it, the grid has no folders to drop onto (a folder's own page).
   */
  onInto?: (index: number, key: string) => void;
}

/**
 * Arranging the pinned grid, for the grid's own cells (so that no widget frame moves in the page and
 * reloads). While a tile is dragged it follows the pointer, a dashed outline shows where it will land,
 * and the tiles in the way move down to make room.
 */
export function useArrangeGrid({ enabled, removes, layout, titleOf, onChange, onInto }: ArrangeOptions) {
  const gridRef = useRef<HTMLDivElement>(null);
  const [gesture, setGesture] = useState<Gesture | null>(null);
  const [focus, setFocus] = useState<number | null>(null);
  // The tile resized with the keyboard, until the focus leaves it: it shows its size as one being dragged does.
  const [sized, setSized] = useState<number | null>(null);
  const layers = useRef(new Map<number, HTMLDivElement>());
  const active = enabled ? gesture : null;

  const metrics = () => {
    const grid = gridRef.current;
    const style = grid ? getComputedStyle(grid) : null;
    const gap = style ? parseFloat(style.columnGap) || 0 : 16;
    const width = grid?.getBoundingClientRect().width ?? 1200;
    // A look may have rows of its own height (`--row`).
    const row = (style && parseFloat(style.gridAutoRows)) || GRID_ROW_HEIGHT;
    return { col: (width - gap * (GRID_COLUMNS - 1)) / GRID_COLUMNS + gap, row: row + gap };
  };

  // Over a folder's cover nothing makes room: the cover stays under the pointer, which may let go there.
  const shown = active && active.over === null ? place(layout, active.index, active.target) : layout;

  /** The folder (its index) whose cover, where it stands now, is under the pointer at this place on the screen. */
  const folderAt = (clientX: number, clientY: number, index: number): number | null => {
    const grid = gridRef.current;
    if (!onInto || !grid) return null;
    const { col, row } = metrics();
    const rect = grid.getBoundingClientRect();
    const x = (clientX - rect.left) / col;
    const y = (clientY - rect.top) / row;
    const found = layout.findIndex((entry, i) => i !== index && isFolder(entry) && x >= entry.x && x < entry.x + entry.w && y >= entry.y && y < entry.y + entry.h);
    return found < 0 ? null : found;
  };

  /** A finger holding a tile, not yet long enough to pick it up. */
  const holding = useRef<{ pointer: number; x: number; y: number; timer: number } | null>(null);
  const letGo = () => {
    if (holding.current) window.clearTimeout(holding.current.timer);
    holding.current = null;
  };
  useEffect(() => letGo, []);

  const begin = (element: HTMLElement, pointer: number, touch: boolean, x: number, y: number, index: number, mode: Gesture['mode']) => {
    const entry = layout[index];
    if (!entry) return;
    try {
      element.setPointerCapture(pointer);
    } catch {
      // The pointer is gone already.
      return;
    }
    const origin = { x: entry.x, y: entry.y, w: entry.w, h: entry.h };
    setFocus(index);
    layers.current.get(index)?.focus({ preventScroll: true });
    setGesture({ index, mode, pointer, touch, startX: x, startY: y, origin, target: origin, dx: 0, dy: 0, over: null });
  };

  const start = (event: React.PointerEvent, index: number, mode: Gesture['mode']) => {
    if (event.button !== 0 || !event.isPrimary) return;
    if (!layout[index]) return;
    const element = event.currentTarget as HTMLElement;
    const { pointerId, clientX, clientY } = event;
    const touch = event.pointerType === 'touch';
    if (touch && mode === 'move') {
      // A finger moves a tile once it has held it a moment; a swipe before that scrolls the board.
      event.stopPropagation();
      letGo();
      const timer = window.setTimeout(() => {
        holding.current = null;
        begin(element, pointerId, true, clientX, clientY, index, mode);
      }, HOLD_MS);
      holding.current = { pointer: pointerId, x: clientX, y: clientY, timer };
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    begin(element, pointerId, touch, clientX, clientY, index, mode);
  };

  // While a finger drags a tile, the page under it does not scroll.
  const dragging = active?.touch ?? false;
  useEffect(() => {
    if (!dragging) return;
    const keep = (event: TouchEvent) => {
      if (event.cancelable) event.preventDefault();
    };
    window.addEventListener('touchmove', keep, { passive: false });
    return () => window.removeEventListener('touchmove', keep);
  }, [dragging]);

  const move = (event: React.PointerEvent) => {
    const held = holding.current;
    if (held && event.pointerId === held.pointer && Math.hypot(event.clientX - held.x, event.clientY - held.y) > HOLD_SLOP) letGo();
    if (!active || event.pointerId !== active.pointer) return;
    const { col, row } = metrics();
    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;
    const { origin } = active;
    const target =
      active.mode === 'move'
        ? fit({ ...origin, x: origin.x + dx / col, y: origin.y + dy / row })
        : fit({ ...origin, w: Math.min(origin.w + dx / col, GRID_COLUMNS - origin.x), h: origin.h + dy / row });
    const over = active.mode === 'move' ? folderAt(event.clientX, event.clientY, active.index) : null;
    setGesture({ ...active, dx, dy, target, over });
  };

  const end = (event: React.PointerEvent) => {
    if (holding.current?.pointer === event.pointerId) letGo();
    if (!active || event.pointerId !== active.pointer) return;
    const { index, target, origin, over } = active;
    setGesture(null);
    const into = over !== null ? layout[over] : undefined;
    if (into && isFolder(into)) {
      onInto?.(index, into.folder);
      return;
    }
    if (target.x === origin.x && target.y === origin.y && target.w === origin.w && target.h === origin.h) return;
    const entry = layout[index];
    onChange(place(layout, index, target), t('{title}: {place}.', { title: entry ? titleOf(entry) : '', place: describePlace(target) }));
  };

  const cancel = (event: React.PointerEvent) => {
    // The browser took the finger for scrolling.
    if (holding.current?.pointer === event.pointerId) letGo();
    if (active && event.pointerId === active.pointer) setGesture(null);
  };

  /** A tile goes off the page; it stays on the board. */
  const remove = (index: number) => {
    const entry = layout[index];
    if (!entry || isFolder(entry)) return;
    onChange(withoutTile(layout, entry.widget), t('{title} is off the page.', { title: titleOf(entry) }));
  };

  const onKey = (event: React.KeyboardEvent, index: number) => {
    if (event.target !== event.currentTarget) return;
    const entry = layout[index];
    if (!entry) return;
    if (removes && (event.key === 'Delete' || event.key === 'Backspace')) {
      event.preventDefault();
      remove(index);
      return;
    }
    const step: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const delta = step[event.key];
    if (!delta) return;
    event.preventDefault();
    const [dx, dy] = delta;
    const rect = event.shiftKey
      ? fit({ ...entry, w: Math.min(entry.w + dx, GRID_COLUMNS - entry.x), h: entry.h + dy })
      : fit({ ...entry, x: entry.x + dx, y: entry.y + dy });
    if (rect.x === entry.x && rect.y === entry.y && rect.w === entry.w && rect.h === entry.h) return;
    setSized(event.shiftKey ? index : null);
    onChange(place(layout, index, rect), t('{title}: {place}.', { title: titleOf(entry), place: describePlace(rect) }));
  };

  // Keyboard focus stays on the tile that moved.
  useEffect(() => {
    if (!enabled || focus === null || gesture) return;
    if (document.activeElement?.closest('.arrange-layer')) layers.current.get(focus)?.focus({ preventScroll: true });
  }, [enabled, layout, focus, gesture]);

  useEffect(() => {
    if (!enabled) setGesture(null);
  }, [enabled]);

  /** Where a cell is drawn: the dragged one stays at its place and follows the pointer. */
  const cellStyle = (index: number, entry: Rect): Record<string, string | number | undefined> => {
    const dragging = active?.index === index && active.mode === 'move';
    const at = dragging ? active.origin : entry;
    return {
      '--x': at.x + 1,
      '--y': at.y + 1,
      '--w': at.w,
      '--h': at.h,
      transform: dragging ? `translate(${active.dx}px, ${active.dy}px)` : undefined,
    };
  };

  const isMoving = (index: number) => active?.index === index;

  /** A folder's cover under a dragged entry: it takes a tile, and refuses a folder. */
  const dropOn = (index: number): 'takes' | 'refuses' | undefined => {
    if (!active || active.over !== index) return undefined;
    const dragged = layout[active.index];
    return dragged && isFolder(dragged) ? 'refuses' : 'takes';
  };

  /** The layer over a tile that takes the pointer and the keyboard. */
  const layer = (index: number, entry: PinnedEntry) => {
    if (!enabled) return null;
    const title = titleOf(entry);
    const folder = isFolder(entry);
    const size = active?.index === index && active.mode === 'resize' ? active.target : sized === index ? entry : null;
    return (
      <div
        ref={(node) => {
          if (node) layers.current.set(index, node);
          else layers.current.delete(index);
        }}
        className="arrange-layer"
        role="button"
        tabIndex={0}
        aria-roledescription={t('movable tile')}
        aria-label={
          folder
            ? t('Folder {title}, {place}. Arrow keys move it, Shift and arrow keys resize it.', { title, place: describePlace(entry) })
            : removes
              ? t('{title}, {place}. Arrow keys move it, Shift and arrow keys resize it, Delete takes it off the page.', { title, place: describePlace(entry) })
              : t('{title}, {place}. Arrow keys move it, Shift and arrow keys resize it.', { title, place: describePlace(entry) })
        }
        data-widget={folder ? undefined : entry.widget}
        data-folder={folder ? entry.folder : undefined}
        onPointerDown={(e) => start(e, index, 'move')}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={cancel}
        onKeyDown={(e) => onKey(e, index)}
        onFocus={() => setFocus(index)}
        onBlur={() => setSized(null)}
        // A finger holding a tile asks for no menu.
        onContextMenu={(e) => {
          if (holding.current || active?.touch) e.preventDefault();
        }}
      >
        {size && (
          <span className="arrange-size" aria-hidden="true">
            {size.w} × {size.h}
          </span>
        )}
        {removes && !folder && (
          <button
            type="button"
            className="arrange-remove"
            aria-label={t('Take {title} off the page', { title })}
            title={t('Take off the page (the tile stays on your board)')}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              remove(index);
            }}
          >
            <RemoveIcon size={15} />
          </button>
        )}
        <span
          className="arrange-resize"
          aria-hidden="true"
          title={t('Drag to resize')}
          onPointerDown={(e) => start(e, index, 'resize')}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={cancel}
        >
          <ResizeIcon size={13} />
        </span>
      </div>
    );
  };

  /** The dashed outline where a dragged tile will land. */
  const target =
    active?.mode === 'move' && active.over === null ? (
      <div
        className="arrange-target"
        aria-hidden="true"
        style={{ '--x': active.target.x + 1, '--y': active.target.y + 1, '--w': active.target.w, '--h': active.target.h } as React.CSSProperties}
      />
    ) : null;

  return { gridRef, shown, cellStyle, isMoving, dropOn, layer, target };
}
