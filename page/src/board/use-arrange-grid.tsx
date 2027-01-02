// Arrange mode: the owner moves and resizes the tiles of the pinned grid by hand, with the pointer or the keyboard. Taking
// a tile off the board is in the tile's own menu, and adding one under the bar's "+" (AddMenu.tsx); only the page's own
// arrangement, whose tiles have neither, is filled and emptied here. Moves and sizes snap to the grid, and the others make
// room and close up again (settle, layout.ts); tiles are at least 2 by 1. In one column, as on a narrow screen, each tile is
// a row that is dragged to its place or moved by its arrows (PhoneMoves.tsx).

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { t } from '../i18n/index.ts';
import { GRID_COLUMNS, isFolder, type PinnedEntry } from '../shared/index.ts';
import { ArrangeLayer } from './ArrangeLayer.tsx';
import { withoutTile } from './folders.ts';
import { describePlace, settle, stepped, type Rect } from './layout.ts';
import { useDrag } from './use-drag.ts';

interface ArrangeOptions {
  /** Off: the grid is shown as it is, and nothing here reacts. */
  enabled: boolean;
  /** Tiles are taken off here too, with a button and the Delete key: on the page's own arrangement. */
  removes: boolean;
  layout: PinnedEntry[];
  /** The title of an entry: a tile's, or a folder's name. */
  titleOf: (entry: PinnedEntry) => string;
  onChange: (layout: PinnedEntry[], said: string) => void;
  /**
   * The entry at `index` was let go over the cover of folder `key`: a tile goes into it; a folder is
   * refused. Without it, the grid has no folders to drop onto (a folder's own page).
   */
  onInto?: (index: number, key: string) => void;
}

/** What each arrow key adds to the place, or with Shift to the size. */
const STEPS: Readonly<Record<string, readonly [number, number]>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

/** The layout after this key at entry `index`, or with Shift after its size changed: the same one where the key changes nothing; null for a key that is no arrow. */
function afterKey(layout: PinnedEntry[], index: number, { key, shiftKey }: KeyboardEvent): PinnedEntry[] | null {
  const step = STEPS[key];
  const entry = layout[index];
  if (!step || !entry) return null;
  const [dx, dy] = step;
  return shiftKey ? settle(layout, index, { ...entry, w: Math.min(entry.w + dx, GRID_COLUMNS - entry.x), h: entry.h + dy }) : stepped(layout, index, dx, dy);
}

/** What a folder's cover does with an entry that is let go over it: it takes a tile, and refuses a folder. */
const dropped = (entry: PinnedEntry | undefined): 'takes' | 'refuses' => (entry && isFolder(entry) ? 'refuses' : 'takes');

const at = ({ x, y, w, h }: Rect) => ({ '--x': x + 1, '--y': y + 1, '--w': w, '--h': h });

/**
 * Arranging the pinned grid, for the grid's own cells (so that no widget frame moves in the page and
 * reloads). While a tile is dragged it follows the pointer, a dashed outline shows where it will land,
 * and the others stand as they will then.
 */
