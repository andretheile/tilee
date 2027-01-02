// Arranging the column of a phone, or of a look whose board is a list: each entry is its bar, a row that is held and dragged, by
// its grip at once, or moved one place by its arrows. The wide grid stays as it is.

import { useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type RefObject } from 'react';
import { GripIcon, MoveDownIcon, MoveUpIcon } from '../parts/icons.tsx';
import { t } from '../i18n/index.ts';
import { phoneOrder, type PinnedEntry } from '../shared/index.ts';
import { movedOnPhone, placedOnPhone } from './layout.ts';
import { useDrag } from './use-drag.ts';

/** Presses that follow each other this soon at one place mean the entry that the first one moved, also where it has gone from under the finger. */
const PRESS_ON_MS = 1500;
/** How far apart they may be, in pixels. */
const PRESS_ON_SLOP = 20;

type By = -1 | 1;

interface Press {
  key: string;
  by: By;
  at: number;
  x: number;
  y: number;
}

interface ColumnOptions {
  /** Off: nothing here reacts. */
  enabled: boolean;
  gridRef: RefObject<HTMLElement | null>;
  /** The entries, each with its key. */
  entries: readonly { key: string; entry: PinnedEntry; order: number }[];
  layout: PinnedEntry[];
  nameOf: (entry: PinnedEntry) => string;
  onArrange: (layout: PinnedEntry[], said: string) => void;
}

/** The place of the entry at `index` in the column. */
const placeOf = (layout: readonly PinnedEntry[], index: number): number => phoneOrder(layout).indexOf(layout[index]!);

const buttonOf = (grid: HTMLElement | null, key: string, by: By) => {
  const controls = grid?.querySelector<HTMLElement>(`.arrange-phone[data-key="${CSS.escape(key)}"]`);
  // The same direction while there is one; at the column's end, the other.
  return controls?.querySelector<HTMLElement>(`[data-by="${by}"]`) ?? controls?.querySelector<HTMLElement>('[data-by]');
};

/**
 * Arranging the entries in their column. While a row is dragged the others stand as they will once it is let go. After a press on
 * an arrow the page goes along with the row, so that the arrow stays under the finger, and the focus stays with it.
 */
export function useArrangeColumn({ enabled, gridRef, entries, layout, nameOf, onArrange }: ColumnOptions) {
  const settled = (index: number, next: PinnedEntry[] | null) => {
    const entry = layout[index];
    if (next && entry) onArrange(next, t('{title}: place {n} of {count}.', { title: nameOf(entry), n: placeOf(next, index) + 1, count: next.length }));
  };

  /** From one row to the next, in pixels; all are as high. */
  const pitch = () => {
    const grid = gridRef.current;
    return grid ? (grid.offsetHeight + (parseFloat(getComputedStyle(grid).rowGap) || 0)) / Math.max(1, layout.length) : 1;
  };
  const { drag, isHeld, handlers } = useDrag({
    enabled,
    gridRef,
    layout,
    overFolders: false,
    onBegin: () => {},
    onEnd: ({ index, dy }) => settled(index, placedOnPhone(layout, index, placeAt(index, dy))),
  });
  const placeAt = (index: number, dy: number) => Math.min(layout.length - 1, Math.max(0, placeOf(layout, index) + Math.round(dy / pitch())));
  const to = drag ? placeAt(drag.index, drag.dy) : null;
  const shown = useMemo(() => (drag && to !== null ? (placedOnPhone(layout, drag.index, to) ?? layout) : layout), [layout, drag?.index, to]);

  const pressed = useRef<Press | null>(null);
  /** A press just moved this entry: where its arrow was in the window; null for one from the keyboard. */
  const [moved, setMoved] = useState<{ key: string; by: By; top: number | null } | null>(null);
  useLayoutEffect(() => {
    if (!moved) return;
    setMoved(null);
    const button = buttonOf(gridRef.current, moved.key, moved.by);
    if (!button) return;
    button.focus({ preventScroll: true });
    if (moved.top === null) button.scrollIntoView({ block: 'nearest' });
    else window.scrollBy({ top: button.getBoundingClientRect().top - moved.top, behavior: 'instant' });
  }, [moved, gridRef]);

  const press = (key: string, by: By, event: MouseEvent<HTMLElement>) => {
    const { clientX: x, clientY: y, timeStamp: at, detail } = event;
    const last = pressed.current;
    const on = detail > 0 && last !== null && last.by === by && at - last.at < PRESS_ON_MS && Math.hypot(x - last.x, y - last.y) < PRESS_ON_SLOP;
    const meant = entries.find((one) => one.key === (on ? last.key : key));
    if (!meant) return;
    pressed.current = detail > 0 ? { key: meant.key, by, at, x, y } : null;
    const next = movedOnPhone(layout, meant.order, by);
    if (!next) return;
    setMoved({ key: meant.key, by, top: detail > 0 ? event.currentTarget.getBoundingClientRect().top : null });
    settled(meant.order, next);
  };

  return {
    shown,
    isMoving: (index: number) => drag?.index === index,
    /** The dragged row follows the pointer from the place it would have. */
    shift: (index: number): string | undefined => (drag?.index === index && to !== null ? `translateY(${drag.dy - (to - placeOf(layout, index)) * pitch()}px)` : undefined),
    /** Over each entry's bar. */
    row: (key: string, index: number, entry: PinnedEntry, isFolder: boolean) => {
      const title = nameOf(entry);
      const place = placeOf(shown, index);
      return (
        <div
          className="arrange-phone"
          role="group"
          aria-label={isFolder ? t('Folder {title}', { title }) : title}
          data-key={key}
          {...handlers(index, 'move')}
          // A finger holding a row asks for no menu.
          onContextMenu={(event) => isHeld() && event.preventDefault()}
        >
          <span className="arrange-grip" aria-hidden="true" {...handlers(index, 'move', true)}>
            <GripIcon size={18} />
          </span>
          {place > 0 && <Arrow by={-1} title={title} onPress={(event) => press(key, -1, event)} />}
          {place < layout.length - 1 && <Arrow by={1} title={title} onPress={(event) => press(key, 1, event)} />}
        </div>
      );
    },
  };
}

/** One place up or down, 44 px to press. The press is not the row's. */
function Arrow({ by, title, onPress }: { by: By; title: string; onPress: (event: MouseEvent<HTMLElement>) => void }) {
  const [label, short] = by < 0 ? [t('Move {title} up', { title }), t('Move up')] : [t('Move {title} down', { title }), t('Move down')];
  return (
    <button type="button" className="arrange-phone-button" data-by={by} aria-label={label} title={short} onPointerDown={(event) => event.stopPropagation()} onClick={onPress}>
      {by < 0 ? <MoveUpIcon size={18} /> : <MoveDownIcon size={18} />}
    </button>
  );
}