export function useArrangeGrid({ enabled, removes, layout, titleOf, onChange, onInto }: ArrangeOptions) {
  const gridRef = useRef<HTMLDivElement>(null);
  const layers = useRef(new Map<number, HTMLDivElement>());
  const [focus, setFocus] = useState<number | null>(null);
  // The tile resized with the keyboard, until the focus leaves it: it shows its size as one being dragged does.
  const [sized, setSized] = useState<number | null>(null);

  const settled = (index: number, next: PinnedEntry[]) => {
    const entry = next[index];
    if (entry && next !== layout) onChange(next, t('{title}: {place}.', { title: titleOf(entry), place: describePlace(entry) }));
  };

  /** A tile goes off the page; it stays on the board. */
  const remove = (index: number) => {
    const entry = layout[index];
    if (!entry || isFolder(entry)) return;
    onChange(withoutTile(layout, entry.widget), t('{title} is off the page.', { title: titleOf(entry) }));
  };

  const { drag, isHeld, handlers } = useDrag({
    enabled,
    gridRef,
    layout,
    overFolders: onInto !== undefined,
    onBegin: (index) => {
      setFocus(index);
      layers.current.get(index)?.focus({ preventScroll: true });
    },
    onEnd: ({ index, target, over }) => {
      const into = over !== null ? layout[over] : undefined;
      if (into && isFolder(into)) onInto?.(index, into.folder);
      else settled(index, settle(layout, index, target));
    },
  });

  const onKey = (event: KeyboardEvent, index: number) => {
    if (event.target !== event.currentTarget) return;
    const entry = layout[index];
    if (!entry) return;
    if (removes && (event.key === 'Delete' || event.key === 'Backspace')) {
      event.preventDefault();
      remove(index);
      return;
    }
    const next = afterKey(layout, index, event);
    if (!next) return;
    event.preventDefault();
    if (next === layout) return;
    setSized(event.shiftKey ? index : null);
    settled(index, next);
  };

  // Arranging that began in a tile's own menu begins with that tile.
  useLayoutEffect(() => {
    if (enabled) document.activeElement?.closest('.tile-menu')?.closest('.cell')?.querySelector<HTMLElement>('.arrange-layer')?.focus({ preventScroll: true });
  }, [enabled]);

  // Keyboard focus stays on the tile that moved.
  useEffect(() => {
    if (!enabled || focus === null || drag) return;
    if (document.activeElement?.closest('.arrange-layer')) layers.current.get(focus)?.focus({ preventScroll: true });
  }, [enabled, layout, focus, drag]);

  // Over a folder's cover nothing makes room: the cover stays under the pointer, which may let go there.
  const moving = drag && drag.over === null ? drag : null;
  const { x = 0, y = 0, w = 0, h = 0 } = moving?.target ?? {};
  const shown = useMemo(() => (moving ? settle(layout, moving.index, { x, y, w, h }) : layout), [layout, moving?.index, x, y, w, h]);
  const over = drag && drag.over !== null ? layout[drag.over] : undefined;

  const layer = (index: number, entry: PinnedEntry) =>
    enabled && (
      <ArrangeLayer
        ref={(node) => {
          if (node) layers.current.set(index, node);
          else layers.current.delete(index);
        }}
        entry={entry}
        title={titleOf(entry)}
        size={drag?.index === index && drag.mode === 'resize' ? drag.target : sized === index ? entry : null}
        over={over && drag?.index === index ? (isFolder(entry) ? t('You can’t put a folder inside another folder.') : t('Into “{folder}”', { folder: titleOf(over) })) : null}
        onRemove={removes ? () => remove(index) : undefined}
        corner={handlers(index, 'resize')}
        {...handlers(index, 'move')}
        onKeyDown={(event) => onKey(event, index)}
        onFocus={() => setFocus(index)}
        onBlur={() => setSized(null)}
        // A finger holding a tile asks for no menu.
        onContextMenu={(event) => {
          if (isHeld()) event.preventDefault();
        }}
      />
    );

  return {
    gridRef,
    shown,
    /** Where a cell is drawn: the dragged one stays at its place and follows the pointer. */
    cellStyle: (index: number, entry: Rect): Record<string, string | number | undefined> => {
      const moved = drag?.index === index && drag.mode === 'move' ? drag : null;
      return { ...at(moved?.origin ?? entry), transform: moved ? `translate(${moved.dx}px, ${moved.dy}px)` : undefined };
    },
    isMoving: (index: number) => drag?.index === index,
    dropOn: (index: number) => (drag?.over === index ? dropped(layout[drag.index]) : undefined),
    /** The layer over a cell that takes the pointer and the keyboard. */
    layer,
    /** The dashed outline where a dragged tile will land. */
    target: moving?.mode === 'move' ? <div className="arrange-target" aria-hidden="true" style={at(shown[moving.index]!) as CSSProperties} /> : null,
  };
}
